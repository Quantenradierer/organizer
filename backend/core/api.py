import functools
import operator
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.http import HttpRequest
from ninja import NinjaAPI, Schema
from ninja.errors import HttpError
from pydantic import Field, StringConstraints, create_model

from core.auth import DeviceAuth, IPThrottle
from core.codes import hash_secret, normalize_join_code, secret_matches
from core.models import Change, Device, Group, Membership
from core.ops import add_member, group_state
from core.sync import ENTITY_TYPES, OP_TYPES, OpRejected, apply_op

LIMITS = settings.ORGANIZER

api = NinjaAPI(title="Organizer API", version="1", auth=DeviceAuth(), urls_namespace="api")


def union_of(types):
    return functools.reduce(operator.or_, types)


def _pascal(dotted: str) -> str:
    return "".join(part.capitalize() for part in dotted.replace("_", ".").split("."))


# --- Dynamic, discriminated schemas built from the module registries -----------


class OpBase(Schema):
    id: UUID
    group_id: UUID | None = None
    created_at: datetime


OpIn = Annotated[
    union_of(
        create_model(f"{_pascal(t.type)}Op", __base__=OpBase, type=(Literal[t.type], ...), payload=(t.payload, ...))
        for t in OP_TYPES.values()
    ),
    Field(discriminator="type"),
]


class ChangeBase(Schema):
    seq: int
    group_id: UUID
    id: str


ChangeOut = Annotated[
    union_of(
        create_model(
            f"{_pascal(name)}Change", __base__=ChangeBase, entity=(Literal[name], ...), data=(schema | None, ...)
        )
        for name, schema in ENTITY_TYPES.items()
    ),
    Field(discriminator="entity"),
]


# --- Devices ------------------------------------------------------------------


class RegisterIn(Schema):
    id: UUID
    secret: Annotated[str, StringConstraints(min_length=32, max_length=128)]
    display_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]


class DeviceOut(Schema):
    id: UUID
    display_name: str


@api.post(
    "/devices",
    auth=None,
    response=DeviceOut,
    throttle=[IPThrottle("register", LIMITS["REGISTER_RATE"])],
    tags=["devices"],
)
def register_device(request: HttpRequest, body: RegisterIn):
    """Idempotent: re-registering with the same secret succeeds."""
    device = Device.objects.filter(id=body.id).first()
    if device is None:
        try:
            device = Device.objects.create(
                id=body.id, token_hash=hash_secret(body.secret), display_name=body.display_name
            )
        except IntegrityError:
            device = Device.objects.get(id=body.id)
    if not secret_matches(body.secret, device.token_hash):
        raise HttpError(409, "device_exists")
    return device


# --- Groups -------------------------------------------------------------------


class JoinIn(Schema):
    code: Annotated[str, StringConstraints(max_length=20)]


class JoinOut(Schema):
    group_id: UUID
    name: str


@api.post("/groups/join", response=JoinOut, throttle=[IPThrottle("join", LIMITS["JOIN_RATE"])], tags=["groups"])
def join_group(request: HttpRequest, body: JoinIn):
    code = normalize_join_code(body.code)
    group = Group.objects.filter(join_code=code).first() if code else None
    if group is None:
        raise HttpError(404, "invalid_code")
    device: Device = request.auth
    with transaction.atomic():
        if not Membership.objects.filter(group=group, device=device).exists():
            try:
                add_member(group, device)
            except OpRejected as e:
                raise HttpError(409, e.reason) from e
    return JoinOut(group_id=group.id, name=group_state(group).name)


# --- Sync ---------------------------------------------------------------------


class PushIn(Schema):
    ops: list[OpIn] = Field(max_length=LIMITS["MAX_OPS_PER_PUSH"])


class OpResultOut(Schema):
    id: UUID
    status: Literal["applied", "duplicate", "rejected"]
    reason: str = ""


class PushOut(Schema):
    results: list[OpResultOut]


@api.post("/sync/push", response=PushOut, tags=["sync"])
def push(request: HttpRequest, body: PushIn):
    results = [apply_op(request.auth, o.id, o.type, o.group_id, o.created_at, o.payload) for o in body.ops]
    return PushOut(results=[OpResultOut(id=r.id, status=r.status, reason=r.reason) for r in results])


class PullIn(Schema):
    cursors: dict[UUID, int] = {}


class PullOut(Schema):
    groups: list[UUID]
    """Groups the device is currently a member of. Unknown groups start at cursor 0."""
    changes: list[ChangeOut]
    cursors: dict[str, int]
    more: bool


@api.post("/sync/pull", response=PullOut, tags=["sync"])
def pull(request: HttpRequest, body: PullIn):
    groups = list(Membership.objects.filter(device=request.auth).values_list("group_id", flat=True))
    cursors = {str(g): body.cursors.get(g, 0) for g in groups}
    limit = LIMITS["MAX_CHANGES_PER_PULL"]
    changes: list[Change] = []
    if groups:
        q = Q()
        for g, c in cursors.items():
            q |= Q(group_id=g, seq__gt=c)
        changes = list(Change.objects.filter(q).order_by("seq")[: limit + 1])
    more = len(changes) > limit
    changes = changes[:limit]
    if changes:
        last = changes[-1].seq
        cursors = {g: max(c, last) for g, c in cursors.items()}
    return {
        "groups": groups,
        "changes": [
            {"seq": c.seq, "group_id": c.group_id, "entity": c.entity, "id": c.entity_id, "data": c.data}
            for c in changes
        ],
        "cursors": cursors,
        "more": more,
    }


from receipts.api import router as receipts_router  # noqa: E402

api.add_router("/receipts", receipts_router)

from shopping.api import router as shopping_router  # noqa: E402

api.add_router("/shopping", shopping_router)
