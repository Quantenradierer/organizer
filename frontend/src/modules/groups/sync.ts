import { getIdentity } from "@/api/client";
import { db, purgeGroupData } from "@/lib/db";
import { applier, reducer } from "@/sync/registry";

applier("group", async (c) => {
  if (!c.data) return;
  await db.groups.put({ id: c.data.id, name: c.data.name, joinCode: c.data.join_code });
});

applier("member", async (c) => {
  if (!c.data) {
    await db.members.delete([c.group_id, c.id]);
    return;
  }
  await db.members.put({
    groupId: c.data.group_id,
    deviceId: c.data.device_id,
    displayName: c.data.display_name,
    joinedAt: c.data.joined_at,
    lastSeenAt: c.data.last_seen_at,
  });
});

reducer("group.create", async (p, op) => {
  const groupId = op.groupId as string;
  const existing = await db.groups.get(groupId);
  await db.groups.put({ id: groupId, name: p.name, joinCode: existing?.joinCode ?? null });
  const me = await getIdentity();
  if (!(await db.members.get([groupId, me.id]))) {
    const own = await db.members.where("deviceId").equals(me.id).first();
    await db.members.put({
      groupId,
      deviceId: me.id,
      displayName: own?.displayName ?? me.displayName,
      joinedAt: op.createdAt,
      lastSeenAt: op.createdAt,
    });
  }
});

reducer("group.rename", async (p, op) => {
  await db.groups.update(op.groupId as string, { name: p.name });
});

reducer("group.leave", async (_p, op) => {
  await purgeGroupData(op.groupId as string, true);
});

reducer("group.remove_member", async (p, op) => {
  await db.members.delete([op.groupId as string, p.device_id]);
});

reducer("device.rename", async (p) => {
  const me = await getIdentity();
  await db.members.where("deviceId").equals(me.id).modify({ displayName: p.display_name });
});
