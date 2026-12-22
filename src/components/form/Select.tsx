"use client";
// Select próprio (substitui o <select> nativo). Padrão ARIA "select-only combobox":
// o foco fica no botão e a opção ativa é indicada por aria-activedescendant.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Portal } from "./Portal";
import { usePopover } from "./usePopover";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  options: SelectOption[];
  /** controlado */
  value?: string;
  /** não controlado */
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** nome do campo: um <input type="hidden"> é enviado junto com o formulário */
  name?: string;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
}

export function Select(props: SelectProps) {
  const { options, name, placeholder = "Selecione…", disabled, required, className = "" } = props;
  const autoId = useId();
  const id = props.id ?? `select-${autoId}`;
  const listId = `${id}-listbox`;

  const [inner, setInner] = useState(props.defaultValue ?? "");
  const value = props.value ?? inner;
  const selected = options.find((o) => o.value === value);

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, panelRef, position } = usePopover<HTMLButtonElement, HTMLUListElement>({
    open,
    onClose: close,
    preferredHeight: Math.min(options.length * 44 + 12, 320),
  });

  const enabled = useMemo(() => options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0), [options]);

  const commit = (i: number) => {
    const opt = options[i];
    if (!opt || opt.disabled) return;
    if (props.value === undefined) setInner(opt.value);
    props.onChange?.(opt.value);
    setOpen(false);
    anchorRef.current?.focus();
  };

  const openList = () => {
    if (disabled) return;
    const idx = options.findIndex((o) => o.value === value);
    setActive(idx >= 0 ? idx : enabled[0] ?? -1);
    setOpen(true);
  };

  const move = (dir: 1 | -1 | "first" | "last") => {
    if (!enabled.length) return;
    if (dir === "first") return setActive(enabled[0]);
    if (dir === "last") return setActive(enabled[enabled.length - 1]);
    const pos = enabled.indexOf(active);
    const next = pos < 0 ? 0 : Math.min(Math.max(pos + dir, 0), enabled.length - 1);
    setActive(enabled[next]);
  };

  // Busca por digitação (typeahead)
  const typed = useRef({ text: "", at: 0 });
  const typeahead = (ch: string) => {
    const now = Date.now();
    typed.current.text = now - typed.current.at > 700 ? ch : typed.current.text + ch;
    typed.current.at = now;
    const q = typed.current.text.toLowerCase();
    const hit = enabled.find((i) => options[i].label.toLowerCase().startsWith(q));
    if (hit !== undefined) {
      if (open) setActive(hit);
      else commit(hit);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openList();
      } else if (e.key.length === 1 && /\S/.test(e.key)) typeahead(e.key);
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "Home":
        e.preventDefault();
        move("first");
        break;
      case "End":
        e.preventDefault();
        move("last");
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        commit(active);
        break;
      case "Tab":
        if (active >= 0) commit(active);
        setOpen(false);
        break;
      default:
        if (e.key.length === 1 && /\S/.test(e.key)) typeahead(e.key);
    }
  };

  // Mantém a opção ativa visível no painel.
  useEffect(() => {
    if (!open || active < 0) return;
    panelRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, panelRef]);

  return (
    <>
      {name && <input type="hidden" name={name} value={value} required={required} />}
      <button
        ref={anchorRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"]}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={`field-trigger ${open ? "field-trigger-open" : ""} ${className}`}
      >
        <span className={`flex min-w-0 flex-1 items-center gap-2 truncate text-left ${selected ? "text-slate-100" : "text-slate-500"}`}>
          {selected?.icon}
          <span className="truncate">{selected?.label ?? placeholder}</span>
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <Portal>
          <ul
            ref={panelRef}
            id={listId}
            role="listbox"
            aria-labelledby={props["aria-labelledby"] ?? id}
            tabIndex={-1}
            className={`popover-panel overflow-y-auto p-1.5 ${position ? "opacity-100" : "opacity-0"} ${
              position?.placement === "top" ? "origin-bottom" : "origin-top"
            }`}
            style={{ top: position?.top ?? 0, left: position?.left ?? 0, width: position?.width, maxHeight: Math.min(position?.maxHeight ?? 320, 320) }}
          >
            {options.map((o, i) => {
              const isSel = o.value === value;
              const isActive = i === active;
              return (
                <li
                  key={o.value}
                  id={`${id}-opt-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSel}
                  aria-disabled={o.disabled || undefined}
                  onPointerEnter={() => !o.disabled && setActive(i)}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => commit(i)}
                  className={`option ${isSel ? "option-selected" : isActive ? "option-active" : ""} ${o.disabled ? "option-disabled" : ""}`}
                >
                  {o.icon && <span className="shrink-0">{o.icon}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.description && <span className={`block truncate text-xs ${isSel ? "text-navy-950/70" : "text-slate-500"}`}>{o.description}</span>}
                  </span>
                  {isSel && <CheckIcon />}
                </li>
              );
            })}
            {options.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">Nenhuma opção</li>}
          </ul>
        </Portal>
      )}
    </>
  );
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180 text-cyan-300" : ""}`}>
      <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function CheckIcon({ className = "" }: { className?: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className={`shrink-0 ${className}`}>
      <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
