from django.db import models

from core.models import Group


def _file_path(instance: "ReceiptFile", filename: str) -> str:
    return f"receipts/{instance.receipt.group_id}/{instance.id}"


def _thumb_path(instance: "ReceiptFile", filename: str) -> str:
    return f"receipts/{instance.receipt.group_id}/{instance.id}.thumb"


class Receipt(models.Model):
    id = models.UUIDField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="receipts")
    created_by = models.UUIDField()
    created_at = models.DateTimeField()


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
