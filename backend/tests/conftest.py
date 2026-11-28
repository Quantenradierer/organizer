import uuid
from datetime import UTC, datetime

import pytest
from django.core.cache import cache
from django.test import Client


class Device:
    def __init__(self, client: Client) -> None:
        self.client = client
        self.id = uuid.uuid4()
        self.secret = uuid.uuid4().hex + uuid.uuid4().hex
        self.cursors: dict[str, int] = {}

    @property
    def headers(self) -> dict:
        return {"Authorization": f"Bearer {self.id}.{self.secret}"}

    def register(self, name: str = "Test") -> None:
        r = self.client.post(
            "/api/devices",
            {"id": str(self.id), "secret": self.secret, "display_name": name},
            content_type="application/json",
        )
        assert r.status_code == 200, r.content

    def push(self, *ops: dict) -> list[dict]:
        body = {"ops": [{"id": str(uuid.uuid4()), "created_at": datetime.now(UTC).isoformat(), **o} for o in ops]}
        r = self.client.post("/api/sync/push", body, content_type="application/json", headers=self.headers)
        assert r.status_code == 200, r.content
        return r.json()["results"]

    def op(self, type_: str, group_id, **payload) -> dict:
        return self.push({"type": type_, "group_id": str(group_id) if group_id else None, "payload": payload})[0]

    def pull(self) -> dict:
        r = self.client.post(
            "/api/sync/pull", {"cursors": self.cursors}, content_type="application/json", headers=self.headers
        )
        assert r.status_code == 200, r.content
        data = r.json()
        self.cursors = data["cursors"]
        return data

    def join(self, code: str):
        return self.client.post(
            "/api/groups/join", {"code": code}, content_type="application/json", headers=self.headers
        )


@pytest.fixture(autouse=True)
def _clear_cache():
    cache.clear()


@pytest.fixture
def device_factory(db):
    def make(name: str = "Test") -> Device:
        d = Device(Client())
        d.register(name)
        return d

    return make
