"use client";
// Menu de ações (padrão ARIA "menu button"): botão que abre uma lista de ações.
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Portal } from "./Portal";
import { usePopover } from "./usePopover";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
}

export function DropdownMenu({
  trigger,
  items,
  label,
  header,
  className = "",
  minWidth = 220,
}: {
  trigger: ReactNode;
  items: MenuItem[];
  /** rótulo acessível do botão */
  label: string;
  header?: ReactNode;
  className?: string;
  minWidth?: number;
}) {
  const id = `menu-${useId()}`;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, panelRef, position } = usePopover<HTMLButtonElement, HTMLDivElement>({ open, onClose: close, minWidth, preferredHeight: items.length * 40 + 60 });
  const enabled = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.focus();
  }, [open, active, panelRef]);

  const run = (i: number) => {
    const it = items[i];
    if (!it || it.disabled) return;
    setOpen(false);
    anchorRef.current?.focus();
    it.onSelect();
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    const pos = enabled.indexOf(active);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(enabled[(pos + 1) % enabled.length]);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(enabled[(pos - 1 + enabled.length) % enabled.length]);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(enabled[0]);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(enabled[enabled.length - 1]);
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      anchorRef.current?.focus();
    }
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={() => {
          setActive(enabled[0] ?? 0);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive(e.key === "ArrowDown" ? enabled[0] : enabled[enabled.length - 1]);
            setOpen(true);
          }
        }}
        className={className}
      >
        {trigger}
      </button>
      {open && (
        <Portal>
          <div
            ref={panelRef}
            id={id}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKey}
            className={`popover-panel p-1.5 ${position ? "opacity-100" : "opacity-0"}`}
            style={{ top: position?.top ?? 0, left: position?.left ?? 0, width: position?.width, maxHeight: position?.maxHeight }}
          >
            {header && <div className="border-b border-white/[0.06] px-3 pb-2 pt-1.5">{header}</div>}
            {items.map((it, i) => (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                data-index={i}
                tabIndex={i === active ? 0 : -1}
                disabled={it.disabled}
                onPointerEnter={() => !it.disabled && setActive(i)}
                onClick={() => run(i)}
                className={`option w-full ${i === active ? (it.danger ? "bg-rose-500/15 text-rose-200" : "option-active") : ""} ${
                  it.danger ? "text-rose-300" : ""
                } ${it.disabled ? "option-disabled" : ""} focus-visible:outline-none`}
              >
                {it.icon && <span className="shrink-0">{it.icon}</span>}
                <span className="flex-1 text-left">{it.label}</span>
              </button>
            ))}
          </div>
        </Portal>
      )}
    </>
  );
}
