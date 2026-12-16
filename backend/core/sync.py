"""Generic sync layer shared by all modules. See docs/adr/0001-sync.md.

Modules register op types (with a payload schema and a handler) and entity
types (with a state schema). Handlers mutate their models and call
`ctx.emit(...)` to append to the group's change feed.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum
from typing import Any
from uuid import UUID

from django.db import transaction
from django.utils import timezone
from ninja import Schema

from core.broker import broker
from core.models import AppliedOp, Change, Device, Group, Membership


class OpRejected(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class Scope(Enum):
    MEMBER = "member"  # group_id required, device must be a member
    NEW_GROUP = "new_group"  # group_id required, group must not exist yet
    DEVICE = "device"  # no group


@dataclass
class OpType:
    type: str
    payload: type[Schema]
    handler: Callable[["OpContext", Any], None]
    scope: Scope


@dataclass
class OpContext:
    device: Device
    group_id: UUID | None
    group: Group | None
    op_id: UUID
    created_at: datetime
    _notify_groups: set[UUID] = field(default_factory=set)
    _notify_devices: set[UUID] = field(default_factory=set)

    def emit(self, entity: str, entity_id: object, data: Schema | None, group: Group | None = None) -> None:
        group = group or self.group
        assert group is not None
        Change.objects.create(
            group=group,
            entity=entity,
            entity_id=str(entity_id),
            data=data.model_dump(mode="json") if data is not None else None,
        )
        self._notify_groups.add(group.id)

    def notify_device(self, device_id: UUID) -> None:
        """Also notify a device that is no longer a member (e.g. it was removed)."""
        self._notify_devices.add(device_id)


OP_TYPES: dict[str, OpType] = {}
ENTITY_TYPES: dict[str, type[Schema]] = {}


def op(type_: str, payload: type[Schema], scope: Scope = Scope.MEMBER):
    def decorator(fn):
        if type_ in OP_TYPES:
            raise ValueError(f"duplicate op type {type_}")
        OP_TYPES[type_] = OpType(type_, payload, fn, scope)
        return fn

    return decorator


def entity(name: str, schema: type[Schema]) -> None:
    """Register an entity's state schema, which /sync/pull validates every stored change against.

    The change feed keeps old payloads forever and clients resync from cursor 0, so a field
    added later must have a default, or pulling an older change fails for every device.
    """
    ENTITY_TYPES[name] = schema


def emit_change(group: Group, entity_name: str, entity_id: object, data: Schema | None) -> None:
    """Emit a change outside of an op (e.g. joins, file uploads). Notifies on commit."""
    Change.objects.create(
        group=group,
        entity=entity_name,
        entity_id=str(entity_id),
        data=data.model_dump(mode="json") if data is not None else None,
    )
    transaction.on_commit(lambda: notify_groups({group.id}))


def notify_groups(group_ids: set[UUID], extra_devices: set[UUID] | None = None) -> None:
    devices = set(Membership.objects.filter(group_id__in=group_ids).values_list("device_id", flat=True))
    devices |= extra_devices or set()
    if devices:
        broker.publish(devices, {"type": "changed"})


@dataclass
class OpResult:
    id: UUID
    status: str  # applied | duplicate | rejected
    reason: str = ""


def apply_op(
    device: Device, op_id: UUID, type_: str, group_id: UUID | None, created_at: datetime, payload: Any
) -> OpResult:
    existing = AppliedOp.objects.filter(id=op_id).first()
    if existing:
        if existing.device_id != device.id:
            return OpResult(op_id, "rejected", "op_id_conflict")
        return OpResult(op_id, "duplicate", existing.reason)

    # Clients' clocks may be off; never accept timestamps from the future.
    now = timezone.now()
    if created_at > now + timedelta(minutes=1):
        created_at = now

    op_type = OP_TYPES[type_]
    try:
        with transaction.atomic():
            group = _resolve_group(device, op_type.scope, group_id)
            ctx = OpContext(device=device, group_id=group_id, group=group, op_id=op_id, created_at=created_at)
            op_type.handler(ctx, payload)
            AppliedOp.objects.create(id=op_id, device=device, status="applied")
            groups, devices = ctx._notify_groups, ctx._notify_devices
            transaction.on_commit(lambda: notify_groups(groups, devices))
        return OpResult(op_id, "applied")
    except OpRejected as e:
        AppliedOp.objects.create(id=op_id, device=device, status="rejected", reason=e.reason)
        return OpResult(op_id, "rejected", e.reason)


def _resolve_group(device: Device, scope: Scope, group_id: UUID | None) -> Group | None:
    if scope is Scope.DEVICE:
        return None
    if group_id is None:
        raise OpRejected("group_required")
    if scope is Scope.NEW_GROUP:
        if Group.objects.filter(id=group_id).exists():
            raise OpRejected("group_exists")
        return None
    group = Group.objects.filter(id=group_id, memberships__device=device).first()
    if group is None:
        raise OpRejected("not_a_member")
    return group
