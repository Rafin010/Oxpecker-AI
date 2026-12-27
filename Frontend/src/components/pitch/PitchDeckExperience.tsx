"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import slidesManifest from "../../../public/pitchdeck/slides.json";

interface SlideMeta {
  index: number;
  src: string;
  width: number;
  height: number;
  leftColor: string;
  rightColor: string;
  edgeColor: string;
  glowColor: string;
  isLight: boolean;
}

const SLIDES: SlideMeta[] = slidesManifest.slides;

export default function PitchDeckExperience({ autoAdvanceMs = 0 }: { autoAdvanceMs?: number }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const wheelLockRef = useRef<number>(0);
  const wheelDeltaRef = useRef<number>(0);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [controlsVisible, setControlsVisible] = useState(true);

  const activeSlide = SLIDES[activeIndex] || SLIDES[0];

  const pokeActivity = useCallback(() => {
    setControlsVisible(true);
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
    }
    idleTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 2200);
  }, []);

  const goToSlide = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, Math.min(SLIDES.length - 1, nextIdx));
      setActiveIndex((prev) => {
        if (clamped !== prev) {
          setDirection(clamped > prev ? 1 : -1);
        }
        return clamped;
      });
      pokeActivity();
    },
    [pokeActivity]
  );

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        const target = rootRef.current || document.documentElement;
        if (target?.requestFullscreen) {
          await target.requestFullscreen();
        }
      } else if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {}
    pokeActivity();
  }, [pokeActivity]);

  // Initial idle timer for minimal dots
  useEffect(() => {
    pokeActivity();
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
    };
  }, [pokeActivity]);

  // Optional auto-advance (e.g. investor display: one slide every 10s, loops back to the start).
  useEffect(() => {
    if (!autoAdvanceMs || autoAdvanceMs <= 0) return;
    const timer = window.setTimeout(() => {
      goToSlide((activeIndex + 1) % SLIDES.length);
    }, autoAdvanceMs);
    return () => window.clearTimeout(timer);
  }, [activeIndex, autoAdvanceMs, goToSlide]);

  // Keyboard shortcuts: F / Ctrl+F for fullscreen + smooth slide switching
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      if (key === "f" && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        void toggleFullscreen();
        return;
      }

      if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown" || e.key === " " || e.key === "Enter") {
        e.preventDefault();
        goToSlide(activeIndex + 1);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Backspace") {
        e.preventDefault();
        goToSlide(activeIndex - 1);
      } else if (e.key === "Home") {
        e.preventDefault();
        goToSlide(0);
      } else if (e.key === "End") {
        e.preventDefault();
        goToSlide(SLIDES.length - 1);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const num = Number(e.key) - 1;
        if (num < SLIDES.length) {
          e.preventDefault();
          goToSlide(num);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [activeIndex, goToSlide, toggleFullscreen]);

  // Debounced wheel/trackpad switching so 1 gesture switches cleanly by 1 slide
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const now = performance.now();
      const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(rawDelta) < 2) return;

      if (now - wheelLockRef.current < 420) {
        return;
      }

      wheelDeltaRef.current += rawDelta;
      if (Math.abs(wheelDeltaRef.current) >= 28) {
        const step = wheelDeltaRef.current > 0 ? 1 : -1;
        wheelDeltaRef.current = 0;
        wheelLockRef.current = now;
        goToSlide(activeIndex + step);
      }
    },
    [activeIndex, goToSlide]
  );

  // Touch swipe switching for mobile & touch screens
  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const touch = e.touches[0];
    if (touch) {
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    }
  }, []);

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStartRef.current;
      touchStartRef.current = null;
      const touch = e.changedTouches[0];
      if (!start || !touch) return;

      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const primary = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      if (Math.abs(primary) >= 34) {
        goToSlide(activeIndex + (primary < 0 ? 1 : -1));
      }
    },
    [activeIndex, goToSlide]
  );

  return (
    <main
      ref={rootRef}
      onWheel={handleWheel}
      onMouseMove={pokeActivity}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onDoubleClick={() => void toggleFullscreen()}
      tabIndex={0}
      aria-label={`Oxpecker AI Pitch Deck — Slide ${activeSlide.index} of ${SLIDES.length}`}
      className="fixed inset-0 h-[100dvh] w-screen overflow-hidden bg-[#05070c] outline-none select-none"
      style={{ zIndex: 2147483647 }}
    >
      {/* YouTube-style Ambient Mode Backdrop: live blurred color bleed matching each slide */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden" data-ambient-layer="true">
        {SLIDES.map((slide, idx) => {
          const isCurrent = idx === activeIndex;
          return (
            <div
              key={`ambient-${slide.index}`}
              className="absolute inset-0 transition-opacity duration-700 ease-out will-change-[opacity]"
              style={{ opacity: isCurrent ? 1 : 0 }}
            >
              {/* Dynamic ambient color bleed cloned from the slide itself */}
              <img
                src={slide.src}
                alt=""
                aria-hidden="true"
                decoding="async"
                className="h-full w-full object-cover scale-[1.08] blur-[60px] md:blur-[76px] saturate-[3.2] contrast-[1.12] brightness-[0.78]"
              />
              {/* Soft directional side shadows tinted to the slide edges */}
              <div
                className="absolute inset-0 opacity-45 mix-blend-screen"
                style={{
                  background: `radial-gradient(55% 75% at 15% 50%, ${slide.leftColor} 0%, transparent 70%), radial-gradient(55% 75% at 85% 50%, ${slide.rightColor} 0%, transparent 70%), radial-gradient(70% 60% at 50% 50%, ${slide.glowColor}77 0%, transparent 75%)`,
                }}
              />
            </div>
          );
        })}
        {/* Cinema vignette so ambient glow stays soft and refined around edges */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse at center, rgba(5,7,12,0.06) 38%, rgba(4,6,11,0.58) 100%)",
          }}
        />
      </div>

      {/* Pure Edge-to-Edge Fullscreen Slide Stage (Zero extra boxes or card borders) */}
      <div className="relative z-10 flex h-full w-full items-center justify-center">
        <div
          className="relative w-[min(100vw,calc(100dvh*16/9))] h-[min(100dvh,calc(100vw*9/16))] transition-shadow duration-700 ease-out"
          style={{
            boxShadow: `0 0 110px 6px ${activeSlide.glowColor}59, 0 28px 90px -12px rgba(0,0,0,0.85)`,
          }}
        >
          {SLIDES.map((slide, idx) => {
            const isCurrent = idx === activeIndex;
            const offset = idx - activeIndex;
            const hiddenShift = offset === 0 ? 0 : offset > 0 ? 22 : -22;
            const exitShift = !isCurrent && Math.abs(offset) <= 1 ? hiddenShift : direction * 18;

            return (
              <section
                key={slide.index}
                data-slide-index={idx}
                aria-hidden={!isCurrent}
                aria-label={`Slide ${slide.index} of ${SLIDES.length}`}
                className="absolute inset-0 will-change-[opacity,transform]"
                style={{
                  opacity: isCurrent ? 1 : 0,
                  transform: isCurrent
                    ? "translate3d(0, 0, 0) scale(1)"
                    : `translate3d(${exitShift}px, 0, 0) scale(0.985)`,
                  transition:
                    "opacity 440ms cubic-bezier(0.22, 1, 0.36, 1), transform 520ms cubic-bezier(0.22, 1, 0.36, 1)",
                  pointerEvents: isCurrent ? "auto" : "none",
                }}
              >
                <img
                  src={slide.src}
                  alt={`Oxpecker AI Pitch Deck Slide ${slide.index}`}
                  width={slide.width}
                  height={slide.height}
                  loading={idx < 4 ? "eager" : "lazy"}
                  decoding="async"
                  draggable={false}
                  className="h-full w-full object-contain"
                />
              </section>
            );
          })}
        </div>
      </div>

      {/* Boxless Minimal Dot Indicator (no pill container, auto-dims cleanly when idle) */}
      <nav
        aria-label="Slide pagination"
        className={`fixed inset-x-0 bottom-3.5 z-20 flex items-center justify-center transition-opacity duration-500 ${
          controlsVisible ? "opacity-95" : "opacity-25 hover:opacity-95"
        }`}
      >
        <div className="flex items-center gap-2 px-2 py-1" role="tablist" aria-label="Slides">
          {SLIDES.map((s, idx) => {
            const active = idx === activeIndex;
            return (
              <button
                key={s.index}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`Go to slide ${s.index}`}
                onClick={() => goToSlide(idx)}
                className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer focus:outline-none ${
                  active
                    ? "w-6 bg-white shadow-[0_0_10px_rgba(255,255,255,0.85)]"
                    : "w-1.5 bg-white/40 hover:bg-white/80"
                }`}
              />
            );
          })}
        </div>
      </nav>
    </main>
  );
}
