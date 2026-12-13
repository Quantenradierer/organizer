import re

from django.db import models

from core.models import Group

_WS = re.compile(r"\s+")


def normalize_name(name: str) -> str:
    """Must match `normalizeName` in the frontend."""
    return _WS.sub(" ", name).strip().lower()


class Category(models.Model):
    """A named section of the shopping list (e.g. a recipe or a store aisle)."""

    id = models.UUIDField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="shopping_categories")
    name = models.CharField(max_length=50)
    position = models.FloatField()

    class Meta:
        indexes = [models.Index(fields=["group"])]


class Item(models.Model):
    id = models.UUIDField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="shopping_items")
    name = models.CharField(max_length=200)
    normalized_name = models.CharField(max_length=200)
    quantity = models.CharField(max_length=50, null=True)
    # Device that added the item. Stored, never shown. Not a FK: devices may disappear.
    created_by = models.UUIDField()
    created_at = models.DateTimeField()
    # Set when bought; the purchase timestamp (client time). Kept forever.
    checked_at = models.DateTimeField(null=True)
    # Manual order in the list (ascending). Null = never moved; the client falls back to creation time.
    position = models.FloatField(null=True)
    # Not a FK: ops may arrive in any order, and a missing category just means "uncategorized".
    category_id = models.UUIDField(null=True)

    class Meta:
        indexes = [
            models.Index(fields=["group", "checked_at"]),
            models.Index(fields=["group", "normalized_name"]),
        ]


class Dismissal(models.Model):
    """A suggestion hidden for the whole group."""

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="shopping_dismissals")
    normalized_name = models.CharField(max_length=200)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["group", "normalized_name"], name="unique_dismissal"),
        ]
