import { ChevronDown, CircleHelp, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import type { LocalReceipt } from "@/lib/db";
import { normalizeName } from "@/lib/normalize";
import { cn } from "@/lib/utils";
import { useCategories, useLabels, useMoney, useReceipts } from "./hooks";
import { LineDialog } from "./LineDialog";
import {
  byCategory,
  byStore,
  type LabelMap,
  lastMonths,
  monthlyTotals,
  monthOf,
  type Product,
  products,
  type ResolvedLine,
  receiptCents,
  receiptDay,
  resolveLines,
  type Share,
} from "./stats";

const MONTHS = 12;
const PRODUCTS_SHOWN = 10;

export function StatsView({ groupId }: { groupId: string }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const receipts = useReceipts(groupId);
  const labels = useLabels(groupId);
  const categories = useCategories(groupId);
  const months = useMemo(() => lastMonths(MONTHS), []);
  const [month, setMonth] = useState<string | null>(months.at(-1) ?? null);

  const counted = useMemo(() => (receipts ?? []).filter((r) => receiptCents(r) != null), [receipts]);
  const inPeriod = useMemo(
    () =>
      counted.filter((r) =>
        month ? monthOf(receiptDay(r)) === month : months.includes(monthOf(receiptDay(r))),
      ),
    [counted, month, months],
  );
  if (!receipts) return null;
  if (counted.length === 0)
    return <p className="py-12 text-center text-muted-foreground">{t("stats.empty")}</p>;

  const totals = monthlyTotals(counted, months);
  const max = Math.max(1, ...totals.map((m) => m.cents));
  const periodCents = inPeriod.reduce((sum, r) => sum + (receiptCents(r) ?? 0), 0);
  const monthName = (m: string, format: "short" | "long") =>
    new Date(`${m}-15T12:00:00`).toLocaleDateString(i18n.language, {
      month: format,
      year: format === "long" ? "numeric" : undefined,
    });
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div className="text-sm text-muted-foreground">
              {month ? monthName(month, "long") : t("stats.last12")}
            </div>
            <div className="text-2xl font-semibold tabular-nums">{money(periodCents)}</div>
          </div>
          <div className="flex flex-col items-end gap-1">
            <button
              type="button"
              onClick={() => setMonth(null)}
              className={cn(
                "rounded-full border px-3 py-0.5 text-xs",
                month === null ? "border-primary bg-accent text-accent-foreground" : "hover:bg-muted",
              )}
            >
              {t("stats.last12")}
            </button>
            <span className="text-xs text-muted-foreground">
              {t("stats.receipts", { count: inPeriod.length })}
            </span>
          </div>
        </div>
        <div className="flex h-28 items-end gap-1">
          {totals.map((m) => (
            <button
              key={m.month}
              type="button"
              onClick={() => setMonth(m.month)}
              title={`${monthName(m.month, "long")}: ${money(m.cents)}`}
              className="flex h-full flex-1 flex-col items-center justify-end gap-1"
            >
              <div
                className={cn(
                  "w-full rounded-t",
                  month === null || month === m.month ? "bg-primary" : "bg-primary/30",
                )}
                style={{ height: `${Math.max(m.cents > 0 ? 3 : 0, (m.cents / max) * 100)}%` }}
              />
              <span
                className={cn(
                  "text-[10px] leading-none",
                  month === m.month ? "font-semibold" : "text-muted-foreground",
                )}
              >
                {monthName(m.month, "short").slice(0, 3)}
              </span>
            </button>
          ))}
        </div>
      </section>

      <Breakdown
        title={t("stats.perCategory")}
        shares={byCategory(inPeriod, labels, new Set(categoryNames.keys()))}
        label={(key) => (key ? (categoryNames.get(key) ?? "") : t("stats.uncategorized"))}
      />
      <Breakdown
        title={t("stats.perStore")}
        shares={byStore(inPeriod)}
        label={(key) => key ?? t("stats.unknownStore")}
      />
      <UnknownLines groupId={groupId} receipts={receipts} />
      <PriceHistory receipts={receipts} labels={labels} categoryNames={categoryNames} />
    </div>
  );
}

function PriceHistory({
  receipts,
  labels,
  categoryNames,
}: {
  receipts: LocalReceipt[];
  labels: LabelMap;
  categoryNames: Map<string, string>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const all = products(receipts, labels);
  const q = normalizeName(query);
  const matching = q ? all.filter((p) => p.key.includes(q)) : all;
  const shown = showAll || q ? matching : matching.slice(0, PRODUCTS_SHOWN);
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-sm font-medium text-muted-foreground">{t("stats.prices")}</h2>
      <div className="relative">
        <Search className="absolute top-3 left-3 size-4 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("stats.searchProduct")}
          className="pl-9"
          type="search"
        />
      </div>
      {shown.length === 0 ? (
        <p className="px-1 text-sm text-muted-foreground">{t("stats.noProducts")}</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {shown.map((p) => (
            <ProductRow key={p.key} product={p} categoryNames={categoryNames} />
          ))}
        </ul>
      )}
      {!showAll && !q && matching.length > PRODUCTS_SHOWN && (
        <button type="button" className="px-1 text-sm text-primary" onClick={() => setShowAll(true)}>
          {t("stats.showAll")}
        </button>
      )}
    </section>
  );
}

function ProductRow({ product, categoryNames }: { product: Product; categoryNames: Map<string, string> }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const prices = product.purchases.map((p) => p.unitCents);
  const min = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-2 text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="truncate">{product.name}</div>
          <div className="text-xs text-muted-foreground">
            {t("stats.times", { count: product.purchases.length })}
            {product.categoryId && categoryNames.get(product.categoryId)
              ? ` · ${categoryNames.get(product.categoryId)}`
              : ""}
          </div>
        </div>
        <div className="text-right text-sm tabular-nums">
          <div>{money(product.purchases[0]?.unitCents ?? 0)}</div>
          {min !== maxPrice && (
            <div className="text-xs text-muted-foreground">
              {t("stats.range", { min: money(min), max: money(maxPrice) })}
            </div>
          )}
        </div>
        <ChevronDown
          className={cn("size-4 shrink-0 text-muted-foreground transition", open && "rotate-180")}
        />
      </button>
      {open && (
        <table className="mb-2 w-full text-sm">
          <tbody>
            {product.purchases.map((p) => (
              <tr key={p.lineId} className="text-muted-foreground">
                <td className="py-0.5 pl-4">
                  {new Date(`${p.day}T12:00:00`).toLocaleDateString(i18n.language)}
                </td>
                <td className="truncate py-0.5">{p.store ?? ""}</td>
                <td className="py-0.5 text-right">
                  {p.quantity != null ? `${p.quantity.toLocaleString(i18n.language)} ×` : ""}
                </td>
                <td className="py-0.5 pr-4 text-right tabular-nums">{money(p.unitCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

function Breakdown<K extends string | null>({
  title,
  shares,
  label,
}: {
  title: string;
  shares: Share<K>[];
  label: (key: K) => string;
}) {
  const money = useMoney();
  const positive = shares.filter((s) => s.cents > 0);
  if (positive.length === 0) return null;
  const max = positive[0]?.cents ?? 1;
  return (
    <section className="space-y-2">
      <h2 className="px-1 text-sm font-medium text-muted-foreground">{title}</h2>
      <ul className="space-y-2 rounded-xl border bg-card p-4">
        {positive.map((s) => (
          <li key={s.key ?? "none"} className="space-y-1">
            <div className="flex justify-between gap-2 text-sm">
              <span className={cn("truncate", s.key === null && "text-muted-foreground")}>
                {label(s.key)}
              </span>
              <span className="shrink-0 tabular-nums">{money(s.cents)}</span>
            </div>
            <div className="h-1.5 rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${(s.cents / max) * 100}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Lines nobody could interpret yet, most frequent first, to name them once. */
function UnknownLines({ groupId, receipts }: { groupId: string; receipts: LocalReceipt[] }) {
  const { t } = useTranslation();
  const money = useMoney();
  const labels = useLabels(groupId);
  const [line, setLine] = useState<ResolvedLine | null>(null);

  const unknown = new Map<string, { line: ResolvedLine; count: number; cents: number }>();
  for (const r of receipts) {
    for (const l of resolveLines(r, labels)) {
      if (!l.unknown || l.amountCents <= 0) continue;
      const key = normalizeName(l.text);
      const entry = unknown.get(key) ?? { line: l, count: 0, cents: 0 };
      entry.count += 1;
      entry.cents += l.amountCents;
      unknown.set(key, entry);
    }
  }
  const entries = [...unknown.values()].sort((a, b) => b.count - a.count || b.cents - a.cents).slice(0, 15);
  if (entries.length === 0) return null;

  return (
    <section className="space-y-2">
      <h2 className="px-1 text-sm font-medium text-muted-foreground">{t("stats.unknownLines")}</h2>
      <div className="rounded-xl border bg-card">
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">{t("stats.unknownLinesHint")}</p>
        <ul className="divide-y">
          {entries.map((e) => (
            <li key={e.line.text}>
              <button
                type="button"
                onClick={() => setLine(e.line)}
                className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted"
              >
                <CircleHelp className="size-4 shrink-0 text-warning" />
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{e.line.text}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {t("stats.times", { count: e.count })} · {money(e.cents)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {line && (
        <LineDialog groupId={groupId} line={line} onClose={() => setLine(null)} allowAmountEdit={false} />
      )}
    </section>
  );
}
