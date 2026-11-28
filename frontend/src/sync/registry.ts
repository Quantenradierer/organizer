import type { Change, EntityName, Op, OpType, PayloadOf } from "@/api/types";
import type { OutboxOp } from "@/lib/db";

/**
 * Modules register:
 * - reducers: apply an op optimistically to the local store (must be idempotent,
 *   they are re-applied on top of server state after every pull)
 * - appliers: write a server change into the local store
 *
 * Both run inside a Dexie transaction spanning all tables.
 */
type Reducer<T extends OpType> = (payload: PayloadOf<T>, op: OutboxOp & { type: T }) => Promise<void>;
type Applier<E extends EntityName> = (change: Extract<Change, { entity: E }>) => Promise<void>;

const reducers = new Map<string, Reducer<OpType>>();
const appliers = new Map<string, Applier<EntityName>>();

export function reducer<T extends OpType>(type: T, fn: Reducer<T>): void {
  reducers.set(type, fn as unknown as Reducer<OpType>);
}

export function applier<E extends EntityName>(entity: E, fn: Applier<E>): void {
  appliers.set(entity, fn as unknown as Applier<EntityName>);
}

export async function reduce(op: OutboxOp): Promise<void> {
  const fn = reducers.get(op.type);
  if (!fn) throw new Error(`no reducer for ${op.type}`);
  await fn(op.payload as PayloadOf<OpType>, op as OutboxOp & { type: OpType });
}

export async function applyChange(change: Change): Promise<void> {
  const fn = appliers.get(change.entity);
  if (!fn) {
    console.warn(`no applier for ${change.entity}`);
    return;
  }
  await fn(change);
}

export type { Op };
