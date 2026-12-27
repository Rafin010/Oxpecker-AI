import { NextRequest, NextResponse } from "next/server";
import { isVoiceAssistantEnabled } from "@/lib/voice/flags";
import { isAnyTtsConfigured, synthesizeWithFallback } from "@/lib/voice/tts-provider";
import { brainProviderChain } from "@/lib/voice/brain";
import { nearestKnownBangladeshAreaLabel } from "@/lib/voice/doctor-search";
import {
  checkDailyCaps,
  createVoiceSession,
  getVoiceMemory,
  VOICE_REOPEN_WINDOW_MS,
} from "@/lib/voice/session-store";
import { buildGreeting, generateNaturalGreeting } from "@/lib/voice/greeting";
import { recordTtsChars, VOICE_LIMITS } from "@/lib/voice/limits";
import { VOICE_SAFETY_LINE } from "@/lib/voice/phrases";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { requireSessionUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

/**
 * POST /api/ai/voice/session — start a voice call.
 *
 * The greeting is generated from live caller/session context (see greeting.ts).
 * It never introduces the product or recites a fixed medical disclaimer.
 *
 * The greeting's audio is returned in the SAME response (base64 MP3) so the
 * assistant starts speaking without a second round trip.
 * Fails gracefully (in Bengali) when the feature is off, Azure Speech is not
 * configured, or a daily cap has been reached. No session is created in
 * those cases (limits fail closed for cost).
 */
export async function POST(req: NextRequest) {
  if (!isVoiceAssistantEnabled()) {
    return NextResponse.json({ enabled: false, error: "ভয়েস সেবা এখন বন্ধ আছে।" }, { status: 404 });
  }

  // Max 3 call starts per minute per IP (Limits Prompt §5).
  const limited = checkRateLimit(req, "voice-session-start", VOICE_LIMITS.callStartsPerMinute, 60_000);
  if (limited) return limited;

  const auth = await requireSessionUser(req);
  if (auth.error) return auth.error;
  const { user } = auth;

  const body = await req.json().catch(() => ({}));
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  // Native Live Audio owns the entire audio path for this call. Do not create
  // a greeting with the legacy batch TTS providers before opening the socket.
  if (body?.liveEngine === true) {
    if (!process.env.GEMINI_API_KEY) {
      console.error("[Oxpecker Voice] code=GEMINI_LIVE_KEY_NOT_CONFIGURED");
      return NextResponse.json(
        { enabled: true, configured: false, error: "লাইভ ভয়েস এখন চালু নেই। GEMINI_API_KEY সেট করে আবার চেষ্টা করুন।", code: "GEMINI_LIVE_KEY_NOT_CONFIGURED" },
        { status: 503 }
      );
    }
    const ip = getClientIp(req);
    const capMessage = checkDailyCaps(user.id || ip, ip);
    if (capMessage) return NextResponse.json({ enabled: true, configured: true, error: capMessage }, { status: 429 });

    const patientName = typeof body?.patientName === "string" ? body.patientName : user.name || "Patient";
    const conversationId = typeof body?.conversationId === "string" && body.conversationId.length <= 160
      ? body.conversationId.trim() || null
      : null;
    const conversationHistory = Array.isArray(body?.conversationHistory)
      ? body.conversationHistory
          .filter((item: unknown): item is { role: string; content: string } =>
            !!item && typeof item === "object" &&
            ((item as { role?: unknown }).role === "user" || (item as { role?: unknown }).role === "assistant") &&
            typeof (item as { content?: unknown }).content === "string")
          .slice(-12)
          .map((item: { role: string; content: string }) => ({
            role: item.role === "assistant" ? "assistant" as const : "user" as const,
            text: item.content.replace(/^\|MODE:[^|]+\|/, "").trim().slice(0, 2000),
          }))
          .filter((item: { text: string }) => item.text.length > 0)
      : [];
    const session = createVoiceSession({
      userId: user.id,
      conversationId,
      ip,
      organizationId: user.organizationId || "org-default",
      patientName,
      phone: typeof body?.phone === "string" ? body.phone : null,
      consentToStoreTranscript: body?.consentToStoreTranscript === true,
      userLat: num(body?.lat),
      userLng: num(body?.lng),
      trackMemory: false,
    });
    if (session.userLat != null && session.userLng != null) {
      session.locationText =
        typeof body?.locationText === "string" && body.locationText.trim()
          ? body.locationText.trim().slice(0, 80)
          : nearestKnownBangladeshAreaLabel(session.userLat, session.userLng);
    }
    session.lang = "bn";
    session.transcript.push(...conversationHistory);
    console.info(`[Oxpecker Voice] session session=${session.id} engine=gemini-live model=gemini-3.1-flash-live-preview voice=Aoede thread=${conversationId ? "bound" : "none"} history=${conversationHistory.length}`);
    return NextResponse.json(
      {
        enabled: true,
        configured: true,
        sessionId: session.id,
        startedAt: session.startedAt,
        locationShared: session.userLat != null && session.userLng != null,
        locationLabel: session.locationText,
        greeting: "",
        greetingKind: "live",
        limits: { maxSessionSeconds: VOICE_LIMITS.maxSessionSeconds, warnAtSeconds: VOICE_LIMITS.warnAtSeconds },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isAnyTtsConfigured()) {
    return NextResponse.json(
      {
        enabled: true,
        configured: false,
        error: "দুঃখিত, ভয়েস সেবা এখনো চালু হয়নি। নিচে লিখে কথা বলুন, আমি সাহায্য করছি।",
      },
      { status: 503 }
    );
  }
  if (brainProviderChain().length === 0) {
    console.error("[Oxpecker Voice] code=VOICE_GREETING_NO_BRAIN_PROVIDER");
    return NextResponse.json(
      { enabled: true, configured: true, error: "এখন উত্তর তৈরি করা যাচ্ছে না। একটু পরে আবার কল করুন।", code: "VOICE_GREETING_NO_BRAIN_PROVIDER" },
      { status: 503 }
    );
  }

  const ip = getClientIp(req);
  const capMessage = checkDailyCaps(user.id || ip, ip);
  if (capMessage) {
    return NextResponse.json({ enabled: true, configured: true, error: capMessage }, { status: 429 });
  }

  // Read the caller's history BEFORE creating the session (creation updates it).
  const now = Date.now();
  const memory = getVoiceMemory(user.id);
  const clientLastAt = num(body?.lastVoiceOpenedAt);
  const serverSince = memory ? now - memory.lastStartedAt : null;
  const clientSince = clientLastAt != null && clientLastAt <= now ? now - clientLastAt : null;
  // Prefer server memory for "how long ago"; fall back to the client's clock.
  const sincePreviousMs = serverSince ?? clientSince;

  const patientName =
    typeof body?.patientName === "string" ? body.patientName : user.name || "Patient";
  const phone = typeof body?.phone === "string" ? body.phone : null;
  const greetingContext = {
    patientName: patientName === "Patient" ? null : patientName,
    serverSessionsBefore: memory ? memory.sessions : 0,
    clientSeenBefore: body?.voiceSeenBefore === true,
    sincePreviousMs,
    carryOverSummary: memory?.lastSummary || null,
    previousSpeciality: memory?.lastSpeciality || null,
    previousBooked: Boolean(memory?.lastBooked),
    reopenWindowMs: VOICE_REOPEN_WINDOW_MS,
  };
  const greeting = buildGreeting(greetingContext);
  const generated = await generateNaturalGreeting(greetingContext);
  if (!generated) {
    console.error("[Oxpecker Voice] code=VOICE_GREETING_GENERATION_FAILED");
    return NextResponse.json(
      { enabled: true, configured: true, error: "এখন উত্তর তৈরি করা যাচ্ছে না। একটু পরে আবার কল করুন।", code: "VOICE_GREETING_GENERATION_FAILED" },
      { status: 503 }
    );
  }
  const session = createVoiceSession({
    userId: user.id,
    ip,
    organizationId: user.organizationId || "org-default",
    patientName,
    phone,
    consentToStoreTranscript: body?.consentToStoreTranscript === true,
    userLat: num(body?.lat),
    userLng: num(body?.lng),
  });

  session.lang = "bn";
  session.transcript.push({ role: "assistant", text: generated.text });

  // Continue an unfinished conversation: carry its context into this call.
  if (greeting.carriesOver && memory) {
    session.symptomSummary = memory.lastSummary;
    session.speciality = memory.lastSpeciality;
    session.carriedOver = true;
  }

  // Synthesize the greeting now and ship it with the session (saves a round trip).
  const t0 = Date.now();
  let audio: string | null = null;
  let audioType: string | null = null;
  let ttsProvider: string | null = null;
  try {
    const spoken = await synthesizeWithFallback(generated.text);
    audio = spoken.audio.toString("base64");
    audioType = spoken.contentType;
    ttsProvider = spoken.provider;
    recordTtsChars(session.usage, spoken.provider, generated.text.length);
    session.usage.dataBytes += spoken.audio.length;
  } catch (error) {
    audio = null;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[Oxpecker Voice] code=SESSION_GREETING_TTS_FAILED session=${session.id} reason=${message}`);
  }
  const ttsMs = Date.now() - t0;
  console.info(
    `[Oxpecker Voice] session session=${session.id} greeting=${greeting.kind} brainProvider=${generated.provider} brainMs=${generated.ms} ttsMs=${ttsMs} audio=${audio ? "ok" : "none"} provider=${ttsProvider || "none"}`
  );

  return NextResponse.json(
    {
      enabled: true,
      configured: true,
      sessionId: session.id,
      // The authoritative clock: the client counts from THIS instant, so the
      // header timer and the server's own limit can never disagree.
      startedAt: session.startedAt,
      greeting: generated.text,
      greetingKind: greeting.kind,
      safetyLine: VOICE_SAFETY_LINE,
      limits: { maxSessionSeconds: VOICE_LIMITS.maxSessionSeconds, warnAtSeconds: VOICE_LIMITS.warnAtSeconds },
      audio,
      // The MIME type that matches the bytes above. Gemini returns a WAV and
      // Azure an MP3, and the client must label the blob correctly or the
      // browser refuses to play it.
      audioType,
      ttsProvider,
    },
    { headers: { "Server-Timing": `tts;dur=${ttsMs}`, "Cache-Control": "no-store" } }
  );
}
