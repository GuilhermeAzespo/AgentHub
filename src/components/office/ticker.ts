"use client";
// Relógio único de animação (~12 ticks/s) compartilhado pela cena e pelos cards.
// Pausa sozinho quando a aba fica oculta ou não há ninguém inscrito.
import { useEffect, useState } from "react";

export const TICK_MS = 83;
type Fn = (tick: number) => void;
const subs = new Set<Fn>();
let raf = 0;
let start = 0;
let last = -1;

function loop(t: number) {
  if (!start) start = t;
  const tick = Math.floor((t - start) / TICK_MS);
  if (tick !== last) {
    last = tick;
    subs.forEach((fn) => fn(tick));
  }
  raf = requestAnimationFrame(loop);
}

function ensure() {
  if (typeof document === "undefined") return;
  const shouldRun = subs.size > 0 && !document.hidden;
  if (shouldRun && !raf) raf = requestAnimationFrame(loop);
  if (!shouldRun && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", ensure);

/** Inscreve fn no relógio enquanto enabled=true. */
export function subscribeTicker(fn: Fn): () => void {
  subs.add(fn);
  ensure();
  return () => {
    subs.delete(fn);
    ensure();
  };
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}
