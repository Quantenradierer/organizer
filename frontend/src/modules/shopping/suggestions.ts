import { localDay } from "@/lib/date";
import { normalizeName } from "@/lib/normalize";

/**
 * Suggestions based on the typical gap between purchases (see CONTEXT.md).
 *
 * - A purchase is a checked item; several on the same (local) day count once.
 * - Interval = median of the last 5 gaps between purchase days (needs >= 3 days).
 * - Due score = days since last purchase / interval. Suggested from 0.8.
 */

export const MIN_PURCHASE_DAYS = 3;
export const GAPS_CONSIDERED = 5;
export const SUGGEST_FROM_SCORE = 0.8;
export const MAX_SUGGESTIONS = 8;

export interface HistoryItem {
  name: string;
  normalizedName: string;
  quantity: string | null;
  createdAt: string;
  checkedAt: string | null;
}

export interface NameStats {
  normalizedName: string;
  /** Spelling of the most recently added item with this name. */
  displayName: string;
  /** Quantity used last time (most recently added item). */
  lastQuantity: string | null;
  timesAdded: number;
  purchaseDays: number;
  /** Typical gap in days, null if not enough history. */
  interval: number | null;
  daysSincePurchase: number | null;
  /** Due score, null if not enough history. */
  score: number | null;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

export function computeStats(items: HistoryItem[], now: Date = new Date()): Map<string, NameStats> {
  const groups = new Map<string, HistoryItem[]>();
  for (const item of items) {
    const list = groups.get(item.normalizedName);
    if (list) list.push(item);
    else groups.set(item.normalizedName, [item]);
  }

  const today = localDay(now);
  const result = new Map<string, NameStats>();
  for (const [normalizedName, list] of groups) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const latest = list[list.length - 1] as HistoryItem;
    const days = [
      ...new Set(list.filter((i) => i.checkedAt).map((i) => localDay(new Date(i.checkedAt as string)))),
    ].sort((a, b) => a - b);

    let interval: number | null = null;
    let score: number | null = null;
    const lastDay = days[days.length - 1];
    const daysSincePurchase = lastDay === undefined ? null : today - lastDay;
    if (days.length >= MIN_PURCHASE_DAYS && daysSincePurchase !== null) {
      const gaps = days.slice(1).map((d, i) => d - (days[i] as number));
      interval = median(gaps.slice(-GAPS_CONSIDERED));
      score = daysSincePurchase / interval;
    }

    result.set(normalizedName, {
      normalizedName,
      displayName: latest.name,
      lastQuantity: latest.quantity,
      timesAdded: list.length,
      purchaseDays: days.length,
      interval,
      daysSincePurchase,
      score,
    });
  }
  return result;
}

export function dueSuggestions(
  stats: Map<string, NameStats>,
  openNames: Set<string>,
  dismissed: Set<string>,
): NameStats[] {
  return [...stats.values()]
    .filter(
      (s) =>
        s.score !== null &&
        s.score >= SUGGEST_FROM_SCORE &&
        !openNames.has(s.normalizedName) &&
        !dismissed.has(s.normalizedName),
    )
    .sort((a, b) => (b.score as number) - (a.score as number))
    .slice(0, MAX_SUGGESTIONS);
}

export function autocomplete(
  stats: Map<string, NameStats>,
  query: string,
  openNames: Set<string>,
  limit = 6,
): NameStats[] {
  const q = normalizeName(query);
  if (!q) return [];
  return [...stats.values()]
    .filter((s) => s.normalizedName.includes(q) && !openNames.has(s.normalizedName) && s.normalizedName !== q)
    .sort(
      (a, b) =>
        Number(b.normalizedName.startsWith(q)) - Number(a.normalizedName.startsWith(q)) ||
        (b.score ?? -1) - (a.score ?? -1) ||
        b.purchaseDays - a.purchaseDays ||
        b.timesAdded - a.timesAdded,
    )
    .slice(0, limit);
}
