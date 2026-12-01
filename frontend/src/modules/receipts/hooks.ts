import { useLiveQuery } from "dexie-react-hooks";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { db, type LocalCategory, type LocalReceipt } from "@/lib/db";
import { type LabelMap, labelMap } from "./stats";

export function useReceipts(groupId: string): LocalReceipt[] | undefined {
  return useLiveQuery(
    async () =>
      (await db.receipts.where("groupId").equals(groupId).toArray()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    [groupId],
  );
}

export function useCategories(groupId: string): LocalCategory[] {
  return (
    useLiveQuery(
      async () =>
        (await db.categories.where("groupId").equals(groupId).toArray()).sort(
          (a, b) => a.position - b.position || a.name.localeCompare(b.name),
        ),
      [groupId],
    ) ?? []
  );
}

export function useLabels(groupId: string): LabelMap {
  return (
    useLiveQuery(
      async () => labelMap(await db.labels.where("groupId").equals(groupId).toArray()),
      [groupId],
    ) ?? new Map()
  );
}

/** Names offered when naming an article: earlier labels and everything ever on the shopping list. */
export function useNameSuggestions(groupId: string): string[] {
  return (
    useLiveQuery(async () => {
      const names = new Map<string, string>();
      for (const l of await db.labels.where("groupId").equals(groupId).toArray())
        names.set(l.name.toLowerCase(), l.name);
      for (const i of await db.items.where("groupId").equals(groupId).toArray())
        if (!names.has(i.normalizedName)) names.set(i.normalizedName, i.name);
      return [...names.values()].sort((a, b) => a.localeCompare(b));
    }, [groupId]) ?? []
  );
}

export function useMoney(): (cents: number, currency?: string) => string {
  const { i18n } = useTranslation();
  return useCallback(
    (cents: number, currency = "EUR") =>
      new Intl.NumberFormat(i18n.language, { style: "currency", currency }).format(cents / 100),
    [i18n.language],
  );
}

/** Parse a money amount as typed ("2,49", "2.49", "-0,25") into cents. */
export function parseCents(value: string): number | null {
  const normalized = value.trim().replace(/\s|€/g, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

export function centsInput(cents: number | null): string {
  return cents == null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}
