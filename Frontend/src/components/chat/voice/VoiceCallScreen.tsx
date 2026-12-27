"use client";
/**
 * Same-page phone call backed by Gemini Live Native Audio.
 * The mic streams 16 kHz PCM over one authenticated WebSocket; native 24 kHz
 * PCM output is scheduled gaplessly. No browser speech synthesis or batch TTS
 * is used by the live call.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Loader2, MapPin, Mic, MicOff, PhoneOff, Volume1, Volume2, VolumeX, WifiOff } from "lucide-react";
import { FaPhoneIcon } from "@/components/icons/FaPhoneIcon";
import { useAuth } from "@/context/AuthContext";
import { useChatHistory } from "@/context/ChatHistoryContext";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { useGeminiLive, type LiveDoctorOption } from "./useGeminiLive";
import { useVoiceAudio, b64ToBlob, type PlayOutcome } from "./useVoiceAudio";
import { useSpeechToText } from "../VoiceInput";
import { VoiceWaveform } from "./VoiceWaveform";
import { VoicePopup } from "./VoicePopup";
import {
  VOICE_CLOSING,
  VOICE_LINES,
  VOICE_MUTED,
  VOICE_SAFETY_LINE,
  VOICE_TIME_UP,
  VOICE_TIME_WARNING,
  VOICE_WORKING,
  type Line,
} from "@/lib/voice/phrases";

export type VoicePhase = "connecting" | "listening" | "thinking" | "speaking" | "emergency" | "done" | "error";

export interface VoiceSlipData {
  appointmentId: string;
  reference: string;
  patientName: string;
  healthId: string | null;
  doctorName: string;
  speciality: string;
  hospital: string;
  location: string;
  fee: number;
  slotLabel: string;
  slotPublished: boolean;
}

type ErrorKind = "mic-denied" | "mic-unavailable" | "unsupported" | "service" | "network";
interface ErrorInfo {
  kind: ErrorKind;
  title: string;
  detail: string;
}

/** Where a spoken line's audio comes from: a stream URL, inline base64, or neither. */
type SpokenMedia = { audio?: string | null; url?: string | null; audioType?: string | null } | null;

/**
 * A short beat between the join cue and the first spoken word, so the cue's
 * attack is not masked by the greeting. Long enough to read as intentional,
 * short enough that it is not felt as connection latency.
 */
const MIC_ERROR: Record<"denied" | "unavailable" | "unsupported", ErrorInfo> = {
  denied: {
    kind: "mic-denied",
    title: "মাইক্রোফোনের অনুমতি দেওয়া হয়নি।",
    detail:
      "আমি আপনার কথা শুনতে পারছি না। ব্রাউজারের ঠিকানা বারের পাশে থাকা ক্যামেরা/মাইক্রোফোন আইকনে ক্লিক করে মাইক্রোফোন “Allow” করুন, তারপর নিচের বোতামে আবার চেষ্টা করুন।",
  },
  unavailable: {
    kind: "mic-unavailable",
    title: "মাইক্রোফোন পাওয়া যাচ্ছে না।",
    detail:
      "অন্য কোনো অ্যাপ মাইক্রোফোন ব্যবহার করছে কি না দেখুন, অথবা এই ডিভাইসে মাইক্রোফোন আছে কি না নিশ্চিত করুন।",
  },
  unsupported: {
    kind: "unsupported",
    title: "এই ব্রাউজারে ভয়েস সমর্থিত নয়।",
    detail: "অনুগ্রহ করে গুগল ক্রোম, মাইক্রোসফট এজ বা সাফারির সর্বশেষ সংস্করণ ব্যবহার করুন।",
  },
};

const STATUS: Record<VoicePhase, { bn: string; en: string }> = {
  connecting: { bn: "সংযোগ হচ্ছে…", en: "connecting" },
  listening: { bn: "শুনছি…", en: "listening" },
  thinking: { bn: "ভাবছি…", en: "thinking" },
  speaking: { bn: "বলছি…", en: "speaking" },
  emergency: { bn: "জরুরি অবস্থা", en: "emergency" },
  done: { bn: "শেষ হচ্ছে…", en: "ending" },
  error: { bn: "সমস্যা হয়েছে", en: "error" },
};

const GREEN = "#25D366";

/** One round in-call control: 64px target, icon first, Bengali label under it. */
function ControlButton({
  onClick,
  icon,
  label,
  on = false,
  danger = false,
  muted = false,
}: {
  onClick: () => void;
  icon: ReactNode;
  label: string;
  on?: boolean;
  danger?: boolean;
  muted?: boolean;
}) {
  const tone = danger
    ? "bg-red-600 hover:bg-red-700 text-white"
    : muted
      ? "bg-red-600 text-white hover:bg-red-700"
    : on
      ? "bg-slate-800 text-white"
      : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50";
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button
        type="button"
        onClick={onClick}
        aria-pressed={on}
        aria-label={label}
        className={`w-16 h-16 rounded-full flex items-center justify-center shadow-none active:scale-100 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700 ${tone}`}
      >
        {icon}
      </button>
        <span className="text-[12px] font-bold text-slate-500">{label}</span>
    </div>
  );
}

function ErrorPanel({ info, onRetry }: { info: ErrorInfo; onRetry: () => void }) {
  const micProblem = info.kind === "mic-denied" || info.kind === "mic-unavailable";
  const icon = micProblem ? <MicOff size={28} /> : info.kind === "network" ? <WifiOff size={28} /> : <AlertTriangle size={28} />;
  const retryable = info.kind !== "unsupported";
  return (
    <div className="text-center px-3 py-4">
      <div className="w-16 h-16 mx-auto rounded-2xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-500">
        {icon}
      </div>
      <p className="mt-5 text-[17px] font-bold leading-relaxed text-slate-700">{info.title}</p>
      <p className="mt-2 text-[14px] font-medium leading-relaxed text-slate-500">{info.detail}</p>
      <p className="mt-2 text-[13px] font-medium text-slate-400">নিচে চ্যাটে লিখে কথা বলতে পারেন।</p>
      {retryable && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg border border-green-800/10 px-6 py-3 text-base font-bold text-white shadow-none transition-colors hover:brightness-95 active:brightness-90"
          style={{ backgroundColor: GREEN }}
        >
          আবার চেষ্টা করুন
        </button>
      )}
    </div>
  );
}

export function VoiceCallScreen({
  open,
  onClose,
  onBookingComplete,
  // "modal": the standalone call screen. "page": same-page call overlay;
  // mobile switches to a dedicated opaque WhatsApp-style call page hiding chat underneath.
  variant = "modal",
}: {
  open: boolean;
  onClose: () => void;
  onBookingComplete: (slip: VoiceSlipData) => void;
  variant?: "modal" | "page";
}) {
  const { user } = useAuth();
  // Only these two values are ever sent: keeping them as primitives means the
  // start callback depends on stable values, not on the auth object's identity.
  const userName = user?.name ?? null;
  const userPhone = (user as { phone?: string } | null)?.phone ?? null;
  const { activeThreadId, getActiveThread, addMessageToThread } = useChatHistory();
  const recorder = useVoiceRecorder();
  // Two separate levels: the caller's microphone and the assistant's own
  // playback. The waveform shows whichever one is actually the active voice.
  const [micLevel, setMicLevel] = useState(0);
  const [outLevel, setOutLevel] = useState(0);
  const [needsTap, setNeedsTap] = useState(false);
  const audio = useVoiceAudio({
    onLevel: (level) => setOutLevel(level),
    onBlocked: () => setNeedsTap(true),
  });
  const webSpeech = useSpeechToText();

  const [phase, setPhaseState] = useState<VoicePhase>("connecting");
  const [assistantLine, setAssistantLine] = useState("");
  /** The conversation as a scrolling record. Text is secondary — audio leads. */
  const [timeline, setTimeline] = useState<{ role: "user" | "assistant"; text: string; at: number }[]>([]);
  const [muted, setMutedState] = useState(false);
  const [loud, setLoudState] = useState(true);
  const [errorInfo, setErrorInfo] = useState<ErrorInfo | null>(null);
  const [emergency, setEmergency] = useState<{ condition: string; callNumber: string } | null>(null);
  const [audioFailed, setAudioFailed] = useState(false);
  const [webSpeechMode, setWebSpeechMode] = useState(false);
  const [inCall, setInCall] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [locationShared, setLocationShared] = useState(false);
  const [locationLabel, setLocationLabel] = useState<string | null>(null);
  const [locationPrompted, setLocationPrompted] = useState(false);
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [recommendedDoctors, setRecommendedDoctors] = useState<LiveDoctorOption[]>([]);
  const [bookedSlip, setBookedSlip] = useState<VoiceSlipData | null>(null);
  /** Set only when the call ended WITHOUT the caller pressing END (time up,
   *  server-side close): a short summary with the same clock as the header. */
  const [ended, setEnded] = useState<{ seconds: number } | null>(null);

  const phaseRef = useRef<VoicePhase>("connecting");
  const activeRef = useRef(false);
  const callRef = useRef(0); // call generation: stale async work is ignored
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const voiceThreadIdRef = useRef<string | null>(null);
  const activeThreadIdRef = useRef(activeThreadId);
  const activeThreadRef = useRef(getActiveThread());
  activeThreadIdRef.current = activeThreadId;
  activeThreadRef.current = getActiveThread();
  const addMessageToThreadRef = useRef(addMessageToThread);
  addMessageToThreadRef.current = addMessageToThread;
  const historyMessageSequenceRef = useRef(0);
  const lastTimelineLineRef = useRef<{ role: "user" | "assistant"; text: string } | null>(null);
  const speechEndAtRef = useRef<number | null>(null);
  /** Session that owns the join/leave cues — the cue key, so each call is once. */
  const langRef = useRef<"bn" | "en">("bn");
  const limitsRef = useRef({ maxSessionSeconds: 180, warnAtSeconds: 150 });
  /** The 150-second warning is spoken exactly ONCE per call. */
  const warnedRef = useRef(false);
  const [warned, setWarned] = useState(false);
  const geoRef = useRef<{ lat: number; lng: number } | null>(null);
  const stillHereGivenRef = useRef(false);
  const failuresRef = useRef(0);
  const lastSpokenRef = useRef<{ text: string; media: SpokenMedia } | null>(null);
  const startedAtRef = useRef(0);
  const mutedRef = useRef(false);
  const loudRef = useRef(true);
  /** Identifies the current turn, so a late filler never plays over the reply. */
  const turnTokenRef = useRef(0);
  const fillerTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const onBookingCompleteRef = useRef(onBookingComplete);
  const webSpeechRef = useRef(webSpeech);
  onCloseRef.current = onClose;
  onBookingCompleteRef.current = onBookingComplete;
  webSpeechRef.current = webSpeech;

  const setP = useCallback((p: VoicePhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const isLive = (id: number) => activeRef.current && callRef.current === id;
  /** A fixed line in the caller's current language. */
  const inLang = (line: Line) => (langRef.current === "en" ? line.en : line.bn);
  const isAbort = (err: unknown) => (err as { name?: string } | null)?.name === "AbortError";
  const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

  /** Append to the on-screen record, skipping an immediate repeat of the same line. */
  const pushLine = useCallback((role: "user" | "assistant", text: string): void => {
    const clean = text.trim();
    if (!clean) return;
    const last = lastTimelineLineRef.current;
    if (last && last.role === role && last.text === clean) return;
    lastTimelineLineRef.current = { role, text: clean };
    const at = Date.now();
    setTimeline((prev) => {
      return [...prev, { role, text: clean, at }].slice(-40);
    });
    const threadId = voiceThreadIdRef.current;
    if (threadId) {
      addMessageToThreadRef.current(threadId, {
        id: `voice_${callRef.current}_${++historyMessageSequenceRef.current}`,
        role: role === "assistant" ? "bot" : "user",
        content: clean,
      });
    }
  }, []);

  const live = useGeminiLive((event) => {
    if (event.type === "audio") setP("speaking");
    else if (event.type === "interrupted") {
      live.stopPlayback();
      setP("listening");
    } else if (event.type === "turnComplete") setP("listening");
    else if (event.type === "transcription") pushLine(event.role, event.text);
    else if (event.type === "location_required") {
      setLocationPrompted(true);
      setLocationError(null);
    } else if (event.type === "location_updated") {
      if (event.lat != null && event.lng != null) {
        geoRef.current = { lat: event.lat, lng: event.lng };
      }
      setLocationShared(true);
      if (event.label) setLocationLabel(event.label);
      setLocationPrompted(false);
      setLocationError(null);
    } else if (event.type === "doctor_options") {
      setRecommendedDoctors(event.doctors);
    } else if (event.type === "booking_complete") {
      const slip: VoiceSlipData = event.slip;
      setBookedSlip(slip);
      setRecommendedDoctors([]);
      onBookingCompleteRef.current(slip);
      pushLine(
        "assistant",
        `বুকিং নিশ্চিত হয়েছে: ${slip.doctorName} (${slip.hospital}) · ফি ৳${slip.fee} · সময়: ${slip.slotLabel} · রেফারেন্স: ${slip.reference}`
      );
    } else if (event.type === "error") {
      console.error(`[Oxpecker Voice] code=${event.code}`);
      pushLine("assistant", "লাইভ ভয়েস সংযোগে সমস্যা হয়েছে। কল শেষ করে আবার চেষ্টা করুন।");
      setErrorInfo({
        kind: "service",
        title: "লাইভ ভয়েস সংযোগে সমস্যা হয়েছে",
        detail: "কল শেষ করে আবার চেষ্টা করুন।",
      });
      setP("error");
    } else if (event.type === "closed" && activeRef.current) {
      const message = "লাইভ সংযোগ বিচ্ছিন্ন হয়েছে। কল শেষ করে আবার চেষ্টা করুন।";
      pushLine("assistant", message);
      setErrorInfo({ kind: "network", title: message, detail: "আবার কল করে চেষ্টা করুন।" });
      setP("error");
    }
  }, setMicLevel, setOutLevel);

  /** Keep system errors visible; never switch to a second speech engine. */
  const speakErrorLine = useCallback(
    (text: string): void => {
      pushLine("assistant", text);
    },
    [pushLine]
  );

  // Latest flow functions, reachable from stable callbacks (no stale closures).
  const flow = useRef<Record<string, (...a: any[]) => any>>({});

  // ---- spoken output ---------------------------------------------------------

  /** Speak one line through the best available path. Reports what really happened. */
  const speakNow = useCallback(
    async (id: number, text: string, media: SpokenMedia, onFirstAudio?: () => void): Promise<PlayOutcome> => {
      if (!text) return "ended";
      let audioStartReported = false;
      const reportAudioStarted = () => {
        if (audioStartReported) return;
        audioStartReported = true;
        onFirstAudio?.();
      };
      lastSpokenRef.current = { text, media };
      setAssistantLine(text);
      pushLine("assistant", text);
      // A pending "let me check" must never talk over the real answer.
      turnTokenRef.current += 1;
      if (fillerTimerRef.current) {
        window.clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
      // 1) The streamed reply: playback starts on the first sentence, while the
      //    rest of the answer is still being synthesised on the server.
      if (media?.url) {
        const o = await audio.playUrl(media.url, reportAudioStarted);
        if (o !== "error" || !isLive(id)) return o;
      }
      // 2) Audio that came WITH the response (the greeting). The server tells
      //    us the MIME type: Gemini returns a WAV, Azure an MP3, and a blob
      //    labelled with the wrong type is silently refused by the browser.
      if (media?.audio) {
        const o = await audio.play(b64ToBlob(media.audio, media.audioType || "audio/mpeg"), reportAudioStarted);
        if (o !== "error" || !isLive(id)) return o;
      }
      if (!isLive(id)) return "stopped";
      // 3) Ask the server to synthesise it. ONE retry: a single network blip
      //    must not cost the caller a sentence.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch("/api/ai/voice/speak", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionId: sessionIdRef.current, text }),
            signal: abortRef.current?.signal,
          });
          if (res.ok) {
            const o = await audio.play(await res.blob(), reportAudioStarted);
            if (o !== "error") return o;
            console.error(`[Oxpecker Voice] code=TTS_AUDIO_PLAYBACK_FAILED provider=${res.headers.get("X-Tts-Provider") || "unknown"} voice=${res.headers.get("X-Tts-Voice") || "unknown"}`);
          } else {
            const data = await res.json().catch(() => ({}));
            console.error(`[Oxpecker Voice] code=TTS_REQUEST_FAILED status=${res.status} providerCode=${data.code || "unknown"} attempt=${attempt + 1}`);
          }
        } catch (err) {
          if (isAbort(err)) return "stopped";
          console.warn(`[Oxpecker Voice] /speak threw (attempt ${attempt + 1}): ${String(err)}`);
        }
        if (!isLive(id)) return "stopped";
      }
      // No server voice succeeded. Keep the reply visible and never switch to
      // the browser's robotic voice.
      setAudioFailed(true);
      pushLine("assistant", inLang(VOICE_LINES.audioUnavailable));
      console.error("[Oxpecker Voice] code=CLIENT_TTS_FAILED; assistant text was shown without audio");
      return "error";
    },
    [audio, pushLine]
  );

  /**
   * Say a line. While it plays the mic is ALREADY recording with a strict
   * threshold, so if the caller talks over the assistant not a word is lost:
   * playback stops and that recording becomes the next utterance.
   */
  const say = useCallback(
    async (
      id: number,
      text: string,
      media: SpokenMedia,
      interruptible = true,
      onFirstAudio?: () => void
    ): Promise<boolean> => {
      if (!isLive(id)) return false;
      setP("speaking");
      webSpeechRef.current.stopListening();
      let interrupted = false;
      let guard: Promise<Blob | null> | null = null;
      // No echo guard while muted: the track carries silence, so recording
      // would only spin until the no-speech timeout.
      if (interruptible && !webSpeechMode && !mutedRef.current) {
        guard = recorder.startListening({
          guard: true,
          onAutoStop: (speechEndedAt) => {
            speechEndAtRef.current = speechEndedAt ?? performance.now();
          },
          onSpeechStart: () => {
            interrupted = true;
            audio.stop(); // barge-in: the assistant yields immediately
          },
        });
      }
      const outcome = await speakNow(id, text, media, onFirstAudio);
      if (!isLive(id)) return false;
      if (guard) {
        if (interrupted) {
          setP("listening");
          const blob = await guard; // resolves when the caller finishes
          if (!isLive(id)) return false;
          if (blob) {
            await flow.current.processUtterance(id, blob, speechEndAtRef.current ?? undefined);
          } else {
            speechEndAtRef.current = null;
            flow.current.listen(id);
          }
          return false;
        }
        recorder.cancel(); // nobody interrupted: discard the guard recording
        await guard;
      }
      return outcome === "ended";
    },
    [audio, recorder, setP, speakNow, webSpeechMode]
  );

  /** Short cached line so a slow search never becomes dead air. */
  const playFiller = useCallback(
    async (id: number, token: number): Promise<void> => {
      const text = langRef.current === "en" ? VOICE_WORKING.en : VOICE_WORKING.bn;
      try {
        const res = await fetch("/api/ai/voice/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sessionIdRef.current, text }),
          signal: abortRef.current?.signal,
        });
        if (!res.ok) return;
        const blob = await res.blob();
        // The real reply may have landed while this was in flight.
        if (!isLive(id) || turnTokenRef.current !== token || phaseRef.current !== "thinking") return;
        setAssistantLine(text);
        await audio.play(blob);
      } catch {
        /* a filler is never worth an error path */
      }
    },
    [audio]
  );

  // ---- one utterance → transcript → reply ------------------------------------

  const processUtterance = useCallback(
    async (id: number, blob: Blob, detectedSpeechEndAt?: number): Promise<void> => {
      if (!isLive(id)) return;
      setP("thinking");
      const speechEndAt = detectedSpeechEndAt ?? speechEndAtRef.current ?? performance.now();
      speechEndAtRef.current = null;
      let text = "";
      let lang: "bn" | "en" | undefined;
      try {
        const form = new FormData();
        form.append("file", blob, blob.type.includes("ogg") ? "utterance.ogg" : "utterance.wav");
        form.append("sessionId", sessionIdRef.current || "");
        const res = await fetch("/api/ai/voice/transcribe", {
          method: "POST",
          body: form,
          signal: abortRef.current?.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 410) return void flow.current.endFromServer(id);
        if (res.status === 415) {
          // The device could not convert this browser's audio. Honest and
          // specific — NOT reported as a connection problem or as silence.
          audio.stopAll();
          recorder.cancel();
          const info: ErrorInfo = {
            kind: "unsupported",
            title: inLang(VOICE_LINES.audioFormatUnsupported),
            detail: "এই ব্রাউজারে অডিও রূপান্তর করা যায়নি। অন্য ব্রাউজারে (ক্রোম বা এজ) আবার চেষ্টা করুন, অথবা নিচে চ্যাটে লিখে কথা বলুন।",
          };
          setErrorInfo(info);
          setP("error");
          speakErrorLine(info.title);
          return;
        }
        if (!res.ok) throw Object.assign(new Error("stt"), { status: res.status });
        text = String(data.text || "").trim();
        // Recognisers can identify English speech, but voice output for this
        // assistant stays Bengali. Preserve the transcript, pin only the reply.
        lang = "bn";
        console.info(`[Oxpecker Voice] sttMs=${data.sttMs} bytes=${data.bytes}`);
      } catch (err) {
        if (isAbort(err) || !isLive(id)) return;
        return void flow.current.recover(id, "stt");
      }
      if (!isLive(id)) return;
      failuresRef.current = 0;
      if (text) {
        pushLine("user", text);
        langRef.current = "bn";
      }
      await flow.current.sendTurn(id, text, lang, speechEndAt);
    },
    [audio, recorder, setP, pushLine, speakErrorLine]
  );

  const sendTurn = useCallback(
    async (id: number, text: string, lang?: "bn" | "en", speechEndAt?: number): Promise<void> => {
      if (!isLive(id) || !sessionIdRef.current) return;
      setP("thinking");
      // No dead air: if the answer takes longer than a beat, say something short
      // (the line is pre-warmed in the server's TTS cache) rather than go silent.
      const token = ++turnTokenRef.current;
      if (fillerTimerRef.current) window.clearTimeout(fillerTimerRef.current);
      fillerTimerRef.current = window.setTimeout(() => {
        fillerTimerRef.current = null;
        if (!isLive(id) || turnTokenRef.current !== token || phaseRef.current !== "thinking") return;
        void flow.current.playFiller(id, token);
      }, 2500);
      try {
        const res = await fetch("/api/ai/voice/turn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: sessionIdRef.current,
            text,
            lang,
            // The browser already spoke the time warning at 150 s; tell the
            // server so it does not say it a second time in this reply.
            ...(warnedRef.current ? { clientWarned150: true } : {}),
            ...(geoRef.current || {}),
          }),
          signal: abortRef.current?.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 410) return void flow.current.endFromServer(id);
        if (!res.ok) throw Object.assign(new Error("turn"), { status: res.status });
        if (!isLive(id)) return;
        failuresRef.current = 0;
        if (data.lang) langRef.current = data.lang;

        if (data.bookingPending === true && typeof data.bookingDoctorId === "string") {
          let bookingResponse: Response | null = null;
          for (let attempt = 1; attempt <= 2 && !bookingResponse; attempt++) {
            try {
              bookingResponse = await fetch("/api/ai/voice/booking", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  sessionId: sessionIdRef.current,
                  doctorId: data.bookingDoctorId,
                  confirmed: true,
                }),
                signal: abortRef.current?.signal,
              });
            } catch (error) {
              if (isAbort(error)) return;
              console.error(`[Oxpecker Voice] code=VOICE_BOOKING_REQUEST_FAILED attempt=${attempt} reason=${error instanceof Error ? error.message : String(error)}`);
            }
          }
          if (bookingResponse) {
            const bookingData = await bookingResponse.json().catch(() => ({}));
            data.reply = String(bookingData.reply || bookingData.error || "বুকিংয়ের অবস্থা নিশ্চিত করা যায়নি।");
            data.speech = null;
            data.slip = bookingData.success === true ? bookingData.slip : null;
            if (!bookingResponse.ok) {
              console.error(`[Oxpecker Voice] code=${bookingData.code || "VOICE_BOOKING_FAILED"} status=${bookingResponse.status}`);
            }
          } else {
            data.reply = "সংযোগে সমস্যা হয়েছে, বুকিংয়ের অবস্থা নিশ্চিত করা যাচ্ছে না। একটু পরে আবার যাচাই করুন।";
            data.speech = null;
            data.slip = null;
            console.error("[Oxpecker Voice] code=VOICE_BOOKING_STATUS_UNKNOWN");
          }
        }

        const replyAt = performance.now();
        const replyReadyMs = speechEndAt ? Math.round(performance.now() - speechEndAt) : null;
        await say(
          id,
          String(data.reply || ""),
          { audio: data.audio ?? null, url: data.speech?.url ?? null, audioType: data.audioType ?? null },
          !data.emergency,
          () => {
            if (speechEndAt) {
              console.info(
                `[Oxpecker Voice] latency speechEndToFirstAudioMs=${Math.round(performance.now() - speechEndAt)} brainMs=${data.timings?.brainMs} llmMs=${data.timings?.llmMs}`
              );
            }
          }
        );
        if (speechEndAt && replyReadyMs !== null) {
          console.info(`[Oxpecker Voice] latency speechEndToReplyReadyMs=${replyReadyMs}`);
        }
        if (!isLive(id)) return;
        if (data.emergency) {
          setEmergency({ condition: data.emergency.condition, callNumber: data.emergency.callNumber || "999" });
          setP("emergency");
          return;
        }
        if (data.slip) {
          onBookingCompleteRef.current(data.slip as VoiceSlipData);
          setP("done");
          window.setTimeout(() => void (isLive(id) && flow.current.endCall()), 1500);
          return;
        }
        if (data.sessionEnded) {
          window.setTimeout(() => void (isLive(id) && flow.current.endCall()), 600);
          return;
        }
        flow.current.listen(id);
      } catch (err) {
        if (fillerTimerRef.current) {
          window.clearTimeout(fillerTimerRef.current);
          fillerTimerRef.current = null;
        }
        if (isAbort(err) || !isLive(id)) return;
        flow.current.recover(id, "turn");
      }
    },
    [say, setP]
  );

  // ---- listening --------------------------------------------------------------

  const listen = useCallback(
    async (id: number): Promise<void> => {
      if (!isLive(id)) return;
      // Muted: capture nothing. The status line says so; unmuting resumes.
      if (mutedRef.current) {
        setP("listening");
        return;
      }
      setP("listening");
      if (webSpeechMode) {
        webSpeechRef.current.startListening(); // fallback ears
        return;
      }
      let blob: Blob | null = null;
      try {
        blob = await recorder.startListening({
          onAutoStop: (speechEndedAt) => {
            speechEndAtRef.current = speechEndedAt ?? performance.now();
          },
        });
      } catch {
        blob = null;
      }
      // Another step may have taken over meanwhile (time-up, barge-in, cancel).
      if (!isLive(id) || phaseRef.current !== "listening") return;
      if (blob) {
        await flow.current.processUtterance(id, blob, speechEndAtRef.current ?? undefined);
        return;
      }
      speechEndAtRef.current = null;
      // Muted while waiting: the null blob is the mute, not silence from the caller.
      if (mutedRef.current) return;
      // Nothing was said: no upload and no "I can't hear you" nagging. Stay
      // quiet, but tell the caller ONCE that we are still here.
      if (!stillHereGivenRef.current) {
        stillHereGivenRef.current = true;
        await say(id, inLang(VOICE_LINES.stillHere), null);
        if (!isLive(id)) return;
      }
      flow.current.listen(id);
    },
    [recorder, say, setP, webSpeechMode]
  );

  // ---- recovery ---------------------------------------------------------------

  /** Something failed. SAY so, then keep listening — never a greeting, never silence. */
  const recover = useCallback(
    async (id: number, where: "stt" | "turn"): Promise<void> => {
      if (!isLive(id)) return;
      failuresRef.current += 1;
      const offline = isOffline();
      if (failuresRef.current >= 4) {
        audio.stopAll();
        recorder.cancel();
        setErrorInfo({
          kind: offline ? "network" : "service",
          title: inLang(offline ? VOICE_LINES.offline : VOICE_LINES.connectionProblem),
          detail:
            "কয়েকবার চেষ্টা করেও সংযোগ হয়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন, অথবা নিচে চ্যাটে লিখে কথা বলুন।",
        });
        setP("error");
        return;
      }
      await speakNow(id, inLang(offline ? VOICE_LINES.offline : VOICE_LINES.connectionProblem), null);
      if (!isLive(id)) return;
      // Server hearing keeps failing: fall back to the browser's recogniser.
      if (where === "stt" && failuresRef.current >= 2 && webSpeechRef.current.isSupported) {
        setWebSpeechMode(true);
      }
      flow.current.listen(id);
    },
    [audio, recorder, setP, speakNow]
  );

  const endFromServer = useCallback(
    async (id: number): Promise<void> => {
      sessionIdRef.current = null; // already ended on the server
      await speakNow(id, inLang(VOICE_LINES.sessionEnded), null);
      if (isLive(id)) flow.current.endCall();
    },
    [speakNow]
  );

  // ---- teardown ---------------------------------------------------------------

  /** Tell the server the call is over (usage log). Best effort. */
  const notifyEnd = useCallback((sid: string) => {
    fetch("/api/ai/voice/end", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sid }),
      keepalive: true,
    }).catch(() => {});
  }, []);

  const teardown = useCallback((): void => {
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    activeRef.current = false;
    setInCall(false);
    callRef.current += 1; // every pending async step now sees isLive() === false
    turnTokenRef.current += 1; // cancels any pending filler
    if (fillerTimerRef.current) {
      window.clearTimeout(fillerTimerRef.current);
      fillerTimerRef.current = null;
    }
    abortRef.current?.abort();
    audio.stopAll();
    void live.disconnect();
    recorder.close(); // releases the mic — it is never left open
    webSpeechRef.current.stopListening();
    setNeedsTap(false);
    setMutedState(false);
    mutedRef.current = false;
    // Release the screen lock; a held lock would keep the display awake after
    // the call is over.
    void wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
    if (sid) notifyEnd(sid);
  }, [audio, live, recorder, notifyEnd]);

  const endCall = useCallback((from: "user" | "auto" = "auto"): void => {
    const wasActive = activeRef.current;
    // Captured before teardown clears the session: the cue is keyed to it, so
    // cancel + timeout + server-end can all fire and only one is heard.
    // Same anchor as the header: one clock, so the two can never disagree.
    const seconds = Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000));
    // Freeze the header on the same second the panel reports, and stop claiming
    // to be speaking once the call is over.
    setElapsed(seconds);
    setP("done");
    teardown();
    // The caller's own END means "get me out" — close at once. An automatic end
    // (time up, server close) leaves a short summary so the call is not a mystery.
    if (wasActive && from === "auto") {
      setEnded({ seconds });
      return;
    }
    onCloseRef.current();
  }, [teardown, setP]);

  // ---- start ------------------------------------------------------------------

  const start = useCallback(async (): Promise<void> => {
    // A retry must not orphan the previous server session.
    const previous = sessionIdRef.current;
    if (previous) {
      sessionIdRef.current = null;
      notifyEnd(previous);
    }
    const id = ++callRef.current;
    // Continue the selected chat thread; opening a call must never add a new
    // sidebar conversation. Send recent messages as context for Gemini Live.
    voiceThreadIdRef.current = activeThreadIdRef.current;
    historyMessageSequenceRef.current = 0;
    lastTimelineLineRef.current = null;
    speechEndAtRef.current = null;
    activeRef.current = true;
    startedAtRef.current = Date.now();
    abortRef.current = new AbortController();
    // No session owns a cue until one is actually established: a failed
    // connection must never produce a join or a leave sound.
    // Fresh state for EVERY call (the old screen only ever started once).
    stillHereGivenRef.current = false;
    warnedRef.current = false;
    setWarned(false);
    failuresRef.current = 0;
    geoRef.current = null;
    setLocationShared(false);
    setLocationLabel(null);
    setLocationPrompted(false);
    setLocationBusy(false);
    setLocationError(null);
    setRecommendedDoctors([]);
    setBookedSlip(null);
    setWebSpeechMode(false);
    setAssistantLine("");
    lastSpokenRef.current = null;
    setTimeline([]);
    setMutedState(false);
    mutedRef.current = false;
    setErrorInfo(null);
    setEmergency(null);
    setNeedsTap(false);
    setAudioFailed(false);
    setElapsed(0);
    setEnded(null);
    setP("connecting");

    // 1) Request browser GPS right away (wait briefly so fast/granted coords go into session start,
    //    and keep listening in case caller clicks Allow a few seconds after call opens).
    const geoPromise: Promise<{ lat: number; lng: number } | null> =
      typeof navigator !== "undefined" && navigator.geolocation
        ? new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
              () => resolve(null),
              { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }
            );
          })
        : Promise.resolve(null);

    // 2) Microphone — asked once, in context.
    const mic = await recorder.open();
    if (!isLive(id)) return;
    if (mic !== "open" && (mic === "denied" || mic === "unavailable" || mic === "unsupported")) {
      const info = MIC_ERROR[mic];
      setErrorInfo(info);
      setP("error");
      // Spoken only under the debug flag: the panel already explains it.
      speakErrorLine(info.title);
      return;
    }
    if (mic !== "open") {
      // The call was torn down while prompting: nothing to recover.
      if (isLive(id)) endCall("user");
      return;
    }

    // Check briefly if browser GPS resolved cleanly; do not stall session creation if user hasn't tapped Allow yet.
    const initialGeo = await Promise.race([
      geoPromise,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1600)),
    ]);
    if (!isLive(id)) return;
    if (initialGeo) {
      geoRef.current = initialGeo;
      setLocationShared(true);
    }

    // 3) Create a server session for the native audio WebSocket.
    let data: Record<string, any> = {};
    let failedStatus: number | null = null;
    try {
      const res = await fetch("/api/ai/voice/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          liveEngine: true,
          patientName: userName,
          phone: userPhone,
          ...(initialGeo ? { lat: initialGeo.lat, lng: initialGeo.lng } : {}),
          consentToStoreTranscript: false,
          conversationId: activeThreadIdRef.current,
          conversationHistory: (activeThreadRef.current?.messages || [])
            .filter((message) => message.content.trim())
            .slice(-12)
            .map((message) => ({
              role: message.role === "bot" ? "assistant" : "user",
              content: message.content,
            })),
        }),
        signal: abortRef.current.signal,
      });
      data = await res.json().catch(() => ({}));
      if (!res.ok || !data.sessionId) failedStatus = res.status;
    } catch {
      if (!isLive(id)) return;
      failedStatus = 0; // network failure
    }
    if (!isLive(id)) return;
    if (failedStatus !== null) {
      const offline = isOffline() || failedStatus === 0;
      const info: ErrorInfo = {
        kind: offline ? "network" : "service",
        // Keep the server's own explanation (e.g. a daily-cap message) when given.
        title: offline ? inLang(VOICE_LINES.offline) : String(data.error || inLang(VOICE_LINES.connectionProblem)),
        detail: "কল শুরু করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন, অথবা নিচে চ্যাটে লিখে কথা বলুন।",
      };
      setErrorInfo(info);
      setP("error");
      recorder.close(); // no call → do not hold the mic
      speakErrorLine(info.title);
      return;
    }

    sessionIdRef.current = data.sessionId;
    if (data.locationShared) {
      setLocationShared(true);
      if (typeof data.locationLabel === "string" && data.locationLabel) {
        setLocationLabel(data.locationLabel);
      }
    }
    // Anchor the timer ONCE, to the server's session clock. Counting from the
    // button press would overstate the call by the mic prompt and the network
    // round trip; counting from here matches what the server enforces.
    startedAtRef.current = Number(data.startedAt) || Date.now();
    setElapsed(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)));
    if (data.limits) limitsRef.current = data.limits;
    setInCall(true);
    // Keep the screen awake for the call where the platform allows it.
    void (async () => {
      try {
        // A retry must not leave the previous call's lock held.
        await wakeLockRef.current?.release().catch(() => {});
        wakeLockRef.current = null;
        const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<any> } }).wakeLock;
        if (wl?.request) wakeLockRef.current = await wl.request("screen");
      } catch {
        /* not supported / denied — the call still works */
      }
    })();
    // Native live audio starts directly; do not invoke the legacy greeting/TTS
    // path or play an extra join sound.
    if (!isLive(id)) return;
    try {
      const micStream = recorder.getStream();
      if (!micStream) throw new Error("LIVE_MIC_STREAM_UNAVAILABLE");
      await live.connect(sessionIdRef.current!, micStream);
      if (isLive(id)) {
        setP("listening");
        if (!initialGeo) {
          void geoPromise.then((lateGeo) => {
            if (!lateGeo || !isLive(id) || geoRef.current) return;
            geoRef.current = lateGeo;
            setLocationShared(true);
            live.sendLocation(lateGeo.lat, lateGeo.lng);
          });
        }
      }
    } catch (error) {
      if (!isLive(id)) return;
      const code = error instanceof Error ? error.message : "GEMINI_LIVE_CONNECT_FAILED";
      console.error(`[Oxpecker Voice] code=${code}`);
      void live.disconnect();
      recorder.close();
      setErrorInfo({ kind: "service", title: "লাইভ ভয়েস চালু করা যায়নি", detail: "কল শেষ করে আবার চেষ্টা করুন।" });
      setP("error");
    }
  }, [endCall, live, notifyEnd, recorder, setP, speakErrorLine, userName, userPhone]);

  const handleShareLocation = useCallback(async (): Promise<void> => {
    if (locationBusy) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocationError("এই ব্রাউজারে লোকেশন সাপোর্ট নেই—মুখে আপনার এলাকার নাম বলুন।");
      return;
    }
    setLocationBusy(true);
    setLocationError(null);
    const coords = await new Promise<{ lat: number; lng: number } | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }
      );
    });
    setLocationBusy(false);
    if (!coords) {
      setLocationError("লোকেশন অনুমতি মেলেনি—মুখে আপনার এলাকার নাম বলুন (যেমন: ধানমন্ডি, মিরপুর)।");
      return;
    }
    geoRef.current = coords;
    const sentOverSocket = live.sendLocation(coords.lat, coords.lng);
    if (!sentOverSocket && sessionIdRef.current) {
      const res = await fetch("/api/ai/voice/live-tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sessionIdRef.current,
          action: "update_location",
          args: { lat: coords.lat, lng: coords.lng },
        }),
      }).catch(() => null);
      const locData = await res?.json().catch(() => null);
      if (locData?.locationText) setLocationLabel(locData.locationText);
    }
    setLocationShared(true);
    setLocationPrompted(false);
  }, [live, locationBusy]);

  /** One tap — shown ONLY when the browser itself blocked audio (autoplay policy). */
  const handleTap = useCallback(async (): Promise<void> => {
    const id = callRef.current;
    setNeedsTap(false);
    await recorder.unlock();
    if (!isLive(id)) return;
    const last = lastSpokenRef.current;
    if (last?.text) await say(id, last.text, last.media, true);
    if (isLive(id) && phaseRef.current === "speaking") flow.current.listen(id);
  }, [recorder, say]);

  /**
   * Real mute. The microphone track is disabled, so nothing is captured,
   * transcribed or uploaded; the current utterance is discarded rather than
   * sent late. Unmuting re-enables the same track and resumes listening at once.
   */
  const toggleMute = useCallback((): void => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMutedState(next);
    recorder.setMuted(next);
    live.setMuted(next);
    const id = callRef.current;
    if (!isLive(id)) return;
    if (next) {
      recorder.cancel();
      setMicLevel(0);
    }
  }, [live, recorder]);

  /**
   * Speaker / earpiece-style gain. HONEST: no browser API can switch the
   * phone's audio route, so this changes playback volume, not the route.
   */
  const toggleSpeaker = useCallback((): void => {
    const next = !loudRef.current;
    loudRef.current = next;
    setLoudState(next);
    audio.setLoud(next);
    live.setLoud(next);
  }, [audio, live]);

  // ---- wiring -----------------------------------------------------------------

  flow.current = { listen, say, speakNow, processUtterance, sendTurn, recover, endFromServer, endCall, playFiller };

  // Keep the newest turn in view as the conversation grows.
  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [timeline]);

  // Opening = automatic start. Closing (the parent navigates away) = clean teardown.
  useEffect(() => {
    if (open) {
      void start();
    } else if (activeRef.current) {
      teardown();
    }
    return () => {};
    // Runs on `open` only: the flow owns everything else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Unmount mid-call: release everything.
  //
  // NOTE: `teardown` is recreated on every render (the recorder/audio hooks
  // return fresh objects), so it must NOT be the dependency of an effect whose
  // cleanup is teardown — React would run that cleanup on the first state
  // update and end the call. The ref keeps the latest teardown while the
  // effect itself is mounted exactly once.
  const teardownRef = useRef(teardown);
  teardownRef.current = teardown;
  useEffect(() => {
    return () => {
      if (activeRef.current) teardownRef.current();
    };
  }, []);

  // Tab closed / navigated away mid-call: tell the server, release the mic.
  useEffect(() => {
    const onHide = () => {
      if (activeRef.current) teardownRef.current();
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);

  // Do not quietly switch engines after a network failure. Report the state
  // and leave retry/end to the caller.
  useEffect(() => {
    const onOffline = () => {
      const id = callRef.current;
      if (!isLive(id)) return;
      recorder.cancel();
      const message = langRef.current === "en" ? VOICE_LINES.offline.en : VOICE_LINES.offline.bn;
      pushLine("assistant", message);
      setErrorInfo({ kind: "network", title: message, detail: "ইন্টারনেট সংযোগ ফিরলে কলটি শেষ করে আবার চেষ্টা করুন।" });
      setP("error");
    };
    const onOnline = () => {
      const id = callRef.current;
      if (!isLive(id) || !inCall || phaseRef.current === "error" || phaseRef.current === "emergency") return;
      // A new socket is not a resumed Gemini session. Do not claim recovery.
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [pushLine, recorder, inCall, setP]);

  // Browser Web Speech fallback (server hearing failed twice).
  useEffect(() => {
    if (!webSpeechMode || !activeRef.current) return;
    const t = webSpeechRef.current;
    if (!t.isListening && t.transcript.trim()) {
      const text = t.transcript.trim();
      t.setTranscript("");
      void sendTurn(callRef.current, text);
    } else if (!t.isListening && phaseRef.current === "listening") {
      const timer = window.setTimeout(() => {
        if (phaseRef.current === "listening" && !webSpeechRef.current.isListening) {
          webSpeechRef.current.startListening();
        }
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [webSpeechMode, webSpeech.isListening, webSpeech.transcript, sendTurn]);

  // ---- one clock ---------------------------------------------------------------
  //
  // Three separate bugs kept this counter from moving, and all three are fixed
  // by the shape of the effect rather than by a bigger number:
  //   1. the old effect re-ran on every phase change and re-stamped its own
  //      start time, so the seconds reset;
  //   2. it depended on `recorder`/`say`/`endCall` — objects the hooks rebuild
  //      on EVERY render. The waveform updates state at animation rate, so the
  //      interval was cleared and recreated many times a second and never got
  //      to fire. The counter looked frozen at 00:01.
  //   3. a stale `id` captured once at effect start stopped it after a retry.
  //
  // Now: ONE anchor (`startedAtRef`, stamped from the server's session clock),
  // one interval, dependencies = [inCall] only, and everything it needs is read
  // through refs at tick time. Re-renders, turns, phase changes and the
  // waveform cannot touch it.
  const recorderRef = useRef(recorder);
  recorderRef.current = recorder;
  useEffect(() => {
    if (!inCall) return;
    const iv = window.setInterval(() => {
      const id = callRef.current;
      if (!isLive(id)) return;
      const s = Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000));
      setElapsed(s);

      // 150 s — add one written system notice without interrupting Live audio.
      if (s >= limitsRef.current.warnAtSeconds && !warnedRef.current) {
        if (recorderRef.current.isSpeechNow()) return;
        warnedRef.current = true;
        setWarned(true);
        pushLine("assistant", inLang(VOICE_TIME_WARNING));
        return;
      }

      // 180 s — written system notice, then a clean end. The server enforces
      // the same number, so the two clocks cannot disagree.
      if (s >= limitsRef.current.maxSessionSeconds) {
        window.clearInterval(iv);
        recorderRef.current.cancel();
        pushLine("assistant", `${inLang(VOICE_TIME_UP)} ${inLang(VOICE_CLOSING)}`);
        if (isLive(id)) flow.current.endCall();
      }
    }, 250);
    return () => window.clearInterval(iv);
  }, [inCall, pushLine]);

  // ---- render -----------------------------------------------------------------

  if (!open) return null;

  const status = STATUS[phase];
  const mutedNow = muted && (phase === "listening" || phase === "thinking");
  const statusText = mutedNow ? inLang(VOICE_MUTED) : status.bn;
  const nearEnd = inCall && elapsed >= limitsRef.current.warnAtSeconds && phase !== "error";
  const mm = Math.floor(elapsed / 60).toString().padStart(2, "0");
  const ss = String(elapsed % 60).padStart(2, "0");
  // While the assistant speaks, the wave must show ITS voice; otherwise the caller's.
  const waveformLevel = muted ? 0 : phase === "speaking" ? outLevel : micLevel;
  const waveActive = !muted && (phase === "listening" || phase === "speaking") && waveformLevel > 0.02;
  let body: ReactNode;
  // The call ended on its own (time up, server close). Without this panel the
  // screen simply froze: teardown had already run, so there was no mic, no
  // audio and no way forward except the END button. It also carries the
  // "call again" action, which starts a genuinely NEW session.
  if (ended && !inCall) {
    const em = Math.floor(ended.seconds / 60).toString().padStart(2, "0");
    const es = String(ended.seconds % 60).padStart(2, "0");
    body = (
      <div className="text-center px-2 py-4">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
          <PhoneOff size={28} />
        </div>
        <p className="mt-5 text-[17px] font-bold text-slate-700 leading-relaxed">কলটি শেষ হয়েছে</p>
        <p className="mt-1 text-[14px] font-semibold text-slate-400 tabular-nums">
          সময়: {em}:{es}
        </p>
        <button
          type="button"
          onClick={() => void start()}
          className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg border border-green-800/10 px-6 py-3 text-base font-bold text-white shadow-none transition-colors hover:brightness-95 active:brightness-90"
          style={{ backgroundColor: GREEN }}
        >
          <FaPhoneIcon size={16} /> আবার কল করুন
        </button>
        <button
          type="button"
          onClick={() => onCloseRef.current()}
          className="mt-3 block mx-auto text-[14px] font-bold text-slate-400 hover:text-slate-600"
        >
          বন্ধ করুন
        </button>
      </div>
    );
  } else if (phase === "emergency" && emergency) {
    body = (
      <div className="bg-red-600 text-white rounded-2xl p-5 text-center">
        <AlertTriangle size={36} className="mx-auto mb-2" />
        <p className="text-xl font-black">{emergency.condition}</p>
        <p className="mt-2 text-base">{assistantLine}</p>
        <a
          href={`tel:${emergency.callNumber}`}
          className="mt-4 flex items-center justify-center gap-2 bg-white text-red-600 font-black px-6 py-3 rounded-xl text-lg"
        >
          <FaPhoneIcon size={16} /> কল করুন {emergency.callNumber}
        </a>
      </div>
    );
  } else if (phase === "error" && errorInfo) {
    body = <ErrorPanel info={errorInfo} onRetry={() => void start()} />;
  } else {
    body = (
      <>
        {timeline.length === 0 ? (
          <p className="mt-2 text-center text-[15px] font-medium text-slate-500">
            {phase === "connecting" ? "সংযোগ হচ্ছে…" : "বলুন, আমি শুনছি…"}
          </p>
        ) : (
          timeline.map((m, i) => (
            <div key={`${m.at}-${i}`} className={`mb-2.5 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <p
                className={
                  m.role === "user"
                    ? "max-w-[85%] rounded-2xl rounded-br-md bg-slate-100 px-4 py-2.5 text-[15px] font-normal text-slate-700"
                    : "max-w-[92%] rounded-2xl rounded-bl-md bg-sky-50 px-4 py-2.5 text-[16px] font-normal leading-relaxed text-slate-800"
                }
              >
                {m.text}
              </p>
            </div>
          ))
        )}
        <div ref={timelineEndRef} />
        {audioFailed && (
          <p className="mt-4 rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 text-[15px] font-semibold text-amber-700">
            {inLang(VOICE_LINES.audioUnavailable)}
          </p>
        )}
        <p className="mt-4 border-t border-slate-200 pt-3 text-[12px] font-medium text-slate-500">{inLang(VOICE_SAFETY_LINE)}</p>
      </>
    );
  }

  // ---- same-page overlay variant ----------------------------------------------
  //
  // The chat page remains visible on every viewport. Desktop gets the movable
  // voice-only popup; mobile gets a compact floating voice panel above the
  // composer and navigation, with no backdrop that hides the thread.
  if (variant === "page") {
    return (
      <div
        lang={langRef.current}
        className="pointer-events-none fixed inset-0 z-[100] font-bengali"
      >
        {/* Desktop call header: same timer source as the draggable popup. */}
        <div className="pointer-events-none fixed left-1/2 top-3 z-[110] -translate-x-1/2 text-center max-[768px]:hidden" aria-live="polite">
          <p className="text-[12px] font-semibold text-slate-500">{inCall ? statusText : "ভয়েস কল"}</p>
          <p className="text-[22px] font-bold tabular-nums leading-tight text-slate-800" aria-label="কত সময় ধরে কল চলছে">
            {mm}:{ss}
          </p>
          {inCall && (
            <div className="pointer-events-auto mt-2 flex flex-col items-center gap-1.5">
              {locationShared ? (
                <span className="inline-flex items-center gap-1.5 rounded-[10px] border border-emerald-200 bg-white px-3 py-1 text-xs font-semibold text-emerald-700">
                  <MapPin size={13} />
                  {locationLabel ? `লোকেশন: ${locationLabel}` : "লোকেশন যুক্ত হয়েছে"}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleShareLocation()}
                  disabled={locationBusy}
                  className={`inline-flex items-center gap-1.5 rounded-[10px] border px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    locationPrompted
                      ? "border-sky-400 bg-sky-50 text-sky-800"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  <MapPin size={14} />
                  {locationBusy ? "লোকেশন নেওয়া হচ্ছে…" : "লোকেশন শেয়ার করুন"}
                </button>
              )}
              {locationError && <p className="max-w-xs text-[11px] font-medium text-amber-700">{locationError}</p>}
            </div>
          )}
          {inCall && bookedSlip && (
            <div className="pointer-events-auto mt-2.5 w-[310px] rounded-[10px] border border-emerald-200 bg-white p-3 text-left">
              <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                <CheckCircle2 size={14} />
                বুকিং পাস তৈরি হয়েছে · {bookedSlip.reference}
              </p>
              <p className="mt-1 truncate text-xs font-bold text-slate-900">{bookedSlip.doctorName}</p>
              <p className="truncate text-[11px] text-slate-600">
                {bookedSlip.hospital} · ৳{bookedSlip.fee} · {bookedSlip.slotLabel}
              </p>
              <Link
                href={`/voice-slip/${encodeURIComponent(bookedSlip.appointmentId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 flex h-9 w-full items-center justify-center rounded-lg bg-[#25D366] text-xs font-bold text-white hover:bg-[#1fb855]"
              >
                বুকিং পাস দেখুন / প্রিন্ট করুন
              </Link>
            </div>
          )}
        </div>
        <div
          data-testid="mobile-voice-call-page"
          className="pointer-events-auto mx-auto hidden w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white/95 px-4 text-slate-900 shadow-lg backdrop-blur-md max-[768px]:fixed max-[768px]:inset-0 max-[768px]:flex max-[768px]:max-w-none max-[768px]:justify-between max-[768px]:rounded-none max-[768px]:border-0 max-[768px]:bg-[#F8FAFC] max-[768px]:px-4 max-[768px]:shadow-none max-[768px]:backdrop-blur-none max-[768px]:[animation:oxpeckerCallSwitch_220ms_ease-out]"
          style={{
            paddingTop: "max(1rem, env(safe-area-inset-top))",
            paddingBottom: "max(1rem, env(safe-area-inset-bottom))",
          }}
        >
          <div className="hidden shrink-0 items-center gap-3 rounded-[10px] border border-slate-200 bg-white px-3.5 py-2.5 text-slate-900 shadow-none max-[768px]:flex">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-slate-100 text-sm font-bold text-slate-700">
              {user?.image ? (
                <Image src={user.image} alt={userName || "User"} fill sizes="40px" className="object-cover" />
              ) : (
                <span>{(userName || "U").trim().charAt(0).toUpperCase()}</span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-bold leading-tight text-slate-900">
                {userName || "Patient"}
              </p>
              <p className="mt-0.5 text-xs font-medium text-slate-500">
                {ended && !inCall ? "কল শেষ" : inCall ? "কল চলছে" : "সংযোগ হচ্ছে"}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
              <span
                className={`h-2 w-2 rounded-full ${
                  ended && !inCall
                    ? "bg-slate-400"
                    : phase === "error"
                    ? "bg-amber-500"
                    : "bg-[#25D366] animate-pulse"
                }`}
              />
              {ended && !inCall ? "শেষ" : inCall ? "লাইভ" : "কানেক্টিং"}
            </span>
          </div>
          {/* Desktop header clock; the compact mobile card omits identity text. */}
          <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 pb-3 max-[768px]:hidden">
            <div className="relative w-11 h-11 shrink-0 rounded-full bg-white overflow-hidden">
              <Image src="/images/Oxpecker_icon.png" alt="Oxpecker AI" fill sizes="44px" className="object-contain p-1.5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-black leading-tight text-slate-800">Oxpecker AI</p>
              <p className="text-[11.5px] font-semibold leading-tight text-slate-500">
                {inCall ? "কল চলছে" : "ভয়েস কল"}
              </p>
            </div>
            <div className="min-w-[82px] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-center max-[768px]:hidden">
              <p className="text-[23px] font-bold tracking-tight text-slate-800 tabular-nums leading-none" aria-label="কত সময় ধরে কল চলছে">
                {mm}:{ss}
              </p>
              {nearEnd && <p className="mt-1 text-[11px] font-bold text-red-500">সময় প্রায় শেষ</p>}
            </div>
          </div>

          {/* Mobile switched WhatsApp-style call stage (opaque page; chat stays hidden behind). */}
          <div className="flex min-h-0 flex-col items-center justify-center py-2 max-[768px]:flex-1">
            {ended && !inCall ? (
              <div className="w-full max-w-sm rounded-[10px] border border-slate-200 bg-white p-5 shadow-none max-[768px]:overflow-y-auto">{body}</div>
            ) : phase === "emergency" && emergency ? (
              <div className="w-full max-w-sm rounded-[10px] border border-red-200 bg-white p-5 text-center text-sm font-semibold text-red-700 shadow-none" role="alert">
                <p className="text-base font-bold">{emergency.condition}</p>
                <a href={`tel:${emergency.callNumber}`} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-[10px] bg-red-600 px-5 font-bold text-white">
                  <FaPhoneIcon size={15} /> ৯৯৯-এ কল করুন
                </a>
              </div>
            ) : phase === "error" && errorInfo ? (
              <div className="w-full max-w-sm rounded-[10px] border border-amber-200 bg-white p-4 shadow-none" role="status">
                <ErrorPanel info={errorInfo} onRetry={() => void start()} />
              </div>
            ) : null}
            {!(ended && !inCall) && !(phase === "error" && errorInfo) && (
              <div className="flex flex-col items-center">
                {/* Flat minimal caller emblem on mobile */}
                <div className="relative mb-5 hidden items-center justify-center max-[768px]:flex">
                  {waveActive && (
                    <span
                      className={`absolute h-28 w-28 rounded-full opacity-20 animate-ping ${
                        phase === "speaking" ? "bg-sky-400" : "bg-[#25D366]"
                      }`}
                    />
                  )}
                  <div
                    className={`relative flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border-2 bg-white shadow-none transition-colors ${
                      muted
                        ? "border-rose-300"
                        : phase === "speaking"
                        ? "border-sky-400"
                        : inCall
                        ? "border-[#25D366]"
                        : "border-slate-200"
                    }`}
                  >
                    <Image src="/images/Oxpecker_icon.png" alt="Oxpecker AI" fill sizes="96px" className="object-contain p-3.5" />
                  </div>
                </div>

                <p className="text-center text-sm font-semibold text-slate-700 max-[768px]:text-[17px]" aria-live="polite">
                  {statusText}
                </p>
                {phase === "connecting" && (
                  <p className="mt-1 flex items-center justify-center gap-1.5 text-xs font-medium text-slate-500">
                    <Loader2 size={13} className="animate-spin" /> মাইক্রোফোন চালু হচ্ছে…
                  </p>
                )}
                <div className="mt-2.5">
                  <VoiceWaveform
                    level={waveformLevel}
                    active={waveActive}
                    color={phase === "speaking" ? "bg-sky-500" : "bg-[#25D366]"}
                  />
                </div>
                <p
                  className={`mt-2 text-center text-sm font-bold tabular-nums max-[768px]:text-[24px] max-[768px]:tracking-tight ${
                    nearEnd ? "text-red-600" : "text-slate-800"
                  }`}
                  aria-label="কত সময় ধরে কল চলছে"
                >
                  {mm}:{ss}{nearEnd && <span className="ml-2 text-xs">সময় প্রায় শেষ</span>}
                </p>

                {inCall && (
                  <div className="mt-3 w-full max-w-[310px] text-center">
                    {locationShared ? (
                      <span className="inline-flex items-center gap-1.5 rounded-[10px] border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-700 shadow-none">
                        <MapPin size={13} />
                        {locationLabel ? `লোকেশন: ${locationLabel}` : "লোকেশন যুক্ত হয়েছে"}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleShareLocation()}
                        disabled={locationBusy}
                        className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[10px] border px-4 py-2 text-xs font-semibold shadow-none transition-colors disabled:opacity-60 ${
                          locationPrompted
                            ? "border-sky-400 bg-sky-50 text-sky-800"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        <MapPin size={14} />
                        {locationBusy ? "লোকেশন নেওয়া হচ্ছে…" : "লোকেশন শেয়ার করুন"}
                      </button>
                    )}
                    {locationError && (
                      <p className="mt-1.5 text-[11px] font-medium text-amber-700">{locationError}</p>
                    )}
                  </div>
                )}

                {inCall && bookedSlip && (
                  <div className="mt-3 w-full max-w-[320px] rounded-[10px] border border-emerald-200 bg-white px-3.5 py-3 text-left shadow-none">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                      <CheckCircle2 size={14} /> বুকিং পাস তৈরি হয়েছে ({bookedSlip.reference})
                    </p>
                    <p className="mt-1 truncate text-xs font-bold text-slate-900">{bookedSlip.doctorName}</p>
                    <p className="truncate text-[11px] text-slate-600">
                      {bookedSlip.hospital} · ৳{bookedSlip.fee} · {bookedSlip.slotLabel}
                    </p>
                    <Link
                      href={`/voice-slip/${encodeURIComponent(bookedSlip.appointmentId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2.5 flex min-h-9 w-full items-center justify-center rounded-lg bg-[#25D366] px-3 text-xs font-bold text-white hover:bg-[#1fb855]"
                    >
                      বুকিং পাস দেখুন / প্রিন্ট করুন
                    </Link>
                  </div>
                )}

                {inCall && !bookedSlip && recommendedDoctors.length > 0 && (
                  <div className="mt-3 w-full max-w-[310px] rounded-[10px] border border-slate-200 bg-white px-3.5 py-2.5 text-left shadow-none">
                    <p className="text-[11px] font-semibold text-sky-700">সুপারিশকৃত ডাক্তার</p>
                    <p className="mt-0.5 truncate text-xs font-bold text-slate-900">{recommendedDoctors[0].name}</p>
                    <p className="truncate text-[11px] text-slate-600">
                      {recommendedDoctors[0].speciality} · ফি ৳{recommendedDoctors[0].consultationFeeBdt}
                      {recommendedDoctors[0].distanceKm != null ? ` · ${recommendedDoctors[0].distanceKm} কিমি` : ""}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Mobile bottom control dock (flat minimal box with light 10px corners, no 3D shadow). */}
          {!(ended && !inCall) && (
            <div className="shrink-0 border-t border-slate-200 pt-2 max-[768px]:rounded-[10px] max-[768px]:border max-[768px]:border-slate-200 max-[768px]:bg-white max-[768px]:px-4 max-[768px]:py-3.5 max-[768px]:shadow-none">
              <div className="flex items-start justify-center gap-6 max-[360px]:gap-3">
                <ControlButton
                  onClick={toggleMute}
                  on={muted}
                  muted={muted}
                  label={muted ? "আনমিউট" : "মিউট"}
                  icon={muted ? <MicOff size={24} /> : <Mic size={24} />}
                />
                <ControlButton
                  onClick={toggleSpeaker}
                  on={!loud}
                  label={loud ? "শব্দ কমান" : "শব্দ বাড়ান"}
                  icon={loud ? <Volume2 size={24} /> : <Volume1 size={24} />}
                />
                <ControlButton onClick={() => endCall("user")} danger label="শেষ" icon={<PhoneOff size={26} />} />
              </div>
            </div>
          )}
        </div>

        {/* GLASSY POPUP — waveform + popup timer + icons only, draggable and
            resizable; the call and the shared clock are unaffected by moves. */}
        {!(ended && !inCall) && (
          <VoicePopup
            level={waveformLevel}
            waveActive={waveActive}
            waveColor={phase === "speaking" ? "bg-sky-500" : "bg-[#25D366]"}
            mmss={`${mm}:${ss}`}
            warned={nearEnd}
            muted={muted}
            loud={loud}
            onToggleMute={toggleMute}
            onToggleSpeaker={toggleSpeaker}
            onEnd={() => endCall("user")}
          />
        )}

        {ended && !inCall && (
          <div className="pointer-events-auto fixed left-1/2 top-1/2 z-[125] w-[min(360px,90vw)] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-slate-200 bg-white p-5 max-[768px]:hidden">
            <p className="text-base font-bold text-slate-800">কলটি শেষ হয়েছে · {mm}:{ss}</p>
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => void start()} className="min-h-11 flex-1 rounded-lg bg-[#25D366] px-4 text-sm font-semibold text-white hover:bg-[#1fb855]">
                আবার কল করুন
              </button>
              <button type="button" onClick={() => onCloseRef.current()} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                বন্ধ করুন
              </button>
            </div>
          </div>
        )}

        {phase === "error" && errorInfo && (
          <div className="pointer-events-auto fixed bottom-5 left-5 z-[125] max-w-sm rounded-lg border border-amber-200 bg-white p-4 max-[768px]:hidden" role="alert">
            <p className="text-sm font-semibold text-slate-800">{errorInfo.title}</p>
            <p className="mt-1 text-sm text-slate-600">{errorInfo.detail}</p>
            <div className="mt-3 flex gap-2">
              {errorInfo.kind !== "unsupported" && <button type="button" onClick={() => void start()} className="min-h-11 rounded-lg bg-[#25D366] px-4 text-sm font-semibold text-white hover:bg-[#1fb855]">আবার চেষ্টা</button>}
              <button type="button" onClick={() => endCall("user")} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">কল শেষ</button>
            </div>
          </div>
        )}

        {needsTap && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center bg-white/85 backdrop-blur-[2px]">
            <button
              type="button"
              onClick={() => void handleTap()}
                className="flex min-h-11 flex-col items-center gap-3 rounded-lg bg-sky-700 px-8 py-6 text-lg font-bold text-white shadow-none transition-colors hover:bg-sky-800 active:bg-sky-900"
            >
              <VolumeX size={30} />
              শব্দ শুনতে এখানে একবার ট্যাপ করুন
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <AnimatePresence>
      <motion.div
        key="voice-call"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        lang={langRef.current}
        className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-sm flex items-stretch sm:items-center justify-center font-bengali"
        role="dialog"
        aria-modal="true"
        aria-label="Oxpecker AI ভয়েস কল"
      >
        {/* 100dvh, not 100vh: mobile browser chrome must never hide the controls.
            On desktop the same screen is a centred phone-width column that runs
            the full height — not a short card that grows as people talk. */}
        <div className="relative w-full h-[100dvh] max-h-[100dvh] sm:h-[92dvh] sm:max-h-[92dvh] sm:max-w-[430px] sm:rounded-[28px] bg-white flex flex-col overflow-hidden shadow-2xl">
          {/* TOP — identity and the live call timer, always visible */}
          <div
            className="flex items-center gap-3 px-5 pb-3 border-b border-slate-100 shrink-0"
            style={{ paddingTop: "max(1.5rem, env(safe-area-inset-top))" }}
          >
            <div className="relative w-11 h-11 shrink-0 rounded-full bg-white overflow-hidden">
              <Image src="/images/Oxpecker_icon.png" alt="Oxpecker AI" fill sizes="44px" className="object-contain p-1.5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-black text-slate-800 leading-tight">Oxpecker AI</p>
              <p className="text-[11.5px] font-semibold leading-tight text-slate-400">
                {inCall ? "কল চলছে" : "ভয়েস কল"}
              </p>
            </div>
            <div className="min-w-[82px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-center">
              <p className="text-[23px] font-bold tracking-tight text-slate-800 tabular-nums leading-none" aria-label="কত সময় ধরে কল চলছে">
                {mm}:{ss}
              </p>
              {nearEnd && <p className="mt-1 text-[10px] font-semibold text-red-600">সময় প্রায় শেষ</p>}
            </div>
          </div>

          {/* CENTRE — the popup zone: status, the live waveform and the same
              mm:ss clock as the header (one clock, shown twice: the owner asked
              for the seconds to be visible in the popup too). Fixed height, so
              a long Bengali line can never push it around. */}
          <div className="px-5 pt-4 pb-1 shrink-0">
            <p className="text-center text-[18px] font-medium text-slate-800" aria-live="polite">
              {statusText}
            </p>
            <div className="mt-1">
              <VoiceWaveform
                level={waveformLevel}
                active={waveActive}
                color={phase === "speaking" ? "bg-sky-500" : "bg-[#25D366]"}
              />
            </div>
            <p
              className="mt-1 text-center text-[13px] font-bold tabular-nums text-slate-400"
              aria-label="কত সময় ধরে কল চলছে"
            >
              {mm}:{ss}
              {warned && <span className="ml-2 text-red-500">সময় প্রায় শেষ</span>}
            </p>
            {phase === "connecting" && (
              <p className="mt-1 flex items-center justify-center gap-2 text-[13px] font-semibold text-slate-400">
                <Loader2 size={15} className="animate-spin" /> মাইক্রোফোন চালু হচ্ছে…
              </p>
            )}
          </div>

          {/* TIMELINE — a record for helpers; audio is what leads.
              The newest line sits just above the controls (mt-auto), so the
              caller's eye never has to chase a growing list downwards. */}
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 flex flex-col">
            <div className="mt-auto w-full">{body}</div>
          </div>

          {/* BOTTOM — exactly three controls while the call is live. Once it has
              ended the panel above owns the actions, so the mic/speaker/end row
              is removed rather than left there doing nothing. */}
          {!(ended && !inCall) && (
            <div
              className="shrink-0 border-t border-slate-200 bg-white/90 px-5 pt-3"
              style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
            >
              <div className="flex items-start justify-center gap-7 sm:gap-9">
                <ControlButton
                  onClick={toggleMute}
                  on={muted}
                  muted={muted}
                  label={muted ? "আনমিউট" : "মিউট"}
                  icon={muted ? <MicOff size={24} /> : <Mic size={24} />}
                />
                <ControlButton
                  onClick={toggleSpeaker}
                  on={!loud}
                  label={loud ? "শব্দ কমান" : "শব্দ বাড়ান"}
                  icon={loud ? <Volume2 size={24} /> : <Volume1 size={24} />}
                />
                <ControlButton onClick={() => endCall("user")} danger label="শেষ" icon={<PhoneOff size={26} />} />
              </div>
            </div>
          )}

          {/* Shown ONLY if the browser itself blocked audio (autoplay policy). */}
          {needsTap && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/95 sm:rounded-[28px]">
              <button
                type="button"
                onClick={() => void handleTap()}
                className="flex min-h-11 flex-col items-center gap-3 rounded-lg bg-sky-700 px-8 py-6 text-lg font-bold text-white shadow-none transition-colors hover:bg-sky-800 active:bg-sky-900"
              >
                <VolumeX size={30} />
                শব্দ শুনতে এখানে একবার ট্যাপ করুন
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
