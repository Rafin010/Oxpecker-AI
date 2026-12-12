import { NextRequest, NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/server-auth";
import { isVoiceAssistantEnabled } from "@/lib/voice/flags";
import { liveSystemInstruction } from "@/lib/voice/conversation";
import { getVoiceSession } from "@/lib/voice/session-store";

export const dynamic = "force-dynamic";

/** Private config handoff used only by the same-origin /live WebSocket bridge. */
export async function GET(request: NextRequest) {
  if (!isVoiceAssistantEnabled()) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const auth = await requireSessionUser(request);
  if (auth.error) return auth.error;
  const id = request.nextUrl.searchParams.get("sessionId") || "";
  const session = getVoiceSession(id);
  if (!session || session.ended || session.userId !== auth.user.id) {
    return NextResponse.json({ error: "Voice session is unavailable." }, { status: 410 });
  }
  if (!process.env.GEMINI_API_KEY) {
    return NextResponse.json({ error: "GEMINI_API_KEY_NOT_CONFIGURED" }, { status: 503 });
  }
  return NextResponse.json(
    { systemInstruction: liveSystemInstruction(session) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
