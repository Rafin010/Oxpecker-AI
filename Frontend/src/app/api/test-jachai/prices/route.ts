import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/server-auth";
import { apiError, apiSuccess, logRequest, mapServiceError } from "@/lib/test-jachai/api";
import { loadVerifiedPriceRows, upsertPriceRow, validatePriceRowInput } from "@/lib/test-jachai/server";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) return apiError("UNAUTHORIZED", "আগে লগইন করুন।", 401);

  try {
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get("q") || "").slice(0, 120);
    const prices = await loadVerifiedPriceRows(q);
    logRequest({ route: "prices.list", requestId, userId: user.id, status: "ok", startedAt, count: prices.length });
    return apiSuccess({ prices });
  } catch (err) {
    return mapServiceError(err);
  }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) return apiError("UNAUTHORIZED", "আগে লগইন করুন।", 401);
  if (user.role !== "admin") {
    logRequest({ route: "prices.create", requestId, userId: user.id, status: "forbidden", startedAt });
    return apiError("FORBIDDEN", "শুধু অ্যাডমিন যাচাইকৃত দাম যোগ করতে পারবেন।", 403);
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError("INVALID_JSON", "অনুরোধে বৈধ JSON দেওয়া হয়নি।", 400);
    }
    const input = validatePriceRowInput(body);
    const row = await upsertPriceRow(input);
    logRequest({ route: "prices.create", requestId, userId: user.id, status: "ok", startedAt, code: row.code });
    return apiSuccess(
      {
        code: row.code,
        nameEn: row.nameEn,
        nameBn: row.nameBn,
        department: row.department,
        minPriceBdt: row.minPriceBdt,
        maxPriceBdt: row.maxPriceBdt,
        sourceName: row.sourceName,
      },
      201
    );
  } catch (err) {
    const response = mapServiceError(err);
    logRequest({ route: "prices.create", requestId, userId: user.id, status: `error_${response.status}`, startedAt });
    return response;
  }
}
