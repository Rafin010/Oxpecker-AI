import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/rate-limit";
import { TestJachaiServiceError } from "./server";
import { TestJachaiValidationError } from "./types";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
};

export function apiSuccess<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ success: true, data }, { status, headers: NO_STORE_HEADERS });
}

export function apiError(
  code: string,
  message: string,
  status: number,
  details?: unknown,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message, ...(details !== undefined ? { details } : {}) } },
    { status, headers: { ...NO_STORE_HEADERS, ...(extraHeaders || {}) } }
  );
}

export function mapServiceError(err: unknown): NextResponse {
  if (err instanceof TestJachaiServiceError) {
    return apiError(err.code, err.message, err.status);
  }
  if (err instanceof TestJachaiValidationError) {
    return apiError("INVALID_INPUT", err.message, 422);
  }
  return apiError("INTERNAL_ERROR", "কিছু একটা ভুল হয়েছে। একটু পরে আবার চেষ্টা করুন।", 500);
}

// In-memory sliding window limiter (per process), keyed by namespace + user/ip.
const buckets = new Map<string, { count: number; resetAt: number }>();

export function enforceRateLimit(
  request: Request,
  namespace: string,
  identity: string,
  maxRequests = 20,
  windowMs = 60_000
): NextResponse | null {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [key, value] of buckets.entries()) {
      if (now > value.resetAt) buckets.delete(key);
    }
  }
  const key = `${namespace}:${identity || getClientIp(request)}`;
  const current = buckets.get(key);
  if (!current || now > current.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  current.count += 1;
  if (current.count > maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    return apiError(
      "RATE_LIMITED",
      `অনেক বেশি অনুরোধ এসেছে। ${retryAfterSec} সেকেন্ড পরে আবার চেষ্টা করুন।`,
      429,
      undefined,
      { "Retry-After": String(retryAfterSec) }
    );
  }
  return null;
}

/** Structured request log — never includes images, OCR text, or clinical content. */
export function logRequest(event: {
  route: string;
  requestId: string;
  userId?: string;
  status: string;
  startedAt: number;
  [key: string]: unknown;
}): void {
  const { startedAt, ...rest } = event;
  console.info(
    JSON.stringify({
      scope: "test-jachai",
      ...rest,
      durationMs: Date.now() - startedAt,
    })
  );
}
