"use client";

/**
 * Oxpecker AI — /video kiosk screen.
 *
 * Full-screen, always-on, looping brand video with zero chrome:
 * no controls, no time/progress bar, no download/link, no seeking, no pausing.
 * Any accidental interaction (click, key, media key, tab switch, stall) resumes
 * playback on its own, and a watchdog keeps the loop running indefinitely.
 */

import { useCallback, useEffect, useRef } from "react";

const VIDEO_SRC = "/videos/oxpecker-intro.mp4";

const BLOCKED_KEYS = new Set([
  " ",
  "Spacebar",
  "Enter",
  "k",
  "K",
  "j",
  "J",
  "l",
  "L",
  "m",
  "M",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "MediaPlayPause",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "MediaStop",
]);

type WakeLockSentinelLike = { release: () => Promise<void>; released?: boolean };
type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
};

export default function IntroVideoKiosk() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastGoodTimeRef = useRef(0);
  const lastObservedTimeRef = useRef(0);
  const lastProgressAtRef = useRef(Date.now());
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);

  const playNow = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.ended) {
      try {
        v.currentTime = 0;
      } catch {
        /* ignore */
      }
    }
    if (v.paused) {
      const result = v.play();
      if (result && typeof result.catch === "function") result.catch(() => {});
    }
  }, []);

  /** Reload the source with backoff if the video errors out. */
  const recover = useCallback(() => {
    if (retryTimerRef.current !== null) return;
    const delay = Math.min(1000 * 2 ** Math.min(retryCountRef.current, 4), 8000);
    retryCountRef.current += 1;
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      const v = videoRef.current;
      if (!v) return;
      try {
        v.src = `${VIDEO_SRC}?r=${retryCountRef.current}`;
        v.load();
      } catch {
        /* ignore */
      }
      playNow();
    }, delay);
  }, [playNow]);

  const handleTimeUpdate = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    lastObservedTimeRef.current = t;
    lastProgressAtRef.current = Date.now();
    retryCountRef.current = 0;
    if (t > 0.05) lastGoodTimeRef.current = t;
  }, []);

  /** Block any seek that is not the natural loop wrap back to the start. */
  const handleSeeking = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    if (t > 0.35 && Math.abs(t - lastGoodTimeRef.current) > 1.25) {
      try {
        v.currentTime = lastGoodTimeRef.current;
      } catch {
        /* ignore */
      }
    }
  }, []);

  const handleEnded = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    try {
      v.currentTime = 0;
    } catch {
      /* ignore */
    }
    playNow();
  }, [playNow]);

  /** Press F to toggle real browser fullscreen (kiosk container), F again / Esc to exit. */
  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      const target = containerRef.current ?? document.documentElement;
      if (typeof target.requestFullscreen === "function") {
        await target.requestFullscreen({ navigationUI: "hide" });
      } else {
        const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        if (v && typeof v.webkitEnterFullscreen === "function") v.webkitEnterFullscreen();
      }
    } catch {
      /* fullscreen may be blocked by the browser; playback keeps running */
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const v = videoRef.current;
    root.classList.add("ox-video-mode");

    if (v) {
      v.muted = true;
      v.defaultMuted = true;
      v.loop = true;
      v.playsInline = true;
      v.controls = false;
      v.disablePictureInPicture = true;
      v.setAttribute("disablepictureinpicture", "");
      v.setAttribute("disableRemotePlayback", "");
      v.setAttribute("controlslist", "nodownload noplaybackrate noremoteplayback");
      v.setAttribute("webkit-playsinline", "true");
      try {
        v.currentTime = 0;
      } catch {
        /* ignore */
      }
      playNow();
    }

    const prevent = (event: Event) => {
      event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const isF = event.key === "f" || event.key === "F";
      if (isF && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        void toggleFullscreen();
        playNow();
        return;
      }
      const isDigit = event.key >= "0" && event.key <= "9";
      if (BLOCKED_KEYS.has(event.key) || isDigit) {
        event.preventDefault();
        event.stopPropagation();
        playNow();
      }
    };

    const onGesture = () => playNow();

    const acquireWakeLock = async () => {
      const nav = navigator as NavigatorWithWakeLock;
      if (!nav.wakeLock || document.visibilityState !== "visible") return;
      if (wakeLockRef.current && !wakeLockRef.current.released) return;
      try {
        wakeLockRef.current = await nav.wakeLock.request("screen");
      } catch {
        /* wake lock is optional */
      }
    };

    const onFullscreenChange = () => {
      playNow();
      void acquireWakeLock();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        playNow();
        void acquireWakeLock();
      }
    };

    document.addEventListener("contextmenu", prevent, true);
    document.addEventListener("dragstart", prevent, true);
    document.addEventListener("selectstart", prevent, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("touchstart", onGesture, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("focus", onGesture);
    void acquireWakeLock();

    // Watchdog: keep the loop alive even if something paused, froze, or errored it.
    const watchdog = window.setInterval(() => {
      const el = videoRef.current;
      if (!el) return;
      if (el.error) {
        recover();
        return;
      }
      if (el.paused || el.ended) playNow();
      if (el.readyState >= 2) {
        const t = el.currentTime;
        if (Math.abs(t - lastObservedTimeRef.current) > 0.03) {
          lastObservedTimeRef.current = t;
          lastProgressAtRef.current = Date.now();
          retryCountRef.current = 0;
          if (t > 0.05) lastGoodTimeRef.current = t;
        } else if (document.visibilityState === "visible" && Date.now() - lastProgressAtRef.current > 7000) {
          // Playback froze (network stall / decoder hiccup): reload and resume.
          lastProgressAtRef.current = Date.now();
          lastObservedTimeRef.current = -1;
          try {
            el.load();
          } catch {
            /* ignore */
          }
          playNow();
        }
      }
    }, 1000);

    return () => {
      root.classList.remove("ox-video-mode");
      window.clearInterval(watchdog);
      if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
      document.removeEventListener("contextmenu", prevent, true);
      document.removeEventListener("dragstart", prevent, true);
      document.removeEventListener("selectstart", prevent, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("touchstart", onGesture, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("focus", onGesture);
      const lock = wakeLockRef.current;
      wakeLockRef.current = null;
      if (lock && !lock.released) void Promise.resolve(lock.release()).catch(() => {});
    };
  }, [playNow, recover, toggleFullscreen]);

  return (
    <div
      ref={containerRef}
      className="ox-video-kiosk fixed inset-0 flex items-center justify-center overflow-hidden bg-black"
      onDoubleClick={() => void toggleFullscreen()}
      style={{
        zIndex: 2147483647,
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }}
      role="region"
      aria-label="Oxpecker AI intro video"
      onContextMenu={(event) => event.preventDefault()}
    >
      <video
        ref={videoRef}
        src={VIDEO_SRC}
        className="pointer-events-none h-full w-full select-none bg-black object-contain"
        style={{ outline: "none" }}
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        controls={false}
        disablePictureInPicture
        disableRemotePlayback
        controlsList="nodownload noplaybackrate noremoteplayback"
        tabIndex={-1}
        draggable={false}
        aria-hidden="true"
        onCanPlay={playNow}
        onLoadedData={playNow}
        onPause={playNow}
        onEnded={handleEnded}
        onTimeUpdate={handleTimeUpdate}
        onSeeking={handleSeeking}
        onError={recover}
      />
    </div>
  );
}
