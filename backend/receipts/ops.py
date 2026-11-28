from datetime import datetime
from typing import Literal
from uuid import UUID

from django.conf import settings
from django.db import transaction
from ninja import Schema
from pydantic import Field

from core.sync import OpContext, OpRejected, entity, op
from receipts.models import Receipt, ReceiptFile

ContentType = Literal["image/jpeg", "image/png", "image/webp", "application/pdf"]


class ReceiptFileState(Schema):
    id: UUID
    position: int
    content_type: str
    size: int
    uploaded: bool
    has_thumb: bool


class ReceiptState(Schema):
    id: UUID
    created_by: UUID
    created_at: datetime
    files: list[ReceiptFileState]


entity("receipts.receipt", ReceiptState)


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
    )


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
    receipt = Receipt.objects.create(id=p.id, group=ctx.group, created_by=ctx.device.id, created_at=ctx.created_at)
    for pos, f in enumerate(p.files):
        ReceiptFile.objects.create(id=f.id, receipt=receipt, position=pos, content_type=f.content_type, size=f.size)
    ctx.emit("receipts.receipt", receipt.id, receipt_state(receipt))


class ReceiptDelete(Schema):
    id: UUID


@op("receipts.receipt.delete", ReceiptDelete)
def receipt_delete(ctx: OpContext, p: ReceiptDelete) -> None:
    receipt = Receipt.objects.filter(id=p.id, group=ctx.group).first()
    if receipt is None:
        return
    stored = [f for rf in receipt.files.all() for f in (rf.file, rf.thumb) if f]
    receipt.delete()
    ctx.emit("receipts.receipt", p.id, None)
    transaction.on_commit(lambda: [f.storage.delete(f.name) for f in stored])
