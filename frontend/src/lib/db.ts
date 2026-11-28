import Dexie, { type EntityTable, type Table } from "dexie";
import type { ReceiptFileState } from "@/api/types";

export interface DeviceIdentity {
  id: string;
  secret: string;
  /** Initial display name, sent on registration. Later renames are ops. */
  displayName: string;
  registered: boolean;
}

export interface Setting {
  key: string;
  value: unknown;
}

export interface LocalGroup {
  id: string;
  name: string;
  /** Formatted join code; null until the group reached the server. */
  joinCode: string | null;
}

export interface LocalMember {
  groupId: string;
  deviceId: string;
  displayName: string;
  joinedAt: string;
  lastSeenAt: string;
}

export interface LocalItem {
  id: string;
  groupId: string;
  name: string;
  normalizedName: string;
  quantity: string | null;
  createdBy: string;
  createdAt: string;
  checkedAt: string | null;
}

export interface LocalDismissal {
  groupId: string;
  name: string;
}

export interface LocalReceipt {
  id: string;
  groupId: string;
  createdBy: string;
  createdAt: string;
  files: ReceiptFileState[];
}

export interface OutboxOp {
  localSeq?: number;
  id: string;
  type: string;
  groupId: string | null;
  createdAt: string;
  payload: unknown;
}

export interface Cursor {
  groupId: string;
  seq: number;
}

/** Local file storage: pending uploads and the offline cache of receipt files. */
export interface LocalFile {
  id: string;
  groupId: string;
  content?: Blob;
  thumb?: Blob;
  uploadContent: boolean;
  uploadThumb: boolean;
}

class OrganizerDB extends Dexie {
  settings!: EntityTable<Setting, "key">;
  groups!: EntityTable<LocalGroup, "id">;
  members!: Table<LocalMember, [string, string]>;
  items!: EntityTable<LocalItem, "id">;
  dismissals!: Table<LocalDismissal, [string, string]>;
  receipts!: EntityTable<LocalReceipt, "id">;
  outbox!: EntityTable<OutboxOp, "localSeq">;
  cursors!: EntityTable<Cursor, "groupId">;
  files!: EntityTable<LocalFile, "id">;

  constructor() {
    super("organizer");
    this.version(1).stores({
      settings: "key",
      groups: "id",
      members: "[groupId+deviceId], groupId, deviceId",
      items: "id, groupId, [groupId+normalizedName]",
      dismissals: "[groupId+name], groupId",
      receipts: "id, groupId",
      outbox: "++localSeq, &id, groupId",
      cursors: "groupId",
      files: "id, groupId",
    });
  }
}

export const db = new OrganizerDB();

/** Tables holding group-scoped entities (purged when leaving a group). */
export const groupTables = () => [db.members, db.items, db.dismissals, db.receipts] as const;

export async function getSetting<T>(key: string): Promise<T | undefined> {
  return (await db.settings.get(key))?.value as T | undefined;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}

/** Remove all local data of a group (after leaving it or being removed). */
export async function purgeGroupData(groupId: string, includeFiles: boolean): Promise<void> {
  for (const table of groupTables()) {
    await table.where("groupId").equals(groupId).delete();
  }
  await db.groups.delete(groupId);
  await db.cursors.delete(groupId);
  if (includeFiles) await db.files.where("groupId").equals(groupId).delete();
}
