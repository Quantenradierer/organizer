"""Reading receipts with a vision model. See docs/adr/0002-receipt-extraction.md.

Extraction runs in one background thread of the (single) server process. A
receipt is queued when its last file is uploaded or when a member asks for a
re-run; receipts still pending at startup are queued again.
"""

import base64
import logging
import queue
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Literal
from uuid import UUID

from django.conf import settings
from django.core.cache import cache
from django.db import close_old_connections, transaction
from django.utils import timezone
from pydantic import BaseModel, create_model

log = logging.getLogger(__name__)

MAX_LABELS_IN_PROMPT = 300

INSTRUCTIONS = """\
You read shopping receipts, mostly from German supermarkets, discounters and drugstores.
Extract every purchased article. Rules:

- text: the article's line exactly as printed, character by character, including any numbers
  that are part of it (e.g. "PFAND 0,25 EURO", "H-MILCH 3,5%"). Only drop the price column and
  the tax letter at the end. Never expand, shorten or correct it; the same article must always
  give the same text.
- name: a short readable product name in the receipt's language (e.g. "Vollmilch 3,8 %") ONLY
  if you are sure what the article is. Many lines are brand or store-internal names nobody can
  decode without context. If unsure, return null. Never guess.
  If the line appears in the known labels below, use the label's name.
- category: one of the given categories if the article clearly belongs there (known labels
  first), else null.
- quantity: number of pieces ("2 x 1,29" → 2) or weight in kg for weighed articles; null if 1
  or not printed. A quantity line belongs to its article and is not a line of its own.
- amount: the line total in the receipt currency (2 x 1,29 → 2.58).
- Discounts, coupons, "Rabatt", "Preisvorteil" and deposit returns ("Leergut", "Pfand
  zurück") are lines of their own with a negative amount. Deposit charged ("Pfand") is its own
  positive line.
- Skip subtotals, the total, payment, change, tax summaries, loyalty points and coupons that
  were not redeemed.
- store: the store or chain name as people say it (e.g. "REWE", "dm", "Aldi Süd"), no address.
- date: the purchase date (YYYY-MM-DD).
- total: the amount paid ("Summe", "Total", "zu zahlen").
- currency: ISO 4217 code, usually EUR.
- If the image is not a shopping receipt, set is_receipt to false and return no lines.
"""


# --- Model I/O ----------------------------------------------------------------


@dataclass
class Page:
    content_type: str
    data: bytes


@dataclass
class KnownLabel:
    text: str
    name: str
    category: str | None


@dataclass
class ExtractionInput:
    pages: list[Page]
    categories: list[str]
    labels: list[KnownLabel]


class ExtractedLine(BaseModel):
    text: str
    name: str | None
    category: str | None
    quantity: float | None
    amount: float


class ExtractedReceipt(BaseModel):
    is_receipt: bool
    store: str | None
    date: str | None
    currency: str | None
    total: float | None
    lines: list[ExtractedLine]


Extractor = Callable[[ExtractionInput], ExtractedReceipt]


class ExtractionFailed(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _response_format(categories: list[str]) -> type[ExtractedReceipt]:
    """Restrict `category` to the group's categories so the model can't invent new ones."""
    if not categories:
        return ExtractedReceipt
    category_type = Literal[tuple(categories)] | None  # type: ignore[valid-type]
    line = create_model("Line", __base__=ExtractedLine, category=(category_type, ...))
    return create_model("Receipt", __base__=ExtractedReceipt, lines=(list[line], ...))


def _prompt(inp: ExtractionInput) -> str:
    parts = ["Categories: " + (", ".join(inp.categories) if inp.categories else "(none)")]
    if inp.labels:
        parts.append("Known labels of this household (printed text → meaning):")
        parts += [f"- {lbl.text} → {lbl.name}" + (f" ({lbl.category})" if lbl.category else "") for lbl in inp.labels]
    return "\n".join(parts)


def openai_extract(inp: ExtractionInput) -> ExtractedReceipt:
    from openai import OpenAI, OpenAIError

    content: list[dict] = [{"type": "input_text", "text": _prompt(inp)}]
    for i, page in enumerate(inp.pages):
        data_url = f"data:{page.content_type};base64,{base64.b64encode(page.data).decode()}"
        if page.content_type == "application/pdf":
            content.append({"type": "input_file", "filename": f"page{i + 1}.pdf", "file_data": data_url})
        else:
            content.append({"type": "input_image", "image_url": data_url, "detail": "high"})

    client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=120, max_retries=2)
    try:
        response = client.responses.parse(
            model=settings.OPENAI_MODEL,
            instructions=INSTRUCTIONS,
            input=[{"role": "user", "content": content}],
            text_format=_response_format(inp.categories),
            store=False,
        )
    except OpenAIError as e:
        log.warning("extraction request failed: %s", e)
        raise ExtractionFailed("model_error") from e
    if response.output_parsed is None:
        raise ExtractionFailed("model_refused")
    return response.output_parsed


# --- Applying results ---------------------------------------------------------


def _cents(amount: float | None) -> int | None:
    return None if amount is None else int((Decimal(str(amount)) * 100).quantize(Decimal(1)))


def _date(value: str | None) -> date | None:
    try:
        d = date.fromisoformat(value) if value else None
    except ValueError:
        return None
    # Misread years are common; a purchase date is never in the future or far in the past.
    if d and (d > timezone.localdate() or d.year < 2000):
        return None
    return d


def _clean(text: str | None, max_length: int) -> str:
    return (text or "").strip()[:max_length]


def run(receipt_id: UUID, extractor: Extractor | None = None) -> None:
    """Extract one receipt and store the result. Never raises for model errors."""
    from receipts.models import Category, Label, Receipt, ReceiptLine, normalize_text
    from receipts.ops import receipt_state

    receipt = Receipt.objects.select_related("group").filter(id=receipt_id).first()
    if receipt is None or receipt.extraction != Receipt.Extraction.PENDING:
        return
    categories = list(Category.objects.filter(group=receipt.group).order_by("position"))
    category_ids = {normalize_text(c.name): c.id for c in categories}
    category_names = {c.id: c.name for c in categories}
    labels = Label.objects.filter(group=receipt.group).order_by("-id")[:MAX_LABELS_IN_PROMPT]
    try:
        pages = []
        for f in receipt.files.all():
            with f.file.open("rb") as handle:
                pages.append(Page(f.content_type, handle.read()))
        inp = ExtractionInput(
            pages=pages,
            categories=[c.name for c in categories],
            labels=[KnownLabel(lbl.text, lbl.name, category_names.get(lbl.category_id)) for lbl in labels],
        )
        result = (extractor or openai_extract)(inp)
        if not result.is_receipt:
            raise ExtractionFailed("not_a_receipt")
    except ExtractionFailed as e:
        _finish(receipt, Receipt.Extraction.FAILED, e.reason)
        return
    except Exception:
        log.exception("extraction of receipt %s failed", receipt_id)
        _finish(receipt, Receipt.Extraction.FAILED, "internal_error")
        return

    from core.sync import emit_change

    with transaction.atomic():
        receipt.refresh_from_db()
        if receipt.extraction != Receipt.Extraction.PENDING:
            return
        receipt.lines.all().delete()
        for position, line in enumerate(result.lines[: settings.ORGANIZER["MAX_LINES_PER_RECEIPT"]]):
            text = _clean(line.text, 200)
            amount = _cents(line.amount)
            if not text or amount is None:
                continue
            quantity = line.quantity if line.quantity and 0 < line.quantity < 1_000_000 else None
            ReceiptLine.objects.create(
                id=uuid.uuid4(),
                receipt=receipt,
                position=position,
                text=text,
                name=_clean(line.name, 200),
                quantity=Decimal(str(quantity)).quantize(Decimal("0.001")) if quantity else None,
                amount_cents=amount,
                category_id=category_ids.get(normalize_text(line.category or "")),
            )
        receipt.store = _clean(result.store, 100)
        receipt.purchased_on = _date(result.date)
        receipt.total_cents = _cents(result.total)
        currency = _clean(result.currency, 3).upper()
        receipt.currency = currency if len(currency) == 3 and currency.isalpha() else "EUR"
        receipt.extraction = Receipt.Extraction.DONE
        receipt.extraction_error = ""
        receipt.save()
        emit_change(receipt.group, "receipts.receipt", receipt.id, receipt_state(receipt))


def _finish(receipt, status: str, error: str) -> None:
    from core.sync import emit_change
    from receipts.ops import receipt_state

    with transaction.atomic():
        receipt.extraction = status
        receipt.extraction_error = error
        receipt.save(update_fields=["extraction", "extraction_error"])
        emit_change(receipt.group, "receipts.receipt", receipt.id, receipt_state(receipt))


# --- Scheduling ---------------------------------------------------------------


def enabled() -> bool:
    return bool(settings.OPENAI_API_KEY)


def schedule(receipt) -> None:
    """Mark a receipt for extraction (inside the caller's transaction) and queue it on commit.

    The caller emits the receipt's new state.
    """
    from receipts.models import Receipt

    if not enabled():
        receipt.extraction, receipt.extraction_error = Receipt.Extraction.OFF, ""
    elif not _take_quota(receipt.group_id):
        receipt.extraction, receipt.extraction_error = Receipt.Extraction.FAILED, "quota_exceeded"
    else:
        receipt.extraction, receipt.extraction_error = Receipt.Extraction.PENDING, ""
        transaction.on_commit(lambda rid=receipt.id: _worker.submit(rid))
    receipt.save(update_fields=["extraction", "extraction_error"])


def _take_quota(group_id: UUID) -> bool:
    key = f"extractions:{group_id}:{timezone.localdate().isoformat()}"
    cache.add(key, 0, timeout=2 * 24 * 3600)
    return cache.incr(key) <= settings.ORGANIZER["MAX_EXTRACTIONS_PER_GROUP_PER_DAY"]


class _Worker:
    def __init__(self) -> None:
        self._queue: queue.Queue[UUID] = queue.Queue()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def submit(self, receipt_id: UUID) -> None:
        with self._lock:
            if self._thread is None:
                self._thread = threading.Thread(target=self._loop, name="receipt-extraction", daemon=True)
                self._thread.start()
        self._queue.put(receipt_id)

    def _loop(self) -> None:
        while True:
            receipt_id = self._queue.get()
            try:
                close_old_connections()
                run(receipt_id)
            except Exception:
                log.exception("extraction worker failed on %s", receipt_id)
            finally:
                close_old_connections()


_worker = _Worker()


def resume_pending() -> None:
    """Called once at startup.

    With extraction enabled, queue receipts that were pending when the process stopped, and
    receipts uploaded while extraction was off (this is also the backfill of older receipts).
    With it disabled, mark pending receipts as off so clients don't wait for them.
    """
    from core.sync import emit_change
    from receipts.models import Receipt
    from receipts.ops import receipt_state

    E = Receipt.Extraction
    if not enabled():
        receipts = Receipt.objects.filter(extraction__in=[E.PENDING, E.WAITING]).select_related("group")
        target = E.OFF
    else:
        receipts = Receipt.objects.filter(extraction=E.OFF).exclude(files__file="").exclude(files__file__isnull=True)
        target = E.PENDING
    for receipt in receipts.distinct():
        with transaction.atomic():
            receipt.extraction = target
            receipt.save(update_fields=["extraction"])
            emit_change(receipt.group, "receipts.receipt", receipt.id, receipt_state(receipt))
    if enabled():
        for receipt_id in Receipt.objects.filter(extraction=E.PENDING).values_list("id", flat=True):
            _worker.submit(receipt_id)
