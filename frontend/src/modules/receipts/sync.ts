import { getIdentity } from "@/api/client";
import { db, type LocalReceipt } from "@/lib/db";
import { normalizeName } from "@/lib/normalize";
import { applier, reducer } from "@/sync/registry";

applier("receipts.receipt", async (c) => {
  if (!c.data) {
    await deleteLocal(c.id);
    return;
  }
  const d = c.data;
  await db.receipts.put({
    id: d.id,
    groupId: c.group_id,
    createdBy: d.created_by,
    createdAt: d.created_at,
    files: d.files,
    extraction: d.extraction ?? "off",
    extractionError: d.extraction_error ?? "",
    store: d.store ?? null,
    purchasedOn: d.purchased_on ?? null,
    totalCents: d.total_cents ?? null,
    currency: d.currency ?? "EUR",
    lines: d.lines ?? [],
  });
});

applier("receipts.category", async (c) => {
  if (!c.data) {
    await db.categories.delete(c.id);
    return;
  }
  await db.categories.put({
    id: c.data.id,
    groupId: c.group_id,
    name: c.data.name,
    position: c.data.position,
  });
});

applier("receipts.label", async (c) => {
  if (!c.data) {
    await db.labels.delete([c.group_id, c.id]);
    return;
  }
  await db.labels.put({
    groupId: c.group_id,
    text: c.data.text,
    name: c.data.name,
    categoryId: c.data.category_id ?? null,
  });
});

reducer("receipts.receipt.create", async (p, op) => {
  if (await db.receipts.get(p.id)) return;
  const me = await getIdentity();
  await db.receipts.put({
    id: p.id,
    groupId: op.groupId as string,
    createdBy: me.id,
    createdAt: op.createdAt,
    files: p.files.map((f, position) => ({
      id: f.id,
      position,
      content_type: f.content_type,
      size: f.size,
      uploaded: false,
      has_thumb: false,
    })),
    extraction: "waiting",
    extractionError: "",
    store: null,
    purchasedOn: null,
    totalCents: null,
    currency: "EUR",
    lines: [],
  });
});

reducer("receipts.receipt.update", async (p) => {
  const changes: Partial<LocalReceipt> = {};
  if ("store" in p) changes.store = p.store?.trim() || null;
  if ("purchased_on" in p) changes.purchasedOn = p.purchased_on ?? null;
  if ("total_cents" in p) changes.totalCents = p.total_cents ?? null;
  await db.receipts.update(p.id, changes);
});

reducer("receipts.receipt.extract", async (p) => {
  await db.receipts.update(p.id, { extraction: "pending", extractionError: "" });
});

reducer("receipts.receipt.delete", async (p) => {
  await deleteLocal(p.id);
});

reducer("receipts.line.update", async (p) => {
  const receipt = await db.receipts.filter((r) => r.lines.some((l) => l.id === p.id)).first();
  if (!receipt) return;
  const lines = receipt.lines.map((l) => {
    if (l.id !== p.id) return l;
    const updated = { ...l };
    if ("quantity" in p) updated.quantity = p.quantity == null ? null : Number(p.quantity);
    if (p.amount_cents != null) updated.amount_cents = p.amount_cents;
    return updated;
  });
  await db.receipts.update(receipt.id, { lines });
});

reducer("receipts.category.add", async (p, op) => {
  if (await db.categories.get(p.id)) return;
  const groupId = op.groupId as string;
  const existing = await db.categories.where("groupId").equals(groupId).toArray();
  const position = Math.max(-1, ...existing.map((c) => c.position)) + 1;
  await db.categories.put({ id: p.id, groupId, name: p.name.trim(), position });
});

reducer("receipts.category.rename", async (p) => {
  await db.categories.update(p.id, { name: p.name.trim() });
});

reducer("receipts.category.delete", async (p) => {
  await db.categories.delete(p.id);
});

reducer("receipts.label.set", async (p, op) => {
  await db.labels.put({
    groupId: op.groupId as string,
    text: normalizeName(p.text),
    name: p.name.trim(),
    categoryId: p.category_id ?? null,
  });
});

reducer("receipts.label.delete", async (p, op) => {
  await db.labels.delete([op.groupId as string, normalizeName(p.text)]);
});

async function deleteLocal(receiptId: string): Promise<void> {
  const receipt = await db.receipts.get(receiptId);
  if (receipt) await db.files.bulkDelete(receipt.files.map((f) => f.id));
  await db.receipts.delete(receiptId);
}
