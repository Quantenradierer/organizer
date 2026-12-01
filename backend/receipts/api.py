from uuid import UUID

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import transaction
from django.http import HttpRequest, HttpResponse
from ninja import Router, Status
from ninja.errors import HttpError

from core.sync import emit_change
from receipts import extraction
from receipts.models import Receipt, ReceiptFile
from receipts.ops import receipt_state

router = Router(tags=["receipts"])

# Magic bytes per declared content type; uploads must match.
_SIGNATURES = {
    "image/jpeg": [b"\xff\xd8\xff"],
    "image/png": [b"\x89PNG\r\n\x1a\n"],
    "image/webp": [b"RIFF"],
    "application/pdf": [b"%PDF-"],
}


def _get_file(request: HttpRequest, file_id: UUID) -> ReceiptFile:
    f = (
        ReceiptFile.objects.select_related("receipt__group")
        .filter(id=file_id, receipt__group__memberships__device=request.auth)
        .first()
    )
    if f is None:
        raise HttpError(404, "not_found")
    return f


@router.put("/files/{file_id}/content", response={204: None})
def upload_content(request: HttpRequest, file_id: UUID):
    f = _get_file(request, file_id)
    body = request.body
    if len(body) != f.size:
        raise HttpError(400, "size_mismatch")
    if not any(body.startswith(sig) for sig in _SIGNATURES[f.content_type]):
        raise HttpError(400, "content_type_mismatch")
    _store(f, "file", body)
    return Status(204, None)


@router.put("/files/{file_id}/thumb", response={204: None})
def upload_thumb(request: HttpRequest, file_id: UUID):
    f = _get_file(request, file_id)
    body = request.body
    if not body or len(body) > settings.ORGANIZER["MAX_THUMB_SIZE"]:
        raise HttpError(400, "thumb_too_large")
    if not body.startswith((b"\xff\xd8\xff", b"RIFF")):
        raise HttpError(400, "content_type_mismatch")
    _store(f, "thumb", body)
    return Status(204, None)


def _store(f: ReceiptFile, field: str, body: bytes) -> None:
    field_file = getattr(f, field)
    if field_file:
        return  # Idempotent: already uploaded.
    with transaction.atomic():
        field_file.save(str(f.id), ContentFile(body), save=True)
        receipt = f.receipt
        waiting = receipt.extraction in (Receipt.Extraction.WAITING, Receipt.Extraction.OFF)
        if field == "file" and waiting and all(rf.file for rf in receipt.files.all()):
            extraction.schedule(receipt)
        emit_change(receipt.group, "receipts.receipt", receipt.id, receipt_state(receipt))


@router.get("/files/{file_id}/content")
def download_content(request: HttpRequest, file_id: UUID):
    return _download(_get_file(request, file_id), "file")


@router.get("/files/{file_id}/thumb")
def download_thumb(request: HttpRequest, file_id: UUID):
    return _download(_get_file(request, file_id), "thumb")


def _download(f: ReceiptFile, field: str) -> HttpResponse:
    field_file = getattr(f, field)
    if not field_file:
        raise HttpError(404, "not_uploaded")
    with field_file.open("rb") as handle:
        data = handle.read()  # At most 10 MB; avoids sync-iterator streaming under ASGI.
    thumb_type = "image/webp" if data.startswith(b"RIFF") else "image/jpeg"
    content_type = f.content_type if field == "file" else thumb_type
    response = HttpResponse(data, content_type=content_type)
    response["Cache-Control"] = "private, max-age=31536000, immutable"
    return response
