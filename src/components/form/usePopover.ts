"use client";
// Posicionamento de painéis flutuantes (dropdown, calendário, menu): renderizados
// em portal com position: fixed, abrindo para baixo ou para cima conforme o
// espaço, alinhados ao gatilho e mantidos dentro da tela. Fecham com clique fora e Esc.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface PopoverPosition {
  top: number;
  left: number;
  width: number;
  placement: "bottom" | "top";
  maxHeight: number;
}

const GAP = 6;
const MARGIN = 8;

export function usePopover<T extends HTMLElement, P extends HTMLElement>(opts: {
  open: boolean;
  onClose: () => void;
  /** largura mínima do painel; por padrão, a largura do gatilho */
  minWidth?: number;
  /** altura esperada do painel, para decidir se vira para cima */
  preferredHeight?: number;
}): { anchorRef: RefObject<T | null>; panelRef: RefObject<P | null>; position: PopoverPosition | null } {
  const anchorRef = useRef<T>(null);
  const panelRef = useRef<P>(null);
  const [position, setPosition] = useState<PopoverPosition | null>(null);
  const { open, onClose, minWidth = 0, preferredHeight = 320 } = opts;

  const compute = useCallback(() => {
    const a = anchorRef.current;
    if (!a) return;
    const r = a.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const panelH = panelRef.current?.offsetHeight || preferredHeight;
    const below = vh - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const placement: "bottom" | "top" = below >= Math.min(panelH, preferredHeight) || below >= above ? "bottom" : "top";
    const width = Math.min(Math.max(r.width, minWidth), vw - MARGIN * 2);
    const left = Math.min(Math.max(MARGIN, r.left), vw - width - MARGIN);
    const maxHeight = Math.max(120, placement === "bottom" ? below : above);
    const top = placement === "bottom" ? r.bottom + GAP : Math.max(MARGIN, r.top - GAP - Math.min(panelH, maxHeight));
    setPosition({ top, left, width, placement, maxHeight });
  }, [minWidth, preferredHeight]);

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    compute();
    // Segunda passada, já com a altura real do painel renderizado.
    const raf = requestAnimationFrame(compute);
    return () => cancelAnimationFrame(raf);
  }, [open, compute]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => compute();
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, compute, onClose]);

  return { anchorRef, panelRef, position };
}
