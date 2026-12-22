"use client";
// Seletor de data próprio (substitui <input type="date">). Campo com máscara
// dd/mm/aaaa + calendário em português. O valor enviado no formulário continua
// sendo yyyy-mm-dd (mesma API do input nativo).
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Portal } from "./Portal";
import { usePopover } from "./usePopover";
import {
  addDays,
  addMonths,
  formatBR,
  isOutOfRange,
  maskBR,
  monthGrid,
  MONTHS_PT,
  parseBR,
  parseISO,
  todayISO,
  WEEKDAYS_PT,
  WEEKDAYS_PT_LONG,
} from "./date-utils";

export interface DatePickerProps {
  name?: string;
  id?: string;
  value?: string | null;
  defaultValue?: string | null;
  onChange?: (iso: string | null) => void;
  /** yyyy-mm-dd; "today" usa a data de hoje */
  min?: string | "today";
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  timeZone?: string;
  "aria-describedby"?: string;
}

export function DatePicker(props: DatePickerProps) {
  const autoId = useId();
  const id = props.id ?? `date-${autoId}`;
  const tz = props.timeZone ?? "America/Sao_Paulo";
  const [today, setToday] = useState(() => todayISO(tz));
  useEffect(() => setToday(todayISO(tz)), [tz]); // recalcula no cliente (fuso do servidor pode diferir)
  const min = props.min === "today" ? today : props.min;
  const max = props.max;

  const [inner, setInner] = useState<string | null>(props.defaultValue ?? null);
  const value = props.value !== undefined ? props.value : inner;
  const [text, setText] = useState(formatBR(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(formatBR(value)), [value]);

  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { anchorRef, panelRef, position } = usePopover<HTMLDivElement, HTMLDivElement>({ open, onClose: close, minWidth: 300, preferredHeight: 380 });
  const inputRef = useRef<HTMLInputElement>(null);

  // Dia com foco no calendário e mês exibido.
  const [focusDay, setFocusDay] = useState<string>(value ?? today);
  const shown = parseISO(focusDay) ?? parseISO(today)!;
  const grid = useMemo(() => monthGrid(shown.year, shown.month0), [shown.year, shown.month0]);
  const [moveFocus, setMoveFocus] = useState(false);

  const setValue = (iso: string | null) => {
    if (props.value === undefined) setInner(iso);
    props.onChange?.(iso);
    setError(null);
  };

  const rangeError = (iso: string) =>
    min && iso < min ? `A data não pode ser anterior a ${formatBR(min)}.` : max && iso > max ? `A data não pode ser posterior a ${formatBR(max)}.` : null;

  const openCalendar = (focusGrid: boolean) => {
    if (props.disabled) return;
    setFocusDay(value ?? (min && today < min ? min : today));
    setMoveFocus(focusGrid);
    setOpen(true);
  };

  const pick = (iso: string) => {
    if (isOutOfRange(iso, min, max)) return;
    setValue(iso);
    setText(formatBR(iso));
    setOpen(false);
    inputRef.current?.focus();
  };

  // Move o foco para o dia ativo quando o calendário abre pelo botão/teclado.
  useEffect(() => {
    if (!open || !moveFocus) return;
    const btn = panelRef.current?.querySelector<HTMLButtonElement>(`[data-iso="${focusDay}"]`);
    btn?.focus();
  }, [open, moveFocus, focusDay, panelRef, grid]);

  const onGridKey = (e: React.KeyboardEvent) => {
    const map: Record<string, () => string> = {
      ArrowLeft: () => addDays(focusDay, -1),
      ArrowRight: () => addDays(focusDay, 1),
      ArrowUp: () => addDays(focusDay, -7),
      ArrowDown: () => addDays(focusDay, 7),
      Home: () => addDays(focusDay, -new Date(`${focusDay}T00:00:00Z`).getUTCDay()),
      End: () => addDays(focusDay, 6 - new Date(`${focusDay}T00:00:00Z`).getUTCDay()),
      PageUp: () => shiftMonth(focusDay, e.shiftKey ? -12 : -1),
      PageDown: () => shiftMonth(focusDay, e.shiftKey ? 12 : 1),
    };
    if (map[e.key]) {
      e.preventDefault();
      setMoveFocus(true);
      setFocusDay(map[e.key]());
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(focusDay);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      inputRef.current?.focus();
    }
  };

  const onInputChange = (raw: string) => {
    const masked = maskBR(raw);
    setText(masked);
    if (masked === "") {
      setValue(null);
      return;
    }
    const iso = parseBR(masked);
    if (iso) {
      const err = rangeError(iso);
      if (err) setError(err);
      else {
        setValue(iso);
        setFocusDay(iso);
      }
    }
  };

  const onInputBlur = () => {
    if (text === "") return;
    const iso = parseBR(text);
    if (!iso) setError("Data inválida. Use o formato dd/mm/aaaa.");
    else if (rangeError(iso)) setError(rangeError(iso));
  };

  const errorId = `${id}-error`;
  const monthLabel = `${MONTHS_PT[shown.month0]} de ${shown.year}`;

  return (
    <div>
      {props.name && <input type="hidden" name={props.name} value={value ?? ""} />}
      <div ref={anchorRef} className={`field-trigger p-0 ${open ? "field-trigger-open" : ""} ${error ? "field-invalid" : ""}`}>
        <input
          ref={inputRef}
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={props.placeholder ?? "dd/mm/aaaa"}
          value={text}
          disabled={props.disabled}
          aria-invalid={!!error || undefined}
          aria-describedby={[error ? errorId : null, props["aria-describedby"]].filter(Boolean).join(" ") || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          onChange={(e) => onInputChange(e.target.value)}
          onBlur={onInputBlur}
          onClick={() => !open && openCalendar(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || (e.altKey && e.key === "ArrowDown")) {
              e.preventDefault();
              openCalendar(true);
            }
          }}
          className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none"
        />
        <button
          type="button"
          aria-label={open ? "Fechar calendário" : "Abrir calendário"}
          disabled={props.disabled}
          onClick={() => (open ? setOpen(false) : openCalendar(true))}
          className="mr-1.5 rounded-lg p-1.5 text-slate-400 transition hover:bg-white/[0.06] hover:text-cyan-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
        >
          <CalendarIcon />
        </button>
      </div>
      {error && (
        <p id={errorId} className="mt-1.5 text-xs text-rose-300">
          {error}
        </p>
      )}

      {open && (
        <Portal>
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="false"
            aria-label="Escolher data"
            className={`popover-panel w-[300px] p-3 ${position ? "opacity-100" : "opacity-0"}`}
            style={{ top: position?.top ?? 0, left: position?.left ?? 0, width: 300 }}
          >
            <div className="mb-2 flex items-center justify-between">
              <button type="button" className="cal-nav" aria-label="Mês anterior" onClick={() => { setMoveFocus(false); setFocusDay(shiftMonth(focusDay, -1)); }}>
                ‹
              </button>
              <div className="font-display text-sm font-semibold capitalize text-white" aria-live="polite">
                {monthLabel}
              </div>
              <button type="button" className="cal-nav" aria-label="Próximo mês" onClick={() => { setMoveFocus(false); setFocusDay(shiftMonth(focusDay, 1)); }}>
                ›
              </button>
            </div>
            <table role="grid" aria-label={monthLabel} className="w-full border-separate border-spacing-0.5" onKeyDown={onGridKey}>
              <thead>
                <tr>
                  {WEEKDAYS_PT.map((d, i) => (
                    <th key={i} scope="col" abbr={WEEKDAYS_PT_LONG[i]} className="pb-1 text-center text-[11px] font-semibold text-slate-500">
                      {d}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 6 }, (_, w) => (
                  <tr key={w}>
                    {grid.slice(w * 7, w * 7 + 7).map((c) => {
                      const isSel = c.iso === value;
                      const isToday = c.iso === today;
                      const off = isOutOfRange(c.iso, min, max);
                      return (
                        <td key={c.iso} role="gridcell" aria-selected={isSel}>
                          <button
                            type="button"
                            data-iso={c.iso}
                            tabIndex={c.iso === focusDay ? 0 : -1}
                            disabled={off}
                            aria-label={`${formatBR(c.iso)}${isToday ? ", hoje" : ""}`}
                            aria-current={isToday ? "date" : undefined}
                            onClick={() => pick(c.iso)}
                            onFocus={() => setFocusDay(c.iso)}
                            className={`cal-day ${isSel ? "cal-day-selected" : isToday ? "cal-day-today" : ""} ${c.inMonth ? "" : "cal-day-outside"}`}
                          >
                            {c.day}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex items-center justify-between border-t border-white/[0.06] pt-3">
              <button
                type="button"
                className="rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
                onClick={() => {
                  setValue(null);
                  setText("");
                  setOpen(false);
                  inputRef.current?.focus();
                }}
              >
                Limpar
              </button>
              <button
                type="button"
                disabled={isOutOfRange(today, min, max)}
                className="rounded-lg bg-cyan-400/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-400/20 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50"
                onClick={() => pick(today)}
              >
                Hoje
              </button>
            </div>
          </div>
        </Portal>
      )}
    </div>
  );
}

function shiftMonth(iso: string, delta: number): string {
  const d = parseISO(iso)!;
  const t = addMonths(d.year, d.month0, delta);
  const last = new Date(Date.UTC(t.year, t.month0 + 1, 0)).getUTCDate();
  return `${t.year}-${String(t.month0 + 1).padStart(2, "0")}-${String(Math.min(d.day, last)).padStart(2, "0")}`;
}

function CalendarIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
      <rect x="3" y="4.5" width="14" height="12.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3 8.5h14M7 3v3M13 3v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
