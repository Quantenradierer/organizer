# ADR 0002 — Reading receipts with a hosted vision model

Status: accepted

## Context

Receipts are photos or PDFs. For spending statistics we need store, date, total and the article
lines. German receipts print brand or store-internal abbreviations ("HAPPYEND" is toilet paper),
which neither OCR nor a language model can decode without the household's knowledge.

## Decision

1. **OpenAI GPT-6 Luna** (`gpt-6-luna`, configurable) reads all pages of a receipt in one
   Responses API call with Structured Outputs. At ~$0.10/M input and $0.50/M output tokens a
   receipt costs about a tenth of a cent. Images and PDFs are sent as they are stored
   (images already downscaled to ~2000 px by the client). `store=False`.
2. **Server-side, in the background.** A receipt is queued when its last file is uploaded and
   when a member asks to read it again. One worker thread in the single server process works the
   queue; receipts still pending at startup are queued again. Receipts uploaded while extraction
   was off are picked up at the next startup with a key (this is also the backfill).
3. **The model copies, it doesn't guess.** Each line keeps the printed `text` verbatim. The model
   may add a readable `name` only when sure, and a `category` restricted (by schema enum) to the
   group's categories.
4. **Labels carry the household's knowledge.** A label maps a normalized line text to a name and
   category for the whole group. It overrides the model on display and in statistics (for past
   receipts too), and the group's labels are sent with every request as hints.
5. **Results are synced like other state.** Lines are part of the receipt entity; members can
   correct header fields and line amounts (last-write-wins). Reading again replaces lines and
   header, but labels stay.
6. **Statistics are computed on the client** from synced receipts and labels.
7. **Off without `ORGANIZER_OPENAI_API_KEY`.** Hardening: a daily per-group extraction quota.

## Consequences

- Receipt images leave the server to OpenAI.
- No dependency on a local OCR engine; quality depends on the model and is checked by hand.
- Labels key on the exact normalized text. A store printing the same article differently needs
  a second label; in return a label never silently applies to the wrong article.
