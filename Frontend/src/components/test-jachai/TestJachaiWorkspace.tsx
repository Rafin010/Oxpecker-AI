"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  FileText,
  History,
  Info,
  Loader2,
  MessageSquare,
  RefreshCw,
  ScanLine,
  Upload,
} from "lucide-react";
import {
  FEATURE_NAME_BN,
  FEATURE_TAGLINE_BN,
  TestJachaiValidationError,
  validateAnalysisResult,
  type TestJachaiAnalysis,
} from "@/lib/test-jachai/types";
import { formatDateBn, toBnDigits } from "@/lib/test-jachai/format";
import { buildShareSummaryText, summarizeCounts } from "@/lib/test-jachai/share";
import { TestJachaiResult } from "./TestJachaiResult";
import { TestJachaiPrintSheet } from "./TestJachaiPrintSheet";

const PROGRESS_STEPS = [
  "প্রেসক্রিপশন পড়া হচ্ছে…",
  "টেস্টগুলো আলাদা করা হচ্ছে…",
  "প্রতিটি টেস্টের গুরুত্ব যাচাই হচ্ছে…",
  "দাম মিলিয়ে দেখা হচ্ছে…",
];

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const ALLOWED_MIME = ["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf"];

interface UiError {
  code: string;
  message: string;
}

async function readApiError(res: Response, fallback: string): Promise<UiError> {
  try {
    const json = await res.json();
    if (json?.error?.message) return { code: String(json.error.code || "ERROR"), message: String(json.error.message) };
    if (typeof json?.error === "string") return { code: "ERROR", message: json.error };
  } catch {}
  return { code: "ERROR", message: fallback };
}

export function TestJachaiWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialId = searchParams.get("id");

  const [analysis, setAnalysis] = useState<TestJachaiAnalysis | null>(null);
  const [includedIds, setIncludedIds] = useState<string[]>([]);
  const [history, setHistory] = useState<TestJachaiAnalysis[]>([]);
  const [loading, setLoading] = useState<boolean>(Boolean(initialId));
  const [error, setError] = useState<UiError | null>(null);
  const [progressStep, setProgressStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [textInput, setTextInput] = useState("");
  const [showTextInput, setShowTextInput] = useState(false);
  const [uploading, setUploading] = useState(false);
  const lastActionRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!loading) {
      setProgressStep(0);
      return;
    }
    const timer = setInterval(() => {
      setProgressStep((step) => (step + 1) % PROGRESS_STEPS.length);
    }, 1500);
    return () => clearInterval(timer);
  }, [loading]);

  const resetMessages = () => {
    setSaveMessage(null);
    setSaveError(null);
    setShareStatus(null);
  };

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/test-jachai/analyses?limit=15", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && Array.isArray(json.data?.analyses)) {
        setHistory(json.data.analyses as TestJachaiAnalysis[]);
      }
    } catch {}
  }, []);

  const applyAnalysis = useCallback(
    (raw: unknown) => {
      const parsed = validateAnalysisResult(raw);
      setAnalysis(parsed);
      setIncludedIds(parsed.includedTestIds);
      resetMessages();
      return parsed;
    },
    []
  );

  const loadAnalysis = useCallback(
    async (id: string) => {
      setLoading(true);
      setError(null);
      resetMessages();
      try {
        const res = await fetch(`/api/test-jachai/analyses/${encodeURIComponent(id)}`, { cache: "no-store" });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          const uiErr = await readApiError(
            new Response(JSON.stringify(json ?? {}), { status: res.status }),
            "সংরক্ষিত বিশ্লেষণটি লোড করা যায়নি।"
          );
          throw new Error(uiErr.message);
        }
        applyAnalysis(json.data);
      } catch (err) {
        setAnalysis(null);
        setError({
          code: "LOAD_FAILED",
          message: err instanceof Error ? err.message : "সংরক্ষিত বিশ্লেষণটি লোড করা যায়নি।",
        });
        lastActionRef.current = () => void loadAnalysis(id);
      } finally {
        setLoading(false);
      }
    },
    [applyAnalysis]
  );

  useEffect(() => {
    void loadHistory();
    if (initialId) void loadAnalysis(initialId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitAnalyze = useCallback(
    async (body: FormData | Record<string, unknown>, retry: () => void) => {
      lastActionRef.current = retry;
      setUploading(true);
      setLoading(true);
      setError(null);
      setAnalysis(null);
      setIncludedIds([]);
      resetMessages();
      try {
        const isForm = typeof FormData !== "undefined" && body instanceof FormData;
        const res = await fetch("/api/test-jachai/analyze", {
          method: "POST",
          headers: isForm ? undefined : { "Content-Type": "application/json" },
          body: isForm ? body : JSON.stringify(body),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) {
          const uiErr = await readApiError(
            new Response(JSON.stringify(json ?? {}), { status: res.status }),
            "বিশ্লেষণ করা যায়নি। আবার চেষ্টা করুন।"
          );
          setError(uiErr);
          return;
        }
        const parsed = applyAnalysis(json.data);
        if (parsed.persisted !== false) {
          router.replace(`/test-jachai?id=${encodeURIComponent(parsed.id)}`, { scroll: false });
        }
        void loadHistory();
      } catch (err) {
        setError({
          code: "NETWORK",
          message:
            err instanceof TestJachaiValidationError
              ? err.message
              : "ইন্টারনেট বা সার্ভারে সমস্যা হয়েছে। একটু পরে আবার চেষ্টা করুন।",
        });
      } finally {
        setLoading(false);
        setUploading(false);
      }
    },
    [applyAnalysis, loadHistory, router]
  );

  const handleFile = useCallback(
    (file: File | null | undefined) => {
      if (!file) return;
      if (!ALLOWED_MIME.includes(file.type.toLowerCase())) {
        setError({ code: "INVALID_FILE", message: "শুধু JPG, PNG, WEBP বা PDF ফাইল আপলোড করুন।" });
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setError({ code: "FILE_TOO_LARGE", message: "ফাইলটি ১৫ MB-এর মধ্যে হতে হবে।" });
        return;
      }
      const run = () => {
        const form = new FormData();
        form.append("image", file);
        form.append("consent", "true");
        void submitAnalyze(form, run);
      };
      run();
    },
    [submitAnalyze]
  );

  const handleTextSubmit = useCallback(() => {
    const rawText = textInput.trim();
    if (rawText.length < 3) {
      setError({ code: "INVALID_INPUT", message: "প্রেসক্রিপশনের টেস্টের নাম বা লেখা লিখুন।" });
      return;
    }
    const run = () => void submitAnalyze({ rawText, consent: true }, run);
    run();
  }, [submitAnalyze, textInput]);

  const handleIncludedChange = useCallback(
    (ids: string[]) => {
      setIncludedIds(ids);
      setSaveMessage(null);
      setSaveError(null);
      if (analysis && analysis.persisted !== false) {
        fetch(`/api/test-jachai/analyses/${encodeURIComponent(analysis.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ includedTestIds: ids }),
        }).catch(() => {});
      }
    },
    [analysis]
  );

  const handleSave = useCallback(async () => {
    if (!analysis) return;
    if (analysis.persisted === false) {
      setSaveError("সংরক্ষণ করা যায়নি — ডেটাবেসের সাথে সংযোগ নেই। একটু পরে আবার চেষ্টা করুন।");
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveMessage(null);
    try {
      const res = await fetch(`/api/test-jachai/analyses/${encodeURIComponent(analysis.id)}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includedTestIds: includedIds }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        const uiErr = await readApiError(
          new Response(JSON.stringify(json ?? {}), { status: res.status }),
          "Health ID-তে সংরক্ষণ করা যায়নি।"
        );
        setSaveError(uiErr.message);
        return;
      }
      const parsed = validateAnalysisResult(json.data);
      setAnalysis(parsed);
      setIncludedIds(parsed.includedTestIds);
      setSaveMessage("Health ID-তে সংরক্ষিত হয়েছে। এখন Health ID থেকেই এই তালিকা আবার খুলতে পারবেন।");
      setHistory((prev) => {
        const others = prev.filter((item) => item.id !== parsed.id);
        return [parsed, ...others].slice(0, 15);
      });
    } catch {
      setSaveError("Health ID-তে সংরক্ষণ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।");
    } finally {
      setSaving(false);
    }
  }, [analysis, includedIds]);

  const handlePrint = useCallback(() => {
    if (typeof window !== "undefined") window.print();
  }, []);

  const handleShare = useCallback(async () => {
    if (!analysis) return;
    const text = buildShareSummaryText(analysis, includedIds);
    setShareStatus(null);
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title: "টেস্ট যাচাই", text });
        setShareStatus("সারসংক্ষেপ শেয়ার করা হয়েছে।");
        return;
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setShareStatus("সারসংক্ষেপ কপি হয়েছে — যেকোনো জায়গায় পেস্ট করে পাঠাতে পারেন।");
    } catch {
      setShareStatus("কপি করা যায়নি। নিচের প্রিন্ট/PDF অপশন ব্যবহার করুন।");
    }
  }, [analysis, includedIds]);

  const handleScanAnother = useCallback(() => {
    setAnalysis(null);
    setIncludedIds([]);
    setError(null);
    setTextInput("");
    setShowTextInput(false);
    resetMessages();
    lastActionRef.current = null;
    router.replace("/test-jachai", { scroll: false });
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  }, [router]);

  const openHistoryItem = (id: string) => {
    router.replace(`/test-jachai?id=${encodeURIComponent(id)}`, { scroll: false });
    void loadAnalysis(id);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  };

  const hasResult = Boolean(analysis && analysis.tests.length > 0);
  const isEmpty = Boolean(analysis && analysis.tests.length === 0);

  return (
    <div className="min-h-full w-full overflow-x-hidden bg-white text-slate-900" lang="bn" data-testid="test-jachai-page">
      <div className="mx-auto w-full max-w-[1120px] px-4 pb-28 pt-5 sm:px-6 sm:pt-8 md:pb-12">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-sky-200 bg-sky-50 text-sky-800">
              <ClipboardCheck size={22} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="text-[26px] font-bold leading-tight text-slate-900 sm:text-[30px]">
                {FEATURE_NAME_BN}
              </h1>
              <p className="mt-0.5 text-[14px] leading-snug text-slate-600">{FEATURE_TAGLINE_BN}</p>
            </div>
          </div>
          {(hasResult || isEmpty || error) && (
            <button
              type="button"
              onClick={handleScanAnother}
              className="inline-flex h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-800 hover:bg-slate-50"
            >
              <ScanLine size={16} aria-hidden="true" /> নতুন স্ক্যান
            </button>
          )}
        </header>

        <div className="pt-5">
          {/* Loading state */}
          {loading && (
            <div
              role="status"
              aria-live="polite"
              data-testid="loading-skeleton"
              className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-5"
            >
              <div className="flex items-center gap-2.5">
                <Loader2 size={20} className="animate-spin text-sky-700" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-slate-800">{PROGRESS_STEPS[progressStep]}</p>
              </div>
              <p className="mt-1 text-[12px] text-slate-500">
                একটু অপেক্ষা করুন — প্রেসক্রিপশনটি পড়ে টেস্টগুলো আলাদা করা হচ্ছে।
              </p>
              <div className="mt-4 space-y-2.5" aria-hidden="true">
                <div className="h-14 animate-pulse rounded-md border border-slate-200 bg-white" />
                <div className="h-14 animate-pulse rounded-md border border-slate-200 bg-white" />
                <div className="h-14 animate-pulse rounded-md border border-slate-200 bg-white" />
              </div>
            </div>
          )}

          {/* Error state */}
          {!loading && error && !analysis && (
            <div
              role="alert"
              data-testid="error-state"
              className="rounded-lg border border-red-200 border-l-4 border-l-red-700 bg-red-50 px-4 py-5"
            >
              <div className="flex items-start gap-3">
                <AlertTriangle size={20} className="mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
                <div className="min-w-0">
                  <h2 className="text-[16px] font-bold text-red-900">বিশ্লেষণ করা যায়নি</h2>
                  <p className="mt-1 break-words text-[14px] leading-relaxed text-red-900/90">{error.message}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (lastActionRef.current) lastActionRef.current();
                        else setError(null);
                      }}
                      data-testid="retry-button"
                      className="inline-flex h-11 items-center gap-2 rounded-lg bg-red-700 px-4 text-[13px] font-semibold text-white hover:bg-red-800"
                    >
                      <RefreshCw size={15} aria-hidden="true" /> আবার চেষ্টা করুন
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        handleScanAnother();
                      }}
                      className="inline-flex h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      নতুন প্রেসক্রিপশন
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Upload / scan panel */}
          {!loading && !analysis && !error && (
            <section aria-label="প্রেসক্রিপশন স্ক্যান" data-testid="upload-panel" className="space-y-4">
              <div className="rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-7 text-center">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700">
                  <Upload size={22} aria-hidden="true" />
                </span>
                <h2 className="mt-3 text-[17px] font-bold text-slate-900">প্রেসক্রিপশনের ছবি আপলোড করুন</h2>
                <p className="mx-auto mt-1 max-w-[460px] text-[13px] leading-relaxed text-slate-600">
                  ডাক্তারের প্রেসক্রিপশনের স্পষ্ট ছবি বা PDF দিন। আমরা প্রতিটি টেস্ট আলাদা করে সহজ বাংলায় সাজিয়ে
                  দেব — কোনটা করতেই হবে, কোনটা দরকার আছে, আর কোনটা নিয়ে ডাক্তারের সাথে কথা বলবেন।
                </p>
                <p className="mt-1 text-[12px] text-slate-500">JPG, PNG, WEBP বা PDF · সর্বোচ্চ ১৫ MB</p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    className="sr-only"
                    data-testid="file-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      handleFile(file);
                      e.target.value = "";
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    data-testid="choose-file"
                    className="inline-flex h-11 items-center gap-2 rounded-lg bg-sky-700 px-5 text-[14px] font-semibold text-white hover:bg-sky-800 disabled:opacity-60"
                  >
                    <Upload size={16} aria-hidden="true" /> প্রেসক্রিপশন বেছে নিন
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTextInput((v) => !v)}
                    aria-expanded={showTextInput}
                    className="inline-flex h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[14px] font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <FileText size={16} aria-hidden="true" /> লেখা দিয়ে যাচাই করুন
                  </button>
                </div>
              </div>

              {showTextInput && (
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <label htmlFor="tj-text-input" className="block text-[14px] font-semibold text-slate-800">
                    প্রেসক্রিপশনের টেস্টের অংশটুকু লিখুন বা পেস্ট করুন
                  </label>
                  <p className="mt-1 text-[12px] text-slate-500">
                    উদাহরণ: Investigations: CBC, HbA1c, Lipid Profile
                  </p>
                  <textarea
                    id="tj-text-input"
                    data-testid="raw-text-input"
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    rows={5}
                    maxLength={15000}
                    className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-[16px] leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-sky-700 focus:outline-none focus:ring-2 focus:ring-sky-200"
                    placeholder="Investigations:&#10;- CBC&#10;- HbA1c&#10;- Lipid Profile"
                  />
                  <button
                    type="button"
                    onClick={handleTextSubmit}
                    data-testid="analyze-text"
                    className="mt-3 inline-flex h-11 items-center gap-2 rounded-lg bg-sky-700 px-5 text-[14px] font-semibold text-white hover:bg-sky-800"
                  >
                    <ClipboardList size={16} aria-hidden="true" /> যাচাই করুন
                  </button>
                </div>
              )}

              <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                <Info size={16} className="mt-0.5 shrink-0 text-slate-600" aria-hidden="true" />
                <p className="text-[12px] leading-relaxed text-slate-600">
                  এই টুল কোনো রোগ নির্ণয় করে না, ওষুধ বা ডোজ বদলায় না, আর কোনো টেস্ট অপ্রয়োজনীয় বলে না। কোনো টেস্ট
                  করবেন কি না, সেই সিদ্ধান্ত সবসময় আপনার ডাক্তারের। আপনার প্রেসক্রিপশন আপনার অ্যাকাউন্টেই সুরক্ষিত
                  থাকে।
                </p>
              </div>
            </section>
          )}

          {/* Empty state: no tests found */}
          {!loading && isEmpty && analysis && (
            <div data-testid="empty-state" className="space-y-4">
              {analysis.emergencyFlag && (
                <div className="flex items-start gap-3 rounded-lg border border-red-300 border-l-4 border-l-red-700 bg-red-50 px-4 py-3 text-[14px] text-red-900">
                  <AlertTriangle size={20} className="mt-0.5 shrink-0 text-red-700" aria-hidden="true" />
                  <p>{analysis.emergencyMessageBn || "দ্রুত জরুরি চিকিৎসা নিন অথবা ৯৯৯-এ কল করুন।"}</p>
                </div>
              )}
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-5 py-8 text-center">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600">
                  <ClipboardList size={22} aria-hidden="true" />
                </span>
                <h2 className="mt-3 text-[18px] font-bold text-slate-900">এই প্রেসক্রিপশনে কোনো টেস্ট পাওয়া যায়নি</h2>
                <p className="mx-auto mt-1 max-w-[480px] text-[14px] leading-relaxed text-slate-600">
                  প্রেসক্রিপশনে শুধু ওষুধ বা পরামর্শ থাকতে পারে। ওষুধের তালিকা ও সেবনবিধি দেখতে চ্যাটে প্রেসক্রিপশনটি
                  আপলোড করুন, অথবা আরেকটি প্রেসক্রিপশন স্ক্যান করুন।
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleScanAnother}
                    className="inline-flex h-11 items-center gap-2 rounded-lg bg-sky-700 px-4 text-[14px] font-semibold text-white hover:bg-sky-800"
                  >
                    <ScanLine size={16} aria-hidden="true" /> আরেকটি প্রেসক্রিপশন স্ক্যান করুন
                  </button>
                  <Link
                    href="/chat"
                    className="inline-flex h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-[14px] font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <MessageSquare size={16} aria-hidden="true" /> চ্যাটে দেখুন
                  </Link>
                </div>
              </div>
              <p className="rounded-lg border border-slate-300 bg-slate-50 px-4 py-3 text-[13px] leading-relaxed text-slate-800">
                এই তালিকা শুধু বোঝার জন্য। কোন টেস্ট করবেন বা বাদ দেবেন, সেই সিদ্ধান্ত সবসময় আপনার ডাক্তারের।
              </p>
            </div>
          )}

          {/* Result */}
          {!loading && hasResult && analysis && (
            <TestJachaiResult
              analysis={analysis}
              includedIds={includedIds}
              onIncludedChange={handleIncludedChange}
              onSave={handleSave}
              saving={saving}
              saveMessage={saveMessage}
              saveError={saveError}
              onPrint={handlePrint}
              onShare={handleShare}
              shareStatus={shareStatus}
              onScanAnother={handleScanAnother}
            />
          )}

          {/* History */}
          {!loading && history.length > 0 && (
            <section aria-labelledby="tj-history-heading" data-testid="history-list" className="mt-8 border-t border-slate-200 pt-5">
              <div className="flex items-center gap-2">
                <History size={17} className="text-slate-600" aria-hidden="true" />
                <h2 id="tj-history-heading" className="text-[16px] font-bold text-slate-900">
                  আগের স্ক্যানগুলো
                </h2>
                <span className="text-[12px] text-slate-500">({toBnDigits(history.length)}টি)</span>
              </div>
              <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200">
                {history.map((item) => {
                  const counts = summarizeCounts(item.tests);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => openHistoryItem(item.id)}
                        className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-3 text-left hover:bg-slate-50 sm:px-4"
                      >
                        <span className="min-w-0">
                          <span className="block text-[13px] font-semibold text-slate-900">
                            {formatDateBn(item.createdAt)}
                            {item.savedToHealthId ? " · Health ID-তে সংরক্ষিত" : ""}
                          </span>
                          <span className="mt-0.5 block text-[12px] text-slate-600">
                            মোট {toBnDigits(item.tests.length)}টি টেস্ট · করতেই হবে {toBnDigits(counts.must)}টি ·
                            দরকার আছে {toBnDigits(counts.needed)}টি
                          </span>
                        </span>
                        <ChevronRight size={17} className="shrink-0 text-slate-500" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      </div>

      {/* Print / PDF sheet (hidden on screen, visible in print) */}
      {hasResult && analysis && <TestJachaiPrintSheet analysis={analysis} includedIds={includedIds} />}
    </div>
  );
}
