"""Turning a photo of a recipe into a shopping category with its ingredients.

Synchronous, unlike receipts: the member waits for the result. See docs/adr/0003-recipe-import.md.
"""

import base64
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass

from django.conf import settings
from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from pydantic import BaseModel, Field

from core.models import Device, Group
from core.sync import emit_change
from receipts.extraction import _take_quota
from shopping.models import Category, Item, normalize_name
from shopping.ops import category_state, item_state

log = logging.getLogger(__name__)

INSTRUCTIONS = """\
You read photos of recipes (cookbook pages, magazine clippings, handwritten cards, screenshots),
mostly German. Extract what someone needs to buy to cook the dish. Rules:

- title: the dish's name as printed, short.
- ingredients: one entry per ingredient, in the recipe's order, in the recipe's language.
  name: the plain ingredient ("Zwiebeln", "Hafermilch"), without amounts or preparation hints
  ("fein gehackt" is dropped). quantity: amount with unit as printed ("500 g", "2 EL", "1 Bund"),
  or null.
- Skip tap water and things every kitchen has: salt, pepper, oil for frying. Keep them if the
  recipe clearly makes them a main ingredient.
- Merge an ingredient that appears several times (e.g. in a sauce and the dough) into one entry
  and add the amounts if the units match.
- If the image is not a recipe, set is_recipe to false and return no ingredients.
"""


class ExtractedIngredient(BaseModel):
    name: str
    quantity: str | None


class ExtractedRecipe(BaseModel):
    is_recipe: bool
    title: str
    ingredients: list[ExtractedIngredient] = Field(default_factory=list)


@dataclass
class Photo:
    content_type: str
    data: bytes


Extractor = Callable[[Photo], ExtractedRecipe]


class RecipeFailed(Exception):
    def __init__(self, code: str, status: int = 502) -> None:
        super().__init__(code)
        self.code, self.status = code, status


def enabled() -> bool:
    return bool(settings.OPENAI_API_KEY)


def openai_extract(photo: Photo) -> ExtractedRecipe:
    from openai import OpenAI, OpenAIError

    data_url = f"data:{photo.content_type};base64,{base64.b64encode(photo.data).decode()}"
    content = [{"type": "input_image", "image_url": data_url, "detail": "high"}]
    client = OpenAI(api_key=settings.OPENAI_API_KEY, timeout=120, max_retries=2)
    try:
        response = client.responses.parse(
            model=settings.OPENAI_MODEL,
            instructions=INSTRUCTIONS,
            input=[{"role": "user", "content": content}],
            text_format=ExtractedRecipe,
            store=False,
        )
    except OpenAIError as e:
        log.warning("recipe request failed: %s", e)
        raise RecipeFailed("model_error") from e
    if response.output_parsed is None:
        raise RecipeFailed("model_refused")
    return response.output_parsed


def import_recipe(group: Group, device: Device, photo: Photo, extractor: Extractor | None = None) -> dict:
    """Extract the recipe and add it as a category with one item per ingredient."""
    if extractor is None:
        if not enabled():
            raise RecipeFailed("extraction_off", 503)
        extractor = openai_extract
    if not _take_quota(group.id):
        raise RecipeFailed("quota_exceeded", 429)

    recipe = extractor(photo)
    title = recipe.title.strip()[:50]
    seen: set[str] = set()
    ingredients = []
    for ing in recipe.ingredients:
        name, key = ing.name.strip()[:200], normalize_name(ing.name)
        if key and key not in seen:
            seen.add(key)
            ingredients.append((name, (ing.quantity or "").strip()[:50] or None))
    if not recipe.is_recipe or not title or not ingredients:
        raise RecipeFailed("not_a_recipe", 422)

    cfg = settings.ORGANIZER
    with transaction.atomic():
        if Category.objects.filter(group=group).count() >= cfg["MAX_SHOPPING_CATEGORIES_PER_GROUP"]:
            raise RecipeFailed("too_many_categories", 409)
        room = cfg["MAX_OPEN_ITEMS_PER_GROUP"] - Item.objects.filter(group=group, checked_at__isnull=True).count()
        ingredients = ingredients[: max(room, 0)]
        if not ingredients:
            raise RecipeFailed("too_many_items", 409)
        last = Category.objects.filter(group=group).aggregate(m=Max("position"))["m"]
        category = Category.objects.create(
            id=uuid.uuid4(), group=group, name=title, position=0.0 if last is None else last + 1
        )
        emit_change(group, "shopping.category", category.id, category_state(category))
        now = timezone.now()
        for i, (name, quantity) in enumerate(ingredients):
            item = Item.objects.create(
                id=uuid.uuid4(),
                group=group,
                name=name,
                normalized_name=normalize_name(name),
                quantity=quantity,
                created_by=device.id,
                created_at=now,
                position=float(i),
                category_id=category.id,
            )
            emit_change(group, "shopping.item", item.id, item_state(item))
    return {"category_id": category.id, "title": category.name, "items": len(ingredients)}
