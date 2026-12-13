import { getIdentity } from "@/api/client";
import { db } from "@/lib/db";
import { normalizeName } from "@/lib/normalize";
import { applier, reducer } from "@/sync/registry";

applier("shopping.item", async (c) => {
  if (!c.data) {
    await db.items.delete(c.id);
    return;
  }
  const d = c.data;
  await db.items.put({
    id: d.id,
    groupId: c.group_id,
    name: d.name,
    normalizedName: normalizeName(d.name),
    quantity: d.quantity ?? null,
    createdBy: d.created_by,
    createdAt: d.created_at,
    checkedAt: d.checked_at ?? null,
    position: d.position ?? null,
    categoryId: d.category_id ?? null,
  });
});

applier("shopping.category", async (c) => {
  if (!c.data) {
    await db.shoppingCategories.delete(c.id);
    return;
  }
  await db.shoppingCategories.put({
    id: c.data.id,
    groupId: c.group_id,
    name: c.data.name,
    position: c.data.position,
  });
});

applier("shopping.dismissal", async (c) => {
  if (!c.data) {
    await db.dismissals.delete([c.group_id, c.id]);
    return;
  }
  await db.dismissals.put({ groupId: c.group_id, name: c.data.name });
});

reducer("shopping.item.add", async (p, op) => {
  if (await db.items.get(p.id)) return;
  const me = await getIdentity();
  await db.items.put({
    id: p.id,
    groupId: op.groupId as string,
    name: p.name.trim(),
    normalizedName: normalizeName(p.name),
    quantity: p.quantity?.trim() || null,
    createdBy: me.id,
    createdAt: op.createdAt,
    checkedAt: null,
    categoryId: p.category_id ?? null,
  });
});

reducer("shopping.item.update", async (p) => {
  const changes: Partial<{ name: string; normalizedName: string; quantity: string | null }> = {};
  if (p.name) {
    changes.name = p.name.trim();
    changes.normalizedName = normalizeName(p.name);
  }
  if ("quantity" in p) changes.quantity = p.quantity?.trim() || null;
  await db.items.update(p.id, changes);
});

reducer("shopping.item.check", async (p, op) => {
  await db.items.update(p.id, { checkedAt: p.checked ? op.createdAt : null });
});

reducer("shopping.item.move", async (p) => {
  const changes: { position: number; categoryId?: string | null } = { position: p.position };
  if ("category_id" in p) changes.categoryId = p.category_id ?? null;
  await db.items.update(p.id, changes);
});

reducer("shopping.category.add", async (p, op) => {
  if (await db.shoppingCategories.get(p.id)) return;
  await db.shoppingCategories.put({
    id: p.id,
    groupId: op.groupId as string,
    name: p.name.trim(),
    position: p.position,
  });
});

reducer("shopping.category.rename", async (p) => {
  await db.shoppingCategories.update(p.id, { name: p.name.trim() });
});

reducer("shopping.category.move", async (p) => {
  await db.shoppingCategories.update(p.id, { position: p.position });
});

reducer("shopping.category.delete", async (p) => {
  await db.shoppingCategories.delete(p.id);
  await db.items.filter((i) => i.categoryId === p.id).modify({ categoryId: null });
});

reducer("shopping.item.delete", async (p) => {
  await db.items.delete(p.id);
});

reducer("shopping.suggestion.dismiss", async (p, op) => {
  await db.dismissals.put({ groupId: op.groupId as string, name: normalizeName(p.name) });
});

reducer("shopping.suggestion.restore", async (p, op) => {
  await db.dismissals.delete([op.groupId as string, normalizeName(p.name)]);
});
