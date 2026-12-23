"use client";
// Diálogo modal único do AgentHub:
//  - portal no <body> (nada de card, transform ou overflow do pai cortando/vazando);
//  - overlay opaco com blur e painel SÓLIDO (o conteúdo de trás não aparece através);
//  - foco preso dentro (Tab/Shift+Tab circulam), foco inicial no painel e devolvido
//    ao botão que abriu ao fechar;
//  - Esc e clique fora fecham (desligável enquanto algo está rodando);
//  - cabeçalho e rodapé fixos, corpo com rolagem interna; a página de trás não rola.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Portal } from "@/components/form/Portal";
import { nextFocusIndex } from "./dialog-focus";

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  size = "md",
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** false enquanto uma ação está em andamento: Esc e clique fora não fecham. */
  dismissible?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dismissRef = useRef(dismissible);
  dismissRef.current = dismissible;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const body = document.body;
    const prevOverflow = body.style.overflow;
    const prevPad = body.style.paddingRight;
    const gap = window.innerWidth - document.documentElement.clientWidth;
    body.style.overflow = "hidden";
    if (gap > 0) body.style.paddingRight = `${gap}px`;
    // foco inicial: primeiro campo do corpo; senão o próprio painel
    const t = window.setTimeout(() => {
      const p = panel.current;
      if (!p) return;
      const first =
        p.querySelector<HTMLElement>("[data-autofocus]") ??
        p.querySelector<HTMLElement>(`[data-dialog-body] :is(${FOCUSABLE})`);
      (first ?? p).focus();
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      const p = panel.current;
      if (!p) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (dismissRef.current) closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = [...p.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
      const i = nextFocusIndex(
        items.length,
        items.indexOf(document.activeElement as HTMLElement),
        e.shiftKey,
      );
      e.preventDefault();
      (i < 0 ? p : items[i]).focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", onKey, true);
      body.style.overflow = prevOverflow;
      body.style.paddingRight = prevPad;
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open]);

  if (!open) return null;
  const width =
    size === "sm" ? "max-w-md" : size === "lg" ? "max-w-4xl" : "max-w-2xl";
  return (
    <Portal>
      <div
        className="fixed inset-0 z-[900] flex items-center justify-center bg-navy-950/85 p-3 backdrop-blur-md sm:p-6"
        data-dialog-overlay
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && dismissRef.current)
            closeRef.current();
        }}
      >
        <div
          ref={panel}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className={`flex max-h-[min(90vh,900px)] w-full ${width} flex-col overflow-hidden rounded-2xl border border-white/10 bg-navy-900 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] outline-none`}
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
            <h2
              id={titleId}
              className="font-display text-lg font-semibold text-white"
            >
              {title}
            </h2>
            <button
              type="button"
              className="btn-ghost !px-2 !py-1 text-xs"
              aria-label="Fechar"
              disabled={!dismissible}
              onClick={() => closeRef.current()}
            >
              ✕
            </button>
          </div>
          <div
            data-dialog-body
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
          >
            {children}
          </div>
          {footer && (
            <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] bg-navy-900 px-5 py-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </Portal>
  );
}
