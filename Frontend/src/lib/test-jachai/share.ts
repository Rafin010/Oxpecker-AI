import { GROUP_META, GROUP_ORDER, formatTakaRange, toBnDigits } from "./format";
import { computePriceSummary } from "./price";
import {
  DISCLAIMER_BN,
  FEATURE_NAME_BN,
  MUST_EXCLUDE_WARNING_BN,
  PRICE_FOOTNOTE_BN,
  type ExtractedTest,
  type TestJachaiAnalysis,
} from "./types";

export function buildShareSummaryText(analysis: TestJachaiAnalysis, includedIds: string[]): string {
  const included = new Set(includedIds);
  const counts = { must: 0, needed: 0, optional: 0, review: 0 };
  for (const test of analysis.tests) counts[test.priority] += 1;
  const summary = computePriceSummary(analysis.tests, includedIds);
  const lines: string[] = [];

  lines.push(`${FEATURE_NAME_BN} — আপনার প্রেসক্রিপশনের টেস্টের তালিকা`);
  lines.push(`মোট টেস্ট: ${toBnDigits(analysis.tests.length)}টি`);
  lines.push(
    GROUP_ORDER.map((key) => `${GROUP_META[key].titleBn}: ${toBnDigits(counts[key])}টি`).join(" · ")
  );
  lines.push("");

  for (const key of GROUP_ORDER) {
    const groupTests = analysis.tests.filter((t) => t.priority === key && included.has(t.id));
    if (!groupTests.length) continue;
    lines.push(`【${GROUP_META[key].titleBn}】`);
    for (const test of groupTests) {
      const price = test.costRangeBdt
        ? ` — আনুমানিক ${formatTakaRange(test.costRangeBdt)}`
        : " — দাম জানা নেই";
      lines.push(`• ${test.nameEn} (${test.nameBn})${price}`);
    }
    lines.push("");
  }

  const mustExcluded = analysis.tests.some((t) => t.priority === "must" && !included.has(t.id));
  if (mustExcluded) {
    lines.push(`⚠ ${MUST_EXCLUDE_WARNING_BN}`);
    lines.push("");
  }

  if (summary.hasKnownPrices) {
    lines.push(`সব টেস্ট করলে: প্রায় ${formatTakaRange([summary.all.min, summary.all.max])}`);
    lines.push(`এখনকার তালিকায়: প্রায় ${formatTakaRange([summary.selected.min, summary.selected.max])}`);
    lines.push(`আপনার সাশ্রয়: প্রায় ${formatTakaRange([summary.savings.min, summary.savings.max])}`);
    if (summary.unknownTestCount > 0) {
      lines.push(
        `(দাম জানা নেই এমন ${toBnDigits(summary.unknownTestCount)}টি টেস্ট মোট হিসাবে যোগ করা হয়নি)`
      );
    }
    lines.push(PRICE_FOOTNOTE_BN);
  } else {
    lines.push("দাম জানা নেই — এই টেস্টগুলোর দাম ডেটাবেসে নেই, তাই কোনো টাকা হিসাব দেখানো হয়নি।");
  }
  lines.push("");
  lines.push(DISCLAIMER_BN);
  return lines.join("\n");
}

export function summarizeCounts(tests: ExtractedTest[]): Record<"must" | "needed" | "optional" | "review", number> {
  const counts = { must: 0, needed: 0, optional: 0, review: 0 };
  for (const test of tests) counts[test.priority] += 1;
  return counts;
}
