import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/server-auth";
import { apiError, apiSuccess, logRequest, mapServiceError } from "@/lib/test-jachai/api";
import { getOwnedAnalysis, updateAnalysisSelection } from "@/lib/test-jachai/server";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) return apiError("UNAUTHORIZED", "আগে লগইন করুন।", 401);

  try {
    const { id } = await context.params;
    const analysis = await getOwnedAnalysis(user.id, id);
    logRequest({ route: "analyses.get", requestId, userId: user.id, status: "ok", startedAt });
    return apiSuccess(analysis);
  } catch (err) {
    const response = mapServiceError(err);
    logRequest({ route: "analyses.get", requestId, userId: user.id, status: `error_${response.status}`, startedAt });
    return response;
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) return apiError("UNAUTHORIZED", "আগে লগইন করুন।", 401);

  try {
    const { id } = await context.params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError("INVALID_JSON", "অনুরোধে বৈধ JSON দেওয়া হয়নি।", 400);
    }
    const analysis = await updateAnalysisSelection(user.id, id, body);
    logRequest({
      route: "analyses.selection",
      requestId,
      userId: user.id,
      status: "ok",
      startedAt,
      included: analysis.includedTestIds.length,
    });
    return apiSuccess(analysis);
  } catch (err) {
    const response = mapServiceError(err);
    logRequest({ route: "analyses.selection", requestId, userId: user.id, status: `error_${response.status}`, startedAt });
    return response;
  }
}
