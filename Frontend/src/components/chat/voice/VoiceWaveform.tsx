"use client";

import { useEffect, useRef } from "react";

type VoiceWaveformProps = {
  level: number;
  active: boolean;
  color?: string;
};

const BAR_SCALE = [0.38, 0.58, 0.78, 1, 0.78, 0.58, 0.38];

/** A compact level meter driven only by the live analyser value. */
export function VoiceWaveform({ level, active, color = "bg-sky-500" }: VoiceWaveformProps) {
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const latestRef = useRef({ level, active });
  latestRef.current = { level, active };

  useEffect(() => {
    let frame = 0;
    let smoothed = 0;

    const renderFrame = () => {
      const current = latestRef.current;
      const target = current.active ? Math.max(0, Math.min(1, current.level * 9)) : 0;
      smoothed += (target - smoothed) * (target > smoothed ? 0.58 : 0.18);

      barsRef.current.forEach((bar, index) => {
        if (!bar) return;
        const height = current.active ? 2 + smoothed * 25 * BAR_SCALE[index] : 2;
        bar.style.height = `${height.toFixed(1)}px`;
      });

      frame = requestAnimationFrame(renderFrame);
    };

    frame = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="flex h-8 min-w-24 items-center justify-center gap-1.5" aria-hidden="true">
      {BAR_SCALE.map((_, index) => (
        <span
          key={index}
          ref={(element) => { barsRef.current[index] = element; }}
          className={`w-1.5 rounded-full ${active ? color : "bg-slate-300"}`}
          style={{ height: "2px" }}
        />
      ))}
    </div>
  );
}
