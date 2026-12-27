"use client";

import { useCallback, useMemo, useRef, useState } from "react";

export interface LiveDoctorOption {
  rank: number;
  isBestRecommended?: boolean;
  id: string;
  name: string;
  degree: string;
  speciality: string;
  hospital: string;
  location: string;
  consultationFeeBdt: number;
  rating: number;
  experienceYears?: number;
  distanceKm: number | null;
  availableSlots: string[];
}

export interface LiveSlipPayload {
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

type LiveEvent =
  | { type: "ready" | "turnComplete" | "interrupted" | "closed" | "location_required" }
  | { type: "audio"; audio: string }
  | { type: "transcription"; role: "user" | "assistant"; text: string }
  | { type: "location_updated"; lat: number | null; lng: number | null; label: string | null }
  | { type: "doctor_options"; doctors: LiveDoctorOption[] }
  | { type: "booking_complete"; slip: LiveSlipPayload }
  | { type: "error"; code: string };

function encodePcmBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function decodePcmBase64(encoded: string): Float32Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  return samples;
}

export function useGeminiLive(
  onEvent: (event: LiveEvent) => void,
  onMicLevel: (level: number) => void,
  onOutputLevel: (level: number) => void,
) {
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const outputContextRef = useRef<AudioContext | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const inputRafRef = useRef<number | null>(null);
  const outputRafRef = useRef<number | null>(null);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef(0);
  const mutedRef = useRef(false);
  const volumeRef = useRef(0.82);
  const onEventRef = useRef(onEvent);
  const onMicLevelRef = useRef(onMicLevel);
  const onOutputLevelRef = useRef(onOutputLevel);
  const transcriptionRef = useRef<{ user: string; assistant: string }>({ user: "", assistant: "" });
  onEventRef.current = onEvent;
  onMicLevelRef.current = onMicLevel;
  onOutputLevelRef.current = onOutputLevel;

  const stopPlayback = useCallback(() => {
    for (const source of sourcesRef.current) {
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
    }
    sourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    onOutputLevelRef.current(0);
  }, []);

  const disconnect = useCallback(async () => {
    setConnected(false);
    mutedRef.current = false;
    socketRef.current?.close(1000, "Call ended");
    socketRef.current = null;
    stopPlayback();
    if (inputRafRef.current !== null) cancelAnimationFrame(inputRafRef.current);
    if (outputRafRef.current !== null) cancelAnimationFrame(outputRafRef.current);
    inputRafRef.current = null;
    outputRafRef.current = null;
    inputAnalyserRef.current = null;
    outputAnalyserRef.current = null;
    onMicLevelRef.current(0);
    onOutputLevelRef.current(0);
    streamRef.current = null;
    transcriptionRef.current = { user: "", assistant: "" };
    const contexts = [inputContextRef.current, outputContextRef.current];
    inputContextRef.current = null;
    outputContextRef.current = null;
    await Promise.all(contexts.filter(Boolean).map((context) => context!.close().catch(() => {})));
  }, [stopPlayback]);

  const connect = useCallback(async (sessionId: string, stream: MediaStream) => {
    await disconnect();
    streamRef.current = stream;
    const input = new AudioContext({ sampleRate: 16000 });
    const output = new AudioContext({ sampleRate: 24000 });
    inputContextRef.current = input;
    outputContextRef.current = output;
    if (input.sampleRate !== 16000 || output.sampleRate !== 24000) {
      await Promise.all([input.close().catch(() => {}), output.close().catch(() => {})]);
      inputContextRef.current = null;
      outputContextRef.current = null;
      throw new Error("LIVE_AUDIO_SAMPLE_RATE_UNSUPPORTED");
    }
    await input.resume();
    await output.resume();

    const inputAnalyser = input.createAnalyser();
    inputAnalyser.fftSize = 512;
    inputAnalyser.smoothingTimeConstant = 0;
    inputAnalyserRef.current = inputAnalyser;
    const inputSamples = new Float32Array(inputAnalyser.fftSize);
    const sampleInput = () => {
      inputRafRef.current = requestAnimationFrame(sampleInput);
      inputAnalyser.getFloatTimeDomainData(inputSamples);
      let sum = 0;
      for (let i = 0; i < inputSamples.length; i++) sum += inputSamples[i] * inputSamples[i];
      onMicLevelRef.current(Math.sqrt(sum / inputSamples.length));
    };
    inputRafRef.current = requestAnimationFrame(sampleInput);

    const outputAnalyser = output.createAnalyser();
    outputAnalyser.fftSize = 512;
    outputAnalyser.smoothingTimeConstant = 0;
    outputAnalyser.connect(output.destination);
    outputAnalyserRef.current = outputAnalyser;
    const outputSamples = new Float32Array(outputAnalyser.fftSize);
    const sampleOutput = () => {
      outputRafRef.current = requestAnimationFrame(sampleOutput);
      outputAnalyser.getFloatTimeDomainData(outputSamples);
      let sum = 0;
      for (let i = 0; i < outputSamples.length; i++) sum += outputSamples[i] * outputSamples[i];
      onOutputLevelRef.current(Math.sqrt(sum / outputSamples.length));
    };
    outputRafRef.current = requestAnimationFrame(sampleOutput);

    const socketUrl = new URL("/live", window.location.href);
    socketUrl.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    socketUrl.searchParams.set("sessionId", sessionId);
    const socket = new WebSocket(socketUrl);
    socketRef.current = socket;
    let opened = false;
    let ready = false;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    void readyPromise.catch(() => {});
    const readyTimer = window.setTimeout(() => rejectReady(new Error("GEMINI_LIVE_READY_TIMEOUT")), 15_000);
    void readyPromise.then(() => window.clearTimeout(readyTimer), () => window.clearTimeout(readyTimer));
    socket.onmessage = (event) => {
      let message: LiveEvent;
      try { message = JSON.parse(String(event.data)) as LiveEvent; }
      catch { return onEventRef.current({ type: "error", code: "LIVE_EVENT_INVALID" }); }
      if (message.type === "ready") {
        ready = true;
        setConnected(true);
        resolveReady();
      } else if (message.type === "error") {
        if (!ready) rejectReady(new Error(message.code));
        setConnected(false);
      }
      if (message.type === "transcription") {
        transcriptionRef.current[message.role] += message.text;
        return;
      }
      if (message.type === "interrupted") stopPlayback();
      if (message.type === "interrupted" || message.type === "turnComplete") {
        for (const role of ["user", "assistant"] as const) {
          const text = transcriptionRef.current[role].trim();
          if (text) onEventRef.current({ type: "transcription", role, text });
          transcriptionRef.current[role] = "";
        }
      }
      if (message.type === "audio") {
        const ctx = outputContextRef.current;
        if (!ctx) return;
        const samples = decodePcmBase64(message.audio);
        const buffer = ctx.createBuffer(1, samples.length, 24000);
        buffer.copyToChannel(new Float32Array(samples), 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const gain = ctx.createGain();
        gain.gain.value = volumeRef.current;
        source.connect(gain);
        gain.connect(outputAnalyserRef.current || ctx.destination);
        if (nextStartTimeRef.current < ctx.currentTime) nextStartTimeRef.current = ctx.currentTime + 0.03;
        source.start(nextStartTimeRef.current);
        nextStartTimeRef.current += buffer.duration;
        sourcesRef.current.add(source);
        source.onended = () => {
          sourcesRef.current.delete(source);
          source.disconnect();
          gain.disconnect();
        };
      }
      onEventRef.current(message);
    };
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => { opened = true; resolve(); };
      socket.onerror = () => {
        reject(new Error("GEMINI_LIVE_WEBSOCKET_FAILED"));
        rejectReady(new Error("GEMINI_LIVE_WEBSOCKET_FAILED"));
      };
      socket.onclose = (event) => {
        if (!opened) {
          const error = new Error(`GEMINI_LIVE_CONNECT_CLOSED_${event.code}`);
          reject(error);
          rejectReady(error);
        }
        else {
          if (!ready) rejectReady(new Error(`GEMINI_LIVE_CONNECT_CLOSED_${event.code}`));
          setConnected(false);
          onEventRef.current({ type: "closed" });
        }
      };
    });

    const source = input.createMediaStreamSource(stream);
    const inputAnalyserNode = inputAnalyserRef.current;
    const processor = input.createScriptProcessor(1024, 1, 1);
    const mute = input.createGain();
    mute.gain.value = 0;
    processor.onaudioprocess = (audio) => {
      const samples = audio.inputBuffer.getChannelData(0);
      if (mutedRef.current || socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ audio: encodePcmBase64(samples) }));
    };
    source.connect(inputAnalyserNode || processor);
    inputAnalyserNode?.connect(processor);
    processor.connect(mute);
    mute.connect(input.destination);
    await readyPromise;
    return () => {
      source.disconnect();
      processor.disconnect();
      mute.disconnect();
    };
  }, [disconnect, stopPlayback]);

  const setMuted = useCallback((muted: boolean) => { mutedRef.current = muted; }, []);
  const setLoud = useCallback((loud: boolean) => {
    volumeRef.current = loud ? 0.82 : 0.5;
  }, []);
  const sendLocation = useCallback((lat: number | null, lng: number | null, label?: string): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ type: "location", lat, lng, ...(label ? { label } : {}) }));
    return true;
  }, []);
  return useMemo(
    () => ({ connect, disconnect, stopPlayback, setMuted, setLoud, sendLocation, connected }),
    [connect, disconnect, stopPlayback, setMuted, setLoud, sendLocation, connected]
  );
}
