import { v7 as uuidv7 } from "uuid";
import { ApiError, getIdentity, NetworkError, request, requestJson, setIdentityCache } from "@/api/client";
import type { OpType, PayloadOf, PullOut, PushOut } from "@/api/types";
import i18n from "@/i18n";
import { type DeviceIdentity, db, groupTables, type OutboxOp, purgeGroupData, setSetting } from "@/lib/db";
import { applyChange, reduce } from "./registry";
import { setSyncState } from "./state";

/** Every table, so reducers/appliers of any module can run inside one transaction. */
const allTables = () => [db.settings, db.groups, db.cursors, db.outbox, db.files, ...groupTables()];

// --- Local writes -------------------------------------------------------------

/** Record a change: apply it optimistically and queue it for the server. */
export async function enqueue<T extends OpType>(
  type: T,
  groupId: string | null,
  payload: PayloadOf<T>,
): Promise<void> {
  const op: OutboxOp = { id: uuidv7(), type, groupId, createdAt: new Date().toISOString(), payload };
  await db.transaction("rw", allTables(), async () => {
    await db.outbox.add(op);
    await reduce(op);
  });
  scheduleSync(0);
}

/** Run additional local writes in the same all-tables transaction (e.g. storing files with an op). */
export function transaction<T>(fn: () => Promise<T>): Promise<T> {
  return db.transaction("rw", allTables(), fn);
}

// --- Identity -----------------------------------------------------------------

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Creates the device identity on first launch. Returns true if it was created. */
export async function ensureIdentity(displayName: string): Promise<boolean> {
  const existing = await db.settings.get("device");
  if (existing) return false;
  const identity: DeviceIdentity = { id: uuidv7(), secret: randomSecret(), displayName, registered: false };
  await setSetting("device", identity);
  setIdentityCache(identity);
  return true;
}

async function ensureRegistered(): Promise<void> {
  const identity = await getIdentity();
  if (identity.registered) return;
  await request("POST", "/devices", {
    auth: false,
    body: { id: identity.id, secret: identity.secret, display_name: identity.displayName },
  });
  const updated = { ...identity, registered: true };
  await setSetting("device", updated);
  setIdentityCache(updated);
}

/** The server doesn't know us (e.g. its database was reset): register again. */
async function handleUnauthorized(): Promise<void> {
  const identity = await getIdentity();
  const updated = { ...identity, registered: false };
  await setSetting("device", updated);
  setIdentityCache(updated);
}

// --- Sync loop ----------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let rerun = false;
let retryDelay = 0;

export function scheduleSync(delay = 0): void {
  clearTimeout(timer);
  timer = setTimeout(() => void runSync(), delay);
}

async function runSync(): Promise<void> {
  if (running) {
    rerun = true;
    return;
  }
  running = true;
  try {
    do {
      rerun = false;
      if (!navigator.onLine) {
        setSyncState({ status: "offline" });
        return;
      }
      setSyncState({ status: "syncing" });
      try {
        await ensureRegistered();
        await push();
        await uploadFiles();
        await pull();
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          await handleUnauthorized();
          rerun = true;
          continue;
        }
        throw e;
      }
    } while (rerun);
    retryDelay = 0;
    setSyncState({ status: "synced", lastSyncAt: new Date().toISOString(), error: null });
  } catch (e) {
    if (e instanceof NetworkError) {
      setSyncState({ status: "offline" });
    } else {
      console.error("sync failed", e);
      setSyncState({ status: "error", error: e instanceof Error ? e.message : String(e) });
    }
    retryDelay = Math.min(Math.max(2000, retryDelay * 2), 60_000);
    scheduleSync(retryDelay);
  } finally {
    running = false;
  }
}

async function push(): Promise<void> {
  for (;;) {
    const batch = await db.outbox.orderBy("localSeq").limit(100).toArray();
    if (batch.length === 0) return;
    const res = await requestJson<PushOut>("POST", "/sync/push", {
      body: {
        ops: batch.map((o) => ({
          id: o.id,
          type: o.type,
          group_id: o.groupId,
          created_at: o.createdAt,
          payload: o.payload,
        })),
      },
    });
    const byId = new Map(batch.map((o) => [o.id, o]));
    const resetGroups = new Set<string>();
    for (const r of res.results) {
      if (r.status !== "rejected") continue;
      const op = byId.get(r.id);
      console.warn(`op ${op?.type} rejected: ${r.reason}`);
      if (op?.groupId) resetGroups.add(op.groupId);
    }
    await db.transaction("rw", allTables(), async () => {
      await db.outbox.bulkDelete(batch.map((o) => o.localSeq as number));
      // Our optimistic state for these groups is wrong: refetch them from scratch.
      for (const g of resetGroups) await purgeGroupData(g, false);
    });
  }
}

async function pull(): Promise<void> {
  let more = true;
  while (more) {
    const cursors = Object.fromEntries((await db.cursors.toArray()).map((c) => [c.groupId, c.seq]));
    const res = await requestJson<PullOut>("POST", "/sync/pull", { body: { cursors } });
    await db.transaction("rw", allTables(), async () => {
      const memberOf = new Set(res.groups);
      const pending = await db.outbox.orderBy("localSeq").toArray();
      const creating = new Set(pending.filter((o) => o.type === "group.create").map((o) => o.groupId));
      for (const g of await db.groups.toArray()) {
        if (!memberOf.has(g.id) && !creating.has(g.id)) await purgeGroupData(g.id, true);
      }
      for (const change of res.changes) await applyChange(change);
      await db.cursors.bulkPut(Object.entries(res.cursors).map(([groupId, seq]) => ({ groupId, seq })));
      // Keep optimistic state of not-yet-acknowledged ops on top of server state.
      for (const op of pending) await reduce(op);
    });
    more = res.more;
  }
  await ensureSomeGroup();
}

/**
 * A device is always in at least one group: on first launch, and after being
 * removed from its last group, a personal group is created.
 */
export async function ensureSomeGroup(): Promise<void> {
  const groups = await db.groups.count();
  const creating = await db.outbox.filter((o) => o.type === "group.create").count();
  if (groups === 0 && creating === 0) {
    await enqueue("group.create", uuidv7(), { name: i18n.t("groups.defaultName") });
  }
}

async function uploadFiles(): Promise<void> {
  const pending = await db.files.filter((f) => f.uploadContent || f.uploadThumb).toArray();
  for (const f of pending) {
    for (const kind of ["content", "thumb"] as const) {
      const flag = kind === "content" ? "uploadContent" : "uploadThumb";
      const blob = f[kind];
      if (!f[flag]) continue;
      if (blob) {
        try {
          await request("PUT", `/receipts/files/${f.id}/${kind}`, { raw: blob });
        } catch (e) {
          // 404: receipt deleted meanwhile; 400: invalid file. Either way, give up on it.
          if (!(e instanceof ApiError && (e.status === 404 || e.status === 400))) throw e;
          console.warn(`upload of ${f.id}/${kind} dropped: ${e.detail}`);
        }
      }
      await db.files.update(f.id, { [flag]: false });
    }
  }
}

// --- Live updates (SSE over fetch, so we can send the Authorization header) ----

let events: AbortController | null = null;

async function connectEvents(): Promise<void> {
  if (events || !navigator.onLine || document.visibilityState !== "visible") return;
  const ctrl = new AbortController();
  events = ctrl;
  try {
    await ensureRegistered();
    const res = await request("GET", "/sync/events", { signal: ctrl.signal });
    if (!res.body) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        if (event === "changed" || event === "ready") scheduleSync(100);
        end = buffer.indexOf("\n\n");
      }
    }
  } catch {
    // Network error or abort; reconnect below unless aborted on purpose.
  } finally {
    if (events === ctrl) events = null;
  }
  if (!ctrl.signal.aborted) setTimeout(() => void connectEvents(), 3000);
}

function disconnectEvents(): void {
  events?.abort();
  events = null;
}

// --- Lifecycle ----------------------------------------------------------------

let started = false;

export function startSync(): void {
  if (started) return;
  started = true;
  window.addEventListener("online", () => {
    scheduleSync(0);
    void connectEvents();
  });
  window.addEventListener("offline", () => {
    setSyncState({ status: "offline" });
    disconnectEvents();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      scheduleSync(0);
      void connectEvents();
    } else {
      disconnectEvents();
    }
  });
  // Fallback in case an SSE notification got lost.
  setInterval(() => {
    if (document.visibilityState === "visible") scheduleSync(0);
  }, 60_000);
  scheduleSync(0);
  void connectEvents();
}

export function syncNow(): void {
  retryDelay = 0;
  scheduleSync(0);
}

/** Run an online-only request, then sync so its effects show up locally. */
export async function online<T>(fn: () => Promise<T>): Promise<T> {
  await ensureRegistered();
  await push();
  const result = await fn();
  await pull();
  return result;
}
