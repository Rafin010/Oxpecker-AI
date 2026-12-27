/**
 * Real DB-only price lookup + calculator totals for টেস্ট যাচাই.
 * Never invents prices: unknown tests have costRangeBdt === null and are excluded from totals.
 */
import type { DiagnosticPriceRow, ExtractedTest, TestPriority } from "./types";

export interface CostRange {
  min: number;
  max: number;
}

export interface PriceSummary {
  all: CostRange;
  selected: CostRange;
  savings: CostRange;
  pricedTestCount: number;
  unknownTestCount: number;
  selectedPricedCount: number;
  selectedUnknownCount: number;
  hasKnownPrices: boolean;
}

export function normalizeTestToken(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate/normalize price rows coming from the database. Invalid rows are dropped, never guessed. */
export function normalizePriceRows(rows: unknown): DiagnosticPriceRow[] {
  if (!Array.isArray(rows)) return [];
  const out: DiagnosticPriceRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const code = typeof row.code === "string" ? row.code.trim() : "";
    const nameEn = typeof row.nameEn === "string" ? row.nameEn.trim() : "";
    const min = Number(row.minPriceBdt);
    const max = Number(row.maxPriceBdt);
    const sourceName = typeof row.sourceName === "string" ? row.sourceName.trim() : "";
    if (!code || !nameEn || !sourceName) continue;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || max <= 0 || min > max) continue;
    if (row.isActive === false || row.isVerified === false) continue;
    const aliases = Array.isArray(row.aliases)
      ? row.aliases.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
      : [];
    out.push({
      code,
      nameEn,
      nameBn: typeof row.nameBn === "string" ? row.nameBn : null,
      aliases,
      department: typeof row.department === "string" ? row.department : null,
      minPriceBdt: Math.round(min),
      maxPriceBdt: Math.round(max),
      sourceName,
    });
  }
  return out;
}

export function lookupDbPrice(
  prices: DiagnosticPriceRow[],
  nameEn: string,
  sourceText: string
): { costRangeBdt: [number, number] | null; costSource: string | null } {
  if (!prices.length) return { costRangeBdt: null, costSource: null };
  const targetEn = normalizeTestToken(nameEn);
  const targetSrc = normalizeTestToken(sourceText);
  if (!targetEn && !targetSrc) return { costRangeBdt: null, costSource: null };

  let best: DiagnosticPriceRow | null = null;
  let bestScore = 0;

  for (const row of prices) {
    const candidates = [row.nameEn, row.code, ...row.aliases];
    for (const cand of candidates) {
      const norm = normalizeTestToken(cand);
      if (!norm) continue;
      if (norm === targetEn || norm === targetSrc) {
        best = row;
        bestScore = 100;
        break;
      }
      if (
        norm.length >= 3 &&
        targetEn &&
        (norm === targetEn || targetEn.includes(norm) || norm.includes(targetEn))
      ) {
        if (70 > bestScore) {
          best = row;
          bestScore = 70;
        }
      }
    }
    if (bestScore === 100) break;
  }

  if (!best) return { costRangeBdt: null, costSource: null };
  return {
    costRangeBdt: [Math.min(best.minPriceBdt, best.maxPriceBdt), Math.max(best.minPriceBdt, best.maxPriceBdt)],
    costSource: best.sourceName,
  };
}

/** Default calculator selection: must + needed included; optional + review left for the patient to choose. */
export function defaultIncludedIds(tests: ExtractedTest[]): string[] {
  return tests.filter((t) => t.priority === "must" || t.priority === "needed").map((t) => t.id);
}

function sumRanges(ranges: Array<[number, number]>): CostRange {
  return ranges.reduce<CostRange>(
    (acc, [min, max]) => ({ min: acc.min + min, max: acc.max + max }),
    { min: 0, max: 0 }
  );
}

/**
 * Totals use ONLY tests with a real DB price range.
 * Unknown-price tests are counted separately and never enter any total.
 */
export function computePriceSummary(tests: ExtractedTest[], includedIds: Iterable<string>): PriceSummary {
  const included = new Set(includedIds);
  const pricedTests = tests.filter((t) => Array.isArray(t.costRangeBdt));
  const unknownTests = tests.filter((t) => !Array.isArray(t.costRangeBdt));
  const selectedPriced = pricedTests.filter((t) => included.has(t.id));
  const selectedUnknown = unknownTests.filter((t) => included.has(t.id));

  const all = sumRanges(pricedTests.map((t) => t.costRangeBdt as [number, number]));
  const selected = sumRanges(selectedPriced.map((t) => t.costRangeBdt as [number, number]));
  const savings: CostRange = {
    min: Math.max(0, all.min - selected.min),
    max: Math.max(0, all.max - selected.max),
  };

  return {
    all,
    selected,
    savings,
    pricedTestCount: pricedTests.length,
    unknownTestCount: unknownTests.length,
    selectedPricedCount: selectedPriced.length,
    selectedUnknownCount: selectedUnknown.length,
    hasKnownPrices: pricedTests.length > 0,
  };
}

export function priorityOfIncluded(
  tests: ExtractedTest[],
  includedIds: Iterable<string>
): Record<TestPriority, number> {
  const included = new Set(includedIds);
  const counts: Record<TestPriority, number> = { must: 0, needed: 0, optional: 0, review: 0 };
  for (const test of tests) {
    if (included.has(test.id)) counts[test.priority] += 1;
  }
  return counts;
}

/** Tests that must not be silently excluded — the UI warns before applying. */
export function isMustTest(test: ExtractedTest): boolean {
  return test.priority === "must";
}
