"use client";
// Personagem pixel art isolado (cards mobile e painel lateral).
import { useEffect, useMemo, useRef } from "react";
import { drawCharacterCard } from "@/office/render";
import { appearanceFor } from "@/office/sprites";
import type { Visual } from "@/office/state";
import { subscribeTicker, usePrefersReducedMotion } from "./ticker";

export function CharacterCanvas({ slug, color, visual, scale = 3 }: { slug: string; color: string; visual: Visual; scale?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const appearance = useMemo(() => appearanceFor(slug, color), [slug, color]);
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    drawCharacterCard(c, appearance, visual, 0);
    if (reduced) return;
    return subscribeTicker((tick) => drawCharacterCard(c, appearance, visual, tick));
  }, [appearance, visual, reduced]);

  return <canvas ref={ref} width={24} height={24} className="pixelated block" style={{ width: 24 * scale, height: 24 * scale }} aria-hidden />;
}
