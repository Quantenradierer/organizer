# ADR 0003 — Importing a recipe from a photo

Status: accepted

## Context

Members want to photograph a recipe and get its ingredients onto the shopping list, grouped so
they can be found and removed together.

## Decision

1. **Same model and client as receipts** ([ADR 0002](0002-receipt-extraction.md)): one Responses
   API call with Structured Outputs, `store=False`, image sent as uploaded (the client downscales).
   The photo is not stored; only the result is.
2. **Synchronous.** `PUT /api/shopping/groups/{id}/recipe` takes the raw image and returns once
   the category and items exist. It needs a connection; there is no offline queue, unlike receipts.
3. **Result is created through the sync layer.** The server creates a shopping category named after
   the recipe and one item per ingredient and emits them as changes, so every device receives them
   like any other edit.
4. **Guardrails.** Shares the per-group daily extraction quota with receipts. Ingredients are
   deduplicated by normalized name and skipped when already open on the list. Rejects with
   `not_a_recipe` when the model finds no recipe, `too_many_categories` / `too_many_items` at the
   group caps, `quota_exceeded`, `extraction_off`.

## Consequences

- A failed read costs a quota unit but changes nothing.
- Quantities are the model's free text ("2 EL", "500 g"), shown as the item quantity.
