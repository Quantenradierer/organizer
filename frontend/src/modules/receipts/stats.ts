/**
 * Spending statistics, computed on the device from synced receipts.
 *
 * A line's meaning comes from, in this order: the group's label for its text
 * (e.g. HAPPYEND → Toilettenpapier), the model's readable name, the raw text.
 */
import type { LocalLabel, LocalReceipt } from "@/lib/db";
import { normalizeName } from "@/lib/normalize";

export interface ResolvedLine {
  id: string;
  text: string;
  /** What to show: label name, model name or raw text. */
  name: string;
  /** An article neither a label nor the model could say what it is. */
  unknown: boolean;
  labeled: boolean;
  categoryId: string | null;
  quantity: number | null;
  amountCents: number;
  /** Price per piece or per kg; null for discounts and deposit returns. */
  unitCents: number | null;
}

export type LabelMap = Map<string, LocalLabel>;

export function labelMap(labels: LocalLabel[]): LabelMap {
  return new Map(labels.map((l) => [l.text, l]));
}

export function resolveLines(receipt: LocalReceipt, labels: LabelMap): ResolvedLine[] {
  return receipt.lines.map((line) => {
    const label = labels.get(normalizeName(line.text));
    const quantity = line.quantity && line.quantity > 0 ? line.quantity : null;
    return {
      id: line.id,
      text: line.text,
      name: label?.name ?? line.name ?? line.text,
      // Discounts and deposit returns need no name.
      unknown: !label && !line.name && line.amount_cents > 0,
      labeled: !!label,
      categoryId: label?.categoryId ?? line.category_id ?? null,
      quantity,
      amountCents: line.amount_cents,
      unitCents: line.amount_cents > 0 ? Math.round(line.amount_cents / (quantity ?? 1)) : null,
    };
  });
}

/** The day of purchase (YYYY-MM-DD): as printed, else the local upload day. */
export function receiptDay(receipt: LocalReceipt): string {
  if (receipt.purchasedOn) return receipt.purchasedOn;
  const d = new Date(receipt.createdAt);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const monthOf = (day: string) => day.slice(0, 7);

/** What a receipt counts as spent: its printed total, else the sum of its lines. */
export function receiptCents(receipt: LocalReceipt): number | null {
  if (receipt.totalCents != null) return receipt.totalCents;
  if (receipt.lines.length === 0) return null;
  return receipt.lines.reduce((sum, l) => sum + l.amount_cents, 0);
}

/** The last `count` months up to and including `now`'s month, oldest first, as YYYY-MM. */
export function lastMonths(count: number, now: Date = new Date()): string[] {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - (count - 1 - i), 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  });
}

export interface MonthTotal {
  month: string;
  cents: number;
  receipts: number;
}

export function monthlyTotals(receipts: LocalReceipt[], months: string[]): MonthTotal[] {
  const totals = new Map(months.map((m) => [m, { month: m, cents: 0, receipts: 0 }]));
  for (const r of receipts) {
    const total = totals.get(monthOf(receiptDay(r)));
    const cents = receiptCents(r);
    if (!total || cents == null) continue;
    total.cents += cents;
    total.receipts += 1;
  }
  return [...totals.values()];
}

export interface Share<K> {
  key: K;
  cents: number;
}

/**
 * Spending per category from the lines. Categories that no longer exist count as
 * uncategorized (null), as do receipts without lines.
 */
export function byCategory(
  receipts: LocalReceipt[],
  labels: LabelMap,
  categoryIds: Set<string>,
): Share<string | null>[] {
  const sums = new Map<string | null, number>();
  const add = (key: string | null, cents: number) => sums.set(key, (sums.get(key) ?? 0) + cents);
  for (const r of receipts) {
    if (r.lines.length === 0) {
      const cents = receiptCents(r);
      if (cents != null) add(null, cents);
      continue;
    }
    for (const line of resolveLines(r, labels)) {
      add(line.categoryId && categoryIds.has(line.categoryId) ? line.categoryId : null, line.amountCents);
    }
  }
  return sortShares(sums);
}

export function byStore(receipts: LocalReceipt[]): Share<string | null>[] {
  // Group spellings of the same store ("REWE", "Rewe") under the first one seen.
  const names = new Map<string, string>();
  const sums = new Map<string | null, number>();
  for (const r of receipts) {
    const cents = receiptCents(r);
    if (cents == null) continue;
    let key: string | null = null;
    if (r.store) {
      const norm = normalizeName(r.store);
      if (!names.has(norm)) names.set(norm, r.store);
      key = names.get(norm) ?? null;
    }
    sums.set(key, (sums.get(key) ?? 0) + cents);
  }
  return sortShares(sums);
}

function sortShares<K>(sums: Map<K, number>): Share<K>[] {
  return [...sums.entries()].map(([key, cents]) => ({ key, cents })).sort((a, b) => b.cents - a.cents);
}

export interface Purchase {
  lineId: string;
  receiptId: string;
  day: string;
  store: string | null;
  quantity: number | null;
  unitCents: number;
}

export interface Product {
  key: string;
  name: string;
  categoryId: string | null;
  purchases: Purchase[];
}

/** Products by display name with their purchases, newest purchase first. Unknown lines are left out. */
export function products(receipts: LocalReceipt[], labels: LabelMap): Product[] {
  const byKey = new Map<string, Product>();
  for (const r of receipts) {
    const day = receiptDay(r);
    for (const line of resolveLines(r, labels)) {
      if (line.unitCents == null || line.unknown) continue;
      const key = normalizeName(line.name);
      let product = byKey.get(key);
      if (!product) {
        product = { key, name: line.name, categoryId: line.categoryId, purchases: [] };
        byKey.set(key, product);
      }
      product.purchases.push({
        lineId: line.id,
        receiptId: r.id,
        day,
        store: r.store,
        quantity: line.quantity,
        unitCents: line.unitCents,
      });
    }
  }
  const result = [...byKey.values()];
  for (const p of result) p.purchases.sort((a, b) => b.day.localeCompare(a.day));
  return result.sort((a, b) => b.purchases.length - a.purchases.length || a.name.localeCompare(b.name));
}

/** Lines whose sum doesn't match the printed total hint at a misread line. */
export function linesMismatch(receipt: LocalReceipt): number | null {
  if (receipt.totalCents == null || receipt.lines.length === 0) return null;
  const diff = receipt.totalCents - receipt.lines.reduce((sum, l) => sum + l.amount_cents, 0);
  return diff === 0 ? null : diff;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
