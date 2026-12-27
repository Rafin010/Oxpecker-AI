"use client";

import Link from "next/link";
import { ArrowRight, ClipboardCheck } from "lucide-react";
import { toBnDigits } from "@/lib/test-jachai/format";

export interface TestJachaiSummaryData {
  analysisId: string;
  total: number;
  counts: { must: number; needed: number; optional: number; review: number };
  persisted?: boolean;
}

/** Compact chat card shown after a prescription upload — never dumps the full test list in chat. */
export function TestJachaiSummaryCard({ data }: { data: TestJachaiSummaryData }) {
  const total = Number(data?.total || 0);
  const counts = {
    must: Number(data?.counts?.must || 0),
    needed: Number(data?.counts?.needed || 0),
    optional: Number(data?.counts?.optional || 0),
    review: Number(data?.counts?.review || 0),
  };
  const href =
    data?.persisted === false || !data?.analysisId
      ? "/test-jachai"
      : `/test-jachai?id=${encodeURIComponent(data.analysisId)}`;

  const headline =
    total === 0
      ? "আপনার প্রেসক্রিপশনে কোনো টেস্ট পাওয়া যায়নি"
      : `আপনার প্রেসক্রিপশনে ${toBnDigits(total)}টি টেস্ট আছে, ${toBnDigits(counts.must)}টি করতেই হবে`;

  return (
    <div
      data-testid="test-jachai-chat-card"
      className="tj-font w-full max-w-[520px] rounded-2xl border border-slate-200 border-l-4 border-l-sky-700 bg-white"
      lang="bn"
    >
      <div className="flex items-start gap-3 px-4 py-4">
        <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sky-800">
          <ClipboardCheck size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-sky-800">Test Jachai</p>
          <p className="mt-0.5 text-[15px] font-bold leading-snug text-slate-900">{headline}</p>
          {total > 0 && (
            <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
              দরকার আছে {toBnDigits(counts.needed)}টি · না করলেও চলবে {toBnDigits(counts.optional)}টি · যাচাই দরকার{" "}
              {toBnDigits(counts.review)}টি
            </p>
          )}
          <Link
            href={href}
            data-testid="test-jachai-chat-open"
            className="mt-3 inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-sky-700 px-4 text-[13px] font-semibold text-white hover:bg-sky-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
          >
            পুরো তালিকা দেখুন
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  );
}
