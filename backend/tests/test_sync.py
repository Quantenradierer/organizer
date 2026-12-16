import uuid

from shopping.models import Item


def personal_group(device):
    gid = uuid.uuid4()
    assert device.op("group.create", gid, name="Meine Gruppe")["status"] == "applied"
    return gid


def test_register_is_idempotent_and_protects_id(device_factory, client):
    d = device_factory()
    d.register()
    r = client.post(
        "/api/devices", {"id": str(d.id), "secret": "x" * 40, "display_name": "Evil"}, content_type="application/json"
    )
    assert r.status_code == 409


def test_unauthenticated_is_rejected(client):
    assert client.post("/api/sync/pull", {}, content_type="application/json").status_code == 401


def test_group_create_and_pull(device_factory):
    d = device_factory("Blauer Fuchs")
    gid = personal_group(d)
    data = d.pull()
    assert data["groups"] == [str(gid)]
    entities = {(c["entity"], c["id"]) for c in data["changes"]}
    assert ("group", str(gid)) in entities
    assert ("member", str(d.id)) in entities
    # Pulling again yields nothing new.
    assert d.pull()["changes"] == []


def test_ops_are_idempotent(device_factory):
    d = device_factory()
    gid = personal_group(d)
    op = {
        "id": str(uuid.uuid4()),
        "type": "shopping.item.add",
        "group_id": str(gid),
        "payload": {"id": str(uuid.uuid4()), "name": "Milch"},
    }
    assert d.push(op)[0]["status"] == "applied"
    assert d.push(op)[0]["status"] == "duplicate"
    assert Item.objects.count() == 1


def test_join_and_share_items(device_factory):
    phone, notebook = device_factory("Phone"), device_factory("Notebook")
    gid = personal_group(phone)
    personal_group(notebook)
    code = next(c for c in phone.pull()["changes"] if c["entity"] == "group")["data"]["join_code"]

    assert notebook.join(code.lower().replace("-", "")).status_code == 200
    item_id = str(uuid.uuid4())
    assert notebook.op("shopping.item.add", gid, id=item_id, name="  Milch ", quantity="2 l")["status"] == "applied"

    items = [c for c in phone.pull()["changes"] if c["entity"] == "shopping.item"]
    assert items[-1]["data"]["name"] == "Milch"
    assert items[-1]["data"]["quantity"] == "2 l"
    assert items[-1]["data"]["created_by"] == str(notebook.id)


def test_join_invalid_code(device_factory):
    d = device_factory()
    assert d.join("AAAA-BBBB-CC").status_code == 404
    assert d.join("nonsense").status_code == 404


def test_join_is_rate_limited(device_factory):
    d = device_factory()
    statuses = [d.join("AAAA-BBBB-CC").status_code for _ in range(7)]
    assert 429 in statuses


def test_non_member_cannot_write(device_factory):
    a, b = device_factory(), device_factory()
    gid = personal_group(a)
    result = b.op("shopping.item.add", gid, id=str(uuid.uuid4()), name="Milch")
    assert result == {"id": result["id"], "status": "rejected", "reason": "not_a_member"}


def test_cannot_leave_last_group(device_factory):
    d = device_factory()
    gid = personal_group(d)
    assert d.op("group.leave", gid)["reason"] == "last_group"
    other = personal_group(d)
    assert d.op("group.leave", other)["status"] == "applied"
    assert d.pull()["groups"] == [str(gid)]


def test_remove_member(device_factory):
    a, b = device_factory(), device_factory()
    gid = personal_group(a)
    code = next(c for c in a.pull()["changes"] if c["entity"] == "group")["data"]["join_code"]
    b.join(code)
    assert a.op("group.remove_member", gid, device_id=str(b.id))["status"] == "applied"
    assert b.pull()["groups"] == []
    tombstones = [c for c in a.pull()["changes"] if c["entity"] == "member" and c["data"] is None]
    assert tombstones[0]["id"] == str(b.id)


def test_item_lifecycle(device_factory):
    d = device_factory()
    gid = personal_group(d)
    d.pull()
    item_id = str(uuid.uuid4())
    d.op("shopping.item.add", gid, id=item_id, name="Milch", quantity="2")
    d.op("shopping.item.update", gid, id=item_id, quantity=None)
    d.op("shopping.item.check", gid, id=item_id, checked=True)
    last = d.pull()["changes"][-1]["data"]
    assert last["quantity"] is None and last["name"] == "Milch" and last["checked_at"]
    d.op("shopping.item.check", gid, id=item_id, checked=False)
    assert d.pull()["changes"][-1]["data"]["checked_at"] is None
    d.op("shopping.item.delete", gid, id=item_id)
    assert d.pull()["changes"][-1]["data"] is None
    # Updates after delete are no-ops.
    assert d.op("shopping.item.update", gid, id=item_id, name="X")["status"] == "applied"
    assert d.pull()["changes"] == []


def test_dismissals(device_factory):
    d = device_factory()
    gid = personal_group(d)
    d.pull()
    d.op("shopping.suggestion.dismiss", gid, name=" Milch ")
    change = d.pull()["changes"][-1]
    assert change["id"] == "milch" and change["data"] == {"name": "milch"}
    d.op("shopping.suggestion.restore", gid, name="milch")
    assert d.pull()["changes"][-1]["data"] is None


def test_device_rename_propagates(device_factory):
    d = device_factory()
    personal_group(d)
    d.pull()
    d.op("device.rename", None, display_name="Roter Hase")
    change = d.pull()["changes"][-1]
    assert change["entity"] == "member" and change["data"]["display_name"] == "Roter Hase"


def test_pull_pagination(device_factory, settings):
    settings.ORGANIZER = {**settings.ORGANIZER, "MAX_CHANGES_PER_PULL": 3}
    d = device_factory()
    gid = personal_group(d)
    for i in range(5):
        d.op("shopping.item.add", gid, id=str(uuid.uuid4()), name=f"Item {i}")
    seen = []
    while True:
        data = d.pull()
        seen += data["changes"]
        if not data["more"]:
            break
    assert len([c for c in seen if c["entity"] == "shopping.item"]) == 5


def test_receipt_upload_and_delete(device_factory):
    d = device_factory()
    gid = personal_group(d)
    rid, fid = str(uuid.uuid4()), str(uuid.uuid4())
    pdf = b"%PDF-1.4 test"
    d.op(
        "receipts.receipt.create", gid, id=rid, files=[{"id": fid, "content_type": "application/pdf", "size": len(pdf)}]
    )
    url = f"/api/receipts/files/{fid}/content"
    bad = d.client.put(url, b"nope", content_type="application/octet-stream", headers=d.headers)
    assert bad.status_code == 400
    ok = d.client.put(url, pdf, content_type="application/octet-stream", headers=d.headers)
    assert ok.status_code == 204
    receipt = [c for c in d.pull()["changes"] if c["entity"] == "receipts.receipt"][-1]["data"]
    assert receipt["files"][0]["uploaded"] is True
    assert d.client.get(url, headers=d.headers).content == pdf

    other = device_factory()
    assert other.client.get(url, headers=other.headers).status_code == 404

    d.op("receipts.receipt.delete", gid, id=rid)
    assert d.client.get(url, headers=d.headers).status_code == 404


def test_pull_serves_changes_stored_before_fields_were_added(device_factory):
    from core.models import Change

    d = device_factory()
    gid = personal_group(d)
    item_id = str(uuid.uuid4())
    d.op("shopping.item.add", gid, id=item_id, name="Milch")
    change = Change.objects.get(entity="shopping.item", entity_id=item_id)
    for key in ("position", "category_id"):
        change.data.pop(key)
    change.save()
    data = d.pull()["changes"][-1]["data"]
    assert data["position"] is None and data["category_id"] is None

