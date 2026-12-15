import uuid

import pytest

from shopping import recipes
from shopping.models import Category, Item
from shopping.recipes import ExtractedIngredient, ExtractedRecipe
from tests.test_sync import personal_group

JPEG = b"\xff\xd8\xff" + b"0" * 100


def states(device, entity):
    """Latest live state per id, accumulated over all pulls so far (pull() advances the cursor)."""
    seen = device.__dict__.setdefault("_seen", {})
    for c in device.pull()["changes"]:
        seen[(c["entity"], c["id"])] = c["data"]
    return {i: v for (e, i), v in seen.items() if e == entity and v is not None}


def test_category_lifecycle_moves_items_to_uncategorized_on_delete(device_factory):
    d = device_factory()
    gid = personal_group(d)
    cid, iid = str(uuid.uuid4()), str(uuid.uuid4())
    assert d.op("shopping.category.add", gid, id=cid, name="Obst", position=0)["status"] == "applied"
    assert d.op("shopping.item.add", gid, id=iid, name="Äpfel", category_id=cid)["status"] == "applied"
    assert d.op("shopping.category.rename", gid, id=cid, name="Obst & Gemüse")["status"] == "applied"
    assert d.op("shopping.category.move", gid, id=cid, position=-1)["status"] == "applied"
    assert states(d, "shopping.category")[cid]["name"] == "Obst & Gemüse"
    assert states(d, "shopping.category")[cid]["position"] == -1
    assert states(d, "shopping.item")[iid]["category_id"] == cid

    d.op("shopping.category.delete", gid, id=cid)
    assert states(d, "shopping.category") == {}
    assert states(d, "shopping.item")[iid]["category_id"] is None


def test_item_move_changes_category_only_when_given(device_factory):
    d = device_factory()
    gid = personal_group(d)
    cid, iid = str(uuid.uuid4()), str(uuid.uuid4())
    d.op("shopping.category.add", gid, id=cid, name="A", position=0)
    d.op("shopping.item.add", gid, id=iid, name="x", category_id=cid)
    d.op("shopping.item.move", gid, id=iid, position=3)
    assert states(d, "shopping.item")[iid]["category_id"] == cid
    d.op("shopping.item.move", gid, id=iid, position=4, category_id=None)
    assert states(d, "shopping.item")[iid]["category_id"] is None


def test_category_cap(device_factory, settings):
    settings.ORGANIZER = {**settings.ORGANIZER, "MAX_SHOPPING_CATEGORIES_PER_GROUP": 1}
    d = device_factory()
    gid = personal_group(d)
    assert d.op("shopping.category.add", gid, id=str(uuid.uuid4()), name="A", position=0)["status"] == "applied"
    assert d.op("shopping.category.add", gid, id=str(uuid.uuid4()), name="B", position=1)["status"] != "applied"


def put_recipe(d, gid, body=JPEG):
    return d.client.put(
        f"/api/shopping/groups/{gid}/recipe", body, content_type="application/octet-stream", headers=d.headers
    )


@pytest.fixture
def fake_model(monkeypatch, settings):
    settings.OPENAI_API_KEY = "key"
    seen = []

    def install(result):
        def fake(photo):
            seen.append(photo)
            return result

        monkeypatch.setattr(recipes, "openai_extract", fake)
        return seen

    return install


def test_recipe_becomes_category_with_items(device_factory, fake_model):
    seen = fake_model(
        ExtractedRecipe(
            is_recipe=True,
            title="Linsensuppe",
            ingredients=[
                ExtractedIngredient(name="Linsen", quantity="250 g"),
                ExtractedIngredient(name="Zwiebeln", quantity=None),
                ExtractedIngredient(name=" linsen ", quantity="1 EL"),
            ],
        )
    )
    d = device_factory()
    gid = personal_group(d)
    r = put_recipe(d, gid)
    assert r.status_code == 200, r.content
    assert r.json()["items"] == 2
    assert seen[0].content_type == "image/jpeg"

    cat = Category.objects.get()
    assert cat.name == "Linsensuppe"
    items = list(Item.objects.filter(category_id=cat.id).order_by("position"))
    assert [(i.name, i.quantity) for i in items] == [("Linsen", "250 g"), ("Zwiebeln", None)]
    assert str(cat.id) in states(d, "shopping.category")
    assert len(states(d, "shopping.item")) == 2


def test_not_a_recipe(device_factory, fake_model):
    fake_model(ExtractedRecipe(is_recipe=False, title="", ingredients=[]))
    d = device_factory()
    gid = personal_group(d)
    r = put_recipe(d, gid)
    assert (r.status_code, r.json()["detail"]) == (422, "not_a_recipe")
    assert not Category.objects.exists()


def test_recipe_rejects_bad_uploads_and_outsiders(device_factory, fake_model):
    fake_model(ExtractedRecipe(is_recipe=True, title="x", ingredients=[ExtractedIngredient(name="y", quantity=None)]))
    d, other = device_factory(), device_factory()
    gid = personal_group(d)
    assert put_recipe(d, gid, b"not an image").status_code == 400
    assert put_recipe(other, gid).status_code == 404


def test_recipe_off_and_quota(device_factory, settings, fake_model):
    d = device_factory()
    gid = personal_group(d)
    settings.OPENAI_API_KEY = ""
    assert put_recipe(d, gid).status_code == 503
    fake_model(ExtractedRecipe(is_recipe=True, title="x", ingredients=[ExtractedIngredient(name="y", quantity=None)]))
    settings.OPENAI_API_KEY = "key"
    settings.ORGANIZER = {**settings.ORGANIZER, "MAX_EXTRACTIONS_PER_GROUP_PER_DAY": 1}
    assert put_recipe(d, gid).status_code == 200
    assert put_recipe(d, gid).status_code == 429


def test_categories_reach_other_device_in_group(device_factory):
    a, b = device_factory("A"), device_factory("B")
    gid = personal_group(a)
    code = next(c for c in a.pull()["changes"] if c["entity"] == "group")["data"]["join_code"]
    cid = str(uuid.uuid4())
    assert a.op("shopping.category.add", gid, id=cid, name="Obst", position=0)["status"] == "applied"
    assert b.join(code).status_code == 200
    assert cid in states(b, "shopping.category")
    cid2 = str(uuid.uuid4())
    assert a.op("shopping.category.add", gid, id=cid2, name="Brot", position=1)["status"] == "applied"
    assert cid2 in states(b, "shopping.category")
