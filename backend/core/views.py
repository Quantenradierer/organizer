import asyncio
import json
import mimetypes

from asgiref.sync import sync_to_async
from django.conf import settings
from django.http import Http404, HttpRequest, HttpResponse, StreamingHttpResponse

from core.auth import authenticate_token
from core.broker import broker

KEEPALIVE_SECONDS = 25


async def events(request: HttpRequest) -> HttpResponse:
    """SSE stream. Only signals that something changed; the client then pulls."""
    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    device = await sync_to_async(authenticate_token)(token) if scheme.lower() == "bearer" else None
    if device is None:
        return HttpResponse(status=401)

    async def stream():
        queue = broker.subscribe(device.id)
        try:
            yield "event: ready\ndata: {}\n\n"
            while True:
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=KEEPALIVE_SECONDS)
                except TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                yield f"event: changed\ndata: {json.dumps(message)}\n\n"
        finally:
            broker.unsubscribe(device.id, queue)

    response = StreamingHttpResponse(stream(), content_type="text/event-stream")
    response["Cache-Control"] = "no-cache"
    response["X-Accel-Buffering"] = "no"
    return response


def frontend(request: HttpRequest, path: str = "") -> HttpResponse:
    """Serves the built SPA. Unknown paths fall back to index.html (client-side routing)."""
    dist = settings.FRONTEND_DIST.resolve()
    target = (dist / path).resolve() if path else dist / "index.html"
    if not target.is_relative_to(dist):
        raise Http404
    if not target.is_file():
        target = dist / "index.html"
        if not target.is_file():
            raise Http404("frontend not built")
    content_type, _ = mimetypes.guess_type(target.name)
    # Small static files: a plain response avoids sync-iterator streaming under ASGI.
    response = HttpResponse(target.read_bytes(), content_type=content_type or "application/octet-stream")
    if target.parent.name == "assets":
        response["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        response["Cache-Control"] = "no-cache"
    return response
