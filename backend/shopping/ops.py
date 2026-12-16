from datetime import datetime
from typing import Annotated
from uuid import UUID

from django.conf import settings
from ninja import Schema
from pydantic import StringConstraints

from core.sync import OpContext, OpRejected, entity, op
from shopping.models import Category, Dismissal, Item, normalize_name

ItemName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Quantity = Annotated[str, StringConstraints(strip_whitespace=True, max_length=50)]


class ItemState(Schema):
    id: UUID
    name: str
    quantity: str | None
    created_by: UUID
    created_at: datetime
    checked_at: datetime | None
    # Defaults: older entries in the change feed predate ordering and categories.
    position: float | None = None
    category_id: UUID | None = None


class CategoryState(Schema):
    id: UUID
    name: str
    position: float


class DismissalState(Schema):
    name: str  # normalized name


entity("shopping.item", ItemState)
entity("shopping.category", CategoryState)
entity("shopping.dismissal", DismissalState)


def item_state(item: Item) -> ItemState:
    return ItemState(
        id=item.id,
        name=item.name,
        quantity=item.quantity,
        created_by=item.created_by,
        created_at=item.created_at,
        checked_at=item.checked_at,
        position=item.position,
        category_id=item.category_id,
    )


def category_state(c: Category) -> CategoryState:
    return CategoryState(id=c.id, name=c.name, position=c.position)


def _quantity(q: str | None) -> str | None:
    return q or None


class ItemAdd(Schema):
    id: UUID
    name: ItemName
    quantity: Quantity | None = None
    category_id: UUID | None = None


@op("shopping.item.add", ItemAdd)
def item_add(ctx: OpContext, p: ItemAdd) -> None:
    if Item.objects.filter(id=p.id).exists():
        raise OpRejected("item_exists")
    open_items = Item.objects.filter(group=ctx.group, checked_at__isnull=True).count()
    if open_items >= settings.ORGANIZER["MAX_OPEN_ITEMS_PER_GROUP"]:
        raise OpRejected("too_many_items")
    item = Item.objects.create(
        id=p.id,
        group=ctx.group,
        name=p.name,
        normalized_name=normalize_name(p.name),
        quantity=_quantity(p.quantity),
        created_by=ctx.device.id,
        created_at=ctx.created_at,
        category_id=p.category_id,
    )
    ctx.emit("shopping.item", item.id, item_state(item))


class ItemUpdate(Schema):
    """Only fields that are present are changed (last-write-wins per field)."""

    id: UUID
    name: ItemName | None = None
    quantity: Quantity | None = None


@op("shopping.item.update", ItemUpdate)
def item_update(ctx: OpContext, p: ItemUpdate) -> None:
    item = Item.objects.filter(id=p.id, group=ctx.group).first()
    if item is None:
        return  # Deleted meanwhile; deletes win.
    if "name" in p.model_fields_set and p.name:
        item.name = p.name
        item.normalized_name = normalize_name(p.name)
    if "quantity" in p.model_fields_set:
        item.quantity = _quantity(p.quantity)
    item.save()
    ctx.emit("shopping.item", item.id, item_state(item))


class ItemCheck(Schema):
    id: UUID
    checked: bool


@op("shopping.item.check", ItemCheck)
def item_check(ctx: OpContext, p: ItemCheck) -> None:
    item = Item.objects.filter(id=p.id, group=ctx.group).first()
    if item is None:
        return
    item.checked_at = ctx.created_at if p.checked else None
    item.save(update_fields=["checked_at"])
    ctx.emit("shopping.item", item.id, item_state(item))


class ItemMove(Schema):
    id: UUID
    position: float
    # Present = move into that category (null = uncategorized); absent = keep.
    category_id: UUID | None = None


@op("shopping.item.move", ItemMove)
def item_move(ctx: OpContext, p: ItemMove) -> None:
    item = Item.objects.filter(id=p.id, group=ctx.group).first()
    if item is None:
        return
    item.position = p.position
    fields = ["position"]
    if "category_id" in p.model_fields_set:
        item.category_id = p.category_id
        fields.append("category_id")
    item.save(update_fields=fields)
    ctx.emit("shopping.item", item.id, item_state(item))


class ItemDelete(Schema):
    id: UUID


@op("shopping.item.delete", ItemDelete)
def item_delete(ctx: OpContext, p: ItemDelete) -> None:
    deleted, _ = Item.objects.filter(id=p.id, group=ctx.group).delete()
    if deleted:
        ctx.emit("shopping.item", p.id, None)


class SuggestionName(Schema):
    name: ItemName


@op("shopping.suggestion.dismiss", SuggestionName)
def suggestion_dismiss(ctx: OpContext, p: SuggestionName) -> None:
    name = normalize_name(p.name)
    _, created = Dismissal.objects.get_or_create(group=ctx.group, normalized_name=name)
    if created:
        ctx.emit("shopping.dismissal", name, DismissalState(name=name))


@op("shopping.suggestion.restore", SuggestionName)
def suggestion_restore(ctx: OpContext, p: SuggestionName) -> None:
    name = normalize_name(p.name)
    deleted, _ = Dismissal.objects.filter(group=ctx.group, normalized_name=name).delete()
    if deleted:
        ctx.emit("shopping.dismissal", name, None)


CategoryName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]


class CategoryAdd(Schema):
    id: UUID
    name: CategoryName
    position: float


@op("shopping.category.add", CategoryAdd)
def category_add(ctx: OpContext, p: CategoryAdd) -> None:
    if Category.objects.filter(id=p.id).exists():
        raise OpRejected("category_exists")
    if Category.objects.filter(group=ctx.group).count() >= settings.ORGANIZER["MAX_SHOPPING_CATEGORIES_PER_GROUP"]:
        raise OpRejected("too_many_categories")
    c = Category.objects.create(id=p.id, group=ctx.group, name=p.name, position=p.position)
    ctx.emit("shopping.category", c.id, category_state(c))


class CategoryRename(Schema):
    id: UUID
    name: CategoryName


@op("shopping.category.rename", CategoryRename)
def category_rename(ctx: OpContext, p: CategoryRename) -> None:
    c = Category.objects.filter(id=p.id, group=ctx.group).first()
    if c is None:
        return
    c.name = p.name
    c.save(update_fields=["name"])
    ctx.emit("shopping.category", c.id, category_state(c))


class CategoryMove(Schema):
    id: UUID
    position: float


@op("shopping.category.move", CategoryMove)
def category_move(ctx: OpContext, p: CategoryMove) -> None:
    c = Category.objects.filter(id=p.id, group=ctx.group).first()
    if c is None:
        return
    c.position = p.position
    c.save(update_fields=["position"])
    ctx.emit("shopping.category", c.id, category_state(c))


class CategoryDelete(Schema):
    id: UUID


@op("shopping.category.delete", CategoryDelete)
def category_delete(ctx: OpContext, p: CategoryDelete) -> None:
    deleted, _ = Category.objects.filter(id=p.id, group=ctx.group).delete()
    if not deleted:
        return
    # Items survive and fall back to "uncategorized".
    items = list(Item.objects.filter(group=ctx.group, category_id=p.id))
    for item in items:
        item.category_id = None
        item.save(update_fields=["category_id"])
        ctx.emit("shopping.item", item.id, item_state(item))
    ctx.emit("shopping.category", p.id, None)
