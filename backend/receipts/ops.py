import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver
from ninja import Schema
from pydantic import Field, StringConstraints

from core.models import Group
from core.sync import OpContext, OpRejected, emit_change, entity, op
from receipts import extraction
from receipts.models import Category, Label, Receipt, ReceiptFile, ReceiptLine, normalize_text

ContentType = Literal["image/jpeg", "image/png", "image/webp", "application/pdf"]
Store = Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)]
CategoryName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
LineText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Cents = Annotated[int, Field(ge=-10_000_000, le=10_000_000)]

DEFAULT_CATEGORIES = [
    "Lebensmittel",
    "Getränke",
    "Süßes & Snacks",
    "Drogerie & Hygiene",
    "Haushalt",
    "Tierbedarf",
    "Baby & Kind",
    "Kleidung",
    "Pfand",
    "Sonstiges",
]

# --- Entities -----------------------------------------------------------------


class ReceiptFileState(Schema):
    id: UUID
    position: int
    content_type: str
    size: int
    uploaded: bool
    has_thumb: bool


class ReceiptLineState(Schema):
    id: UUID
    text: str
    name: str | None
    quantity: float | None
    amount_cents: int
    category_id: UUID | None


class ReceiptState(Schema):
    id: UUID
    created_by: UUID
    created_at: datetime
    files: list[ReceiptFileState]
    # Defaults: older entries in the change feed predate extraction.
    extraction: Literal["off", "waiting", "pending", "done", "failed"] = "off"
    extraction_error: str = ""
    store: str | None = None
    purchased_on: date | None = None
    total_cents: int | None = None
    currency: str = "EUR"
    lines: list[ReceiptLineState] = []


class CategoryState(Schema):
    id: UUID
    name: str
    position: int


class LabelState(Schema):
    text: str  # normalized line text, also the entity id
    name: str
    category_id: UUID | None


entity("receipts.receipt", ReceiptState)
entity("receipts.category", CategoryState)
entity("receipts.label", LabelState)


def receipt_state(receipt: Receipt) -> ReceiptState:
    return ReceiptState(
        id=receipt.id,
        created_by=receipt.created_by,
        created_at=receipt.created_at,
        files=[
            ReceiptFileState(
                id=f.id,
                position=f.position,
                content_type=f.content_type,
                size=f.size,
                uploaded=bool(f.file),
                has_thumb=bool(f.thumb),
            )
            for f in receipt.files.all()
        ],
        extraction=receipt.extraction,
        extraction_error=receipt.extraction_error,
        store=receipt.store or None,
        purchased_on=receipt.purchased_on,
        total_cents=receipt.total_cents,
        currency=receipt.currency,
        lines=[
            ReceiptLineState(
                id=line.id,
                text=line.text,
                name=line.name or None,
                quantity=float(line.quantity) if line.quantity is not None else None,
                amount_cents=line.amount_cents,
                category_id=line.category_id,
            )
            for line in receipt.lines.all()
        ],
    )


def category_state(c: Category) -> CategoryState:
    return CategoryState(id=c.id, name=c.name, position=c.position)


def label_state(label: Label) -> LabelState:
    return LabelState(text=label.text, name=label.name, category_id=label.category_id)


@receiver(post_save, sender=Group)
def _create_default_categories(sender, instance: Group, created: bool, **kwargs) -> None:
    if not created:
        return
    for position, name in enumerate(DEFAULT_CATEGORIES):
        c = Category.objects.create(id=uuid.uuid4(), group=instance, name=name, position=position)
        emit_change(instance, "receipts.category", c.id, category_state(c))


# --- Receipts -----------------------------------------------------------------


class ReceiptFileIn(Schema):
    id: UUID
    content_type: ContentType
    size: int = Field(gt=0)


class ReceiptCreate(Schema):
    id: UUID
    files: list[ReceiptFileIn] = Field(min_length=1, max_length=20)


@op("receipts.receipt.create", ReceiptCreate)
def receipt_create(ctx: OpContext, p: ReceiptCreate) -> None:
    limits = settings.ORGANIZER
    if Receipt.objects.filter(id=p.id).exists():
        raise OpRejected("receipt_exists")
    if any(f.size > limits["MAX_FILE_SIZE"] for f in p.files):
        raise OpRejected("file_too_large")
    existing = ReceiptFile.objects.filter(receipt__group=ctx.group).count()
    if existing + len(p.files) > limits["MAX_RECEIPT_FILES_PER_GROUP"]:
        raise OpRejected("too_many_files")
    receipt = Receipt.objects.create(
        id=p.id,
        group=ctx.group,
        created_by=ctx.device.id,
        created_at=ctx.created_at,
        extraction=Receipt.Extraction.WAITING if extraction.enabled() else Receipt.Extraction.OFF,
    )
    for pos, f in enumerate(p.files):
        ReceiptFile.objects.create(id=f.id, receipt=receipt, position=pos, content_type=f.content_type, size=f.size)
    ctx.emit("receipts.receipt", receipt.id, receipt_state(receipt))


class ReceiptUpdate(Schema):
    """Manual corrections. Only fields that are present are changed."""

    id: UUID
    store: Store | None = None
    purchased_on: date | None = None
    total_cents: Cents | None = None


@op("receipts.receipt.update", ReceiptUpdate)
def receipt_update(ctx: OpContext, p: ReceiptUpdate) -> None:
    receipt = Receipt.objects.filter(id=p.id, group=ctx.group).first()
    if receipt is None:
        return
    fields = p.model_fields_set
    if "store" in fields:
        receipt.store = p.store or ""
    if "purchased_on" in fields:
        receipt.purchased_on = p.purchased_on
    if "total_cents" in fields:
        receipt.total_cents = p.total_cents
    receipt.save()
    ctx.emit("receipts.receipt", receipt.id, receipt_state(receipt))


class ReceiptId(Schema):
    id: UUID


@op("receipts.receipt.extract", ReceiptId)
def receipt_extract(ctx: OpContext, p: ReceiptId) -> None:
    """Run the extraction again. Replaces the lines and header, including manual corrections."""
    receipt = Receipt.objects.filter(id=p.id, group=ctx.group).first()
    if receipt is None:
        return
    if any(not f.file for f in receipt.files.all()):
        raise OpRejected("not_uploaded")
    extraction.schedule(receipt)
    ctx.emit("receipts.receipt", receipt.id, receipt_state(receipt))


@op("receipts.receipt.delete", ReceiptId)
def receipt_delete(ctx: OpContext, p: ReceiptId) -> None:
    receipt = Receipt.objects.filter(id=p.id, group=ctx.group).first()
    if receipt is None:
        return
    stored = [f for rf in receipt.files.all() for f in (rf.file, rf.thumb) if f]
    receipt.delete()
    ctx.emit("receipts.receipt", p.id, None)
    transaction.on_commit(lambda: [f.storage.delete(f.name) for f in stored])


class LineUpdate(Schema):
    """Manual correction of an extracted line. Only fields that are present are changed."""

    id: UUID
    quantity: Annotated[Decimal, Field(gt=0, max_digits=9, decimal_places=3)] | None = None
    amount_cents: Cents | None = None


@op("receipts.line.update", LineUpdate)
def line_update(ctx: OpContext, p: LineUpdate) -> None:
    line = ReceiptLine.objects.select_related("receipt").filter(id=p.id, receipt__group=ctx.group).first()
    if line is None:
        return
    if "quantity" in p.model_fields_set:
        line.quantity = p.quantity
    if "amount_cents" in p.model_fields_set and p.amount_cents is not None:
        line.amount_cents = p.amount_cents
    line.save()
    ctx.emit("receipts.receipt", line.receipt.id, receipt_state(line.receipt))


# --- Categories ---------------------------------------------------------------


class CategoryAdd(Schema):
    id: UUID
    name: CategoryName


@op("receipts.category.add", CategoryAdd)
def category_add(ctx: OpContext, p: CategoryAdd) -> None:
    if Category.objects.filter(id=p.id).exists():
        raise OpRejected("category_exists")
    if Category.objects.filter(group=ctx.group).count() >= settings.ORGANIZER["MAX_CATEGORIES_PER_GROUP"]:
        raise OpRejected("too_many_categories")
    last = Category.objects.filter(group=ctx.group).order_by("-position").first()
    c = Category.objects.create(id=p.id, group=ctx.group, name=p.name, position=last.position + 1 if last else 0)
    ctx.emit("receipts.category", c.id, category_state(c))


class CategoryRename(Schema):
    id: UUID
    name: CategoryName


@op("receipts.category.rename", CategoryRename)
def category_rename(ctx: OpContext, p: CategoryRename) -> None:
    c = Category.objects.filter(id=p.id, group=ctx.group).first()
    if c is None:
        return
    c.name = p.name
    c.save(update_fields=["name"])
    ctx.emit("receipts.category", c.id, category_state(c))


class CategoryId(Schema):
    id: UUID


@op("receipts.category.delete", CategoryId)
def category_delete(ctx: OpContext, p: CategoryId) -> None:
    """Lines and labels keep the id; clients show them as uncategorized."""
    deleted, _ = Category.objects.filter(id=p.id, group=ctx.group).delete()
    if deleted:
        ctx.emit("receipts.category", p.id, None)


# --- Labels -------------------------------------------------------------------


class LabelSet(Schema):
    text: LineText  # line text as printed; normalized by the server
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    category_id: UUID | None = None


@op("receipts.label.set", LabelSet)
def label_set(ctx: OpContext, p: LabelSet) -> None:
    text = normalize_text(p.text)
    label = Label.objects.filter(group=ctx.group, text=text).first()
    if label is None:
        if Label.objects.filter(group=ctx.group).count() >= settings.ORGANIZER["MAX_LABELS_PER_GROUP"]:
            raise OpRejected("too_many_labels")
        label = Label(group=ctx.group, text=text)
    label.name = p.name
    label.category_id = p.category_id
    label.save()
    ctx.emit("receipts.label", text, label_state(label))


class LabelDelete(Schema):
    text: LineText


@op("receipts.label.delete", LabelDelete)
def label_delete(ctx: OpContext, p: LabelDelete) -> None:
    text = normalize_text(p.text)
    deleted, _ = Label.objects.filter(group=ctx.group, text=text).delete()
    if deleted:
        ctx.emit("receipts.label", text, None)
