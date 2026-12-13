# Organizer

Local-first organizer for small groups, installable as a web app (PWA). German and English.
Starts with a shared shopping list and receipts that are read automatically for spending statistics. Domain and decisions: [CONTEXT.md](CONTEXT.md),
sync design: [docs/adr/0001-sync.md](docs/adr/0001-sync.md), receipt reading:
[docs/adr/0002-receipt-extraction.md](docs/adr/0002-receipt-extraction.md).

## Development

Requirements: [uv](https://docs.astral.sh/uv/), Node ≥ 22, [pnpm](https://pnpm.io/).

```sh
# Backend (http://localhost:8000)
cd backend
uv sync
ORGANIZER_DEBUG=1 uv run python manage.py migrate
ORGANIZER_DEBUG=1 uv run uvicorn config.asgi:application --reload --port 8000

# Frontend (http://localhost:5173, proxies /api to the backend)
cd frontend
pnpm install
pnpm dev
```

| Task | Command |
| --- | --- |
| Backend tests / lint | `cd backend && uv run pytest && uv run ruff check .` |
| Frontend tests / lint | `cd frontend && pnpm test && pnpm lint` |
| Regenerate API types after backend schema changes | `cd frontend && pnpm gen:api` |

### Adding a module

1. Backend: a Django app with an `ops.py` that registers op types (`@op(...)`) and entity types (`entity(...)`)
   from `core.sync`, imported in its `AppConfig.ready()`.
2. `pnpm gen:api` to get typed ops and changes.
3. Frontend: `src/modules/<name>/sync.ts` registering `reducer(...)` and `applier(...)`, imported in
   `src/modules/index.ts`. Write via `enqueue(type, groupId, payload)`; read via Dexie live queries.

## Deployment

A single Docker image (frontend + backend) is published to GHCR on every push to `main`
(`.github/workflows/docker.yml`). See [compose.yaml](compose.yaml) for an example.

| Variable | Default | |
| --- | --- | --- |
| `ORGANIZER_SECRET_KEY` | — | required |
| `ORGANIZER_ALLOWED_HOSTS` | `localhost` | comma-separated |
| `ORGANIZER_NUM_PROXIES` | `0` | reverse proxies in front (for client IPs in rate limiting) |
| `ORGANIZER_DATA_DIR` | `/data` | SQLite database and uploaded receipts; back this up |
| `ORGANIZER_OPENAI_API_KEY` | — | enables reading receipts and recipe photos; those images are sent to OpenAI |
| `ORGANIZER_OPENAI_MODEL` | `gpt-6-luna` | |

Run exactly **one** process: live updates (SSE) fan out in-process and SQLite has a single writer.
HTTPS is required for installing the PWA.
