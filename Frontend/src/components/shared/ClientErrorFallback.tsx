"use client";

import React, { useCallback, useEffect, useState } from "react";

interface ClientErrorFallbackProps {
  error: Error & { digest?: string };
  reset: () => void;
  showHomeButton?: boolean;
}

const RECOVERABLE_ERROR_RE =
  /ChunkLoadError|Loading chunk|Loading CSS chunk|Failed to fetch dynamically imported module|Importing a module script failed|Failed to find Server Action|Unexpected token '<'|history\.replaceState/i;

export function sanitizeOxpeckerStorage(): void {
  if (typeof localStorage === "undefined") return;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith("oxpecker_")) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

async function clearBrowserCaches(): Promise<void> {
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch {
    // Ignore Cache Storage errors
  }

  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister()));
    }
  } catch {
    // Ignore Service Worker errors
  }
}

export function ClientErrorFallback({
  error,
  reset,
  showHomeButton = true,
}: ClientErrorFallbackProps) {
  const [isRetrying, setIsRetrying] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [isOnline, setIsOnline] = useState(true);
  const [logoFailed, setLogoFailed] = useState(false);
  const [copiedDigest, setCopiedDigest] = useState(false);

  const errorMessage = error?.message || "";
  const isRecoverableChunkError = RECOVERABLE_ERROR_RE.test(errorMessage);

  // Track real-time browser network connectivity
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(typeof navigator !== "undefined" ? navigator.onLine : true);

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Auto-recover once for stale chunk / deployment mismatch errors
  useEffect(() => {
    console.error("[Oxpecker ErrorBoundary]", error);
    if (!isRecoverableChunkError || typeof window === "undefined") return;

    try {
      const lastReload = Number(
        window.sessionStorage.getItem("oxpecker_error_reload_ts") || "0"
      );
      if (!Number.isFinite(lastReload) || Date.now() - lastReload > 15000) {
        window.sessionStorage.setItem(
          "oxpecker_error_reload_ts",
          String(Date.now())
        );
        if (/history\.replaceState/i.test(errorMessage)) {
          window.localStorage.removeItem("oxpecker_mock_user");
          window.localStorage.removeItem("oxpecker_user");
        }
        void clearBrowserCaches().finally(() => {
          window.location.reload();
        });
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [error, errorMessage, isRecoverableChunkError]);

  const handleRetry = useCallback(async () => {
    setIsRetrying(true);
    const nextAttempt = retryCount + 1;
    setRetryCount(nextAttempt);

    if (isRecoverableChunkError || nextAttempt >= 2) {
      await clearBrowserCaches();
      if (typeof window !== "undefined") {
        window.location.reload();
        return;
      }
    }

    try {
      reset();
    } finally {
      window.setTimeout(() => setIsRetrying(false), 450);
    }
  }, [isRecoverableChunkError, reset, retryCount]);

  const handleGoHome = useCallback(() => {
    if (typeof window !== "undefined") {
      window.location.href = "/";
    }
  }, []);

  const handleResetCacheAndReload = useCallback(async () => {
    setIsResetting(true);
    sanitizeOxpeckerStorage();
    await clearBrowserCaches();

    try {
      await fetch("/api/auth/session", {
        method: "DELETE",
        credentials: "include",
      }).catch(() => {});
    } catch {
      // Ignore network errors during recovery
    }

    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.clear();
      } catch {
        // Ignore sessionStorage errors
      }
      window.location.href = "/";
    }
  }, []);

  const handleCopyDigest = useCallback(async () => {
    if (!error?.digest) return;
    try {
      await navigator.clipboard.writeText(error.digest);
      setCopiedDigest(true);
      window.setTimeout(() => setCopiedDigest(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  }, [error?.digest]);

  return (
    <div className="oxp-err-shell" role="alert" aria-live="polite">
      <style>{`
        .oxp-err-shell {
          min-height: 100dvh;
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
          box-sizing: border-box;
          background:
            radial-gradient(65% 55% at 15% 10%, rgba(14, 165, 233, 0.08) 0%, transparent 70%),
            radial-gradient(60% 50% at 85% 90%, rgba(2, 132, 199, 0.07) 0%, transparent 70%),
            #f4f8fc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Bengali", Roboto, sans-serif;
          color: #0f172a;
        }
        .oxp-err-card {
          width: 100%;
          max-width: 448px;
          background: rgba(255, 255, 255, 0.96);
          border-radius: 24px;
          border: 1px solid rgba(203, 213, 225, 0.72);
          box-shadow:
            0 24px 60px -16px rgba(15, 23, 42, 0.11),
            0 6px 20px -4px rgba(2, 132, 199, 0.06);
          overflow: hidden;
        }
        .oxp-err-topbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 14px 22px;
          border-bottom: 1px solid #f1f5f9;
          background: linear-gradient(180deg, #fafcff 0%, #ffffff 100%);
        }
        .oxp-err-brand {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          font-size: 13px;
          font-weight: 700;
          color: #0f172a;
          letter-spacing: -0.01em;
        }
        .oxp-err-status {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 11px;
          font-weight: 600;
          padding: 4px 10px;
          border-radius: 9999px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #475569;
        }
        .oxp-err-body {
          padding: 28px 26px 24px;
          text-align: center;
        }
        .oxp-err-icon-wrap {
          width: 58px;
          height: 58px;
          margin: 0 auto 18px;
          border-radius: 18px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: linear-gradient(135deg, #eff8ff 0%, #e0f2fe 100%);
          border: 1px solid rgba(125, 211, 252, 0.55);
          box-shadow: 0 10px 24px -8px rgba(2, 132, 199, 0.24);
          color: #0284c7;
        }
        .oxp-err-title {
          margin: 0 0 8px;
          font-size: 20px;
          font-weight: 700;
          line-height: 1.35;
          letter-spacing: -0.015em;
          color: #0f172a;
        }
        .oxp-err-desc {
          margin: 0 0 24px;
          font-size: 13.75px;
          line-height: 1.65;
          color: #475569;
        }
        .oxp-err-actions {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .oxp-err-btn-primary {
          width: 100%;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          padding: 12px 18px;
          border-radius: 13px;
          border: none;
          background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%);
          color: #ffffff;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 8px 20px -6px rgba(2, 132, 199, 0.45);
          transition: transform 150ms ease, box-shadow 150ms ease, opacity 150ms ease;
        }
        .oxp-err-btn-primary:hover:not(:disabled) {
          transform: translateY(-1px);
          box-shadow: 0 12px 24px -6px rgba(2, 132, 199, 0.52);
        }
        .oxp-err-btn-primary:active:not(:disabled) {
          transform: translateY(0);
        }
        .oxp-err-btn-primary:disabled {
          opacity: 0.7;
          cursor: wait;
        }
        .oxp-err-row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 10px;
        }
        .oxp-err-btn-secondary {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          padding: 11px 12px;
          border-radius: 12px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #1e293b;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          transition: background-color 150ms ease, border-color 150ms ease;
        }
        .oxp-err-btn-secondary:hover:not(:disabled) {
          background: #f1f5f9;
          border-color: #cbd5e1;
        }
        .oxp-err-btn-secondary:disabled {
          opacity: 0.65;
          cursor: wait;
        }
        .oxp-err-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
          padding: 12px 22px;
          border-top: 1px solid #f1f5f9;
          background: #fafcff;
          font-size: 11.5px;
          color: #64748b;
        }
        .oxp-err-ref {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 3px 8px;
          border-radius: 8px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          color: #475569;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11px;
          cursor: pointer;
        }
        .oxp-err-ref:hover {
          border-color: #cbd5e1;
          color: #0f172a;
        }
        @media (max-width: 420px) {
          .oxp-err-row {
            grid-template-columns: 1fr;
          }
          .oxp-err-body {
            padding: 24px 20px 20px;
          }
        }
      `}</style>

      <div className="oxp-err-card">
        {/* Brand & Connection Status Header */}
        <div className="oxp-err-topbar">
          <div className="oxp-err-brand">
            {!logoFailed ? (
              <img
                src="/images/Oxpecker_icon.png"
                alt="Oxpecker AI"
                width={20}
                height={20}
                onError={() => setLogoFailed(true)}
                style={{ width: 20, height: 20, objectFit: "contain", borderRadius: 4 }}
              />
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0284c7" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            )}
            <span>Oxpecker AI</span>
          </div>

          <span className="oxp-err-status">
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: "9999px",
                backgroundColor: isOnline ? "#10b981" : "#f59e0b",
                display: "inline-block",
              }}
            />
            {isOnline ? "সংযোগ সচল" : "অফলাইন"}
          </span>
        </div>

        {/* Main Message & Recovery Actions */}
        <div className="oxp-err-body">
          <div className="oxp-err-icon-wrap" aria-hidden="true">
            {isOnline ? (
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
                <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                <path d="M16 16h5v5" />
              </svg>
            ) : (
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#d97706" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <line x1="2" y1="2" x2="22" y2="22" />
                <path d="M8.5 16.5a5 5 0 0 1 7 0" />
                <path d="M2 8.82a15 15 0 0 1 4.17-2.65" />
                <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76" />
                <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68" />
                <path d="M5 12.86a10 10 0 0 1 5.17-2.8" />
                <line x1="12" y1="20" x2="12.01" y2="20" />
              </svg>
            )}
          </div>

          <h1 className="oxp-err-title">
            {isOnline
              ? "পৃষ্ঠাটি সাময়িকভাবে লোড করা যায়নি"
              : "ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে"}
          </h1>

          <p className="oxp-err-desc">
            {isOnline
              ? "নতুন সিস্টেম আপডেট বা পুরনো ব্রাউজার ক্যাশের কারণে এটি হতে পারে। নিচের বাটনে ক্লিক করে মুহূর্তেই ঠিক করে নিন।"
              : "আপনার ডিভাইসের ওয়াই-ফাই বা মোবাইল ডেটা সংযোগ পরীক্ষা করে পুনরায় চেষ্টা করুন।"}
          </p>

          <div className="oxp-err-actions">
            <button
              type="button"
              disabled={isRetrying || isResetting}
              onClick={() => void handleRetry()}
              className="oxp-err-btn-primary"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
                <path d="M21 3v5h-5" />
              </svg>
              <span>{isRetrying ? "লোড হচ্ছে..." : "আবার চেষ্টা করুন"}</span>
            </button>

            <div
              className={showHomeButton ? "oxp-err-row" : undefined}
              style={showHomeButton ? undefined : { display: "grid", gridTemplateColumns: "1fr" }}
            >
              {showHomeButton && (
                <button
                  type="button"
                  disabled={isResetting}
                  onClick={handleGoHome}
                  className="oxp-err-btn-secondary"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                    <polyline points="9 22 9 12 15 12 15 22" />
                  </svg>
                  <span>হোম পেজ</span>
                </button>
              )}

              <button
                type="button"
                disabled={isResetting}
                onClick={() => void handleResetCacheAndReload()}
                className="oxp-err-btn-secondary"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 6h18" />
                  <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                  <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                </svg>
                <span>{isResetting ? "রিসেট হচ্ছে..." : "ক্যাশ ও সেশন রিসেট"}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Security Assurance & Error Digest Reference Footer */}
        <div className="oxp-err-footer">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <path d="m9 12 2 2 4-4" />
            </svg>
            <span>আপনার তথ্য সম্পূর্ণ সুরক্ষিত রয়েছে</span>
          </span>

          {error?.digest ? (
            <button
              type="button"
              onClick={() => void handleCopyDigest()}
              className="oxp-err-ref"
              title="Copy Support Reference ID"
            >
              <span>{copiedDigest ? "কপি হয়েছে" : `Ref: ${error.digest.slice(0, 10)}`}</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
