// Agenda dos testes regulares no fuso America/Sao_Paulo (sem biblioteca: Intl).
export const SECURITY_TZ = "America/Sao_Paulo";

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY";

export interface ScheduleSpec {
  frequency: Frequency;
  hour: number;
  minute: number;
  /** 0 = domingo */
  weekday?: number | null;
  /** 1–28 */
  monthDay?: number | null;
}

/** Frequências e horários padrão de cada projeto conectado (horário de Brasília). */
export const DEFAULT_SCHEDULES: ScheduleSpec[] = [
  { frequency: "DAILY", hour: 3, minute: 0 },
  { frequency: "WEEKLY", hour: 4, minute: 0, weekday: 0 },
  { frequency: "MONTHLY", hour: 5, minute: 0, monthDay: 1 },
];

export const FREQUENCY_LABEL: Record<Frequency, string> = {
  DAILY: "Diário: segredos, dependências e licenças",
  WEEKLY: "Semanal: varredura dinâmica (DAST), headers, TLS e superfície exposta",
  MONTHLY: "Mensal: exercício Red Team do Rex + plano de correção da Bia",
};
export const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: SECURITY_TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
});

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

export function zonedParts(d: Date): ZonedParts {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday),
  };
}

/** Instante UTC de uma data/hora "de parede" em São Paulo. */
export function fromZoned(year: number, month: number, day: number, hour: number, minute: number): Date {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const z = zonedParts(new Date(guess));
    const seen = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute);
    const diff = wall - seen;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess);
}

/** Próxima execução estritamente depois de `after`. */
export function nextRunAt(s: ScheduleSpec, after: Date = new Date()): Date {
  const z = zonedParts(after);
  const hour = clamp(s.hour, 0, 23);
  const minute = clamp(s.minute, 0, 59);
  for (let k = 0; k < 400; k++) {
    const day = new Date(Date.UTC(z.year, z.month - 1, z.day + k));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const wd = day.getUTCDay();
    if (s.frequency === "WEEKLY" && wd !== clamp(s.weekday ?? 0, 0, 6)) continue;
    if (s.frequency === "MONTHLY" && d !== clamp(s.monthDay ?? 1, 1, 28)) continue;
    const at = fromZoned(y, m, d, hour, minute);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error("Agenda sem próxima execução");
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
}

export function describeSchedule(s: ScheduleSpec): string {
  const hm = `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
  if (s.frequency === "DAILY") return `todo dia às ${hm}`;
  if (s.frequency === "WEEKLY") {
    const wd = s.weekday ?? 0;
    return `${wd === 0 || wd === 6 ? "todo" : "toda"} ${WEEKDAYS[wd]} às ${hm}`;
  }
  return `todo dia ${s.monthDay ?? 1} às ${hm}`;
}

/** Data/hora legível em São Paulo. */
export function formatSP(d: Date | null | undefined): string {
  if (!d) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: SECURITY_TZ, dateStyle: "short", timeStyle: "short" }).format(d);
}
