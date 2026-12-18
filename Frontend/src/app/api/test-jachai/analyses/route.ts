import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/server-auth";
import { apiError, apiSuccess, logRequest, mapServiceError } from "@/lib/test-jachai/api";
import { listAnalysesForUser } from "@/lib/test-jachai/server";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) {
    return apiError("UNAUTHORIZED", "আগে লগইন করুন।", 401);
  }
  try {
    const { searchParams } = new URL(request.url);
    const savedOnly = searchParams.get("saved") === "1" || searchParams.get("savedOnly") === "true";
    const rawLimit = Number(searchParams.get("limit") || 20);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.trunc(rawLimit))) : 20;
    const analyses = await listAnalysesForUser(user.id, { savedOnly, limit });
    logRequest({ route: "analyses.list", requestId, userId: user.id, status: "ok", startedAt, count: analyses.length });
    return apiSuccess({ analyses });
  } catch (err) {
    return mapServiceError(err);
  }
}
