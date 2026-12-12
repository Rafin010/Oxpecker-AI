"use client";

/**
 * Live voice waveform — driven by ACTUAL audio level (mic input while
 * listening, the TTS output analyser while speaking), never a decorative loop.
 *
 * The raw level is smoothed (fast attack, slower release) so the bars move
 * like a natural voice envelope instead of flickering with every RMS spike.
 * The only thing that moves without sound is the idle "breathing": a slow
 * scale on the whole group, so the screen never looks frozen while the
 * assistant thinks. It is deliberately subtle and carries no information.
 */
import { useRef } from "react";

const BARS = [0.35, 0.55, 0.8, 1, 0.8, 0.55, 0.35];

export function VoiceWaveform({
  level,
  active,
  color = "bg-sky-500",
}: {
  level: number;
  active: boolean;
  color?: string;
}) {
  // Envelope smoothing: rise quickly with the voice, fall gently after it —
  // the shape reads as natural speech rather than a jittering meter.
  const smoothRef = useRef(0);
  const raw = Math.max(0, Math.min(1, level * 2.4));
  const prev = smoothRef.current;
  const amount = raw > prev ? prev + (raw - prev) * 0.55 : prev + (raw - prev) * 0.25;
  smoothRef.current = amount;

  return (
    <div className="flex h-10 items-center justify-center gap-1.5" aria-hidden="true">
      {BARS.map((base, i) => {
        // Per-bar phase so the shape ripples instead of pulsing as one block.
        const wobble = 0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + amount * 7));
        // Idle is a quiet, recognisable waveform instead of seven dots. While
        // active, heights continue to follow the measured microphone/output level.
        const h = active
          ? Math.max(0.25, Math.min(1, amount * base * wobble * 1.6))
          : 0.38 + base * 0.12;
        return (
          <span
            key={i}
            className={`w-1.5 rounded-full transition-[height,background-color] duration-100 ease-out ${
              active ? color : "bg-slate-300"
            }`}
            style={{ height: `${Math.round(h * 100)}%` }}
          />
        );
      })}
    </div>
  );
}
