"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Clock,
  Info,
  Loader2,
  MessageCircle,
  Printer,
  Save,
  ScanLine,
  Share2,
} from "lucide-react";
import {
  DISCLAIMER_BN,
  MUST_EXCLUDE_WARNING_BN,
  REVIEW_DISCUSSION_BN,
  type ExtractedTest,
  type TestJachaiAnalysis,
  type TestPriority,
} from "@/lib/test-jachai/types";
import {
  GROUP_META,
  GROUP_ORDER,
  confidenceLabel,
  formatDateBn,
  formatTakaRange,
  toBnDigits,
} from "@/lib/test-jachai/format";
import { computePriceSummary, defaultIncludedIds } from "@/lib/test-jachai/price";
import { summarizeCounts } from "@/lib/test-jachai/share";
import { PriceSummaryBar } from "./PriceSummaryBar";

const GROUP_ICONS: Record<TestPriority, typeof AlertTriangle> = {
  must: AlertTriangle,
  needed: ClipboardList,
  optional: Clock,
  review: MessageCircle,
};

function confidenceColor(confidence: number): string {
  if (confidence >= 0.8) return "text-emerald-800";
  if (confidence >= 0.55) return "text-amber-800";
  return "text-rose-800";
}

export interface TestJachaiResultProps {
  analysis: TestJachaiAnalysis;
  includedIds: string[];
  onIncludedChange: (ids: string[]) => void;
  onSave: () => void;
  saving: boolean;
  saveMessage: string | null;
  saveError: string | null;
  onPrint: () => void;
  onShare: () => void;
  shareStatus: string | null;
  onScanAnother: () => void;
}

export function TestJachaiResult({
  analysis,
  includedIds,
  onIncludedChange,
  onSave,
  saving,
  saveMessage,
  saveError,
  onPrint,
  onShare,
  shareStatus,
  onScanAnother,
}: TestJachaiResultProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [pendingExclusionId, setPendingExclusionId] = useState<string | null>(null);

  const includedSet = useMemo(() => new Set(includedIds), [includedIds]);
  const counts = useMemo(() => summarizeCounts(analysis.tests), [analysis.tests]);
  const priceSummary = useMemo(
    () => computePriceSummary(analysis.tests, includedIds),
    [analysis.tests, includedIds]
  );

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const applyToggle = (test: ExtractedTest) => {
    const isIncluded = includedSet.has(test.id);
    if (isIncluded) {
      if (test.priority === "must") {
        // Gentle warning before excluding a must-do test; patient can still proceed.
        setPendingExclusionId(test.id);
        setExpandedIds((prev) => new Set(prev).add(test.id));
        return;
      }
      onIncludedChange(includedIds.filter((id) => id !== test.id));
    } else {
      onIncludedChange([...includedIds, test.id]);
    }
  };

  const confirmExclude = (testId: string) => {
    onIncludedChange(includedIds.filter((id) => id !== testId));
    setPendingExclusionId(null);
  };

  const mustExcluded = analysis.tests.some((t) => t.priority === "must" && !includedSet.has(t.id));
  const selectionChanged =
    includedIds.length !== analysis.includedTestIds.length ||
    includedIds.some((id) => !analysis.includedTestIds.includes(id));

  return (
    <div className="space-y-5" data-testid="test-jachai-result">
      {analysis.emergencyFlag && (
        <div
          role="alert"
          data-testid="emergency-banner"
          className="flex items-start gap-3 rounded-lg border border-red-300 border-l-4 border-l-red-700 bg-red-50 px-4 py-3 text-red-900"
        >
          <AlertTriangle size={20} className="mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
          <div className="min-w-0 text-[14px] leading-relaxed">
            <p className="font-bold">জরুরি সতর্কতা</p>
            <p className="break-words">
              {analysis.emergencyMessageBn || "দ্রুত জরুরি চিকিৎসা নিন অথবা ৯৯৯-এ কল করুন।"}
            </p>
          </div>
        </div>
      )}

      {/* Meta line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-500">
        <p>
          বিশ্লেষণের তারিখ: <span className="text-slate-700">{formatDateBn(analysis.createdAt)}</span>
          {analysis.savedToHealthId && (
            <span className="ml-2 inline-flex items-center gap-1 text-emerald-800" data-testid="saved-badge">
              <Check size={13} aria-hidden="true" /> Health ID-তে সংরক্ষিত
            </span>
          )}
        </p>
        {analysis.persisted === false && (
          <p className="text-amber-800">ডেটাবেসে সংরক্ষণ করা যায়নি — এই ফলাফল শুধু এখন দেখানো হচ্ছে।</p>
        )}
      </div>

      {/* Top summary strip: total + 4 flat counters */}
      <section aria-label="সারসংক্ষেপ" data-testid="summary-strip">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2.5" data-testid="count-total">
            <p className="text-[11px] font-medium text-slate-600">মোট টেস্ট</p>
            <p className="mt-0.5 text-[22px] font-bold leading-none text-slate-900">
              {toBnDigits(analysis.tests.length)}
            </p>
          </div>
          {GROUP_ORDER.map((key) => {
            const meta = GROUP_META[key];
            const Icon = GROUP_ICONS[key];
            return (
              <div
                key={key}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2.5"
                style={{ borderLeft: `4px solid ${meta.borderColor}` }}
                data-testid={`count-${key}`}
              >
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
                  <Icon size={13} style={{ color: meta.textColor }} aria-hidden="true" />
                  {meta.titleBn}
                </p>
                <p className="mt-0.5 text-[22px] font-bold leading-none" style={{ color: meta.textColor }}>
                  {toBnDigits(counts[key])}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Desktop sticky price bar */}
      <PriceSummaryBar analysis={analysis} includedIds={includedIds} placement="desktop" />

      {/* Four flat priority sections */}
      <div className="space-y-4" data-testid="priority-groups">
        {GROUP_ORDER.map((key) => {
          const meta = GROUP_META[key];
          const Icon = GROUP_ICONS[key];
          const groupTests = analysis.tests.filter((t) => t.priority === key);
          return (
            <section
              key={key}
              aria-labelledby={`tj-group-${key}`}
              data-testid={`group-${key}`}
              className="overflow-hidden rounded-r-lg border border-slate-200 bg-white"
              style={{ borderLeft: `4px solid ${meta.borderColor}` }}
            >
              <div
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-200 px-3 py-2.5 sm:px-4"
                style={{ backgroundColor: meta.tint }}
              >
                <div className="flex items-center gap-2">
                  <Icon size={18} style={{ color: meta.textColor }} aria-hidden="true" />
                  <h2
                    id={`tj-group-${key}`}
                    className="text-[16px] font-bold leading-tight"
                    style={{ color: meta.textColor }}
                  >
                    {meta.titleBn}
                  </h2>
                  <span className="text-[13px] font-medium text-slate-600">
                    ({toBnDigits(groupTests.length)}টি)
                  </span>
                </div>
                <p className="text-[12px] text-slate-600">{meta.hintBn}</p>
              </div>

              {groupTests.length === 0 ? (
                <p className="px-3 py-3 text-[13px] text-slate-500 sm:px-4">এই দলে কোনো টেস্ট নেই।</p>
              ) : (
                <ul className="divide-y divide-slate-200">
                  {groupTests.map((test) => {
                    const isIncluded = includedSet.has(test.id);
                    const isExpanded = expandedIds.has(test.id);
                    return (
                      <li key={test.id} className="flex items-start gap-1 px-2 py-2 sm:px-3" data-testid={`test-row-${test.id}`}>
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isIncluded}
                          aria-label={`${isIncluded ? "তালিকা থেকে বাদ দিন" : "তালিকায় যুক্ত করুন"}: ${test.nameEn}`}
                          onClick={() => applyToggle(test)}
                          data-testid={`toggle-${test.id}`}
                          className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
                        >
                          <span
                            className={`flex h-5 w-5 items-center justify-center rounded-[4px] border ${
                              isIncluded
                                ? "border-sky-700 bg-sky-700 text-white"
                                : "border-slate-400 bg-white text-transparent"
                            }`}
                            aria-hidden="true"
                          >
                            <Check size={14} strokeWidth={3} />
                          </span>
                        </button>

                        <div className="min-w-0 flex-1 py-0.5 pr-1">
                          <button
                            type="button"
                            onClick={() => toggleExpand(test.id)}
                            aria-expanded={isExpanded}
                            aria-controls={`tj-details-${test.id}`}
                            data-testid={`expand-${test.id}`}
                            className="flex min-h-11 w-full items-start justify-between gap-2 rounded-md text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700"
                          >
                            <span className="min-w-0">
                              <span className="block break-words text-[15px] font-semibold leading-snug text-slate-900">
                                {test.nameEn}
                              </span>
                              <span className="block break-words text-[14px] leading-snug text-slate-700">
                                {test.nameBn}
                              </span>
                            </span>
                            <span className="mt-1 flex shrink-0 items-center gap-1 text-[12px] text-slate-500">
                              <span className="hidden sm:inline">{isExpanded ? "গুটিয়ে নিন" : "বিস্তারিত"}</span>
                              {isExpanded ? (
                                <ChevronUp size={18} aria-hidden="true" />
                              ) : (
                                <ChevronDown size={18} aria-hidden="true" />
                              )}
                            </span>
                          </button>

                          <p className="mt-0.5 break-words text-[13px] leading-relaxed text-slate-600">
                            {test.reasonBn}
                          </p>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                            <span className={`font-semibold ${confidenceColor(test.confidence)}`}>
                              আভাস: {confidenceLabel(test.confidence)}
                            </span>
                            {test.costRangeBdt ? (
                              <span className="font-medium text-slate-800" data-testid={`price-${test.id}`}>
                                আনুমানিক {formatTakaRange(test.costRangeBdt)}
                              </span>
                            ) : (
                              <span className="text-slate-500" data-testid={`price-${test.id}`}>
                                দাম জানা নেই
                              </span>
                            )}
                            {!isIncluded && (
                              <span className="text-slate-500">তালিকার বাইরে</span>
                            )}
                          </div>

                          {pendingExclusionId === test.id && (
                            <div
                              role="alert"
                              data-testid="must-exclude-warning"
                              className="mt-2 rounded-md border border-amber-300 border-l-4 border-l-amber-600 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-950"
                            >
                              <p className="font-semibold">{MUST_EXCLUDE_WARNING_BN}</p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() => confirmExclude(test.id)}
                                  data-testid="confirm-exclude-must"
                                  className="h-11 rounded-lg bg-amber-700 px-4 text-[13px] font-semibold text-white hover:bg-amber-800"
                                >
                                  বাদ দিন
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingExclusionId(null)}
                                  data-testid="cancel-exclude-must"
                                  className="h-11 rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
                                >
                                  রাখুন
                                </button>
                              </div>
                            </div>
                          )}

                          {isExpanded && (
                            <div
                              id={`tj-details-${test.id}`}
                              data-testid={`test-details-${test.id}`}
                              className="mt-2 space-y-1.5 border-t border-slate-200 pt-2 text-[12px] leading-relaxed text-slate-600"
                            >
                              <p className="break-words">
                                <span className="font-semibold text-slate-700">প্রেসক্রিপশনে লেখা:</span> “
                                {test.sourceText}”
                              </p>
                              <p>
                                <span className="font-semibold text-slate-700">আভাসের অর্থ:</span> স্ক্যানে এই লাইনটি
                                কতটা স্পষ্টভাবে পড়া গেছে তার আভাস — এটি রোগ নির্ণয়ের নির্ভুলতার শতাংশ নয়।
                              </p>
                              {test.costRangeBdt && test.costSource && (
                                <p className="break-words">
                                  <span className="font-semibold text-slate-700">দামের সূত্র:</span> {test.costSource}
                                </p>
                              )}
                              {test.priority === "review" && (
                                <p className="font-medium text-violet-900">{REVIEW_DISCUSSION_BN}।</p>
                              )}
                              <p>কোনো টেস্ট করবেন কি না, সেই সিদ্ধান্ত সবসময় আপনার ডাক্তারের।</p>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {mustExcluded && (
        <div
          className="flex items-start gap-2 rounded-lg border border-amber-300 border-l-4 border-l-amber-600 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-950"
          data-testid="must-excluded-banner"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
          <p>{MUST_EXCLUDE_WARNING_BN}</p>
        </div>
      )}

      {/* Disclaimer */}
      <section
        aria-label="দ্রষ্টব্য"
        data-testid="disclaimer-box"
        className="flex items-start gap-3 rounded-lg border border-slate-300 bg-slate-50 px-4 py-3"
      >
        <Info size={18} className="mt-0.5 shrink-0 text-slate-600" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-[14px] font-semibold leading-relaxed text-slate-900">{DISCLAIMER_BN}</p>
          <p className="mt-1 text-[12px] text-slate-600">
            দাম আনুমানিক, জায়গা অনুযায়ী বদলাতে পারে। যেসব টেস্টের দাম ডেটাবেসে নেই সেগুলো মোট হিসাবে যোগ করা হয়নি।
          </p>
        </div>
      </section>

      {/* Actions */}
      <div className="flex flex-wrap gap-2.5" data-testid="result-actions">
        <button
          type="button"
          onClick={onSave}
          disabled={saving || analysis.persisted === false}
          data-testid="save-health-id"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-sky-700 px-4 text-[14px] font-semibold text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? (
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          ) : (
            <Save size={16} aria-hidden="true" />
          )}
          {saving
            ? "সংরক্ষণ হচ্ছে…"
            : analysis.savedToHealthId && !selectionChanged
              ? "Health ID-তে সংরক্ষিত"
              : analysis.savedToHealthId
                ? "পরিবর্তন Health ID-তে সংরক্ষণ করুন"
                : "Health ID-তে সংরক্ষণ করুন"}
        </button>
        <button
          type="button"
          onClick={onPrint}
          data-testid="print-pdf"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[14px] font-semibold text-slate-800 hover:bg-slate-50"
        >
          <Printer size={16} aria-hidden="true" /> প্রিন্ট / PDF
        </button>
        <button
          type="button"
          onClick={onShare}
          data-testid="share-summary"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[14px] font-semibold text-slate-800 hover:bg-slate-50"
        >
          <Share2 size={16} aria-hidden="true" /> সারসংক্ষেপ শেয়ার করুন
        </button>
        <button
          type="button"
          onClick={onScanAnother}
          data-testid="scan-another"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[14px] font-semibold text-slate-800 hover:bg-slate-50"
        >
          <ScanLine size={16} aria-hidden="true" /> আরেকটি প্রেসক্রিপশন স্ক্যান করুন
        </button>
      </div>

      <div aria-live="polite" className="min-h-[18px] text-[13px]">
        {saveMessage && <p className="text-emerald-800">{saveMessage}</p>}
        {saveError && <p className="text-red-800">{saveError}</p>}
        {shareStatus && <p className="text-slate-700">{shareStatus}</p>}
      </div>

      {/* Mobile sticky price bar (bottom) */}
      <PriceSummaryBar analysis={analysis} includedIds={includedIds} placement="mobile" />
      {priceSummary.unknownTestCount > 0 && (
        <p className="sr-only">
          {priceSummary.unknownTestCount} unknown price tests excluded from totals
        </p>
      )}
    </div>
  );
}

export { defaultIncludedIds };
