import uuid

import pytest

from core.models import Change
from receipts import extraction
from receipts.extraction import ExtractedLine, ExtractedReceipt, ExtractionFailed, ExtractionInput
from receipts.models import Receipt
from tests.test_sync import personal_group

JPEG = b"\xff\xd8\xff" + b"0" * 100


def receipt_changes(device) -> dict[str, dict]:
    """Latest state per entity from a pull."""
    return {(c["entity"], c["id"]): c["data"] for c in device.pull()["changes"]}


def upload_receipt(device, gid, pages: int = 1) -> str:
    rid = str(uuid.uuid4())
    fids = [str(uuid.uuid4()) for _ in range(pages)]
    files = [{"id": f, "content_type": "image/jpeg", "size": len(JPEG)} for f in fids]
    assert device.op("receipts.receipt.create", gid, id=rid, files=files)["status"] == "applied"
    for fid in fids:
        r = device.client.put(
            f"/api/receipts/files/{fid}/content", JPEG, content_type="application/octet-stream", headers=device.headers
        )
        assert r.status_code == 204, r.content
    return rid


class FakeModel:
    def __init__(self, result: ExtractedReceipt | Exception) -> None:
        self.result = result
        self.inputs: list[ExtractionInput] = []

    def __call__(self, inp: ExtractionInput) -> ExtractedReceipt:
        self.inputs.append(inp)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def rewe(**overrides) -> ExtractedReceipt:
    data = {
        "is_receipt": True,
        "store": "REWE",
        "date": "2026-11-28",
        "currency": "EUR",
        "total": 7.07,
        "lines": [
            ExtractedLine(text="HAPPYEND", name=None, category=None, quantity=None, amount=3.95),
            ExtractedLine(text="H-MILCH 3,5%", name="H-Milch 3,5 %", category="Lebensmittel", quantity=2, amount=2.38),
            ExtractedLine(text="LEERGUT", name=None, category="Pfand", quantity=None, amount=-0.25),
            ExtractedLine(text="PFAND", name=None, category="Erfunden", quantity=None, amount=0.99),
        ],
    }
    return ExtractedReceipt(**{**data, **overrides})


def test_new_group_gets_default_categories(device_factory):
    d = device_factory()
    personal_group(d)
    names = [v["name"] for (entity, _), v in receipt_changes(d).items() if entity == "receipts.category"]
    assert names[0] == "Lebensmittel"
    assert "Drogerie & Hygiene" in names


def test_upload_queues_extraction_and_result_is_synced(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid, pages=2)
    assert Receipt.objects.get(id=rid).extraction == "pending"

    model = FakeModel(rewe())
    extraction.run(uuid.UUID(rid), model)

    assert len(model.inputs[0].pages) == 2
    assert "Drogerie & Hygiene" in model.inputs[0].categories
    state = receipt_changes(d)[("receipts.receipt", rid)]
    assert state["extraction"] == "done"
    assert (state["store"], state["purchased_on"], state["total_cents"]) == ("REWE", "2026-11-28", 707)
    lines = state["lines"]
    assert [ln["text"] for ln in lines] == ["HAPPYEND", "H-MILCH 3,5%", "LEERGUT", "PFAND"]
    assert [ln["amount_cents"] for ln in lines] == [395, 238, -25, 99]
    assert lines[0]["name"] is None
    assert lines[1]["quantity"] == 2
    categories = {c.id: c.name for c in Receipt.objects.get(id=rid).group.receipt_categories.all()}
    assert categories[uuid.UUID(lines[1]["category_id"])] == "Lebensmittel"
    assert lines[3]["category_id"] is None  # invented category is dropped


def test_extraction_waits_for_all_pages(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid = str(uuid.uuid4())
    files = [{"id": str(uuid.uuid4()), "content_type": "image/jpeg", "size": len(JPEG)} for _ in range(2)]
    d.op("receipts.receipt.create", gid, id=rid, files=files)
    d.client.put(f"/api/receipts/files/{files[0]['id']}/content", JPEG, content_type="x", headers=d.headers)
    assert Receipt.objects.get(id=rid).extraction == "waiting"


@pytest.mark.parametrize(
    ("result", "error"),
    [
        (rewe(is_receipt=False, lines=[]), "not_a_receipt"),
        (ExtractionFailed("model_error"), "model_error"),
        (RuntimeError("boom"), "internal_error"),
    ],
)
def test_failures_are_reported(device_factory, result, error):
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    extraction.run(uuid.UUID(rid), FakeModel(result))
    state = receipt_changes(d)[("receipts.receipt", rid)]
    assert (state["extraction"], state["extraction_error"]) == ("failed", error)


def test_implausible_dates_are_dropped(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    extraction.run(uuid.UUID(rid), FakeModel(rewe(date="2062-11-28")))
    assert Receipt.objects.get(id=rid).purchased_on is None


def test_labels_are_normalized_and_sent_to_the_model(device_factory):
    d = device_factory()
    gid = personal_group(d)
    drogerie = next(
        v["id"]
        for (e, _), v in receipt_changes(d).items()
        if e == "receipts.category" and v["name"] == "Drogerie & Hygiene"
    )
    assert (
        d.op("receipts.label.set", gid, text="  HappyEnd ", name="Toilettenpapier", category_id=drogerie)["status"]
        == "applied"
    )
    assert receipt_changes(d)[("receipts.label", "happyend")]["name"] == "Toilettenpapier"

    rid = upload_receipt(d, gid)
    model = FakeModel(rewe())
    extraction.run(uuid.UUID(rid), model)
    label = model.inputs[0].labels[0]
    assert (label.text, label.name, label.category) == ("happyend", "Toilettenpapier", "Drogerie & Hygiene")

    d.op("receipts.label.delete", gid, text="HAPPYEND")
    assert receipt_changes(d)[("receipts.label", "happyend")] is None


def test_manual_corrections_and_reextraction(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    extraction.run(uuid.UUID(rid), FakeModel(rewe()))
    line_id = Receipt.objects.get(id=rid).lines.first().id

    d.op("receipts.receipt.update", gid, id=rid, store="Rewe City", total_cents=700)
    d.op("receipts.line.update", gid, id=str(line_id), amount_cents=399)
    state = receipt_changes(d)[("receipts.receipt", rid)]
    assert (state["store"], state["total_cents"], state["purchased_on"]) == ("Rewe City", 700, "2026-11-28")
    assert state["lines"][0]["amount_cents"] == 399

    assert d.op("receipts.receipt.extract", gid, id=rid)["status"] == "applied"
    assert receipt_changes(d)[("receipts.receipt", rid)]["extraction"] == "pending"
    extraction.run(uuid.UUID(rid), FakeModel(rewe()))
    assert receipt_changes(d)[("receipts.receipt", rid)]["lines"][0]["amount_cents"] == 395


def test_daily_quota(device_factory, settings):
    settings.ORGANIZER = {**settings.ORGANIZER, "MAX_EXTRACTIONS_PER_GROUP_PER_DAY": 1}
    d = device_factory()
    gid = personal_group(d)
    upload_receipt(d, gid)
    second = upload_receipt(d, gid)
    receipt = Receipt.objects.get(id=second)
    assert (receipt.extraction, receipt.extraction_error) == ("failed", "quota_exceeded")


def test_without_api_key_extraction_is_off(device_factory, settings):
    settings.OPENAI_API_KEY = ""
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    assert Receipt.objects.get(id=rid).extraction == "off"


def test_startup_queues_receipts_uploaded_while_off(device_factory, settings, monkeypatch):
    settings.OPENAI_API_KEY = ""
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    submitted = []
    monkeypatch.setattr(extraction._worker, "submit", submitted.append)

    settings.OPENAI_API_KEY = "key"
    extraction.resume_pending()
    assert submitted == [uuid.UUID(rid)]
    assert receipt_changes(d)[("receipts.receipt", rid)]["extraction"] == "pending"


def test_old_feed_entries_without_extraction_fields_still_pull(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid = upload_receipt(d, gid)
    change = Change.objects.filter(entity="receipts.receipt", entity_id=rid).last()
    change.data = {k: change.data[k] for k in ("id", "created_by", "created_at", "files")}
    change.save()
    assert receipt_changes(d)[("receipts.receipt", rid)]["extraction"] == "off"
