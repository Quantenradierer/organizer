import re

from django.db import models

from core.models import Group

_WS = re.compile(r"\s+")


def normalize_text(text: str) -> str:
    """Key of a receipt line for labels. Must match `normalizeName` in the frontend."""
    return _WS.sub(" ", text).strip().lower()


def _file_path(instance: "ReceiptFile", filename: str) -> str:
    return f"receipts/{instance.receipt.group_id}/{instance.id}"


def _thumb_path(instance: "ReceiptFile", filename: str) -> str:
    return f"receipts/{instance.receipt.group_id}/{instance.id}.thumb"


class Receipt(models.Model):
    class Extraction(models.TextChoices):
        OFF = "off"  # no API key configured
        WAITING = "waiting"  # files not uploaded yet
        PENDING = "pending"  # queued or running
        DONE = "done"
        FAILED = "failed"

    id = models.UUIDField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="receipts")
    created_by = models.UUIDField()
    created_at = models.DateTimeField()

    extraction = models.CharField(max_length=10, choices=Extraction.choices, default=Extraction.WAITING)
    extraction_error = models.CharField(max_length=200, blank=True)
    store = models.CharField(max_length=100, blank=True)
    purchased_on = models.DateField(null=True)
    total_cents = models.IntegerField(null=True)
    currency = models.CharField(max_length=3, default="EUR")

    class Meta:
        indexes = [models.Index(fields=["extraction"])]


class ReceiptFile(models.Model):
    """One page of a receipt: an image or a PDF. Uploaded separately from the op."""

    id = models.UUIDField(primary_key=True)
    receipt = models.ForeignKey(Receipt, on_delete=models.CASCADE, related_name="files")
    position = models.PositiveSmallIntegerField()
    content_type = models.CharField(max_length=50)
    size = models.PositiveIntegerField()
    file = models.FileField(upload_to=_file_path, null=True)
    thumb = models.FileField(upload_to=_thumb_path, null=True)

    class Meta:
        ordering = ["position"]


class ReceiptLine(models.Model):
    """One purchased article (or discount, deposit, …) as printed on a receipt."""

    id = models.UUIDField(primary_key=True)
    receipt = models.ForeignKey(Receipt, on_delete=models.CASCADE, related_name="lines")
    position = models.PositiveSmallIntegerField()
    text = models.CharField(max_length=200)  # verbatim as printed, e.g. "HAPPYEND"
    name = models.CharField(max_length=200, blank=True)  # the model's readable guess, empty if unknown
    quantity = models.DecimalField(max_digits=9, decimal_places=3, null=True)
    amount_cents = models.IntegerField()  # line total; negative for discounts and deposit returns
    # Not FKs: categories can be deleted; unknown ids count as uncategorized.
    category_id = models.UUIDField(null=True)

    class Meta:
        ordering = ["position"]


class Category(models.Model):
    id = models.UUIDField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="receipt_categories")
    name = models.CharField(max_length=50)
    position = models.PositiveSmallIntegerField(default=0)


class Label(models.Model):
    """What a line text means in this group, e.g. HAPPYEND → Toilettenpapier (Drogerie)."""

    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="receipt_labels")
    text = models.CharField(max_length=200)  # normalized line text
    name = models.CharField(max_length=200)
    category_id = models.UUIDField(null=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["group", "text"], name="unique_label")]
