"use client";

import { Wallet } from "lucide-react";
import { AnimatedAmount } from "./AnimatedAmount";
import { PRICE_FOOTNOTE_BN, UNKNOWN_PRICE_NOTE_BN, type TestJachaiAnalysis } from "@/lib/test-jachai/types";
import { computePriceSummary } from "@/lib/test-jachai/price";
import { toBnDigits } from "@/lib/test-jachai/format";

export function PriceSummaryBar({
  analysis,
  includedIds,
  placement,
}: {
  analysis: TestJachaiAnalysis;
  includedIds: string[];
  placement: "desktop" | "mobile";
}) {
  const summary = computePriceSummary(analysis.tests, includedIds);

  return (
    <div
      data-testid={`price-summary-${placement}`}
      className={
        placement === "desktop"
          ? "hidden md:block sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm"
          : "md:hidden sticky bottom-[84px] z-30 border-t border-slate-200 bg-white"
      }
    >
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-1.5 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2 text-[12px] font-semibold text-slate-600">
          <Wallet size={15} aria-hidden="true" className="text-sky-700" />
          <span>দামের হিসাব</span>
          <span className="text-slate-400" aria-hidden="true">
            ·
          </span>
          <span className="font-normal text-slate-500">টিক দেওয়া টেস্টগুলো ধরেই হিসাব</span>
        </div>

        {summary.hasKnownPrices ? (
          <div className="grid grid-cols-1 gap-x-5 gap-y-0.5 text-[13px] sm:grid-cols-3">
            <p className="flex items-baseline justify-between gap-2 sm:block">
              <span className="text-slate-600">সব টেস্ট করলে: </span>
              <span className="font-semibold text-slate-900">
                প্রায় <AnimatedAmount range={[summary.all.min, summary.all.max]} />
              </span>
            </p>
            <p className="flex items-baseline justify-between gap-2 sm:block">
              <span className="text-slate-600">এখনকার তালিকায়: </span>
              <span className="font-semibold text-sky-800" data-testid="selected-total">
                প্রায় <AnimatedAmount range={[summary.selected.min, summary.selected.max]} />
              </span>
            </p>
            <p className="flex items-baseline justify-between gap-2 sm:block">
              <span className="text-slate-600">আপনার সাশ্রয়: </span>
              <span className="font-semibold text-emerald-800" data-testid="savings-total">
                প্রায় <AnimatedAmount range={[summary.savings.min, summary.savings.max]} />
              </span>
            </p>
          </div>
        ) : (
          <p className="text-[13px] text-slate-700">
            দাম জানা নেই — ডেটাবেসে এই টেস্টগুলোর যাচাইকৃত দাম নেই, তাই টাকার হিসাব দেখানো হচ্ছে না।
          </p>
        )}

        {summary.unknownTestCount > 0 && summary.hasKnownPrices && (
          <p className="text-[11px] leading-snug text-slate-500">
            {UNKNOWN_PRICE_NOTE_BN} ({toBnDigits(summary.unknownTestCount)}টি টেস্টের দাম জানা নেই)
          </p>
        )}
        <p className="text-[11px] leading-snug text-slate-500">{PRICE_FOOTNOTE_BN}</p>
      </div>
    </div>
  );
}
