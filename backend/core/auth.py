from datetime import timedelta
from uuid import UUID

from django.http import HttpRequest
from django.utils import timezone
from ninja.security import HttpBearer
from ninja.throttling import SimpleRateThrottle

from core.codes import secret_matches
from core.models import Device

LAST_SEEN_RESOLUTION = timedelta(hours=1)


def authenticate_token(token: str) -> Device | None:
    """Token format: `<device uuid>.<secret>`."""
    device_id, _, secret = token.partition(".")
    try:
        uid = UUID(device_id)
    except ValueError:
        return None
    device = Device.objects.filter(id=uid).first()
    if device is None or not secret_matches(secret, device.token_hash):
        return None
    _touch(device)
    return device


def _touch(device: Device) -> None:
    now = timezone.now()
    if now - device.last_seen_at < LAST_SEEN_RESOLUTION:
        return
    from core.ops import emit_member_everywhere

    device.last_seen_at = now
    device.save(update_fields=["last_seen_at"])
    emit_member_everywhere(device)


class DeviceAuth(HttpBearer):
    def authenticate(self, request: HttpRequest, token: str) -> Device | None:
        return authenticate_token(token)


class IPThrottle(SimpleRateThrottle):
    """Throttles by client IP regardless of authentication."""

    def __init__(self, scope: str, rate: str) -> None:
        self.scope = scope
        super().__init__(rate)

    def get_cache_key(self, request: HttpRequest) -> str:
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}
