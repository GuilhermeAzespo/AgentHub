// Utilitários de data do DatePicker. Trabalham com datas "de calendário"
// (ano/mês/dia, sem fuso) no formato ISO yyyy-mm-dd, que é o valor que os
// formulários enviam. A exibição é sempre dd/mm/aaaa.

export interface DayCell {
  iso: string;
  day: number;
  inMonth: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function toISO(year: number, month0: number, day: number): string {
  return `${year}-${pad(month0 + 1)}-${pad(day)}`;
}

/** "2026-12-25" → {year, month0, day} ou null se inválida. */
export function parseISO(iso: string | null | undefined): { year: number; month0: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return null;
  const year = Number(m[1]);
  const month0 = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (month0 < 0 || month0 > 11 || day < 1 || day > daysInMonth(year, month0)) return null;
  return { year, month0, day };
}

export function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

/** yyyy-mm-dd → dd/mm/aaaa */
export function formatBR(iso: string | null | undefined): string {
  const d = parseISO(iso);
  return d ? `${pad(d.day)}/${pad(d.month0 + 1)}/${d.year}` : "";
}

/** dd/mm/aaaa (aceita d/m/aaaa) → yyyy-mm-dd ou null. */
export function parseBR(text: string): string | null {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(text);
  if (!m) return null;
  const iso = toISO(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return parseISO(iso) ? iso : null;
}

/** Aplica a máscara dd/mm/aaaa enquanto o usuário digita. */
export function maskBR(text: string): string {
  const digits = text.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Hoje no fuso informado, como yyyy-mm-dd. */
export function todayISO(timeZone = "America/Sao_Paulo", now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(iso: string, delta: number): string {
  const d = parseISO(iso)!;
  const date = new Date(Date.UTC(d.year, d.month0, d.day + delta));
  return toISO(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function addMonths(year: number, month0: number, delta: number): { year: number; month0: number } {
  const total = year * 12 + month0 + delta;
  return { year: Math.floor(total / 12), month0: ((total % 12) + 12) % 12 };
}

/** Grade fixa de 6 semanas (42 dias), começando no domingo. */
export function monthGrid(year: number, month0: number): DayCell[] {
  const firstWeekday = new Date(Date.UTC(year, month0, 1)).getUTCDay(); // 0 = domingo
  const start = Date.UTC(year, month0, 1 - firstWeekday);
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start + i * 86_400_000);
    return {
      iso: toISO(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
      day: d.getUTCDate(),
      inMonth: d.getUTCMonth() === month0,
    };
  });
}

/** Está fora do intervalo [min, max]? (comparação lexicográfica funciona para yyyy-mm-dd) */
export function isOutOfRange(iso: string, min?: string | null, max?: string | null): boolean {
  return (!!min && iso < min) || (!!max && iso > max);
}

export const MONTHS_PT = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];
export const WEEKDAYS_PT = ["D", "S", "T", "Q", "Q", "S", "S"];
export const WEEKDAYS_PT_LONG = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
