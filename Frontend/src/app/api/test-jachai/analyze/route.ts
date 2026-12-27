import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/server-auth";
import { apiError, apiSuccess, enforceRateLimit, logRequest, mapServiceError } from "@/lib/test-jachai/api";
import { analyzePrescriptionForUser } from "@/lib/test-jachai/server";
import { TestJachaiValidationError, validateAnalyzeInput, type AnalyzeInput } from "@/lib/test-jachai/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY_BYTES = 22 * 1024 * 1024;

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) {
    logRequest({ route: "analyze", requestId, status: "unauthorized", startedAt });
    return apiError("UNAUTHORIZED", "প্রেসক্রিপশন বিশ্লেষণ করতে আগে লগইন করুন।", 401);
  }

  const limited = enforceRateLimit(request, "test-jachai:analyze", user.id, 20, 60_000);
  if (limited) {
    logRequest({ route: "analyze", requestId, userId: user.id, status: "rate_limited", startedAt });
    return limited;
  }

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > MAX_BODY_BYTES + 256 * 1024) {
      return apiError("FILE_TOO_LARGE", "ফাইলটি ১৫ MB-এর মধ্যে হতে হবে।", 413);
    }

    let rawInput: Record<string, unknown> = {};
    let hasImage = false;

    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("multipart/form-data")) {
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return apiError("INVALID_INPUT", "ফর্ম ডেটা পড়া যায়নি। আবার চেষ্টা করুন।", 400);
      }
      const consent = form.get("consent");
      if (consent !== null && String(consent).toLowerCase() === "false") {
        return apiError("CONSENT_REQUIRED", "বিশ্লেষণের জন্য সম্মতি প্রয়োজন।", 400);
      }
      const uploaded = form.get("image") || form.get("file");
      if (uploaded && typeof uploaded !== "string" && typeof uploaded.arrayBuffer === "function") {
        const file = uploaded as File;
        const buffer = Buffer.from(await file.arrayBuffer());
        if (buffer.length > 15 * 1024 * 1024) {
          return apiError("FILE_TOO_LARGE", "ফাইলটি ১৫ MB-এর মধ্যে হতে হবে।", 413);
        }
        if (buffer.length === 0) {
          return apiError("INVALID_INPUT", "খালি ফাইল আপলোড করা যাবে না।", 422);
        }
        rawInput.imageBase64 = `data:${file.type || "application/octet-stream"};base64,${buffer.toString("base64")}`;
        rawInput.mimeType = file.type || "";
        rawInput.fileName = file.name || "prescription";
        hasImage = true;
      }
      for (const key of ["rawText", "patientSex", "chiefComplaint", "diagnosis", "documentId", "patientAge", "medicines"]) {
        const value = form.get(key);
        if (typeof value === "string" && value.trim()) {
          if (key === "medicines") {
            try {
              rawInput.medicines = JSON.parse(value);
            } catch {
              return apiError("INVALID_INPUT", "medicines ফিল্ডে বৈধ JSON দিন।", 422);
            }
          } else {
            rawInput[key] = value;
          }
        }
      }
    } else {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return apiError("INVALID_JSON", "অনুরোধে বৈধ JSON দেওয়া হয়নি।", 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return apiError("INVALID_INPUT", "অনুরোধে একটি JSON অবজেক্ট দিন।", 422);
      }
      rawInput = body as Record<string, unknown>;
      if (rawInput.consent === false) {
        return apiError("CONSENT_REQUIRED", "বিশ্লেষণের জন্য সম্মতি প্রয়োজন।", 400);
      }
      hasImage = typeof rawInput.imageBase64 === "string" && rawInput.imageBase64.length > 0;
    }

    let input: AnalyzeInput;
    try {
      input = validateAnalyzeInput(rawInput);
    } catch (err) {
      const message = err instanceof TestJachaiValidationError ? err.message : "Invalid request.";
      logRequest({ route: "analyze", requestId, userId: user.id, status: "invalid_input", startedAt, hasImage });
      return apiError("INVALID_INPUT", message, 422);
    }

    const analysis = await analyzePrescriptionForUser({ userId: user.id, input });
    logRequest({
      route: "analyze",
      requestId,
      userId: user.id,
      status: "ok",
      startedAt,
      hasImage,
      tests: analysis.tests.length,
      emergency: analysis.emergencyFlag,
      persisted: analysis.persisted !== false,
    });
    return apiSuccess(analysis, 200);
  } catch (err) {
    const response = mapServiceError(err);
    logRequest({
      route: "analyze",
      requestId,
      userId: user.id,
      status: `error_${response.status}`,
      startedAt,
    });
    return response;
  }
}
