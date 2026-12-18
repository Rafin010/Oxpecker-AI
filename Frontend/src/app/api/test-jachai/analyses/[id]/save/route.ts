import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { getSessionUser } from "@/lib/server-auth";
import { apiError, apiSuccess, logRequest, mapServiceError } from "@/lib/test-jachai/api";
import { saveAnalysisToHealthId } from "@/lib/test-jachai/server";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = Date.now();
  const requestId = randomUUID().slice(0, 12);
  const user = await getSessionUser(request);
  if (!user) return apiError("UNAUTHORIZED", "Health ID-তে সংরক্ষণ করতে আগে লগইন করুন।", 401);

  try {
    const { id } = await context.params;
    let body: Record<string, unknown> = {};
    try {
      const text = await request.text();
      if (text.trim()) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
      }
    } catch {
      return apiError("INVALID_JSON", "অনুরোধে বৈধ JSON দেওয়া হয়নি।", 400);
    }

    const analysis = await saveAnalysisToHealthId(user.id, id, {
      includedTestIds: body.includedTestIds,
      healthPassCardId: typeof body.healthPassCardId === "string" ? body.healthPassCardId : undefined,
      userName: user.name,
    });
    logRequest({
      route: "analyses.save",
      requestId,
      userId: user.id,
      status: "ok",
      startedAt,
      healthPassCardId: analysis.healthPassCardId,
    });
    return apiSuccess(analysis);
  } catch (err) {
    const response = mapServiceError(err);
    logRequest({ route: "analyses.save", requestId, userId: user.id, status: `error_${response.status}`, startedAt });
    return response;
  }
}
