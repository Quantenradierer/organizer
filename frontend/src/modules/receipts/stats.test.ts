import { describe, expect, it } from "vitest";
import type { LocalReceipt } from "@/lib/db";
import {
  byCategory,
  byStore,
  labelMap,
  lastMonths,
  linesMismatch,
  monthlyTotals,
  products,
  resolveLines,
} from "./stats";

let seq = 0;

function line(
  text: string,
  amount: number,
  extra: { name?: string; quantity?: number; category?: string } = {},
) {
  return {
    id: `l${++seq}`,
    text,
    name: extra.name ?? null,
    quantity: extra.quantity ?? null,
    amount_cents: amount,
    category_id: extra.category ?? null,
  };
}

function receipt(
  day: string | null,
  lines: ReturnType<typeof line>[],
  extra: Partial<LocalReceipt> = {},
): LocalReceipt {
  return {
    id: `r${++seq}`,
    groupId: "g",
    createdBy: "d",
    createdAt: "2026-11-30T10:00:00Z",
    files: [],
    extraction: "done",
    extractionError: "",
    store: "REWE",
    purchasedOn: day,
    totalCents: null,
    currency: "EUR",
    lines,
    ...extra,
  };
}

const labels = labelMap([
  { groupId: "g", text: "happyend", name: "Toilettenpapier", categoryId: "drogerie" },
]);

describe("resolveLines", () => {
  it("prefers the group's label over the model's name and the raw text", () => {
    const r = receipt("2026-11-28", [
      line("HAPPYEND", 395, { category: "lebensmittel" }),
      line("H-MILCH 3,5%", 238, { name: "H-Milch 3,5 %", quantity: 2 }),
      line("JA! GOLD", 199),
    ]);
    expect(
      resolveLines(r, labels).map((l) => [l.name, l.categoryId, l.labeled, l.unknown, l.unitCents]),
    ).toEqual([
      ["Toilettenpapier", "drogerie", true, false, 395],
      ["H-Milch 3,5 %", null, false, false, 119],
      ["JA! GOLD", null, false, true, 199],
    ]);
  });

  it("has no unit price for discounts and doesn't ask to name them", () => {
    const lines = resolveLines(receipt(null, [line("RABATT", -50)]), labels);
    expect(lines.map((l) => [l.unitCents, l.unknown])).toEqual([[null, false]]);
  });
});

describe("monthly totals", () => {
  it("uses the printed total, else the line sum, and the upload day without a printed date", () => {
    const receipts = [
      receipt("2026-10-03", [line("A", 100)], { totalCents: 150 }),
      receipt("2026-10-20", [line("A", 100), line("B", 20)]),
      receipt(null, [line("A", 500)]),
      receipt("2026-11-01", [], { extraction: "pending" }),
    ];
    const months = lastMonths(2, new Date(2026, 10, 30));
    expect(months).toEqual(["2026-10", "2026-11"]);
    expect(monthlyTotals(receipts, months)).toEqual([
      { month: "2026-10", cents: 270, receipts: 2 },
      { month: "2026-11", cents: 500, receipts: 1 },
    ]);
  });
});

describe("breakdowns", () => {
  it("sums lines per category; deleted categories and unlabeled lines are uncategorized", () => {
    const receipts = [
      receipt("2026-11-01", [
        line("HAPPYEND", 395),
        line("MILCH", 119, { category: "lebensmittel" }),
        line("X", 10, { category: "deleted" }),
      ]),
      receipt("2026-11-02", [], { totalCents: 1000, extraction: "off" }),
    ];
    expect(byCategory(receipts, labels, new Set(["drogerie", "lebensmittel"]))).toEqual([
      { key: null, cents: 1010 },
      { key: "drogerie", cents: 395 },
      { key: "lebensmittel", cents: 119 },
    ]);
  });

  it("merges store spellings", () => {
    const receipts = [
      receipt("2026-11-01", [line("A", 100)], { store: "REWE" }),
      receipt("2026-11-02", [line("A", 200)], { store: "Rewe" }),
      receipt("2026-11-03", [line("A", 50)], { store: "dm" }),
    ];
    expect(byStore(receipts)).toEqual([
      { key: "REWE", cents: 300 },
      { key: "dm", cents: 50 },
    ]);
  });
});

describe("products", () => {
  it("tracks the unit price per product over time, newest first", () => {
    const receipts = [
      receipt("2026-09-01", [line("HAPPYEND", 375)], { store: "REWE" }),
      receipt("2026-11-01", [line("HAPPY END", 395)], { store: "Edeka" }),
      receipt("2026-11-02", [line("Unbekannt", 100)]),
    ];
    const list = products(
      receipts,
      labelMap([
        ...labels.values(),
        { groupId: "g", text: "happy end", name: "Toilettenpapier", categoryId: "drogerie" },
      ]),
    );
    expect(list.map((p) => [p.name, p.purchases.map((x) => [x.day, x.store, x.unitCents])])).toEqual([
      [
        "Toilettenpapier",
        [
          ["2026-11-01", "Edeka", 395],
          ["2026-09-01", "REWE", 375],
        ],
      ],
    ]);
  });
});

describe("linesMismatch", () => {
  it("reports the difference between total and lines", () => {
    expect(linesMismatch(receipt(null, [line("A", 100)], { totalCents: 150 }))).toBe(50);
    expect(linesMismatch(receipt(null, [line("A", 150)], { totalCents: 150 }))).toBeNull();
  });
});
