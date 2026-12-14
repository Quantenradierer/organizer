# Organizer — Context

A local-first, installable web app (PWA) for small groups. Shopping list first, more modules later. UI in German (default) and English.

## Glossary

- **Device** — the only identity. Created on first launch, holds a secret token. One device = one "user". There is no login, no account, no transfer of a device identity.
- **Display name** — auto-generated friendly name of a device (e.g. "Blauer Fuchs"). Only the device itself can change it.
- **Group** — the unit of sharing. All data of every module belongs to exactly one group. Has a name that any member can change. Groups are never deleted, even when empty.
- **Personal group** — the group each device creates for itself on first launch. Not special afterwards.
- **Member** — a device in a group. All members are equal; any member can remove any other member (housekeeping, not security — the removed device can rejoin with the code).
- **Join code** — permanent, 10 chars Crockford Base32 (`K7M2-9XQP-4R`), matched case- and dash-insensitively. Also available as link and QR. Not rotatable. Anyone holding it can join.
- **Recovery** — a lost device is recovered by joining the group again with its join code from a new device.
- **Module** — a feature area inside a group (Shopping, Receipts, …). Modules share the sync layer and are otherwise independent.
- **Operation (op)** — a client-generated, idempotent change (`shopping.item.add`, …). See [ADR 0001](docs/adr/0001-sync.md).
- **Change feed** — per-group, server-ordered sequence of accepted changes that clients pull from.

### Shopping

- **List** — exactly one per group.
- **Item** — name + optional free-text quantity. Stores the creating device's id (never shown).
- **Open / checked** — checking means "bought". Checked items are shown crossed-out at the bottom for one day at a time (default: the viewing device's local *today*); the user can browse back through earlier days with checked items, and tapping an item there adds it to the open list again (no-op highlight if already open). Unchecking is possible.
- **Delete** — "not needed after all". Not a purchase.
- **Purchase event** — a check of an item, keyed by **normalized name** (lowercase, trimmed, collapsed whitespace). Multiple checks of the same name on one day count once. Kept forever.
- **Suggestion** — an item not on the list whose purchase is due:
  - needs ≥ 3 purchase days; interval = median of the last 5 gaps (days)
  - due score = days since last purchase ÷ interval; suggested when ≥ 0.8
  - max 8, highest score first, shown as chips above the list; tap adds it with the last used quantity
  - ✕ dismisses it permanently for the whole group (still in autocomplete; restorable in settings)
  - computed on the client from synced history
- **Autocomplete** — prefix/substring match over every name the group ever bought, ranked by due score then purchase count.
- Adding a name that is already **open** highlights the existing item instead of duplicating. If it was checked today, a new item is created.
- Open items sorted newest first until moved; every open item can be dragged (manual **position**, midpoint between neighbours, last write wins).
- **Shopping category** — a named group of open items, max 50 per group, reorderable like items. Items can be dragged between categories; uncategorized items come first. Deleting a category keeps its items (uncategorized). Not the same as a receipt category.
- **Recipe import** — a photo of a recipe is read by the server ([ADR 0003](docs/adr/0003-recipe-import.md)) and becomes a new shopping category named after the recipe, with the ingredients as items. Ingredients already open on the list are skipped.

### Receipts

- **Receipt** — one or more pages (images or PDFs). Images downscaled on the client (~2000 px long edge); 10 MB limit per file.
- Uploads queue offline. Thumbnails cached offline; full files loaded on demand and cached after viewing.
- Any member can delete a receipt, finally. No duplicate detection.
- **Extraction** — after the last page is uploaded, the server reads store, purchase date, total and the **lines** with a vision model ([ADR 0002](docs/adr/0002-receipt-extraction.md)). Status: `waiting` / `pending` / `done` / `failed`, or `off` when the server has no API key. Any member can read a receipt again; that replaces lines and header.
- **Line** — one article as printed: verbatim **text** (e.g. `HAPPYEND`), the model's readable name only if it was sure, quantity (pieces or kg), amount (line total; negative for discounts and deposit returns), category.
- **Label** — what a line text means for this group: `happyend` → "Toilettenpapier" (Drogerie & Hygiene). Keyed by the normalized text, applies to all receipts of the group (past ones too), overrides the model, and is sent to the model as a hint. Names suggested from earlier labels and the shopping history.
- **Category** — per group, starts with a default list (Lebensmittel, Getränke, …), editable by any member. Deleted categories leave lines uncategorized.
- A line's meaning: label → model name → raw text. A line with neither label nor model name is **unknown**; the statistics list unknown lines by frequency so they can be named once.
- Members can correct store, date, total and line amounts/quantities.
- **Statistics** (computed on the client): spending per month (last 12), per category and per store for a month or 12 months, and price history per article (unit price = amount ÷ quantity). A receipt counts with its printed total, else the sum of its lines, on its printed date, else its upload day.

## Cross-cutting decisions

- Offline-first: the app reads/writes a local IndexedDB (Dexie) and syncs in the background. Only joining a group requires connectivity. All ids are client-generated UUIDv7.
- Live updates via SSE, no refresh needed.
- Global sync indicator: `synced` / `syncing` / `offline (N pending)` / `error`; tap for details + retry. Unsynced items show a faint marker.
- Hardened as if public (hashed device tokens, rate-limited joins, quotas), but no GDPR work.
- Language: browser detection, fallback German, manual per-device switch. User content is never translated.
- Navigation: group switcher at the top, module tabs at the bottom, last used group opens on launch. Mobile-first, dark mode follows the system.

## Tech

- `backend/`: Python 3.13, Django + Django Ninja, single Uvicorn (ASGI) process, SQLite. uv, ruff.
- `frontend/`: React, TypeScript strict, Vite, vite-plugin-pwa, Tailwind + shadcn/ui, Dexie, react-i18next. pnpm, Biome. API types generated from Ninja's OpenAPI schema.
- Deployment: single multi-stage Docker image, published to GHCR by GitHub Actions. No CI tests. Live at organizer.quantenradierer.de.
- Receipt extraction: OpenAI `gpt-6-luna` via the `openai` SDK, background thread in the server process.

## Deferred

- Linking receipt lines to shopping items
- Backups

Out of scope: push notifications.
