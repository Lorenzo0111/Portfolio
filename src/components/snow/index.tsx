"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { startSnow } from "./engine";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/**
 * Interactive snowfall. Nothing is rendered, and no listener is attached, when
 * the visitor prefers reduced motion (also if they switch it on mid-visit).
 */
export default function Snow() {
  const reduced = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(REDUCED_MOTION).matches,
    // Unknown on the server: assume reduced so the snow only starts if allowed
    () => true,
  );

  return reduced ? null : <SnowCanvas />;
}

function SnowCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (ref.current) return startSnow(ref.current);
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className="pointer-events-none fixed inset-0 z-70 h-full w-full print:hidden"
    />
  );
}
