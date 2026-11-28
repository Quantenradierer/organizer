"""In-process fan-out for SSE. Valid because the app runs as a single ASGI process."""

import asyncio
import contextlib
import threading
from collections import defaultdict
from uuid import UUID


class Broker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[UUID, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = defaultdict(set)

    def subscribe(self, device_id: UUID) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        with self._lock:
            self._subs[device_id].add((asyncio.get_running_loop(), queue))
        return queue

    def unsubscribe(self, device_id: UUID, queue: asyncio.Queue) -> None:
        with self._lock:
            subs = self._subs.get(device_id)
            if not subs:
                return
            subs.difference_update({s for s in subs if s[1] is queue})
            if not subs:
                del self._subs[device_id]

    def publish(self, device_ids: set[UUID], message: dict) -> None:
        """Thread-safe; may be called from sync code running in a worker thread."""
        with self._lock:
            targets = [s for d in device_ids for s in self._subs.get(d, ())]
        for loop, queue in targets:
            loop.call_soon_threadsafe(_put_nowait, queue, message)


def _put_nowait(queue: asyncio.Queue, message: dict) -> None:
    # A full queue means the client is lagging; it catches up on the next pull anyway.
    with contextlib.suppress(asyncio.QueueFull):
        queue.put_nowait(message)


broker = Broker()
