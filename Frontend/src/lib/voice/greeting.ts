/**
 * The call opener is generated from live context. This module decides only
 * which context to pass along; it does not contain conversational reply text.
 */
import type { VoiceLang } from "./session-store";
import { askBrainJson } from "./brain";
import { sanitizeSpokenReply } from "./conversation";

export interface GreetingContext {
  /** Logged-in patient's display name (null when unknown). */
  patientName: string | null;
  /** Server memory: number of earlier calls by this caller. */
  serverSessionsBefore: number;
  /** Client memory: the browser has opened voice before (survives server restarts). */
  clientSeenBefore: boolean;
  /** Milliseconds since the previous call started (null when none). */
  sincePreviousMs: number | null;
  /** Previous call's unfinished problem (null when none / none recent). */
  carryOverSummary: string | null;
  previousSpeciality: string | null;
  /** The previous call ended in a completed booking (nothing to continue). */
  previousBooked: boolean;
  /** Milliseconds that count as "re-opened recently". */
  reopenWindowMs: number;
}

export interface Greeting {
  lang: VoiceLang;
  /** True when the previous problem is offered for continuation. */
  carriesOver: boolean;
  kind: "first" | "returning" | "reopened" | "continue";
}

export interface GeneratedGreeting {
  text: string;
  provider: string;
  ms: number;
}

/** Generate a natural, caller-aware opening. It is not a rotated canned line. */
export async function generateNaturalGreeting(ctx: GreetingContext): Promise<GeneratedGreeting | null> {
  const firstName = cleanFirstName(ctx.patientName);
  const name = firstName && /[\u0980-\u09FF]/.test(firstName) ? firstName : null;
  const recent = ctx.sincePreviousMs != null && ctx.sincePreviousMs <= ctx.reopenWindowMs;
  const canContinue = recent && ctx.carryOverSummary && !ctx.previousBooked && sameScript(ctx.carryOverSummary, "bn");
  const summary = canContinue ? brief(sanitizeSpokenReply(ctx.carryOverSummary!, { clamp: false })) : null;
  const situation = summary
    ? `They recently discussed: ${summary}. Naturally ask whether they want to continue or talk about something else.`
    : recent
      ? "They just reopened the call. Acknowledge them briefly and let them continue."
      : ctx.serverSessionsBefore > 0 || ctx.clientSeenBefore
        ? "This is a returning caller. Greet them warmly without repeating an introduction."
        : "This is a new caller. Start warmly and invite them to speak. Do not introduce the assistant or mention doctors unless the caller has raised that topic.";
  const result = await askBrainJson<{ greeting?: string }>(
    [
      {
        role: "system",
        content: [
          "Write one natural opening line for a real phone conversation with a person in Bangladesh.",
          "Use conversational Bengali in Bengali script only. Sound warm, calm, and ordinary, not like a scripted service announcement or newsreader.",
          "Do not say the assistant's name, describe the assistant, say you are not a doctor, list services, diagnose, or give medical advice.",
          "Use the caller's first name only if it fits naturally. Keep the line brief, usually one sentence.",
          "Return only JSON: {\"greeting\": string}.",
        ].join(" "),
      },
      {
        role: "user",
        content: `${situation}${name ? ` Caller name: ${name}.` : ""}`,
      },
    ],
    { maxTokens: 80, timeoutMs: 3000 }
  );
  const raw = typeof result?.json.greeting === "string" ? result.json.greeting.trim() : "";
  const text = sanitizeSpokenReply(raw, { clamp: false });
  const words = text.split(/\s+/).filter(Boolean);
  if (!result || !/[\u0980-\u09FF]/.test(text) || /[A-Za-z]/.test(text) || words.length > 22) return null;
  return { text, provider: result.provider, ms: result.ms };
}

/** A plausible first name: one word, letters only, not too long. */
export function cleanFirstName(name: string | null): string | null {
  if (!name) return null;
  const first = name.trim().split(/\s+/)[0] || "";
  const ok = first.length <= 18 && /^[\u0980-\u09FF\p{L}.'-]+$/u.test(first) && /\p{L}/u.test(first);
  return ok ? first : null;
}

/** Shorten a carried-over summary so the greeting stays brief. */
function brief(summary: string, maxWords = 12): string {
  const s = summary.replace(/\s+/g, " ").trim();
  const words = s.split(" ");
  if (words.length <= maxWords) return s.replace(/[।.?!,]+$/, "");
  return words.slice(0, maxWords).join(" ") + "…";
}

/**
 * A carried-over summary must be in the language of the greeting, otherwise the
 * caller hears a Bengali sentence quoting an English fragment (and the TTS voice
 * picks the wrong language for half of it).
 */
function sameScript(text: string, lang: VoiceLang): boolean {
  const bn = (text.match(/[\u0980-\u09FF]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (bn === 0 && latin === 0) return false;
  return lang === "bn" ? bn >= latin : latin >= bn;
}

export function buildGreeting(ctx: GreetingContext): Greeting {
  const lang: VoiceLang = "bn";
  const recent = ctx.sincePreviousMs != null && ctx.sincePreviousMs <= ctx.reopenWindowMs;

  // Context only: all spoken content is generated by generateNaturalGreeting.
  if (recent && ctx.carryOverSummary && !ctx.previousBooked && sameScript(ctx.carryOverSummary, lang)) {
    return { lang, carriesOver: true, kind: "continue" };
  }
  if (recent) {
    return { lang, carriesOver: false, kind: "reopened" };
  }
  const returning = ctx.serverSessionsBefore > 0 || ctx.clientSeenBefore;
  return { lang, carriesOver: false, kind: returning ? "returning" : "first" };
}
