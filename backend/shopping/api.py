from uuid import UUID

from django.conf import settings
from django.http import HttpRequest
from ninja import Router, Schema
from ninja.errors import HttpError

from core.models import Group
from shopping import recipes

router = Router(tags=["shopping"])

_SIGNATURES = {
    "image/jpeg": [b"\xff\xd8\xff"],
    "image/png": [b"\x89PNG\r\n\x1a\n"],
    "image/webp": [b"RIFF"],
}


class RecipeImported(Schema):
    category_id: UUID
    title: str
    items: int


@router.put("/groups/{group_id}/recipe", response=RecipeImported)
def import_recipe(request: HttpRequest, group_id: UUID):
    group = Group.objects.filter(id=group_id, memberships__device=request.auth).first()
    if group is None:
        raise HttpError(404, "not_found")
    body = request.body
    if not body or len(body) > settings.ORGANIZER["MAX_FILE_SIZE"]:
        raise HttpError(400, "file_too_large")
    content_type = next((ct for ct, sigs in _SIGNATURES.items() if body.startswith(tuple(sigs))), None)
    if content_type is None:
        raise HttpError(400, "content_type_mismatch")
    try:
        return recipes.import_recipe(group, request.auth, recipes.Photo(content_type, body))
    except recipes.RecipeFailed as e:
        raise HttpError(e.status, e.code) from e
