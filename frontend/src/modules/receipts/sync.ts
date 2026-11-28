import { getIdentity } from "@/api/client";
import { db } from "@/lib/db";
import { applier, reducer } from "@/sync/registry";

applier("receipts.receipt", async (c) => {
  if (!c.data) {
    await deleteLocal(c.id);
    return;
  }
  await db.receipts.put({
    id: c.data.id,
    groupId: c.group_id,
    createdBy: c.data.created_by,
    createdAt: c.data.created_at,
    files: c.data.files,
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
  });
});

reducer("receipts.receipt.delete", async (p) => {
  await deleteLocal(p.id);
});

async function deleteLocal(receiptId: string): Promise<void> {
  const receipt = await db.receipts.get(receiptId);
  if (receipt) await db.files.bulkDelete(receipt.files.map((f) => f.id));
  await db.receipts.delete(receiptId);
}
