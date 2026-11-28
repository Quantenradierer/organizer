from datetime import datetime
from typing import Annotated
from uuid import UUID

from django.conf import settings
from django.db import IntegrityError, transaction
from ninja import Schema
from pydantic import StringConstraints

from core.codes import format_join_code, generate_join_code
from core.models import Device, Group, Membership
from core.sync import OpContext, OpRejected, Scope, emit_change, entity, op

LIMITS = settings.ORGANIZER

GroupName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]


# --- Entities -----------------------------------------------------------------


class GroupState(Schema):
    id: UUID
    name: str
    join_code: str  # formatted, e.g. K7M2-9XQP-4R


class MemberState(Schema):
    group_id: UUID
    device_id: UUID
    display_name: str
    joined_at: datetime
    last_seen_at: datetime


entity("group", GroupState)
entity("member", MemberState)


def group_state(group: Group) -> GroupState:
    return GroupState(id=group.id, name=group.name, join_code=format_join_code(group.join_code))


def member_state(m: Membership) -> MemberState:
    return MemberState(
        group_id=m.group_id,
        device_id=m.device_id,
        display_name=m.device.display_name,
        joined_at=m.joined_at,
        last_seen_at=m.device.last_seen_at,
    )


def emit_member_everywhere(device: Device) -> None:
    for m in Membership.objects.filter(device=device).select_related("group", "device"):
        emit_change(m.group, "member", device.id, member_state(m))


def add_member(group: Group, device: Device) -> Membership:
    if Membership.objects.filter(device=device).count() >= LIMITS["MAX_MEMBERSHIPS_PER_DEVICE"]:
        raise OpRejected("too_many_groups")
    if Membership.objects.filter(group=group).count() >= LIMITS["MAX_MEMBERS_PER_GROUP"]:
        raise OpRejected("group_full")
    m = Membership.objects.create(group=group, device=device)
    m.device = device
    emit_change(group, "member", device.id, member_state(m))
    return m


# --- Ops ----------------------------------------------------------------------


class GroupCreate(Schema):
    name: GroupName


@op("group.create", GroupCreate, scope=Scope.NEW_GROUP)
def group_create(ctx: OpContext, p: GroupCreate) -> None:
    device = ctx.device
    if device.groups_created >= LIMITS["MAX_GROUPS_CREATED_PER_DEVICE"]:
        raise OpRejected("too_many_groups_created")
    for _ in range(5):
        try:
            with transaction.atomic():
                group = Group.objects.create(id=ctx.group_id, name=p.name, join_code=generate_join_code())
            break
        except IntegrityError:
            continue
    else:
        raise OpRejected("code_generation_failed")
    device.groups_created += 1
    device.save(update_fields=["groups_created"])
    ctx.group = group
    ctx.emit("group", group.id, group_state(group))
    add_member(group, device)


class GroupRename(Schema):
    name: GroupName


@op("group.rename", GroupRename)
def group_rename(ctx: OpContext, p: GroupRename) -> None:
    group = ctx.group
    group.name = p.name
    group.save(update_fields=["name"])
    ctx.emit("group", group.id, group_state(group))


class GroupLeave(Schema):
    pass


@op("group.leave", GroupLeave)
def group_leave(ctx: OpContext, p: GroupLeave) -> None:
    if Membership.objects.filter(device=ctx.device).count() <= 1:
        raise OpRejected("last_group")
    _remove(ctx, ctx.device.id)


class GroupRemoveMember(Schema):
    device_id: UUID


@op("group.remove_member", GroupRemoveMember)
def group_remove_member(ctx: OpContext, p: GroupRemoveMember) -> None:
    _remove(ctx, p.device_id)


def _remove(ctx: OpContext, device_id: UUID) -> None:
    deleted, _ = Membership.objects.filter(group=ctx.group, device_id=device_id).delete()
    if deleted:
        ctx.emit("member", device_id, None)
        ctx.notify_device(device_id)


class DeviceRename(Schema):
    display_name: DisplayName


@op("device.rename", DeviceRename, scope=Scope.DEVICE)
def device_rename(ctx: OpContext, p: DeviceRename) -> None:
    ctx.device.display_name = p.display_name
    ctx.device.save(update_fields=["display_name"])
    emit_member_everywhere(ctx.device)
