import { describe, expect, it } from "vitest";
import { autocomplete, computeStats, dueSuggestions, type HistoryItem, median } from "./suggestions";

const day = (d: number, hour = 12) => new Date(2026, 0, d, hour).toISOString();

function bought(name: string, days: number[], quantity: string | null = null): HistoryItem[] {
  return days.map((d) => ({
    name,
    normalizedName: name.toLowerCase(),
    quantity,
    createdAt: day(d, 8),
    checkedAt: day(d),
  }));
}

describe("median", () => {
  it("handles odd and even lengths", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("computeStats", () => {
  it("needs three purchase days", () => {
    const stats = computeStats(bought("Milch", [1, 5]), new Date(2026, 0, 20));
    expect(stats.get("milch")?.score).toBeNull();
  });

  it("counts several purchases on one day once", () => {
    const items = [...bought("Milch", [1, 5, 9]), ...bought("Milch", [9])];
    const s = computeStats(items, new Date(2026, 0, 13)).get("milch");
    expect(s?.purchaseDays).toBe(3);
    expect(s?.interval).toBe(4);
    expect(s?.score).toBe(1);
  });

  it("uses the median of the last five gaps (robust to a holiday)", () => {
    // gaps: 30 (old, ignored), 7, 7, 30 (holiday), 7, 7
    const s = computeStats(bought("Brot", [1, 31, 38, 45, 75, 82, 89]), new Date(2026, 0, 95)).get("brot");
    expect(s?.interval).toBe(7);
    expect(s?.score).toBeCloseTo(6 / 7);
  });

  it("remembers the last spelling and quantity", () => {
    const items = [...bought("milch", [1, 2], "1 l"), ...bought("Milch", [3], "2 l")];
    const s = computeStats(items).get("milch");
    expect(s?.displayName).toBe("Milch");
    expect(s?.lastQuantity).toBe("2 l");
  });
});

describe("dueSuggestions", () => {
  const now = new Date(2026, 0, 20);
  const stats = computeStats(
    [
      ...bought("Milch", [1, 5, 9, 13, 17]), // interval 4, 3 days ago -> 0.75
      ...bought("Brot", [1, 6, 11, 16]), // interval 5, 4 days ago -> 0.8
      ...bought("Eier", [2, 4, 6]), // interval 2, 14 days ago -> 7
      ...bought("Käse", [1, 3, 5]), // dismissed
    ],
    now,
  );

  it("suggests due items, highest score first, excluding open and dismissed", () => {
    const names = dueSuggestions(stats, new Set(), new Set(["käse"])).map((s) => s.normalizedName);
    expect(names).toEqual(["eier", "brot"]);
  });

  it("excludes items already on the list", () => {
    const names = dueSuggestions(stats, new Set(["eier"]), new Set()).map((s) => s.normalizedName);
    expect(names).toEqual(["käse", "brot"]);
  });
});

describe("autocomplete", () => {
  const stats = computeStats([
    ...bought("Vollmilch", [1, 2, 3]),
    ...bought("Milch", [1]),
    ...bought("Hafermilch", [1, 2]),
  ]);

  it("prefers prefix matches, then purchase history", () => {
    expect(autocomplete(stats, "mil", new Set()).map((s) => s.displayName)).toEqual([
      "Milch",
      "Vollmilch",
      "Hafermilch",
    ]);
  });

  it("skips open items and exact matches", () => {
    expect(autocomplete(stats, "milch", new Set(["vollmilch"])).map((s) => s.displayName)).toEqual([
      "Hafermilch",
    ]);
  });
});
