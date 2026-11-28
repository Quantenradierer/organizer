from django.db import models


class Device(models.Model):
    """The only identity. One device = one user. Authenticates with a secret token."""

    id = models.UUIDField(primary_key=True)
    token_hash = models.CharField(max_length=64)
    display_name = models.CharField(max_length=50)
    created_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField(auto_now_add=True)
    groups_created = models.PositiveIntegerField(default=0)


class Group(models.Model):
    id = models.UUIDField(primary_key=True)
    name = models.CharField(max_length=100)
    # Stored normalized (no dashes, uppercase Crockford Base32).
    join_code = models.CharField(max_length=10, unique=True)
    created_at = models.DateTimeField(auto_now_add=True)


class Membership(models.Model):
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="memberships")
    device = models.ForeignKey(Device, on_delete=models.CASCADE, related_name="memberships")
    joined_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["group", "device"], name="unique_membership")]


class AppliedOp(models.Model):
    """Idempotency record: an op id is applied (or rejected) exactly once."""

    id = models.UUIDField(primary_key=True)
    device = models.ForeignKey(Device, on_delete=models.CASCADE)
    status = models.CharField(max_length=10)
    reason = models.CharField(max_length=200, blank=True)
    applied_at = models.DateTimeField(auto_now_add=True)


class Change(models.Model):
    """Per-group change feed. `seq` (the pk) is monotonic across all groups."""

    seq = models.BigAutoField(primary_key=True)
    group = models.ForeignKey(Group, on_delete=models.CASCADE, related_name="changes")
    entity = models.CharField(max_length=50)
    entity_id = models.CharField(max_length=100)
    # Full current state of the entity, or null for a tombstone.
    data = models.JSONField(null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["group", "seq"])]
