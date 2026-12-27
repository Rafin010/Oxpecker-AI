"use client";

import { useEffect, useRef, useState } from "react";
import { formatTakaRange } from "@/lib/test-jachai/format";

/**
 * Smoothly animates a BDT range when totals change (e.g. toggling tests).
 * Respects prefers-reduced-motion.
 */
export function AnimatedAmount({
  range,
  className,
}: {
  range: [number, number];
  className?: string;
}) {
  const [min, max] = range;
  const [display, setDisplay] = useState<[number, number]>(range);
  const fromRef = useRef<[number, number]>(range);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const reduce =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = fromRef.current;
    const to: [number, number] = [min, max];
    if (reduce || (from[0] === to[0] && from[1] === to[1])) {
      fromRef.current = to;
      setDisplay(to);
      return;
    }

    const duration = 420;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next: [number, number] = [
        Math.round(from[0] + (to[0] - from[0]) * eased),
        Math.round(from[1] + (to[1] - from[1]) * eased),
      ];
      setDisplay(next);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        fromRef.current = to;
        setDisplay(to);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = to;
    };
  }, [min, max]);

  return <span className={className}>{formatTakaRange(display)}</span>;
}
