// Ciclo de dia/tarde/noite do escritório virtual (lógica pura, sem desenho).
//
// A hora vem SEMPRE do navegador do usuário (fuso dele). O dia é descrito por
// pontos de referência (keyframes) em minutos desde 00:00; para qualquer minuto,
// as cores e intensidades são interpoladas linearmente entre os dois pontos
// vizinhos. Assim a luz muda de forma contínua, sem troca brusca entre fases.

export type DayPhase = "dawn" | "morning" | "afternoon" | "dusk" | "night";

export const PHASE_LABEL: Record<DayPhase, string> = {
  dawn: "Amanhecer",
  morning: "Manhã",
  afternoon: "Tarde",
  dusk: "Entardecer",
  night: "Noite",
};

/** Limites das fases (minutos desde 00:00). */
export const PHASE_BOUNDS = {
  dawnStart: 5 * 60 + 30, // 05:30
  morningStart: 7 * 60, // 07:00
  afternoonStart: 12 * 60, // 12:00
  duskStart: 17 * 60 + 30, // 17:30
  nightStart: 19 * 60, // 19:00
};

/** Teto do ajuste de cor global (ver DayLight.tint). */
export const MAX_GRADE = 0.06;

/** Nascer e pôr do sol / da lua (minutos). A lua "atravessa" a meia-noite. */
export const SUN = { rise: 5 * 60 + 40, set: 18 * 60 + 50 };
export const MOON = { rise: 18 * 60 + 20, set: 6 * 60 + 40 };

export function phaseAt(minutes: number): DayPhase {
  const m = norm(minutes);
  const b = PHASE_BOUNDS;
  if (m >= b.dawnStart && m < b.morningStart) return "dawn";
  if (m >= b.morningStart && m < b.afternoonStart) return "morning";
  if (m >= b.afternoonStart && m < b.duskStart) return "afternoon";
  if (m >= b.duskStart && m < b.nightStart) return "dusk";
  return "night";
}

/** Valores interpoláveis de cada ponto do dia. */
interface Key {
  m: number;
  skyTop: string;
  skyMid: string;
  skyHorizon: string;
  /**
   * Ajuste de cor global sobre a cena, SEMPRE sutil (≤ MAX_GRADE): o dia é
   * feito por céu, cidade, quinas iluminadas, feixes de sol e sombras — nunca
   * por uma névoa clara sobre todos os pixels (isso lavava as cores).
   */
  tint: string;
  tintA: number;
  stars: number;
  windows: number;
  lamps: number;
  clouds: number;
  cloudColor: string;
  /** luz natural entrando nas salas (feixe no piso) */
  daylight: number;
  daylightColor: string;
}

const NIGHT = {
  skyTop: "#040814",
  skyMid: "#060c22",
  skyHorizon: "#0b1840",
  tint: "#000000",
  tintA: 0,
  stars: 1,
  windows: 1,
  lamps: 1,
  clouds: 0,
  cloudColor: "#475569",
  daylight: 0,
  daylightColor: "#fde68a",
};

const KEYS: Key[] = [
  { m: 0, ...NIGHT },
  { m: 5 * 60 + 30, ...NIGHT, skyHorizon: "#1b1f50", stars: 0.85 },
  // Amanhecer: rosa/laranja suave, luminárias apagando aos poucos
  {
    m: 6 * 60 + 15,
    skyTop: "#27306e",
    skyMid: "#8a5a9e",
    skyHorizon: "#f5a38b",
    tint: "#f6b8a0",
    tintA: 0.04,
    stars: 0.2,
    windows: 0.55,
    lamps: 0.6,
    clouds: 0.55,
    cloudColor: "#fbc9b8",
    daylight: 0.35,
    daylightColor: "#fdba8c",
  },
  // Dia: céu azul claro, luz natural forte, luminárias apagadas
  {
    m: 7 * 60,
    skyTop: "#3b82c4",
    skyMid: "#6aaee0",
    skyHorizon: "#b5e0f7",
    tint: "#bcd6f2",
    tintA: 0.05,
    stars: 0,
    windows: 0,
    lamps: 0,
    clouds: 0.9,
    cloudColor: "#f8fafc",
    daylight: 0.7,
    daylightColor: "#fef9c3",
  },
  {
    m: 12 * 60,
    skyTop: "#2f7fd6",
    skyMid: "#62afe8",
    skyHorizon: "#a9dbf6",
    tint: "#c8e0f8",
    tintA: 0.06,
    stars: 0,
    windows: 0,
    lamps: 0,
    clouds: 0.85,
    cloudColor: "#ffffff",
    daylight: 0.8,
    daylightColor: "#fef9c3",
  },
  // Tarde: luz mais quente e dourada
  {
    m: 15 * 60,
    skyTop: "#3a78c0",
    skyMid: "#86b4d8",
    skyHorizon: "#f2d49b",
    tint: "#f4d29a",
    tintA: 0.06,
    stars: 0,
    windows: 0,
    lamps: 0,
    clouds: 0.75,
    cloudColor: "#fdf1d8",
    daylight: 0.7,
    daylightColor: "#fcd34d",
  },
  {
    m: 17 * 60 + 30,
    skyTop: "#4a5ea8",
    skyMid: "#c58a8a",
    skyHorizon: "#f6a35b",
    tint: "#f0a868",
    tintA: 0.05,
    stars: 0,
    windows: 0.1,
    lamps: 0.08,
    clouds: 0.65,
    cloudColor: "#fcd9b0",
    daylight: 0.5,
    daylightColor: "#fb923c",
  },
  // Entardecer: laranja → rosa → violeta, luminárias acendendo uma a uma
  {
    m: 18 * 60 + 15,
    skyTop: "#43287a",
    skyMid: "#d4568c",
    skyHorizon: "#fb8c3c",
    tint: "#c86a8a",
    tintA: 0.03,
    stars: 0.15,
    windows: 0.6,
    lamps: 0.7,
    clouds: 0.5,
    cloudColor: "#f9a8d4",
    daylight: 0.2,
    daylightColor: "#fb7185",
  },
  { m: 19 * 60, ...NIGHT, skyHorizon: "#1d1a4e", stars: 0.7 },
  { m: 20 * 60, ...NIGHT },
  { m: 24 * 60, ...NIGHT },
];

export interface DayLight {
  minutes: number;
  phase: DayPhase;
  skyTop: string;
  skyMid: string;
  skyHorizon: string;
  tint: string;
  tintA: number;
  stars: number;
  windows: number;
  lamps: number;
  clouds: number;
  cloudColor: string;
  daylight: number;
  daylightColor: string;
  /** progresso do sol no arco (0 = nascendo a leste, 1 = se pondo a oeste) ou null se abaixo do horizonte */
  sun: number | null;
  moon: number | null;
  /** altura do sol (0 no horizonte, 1 ao meio-dia); define o comprimento das sombras */
  sunAltitude: number;
  /** chave estável por minuto, para cache de camadas */
  key: string;
}

export function lightAt(minutes: number): DayLight {
  const m = norm(minutes);
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1].m <= m) i++;
  const a = KEYS[i];
  const b = KEYS[i + 1];
  const t = b.m === a.m ? 0 : (m - a.m) / (b.m - a.m);
  const sun = arc(m, SUN.rise, SUN.set);
  return {
    minutes: m,
    phase: phaseAt(m),
    skyTop: mixHex(a.skyTop, b.skyTop, t),
    skyMid: mixHex(a.skyMid, b.skyMid, t),
    skyHorizon: mixHex(a.skyHorizon, b.skyHorizon, t),
    tint: mixHex(a.tint, b.tint, t),
    tintA: lerp(a.tintA, b.tintA, t),
    stars: lerp(a.stars, b.stars, t),
    windows: lerp(a.windows, b.windows, t),
    lamps: lerp(a.lamps, b.lamps, t),
    clouds: lerp(a.clouds, b.clouds, t),
    cloudColor: mixHex(a.cloudColor, b.cloudColor, t),
    daylight: lerp(a.daylight, b.daylight, t),
    daylightColor: mixHex(a.daylightColor, b.daylightColor, t),
    sun,
    moon: arc(m, MOON.rise, MOON.set),
    sunAltitude: sun == null ? 0 : Math.sin(Math.PI * sun),
    key: String(Math.floor(m)),
  };
}

/** Posição (0..1) no arco entre nascer e pôr; null fora dele. Suporta atravessar 00:00. */
function arc(m: number, rise: number, set: number): number | null {
  const span = set >= rise ? set - rise : set + 1440 - rise;
  let d = m - rise;
  if (d < 0) d += 1440;
  return d <= span ? d / span : null;
}

/** "08:00", "8:5", "8" → minutos; inválido → null. */
export function parseHora(v: string | null | undefined): number | null {
  if (!v) return null;
  const m = /^\s*(\d{1,2})(?:[:h](\d{1,2}))?\s*$/i.exec(v);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Minutos desde 00:00 no fuso do navegador. */
export function localMinutes(d: Date): number {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

export function formatHHMM(minutes: number): string {
  const m = Math.floor(norm(minutes));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- utilitários
function norm(m: number) {
  return ((m % 1440) + 1440) % 1440;
}
function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (p: number, s: number) => (p >> s) & 255;
  const c = (s: number) => Math.round(lerp(ch(pa, s), ch(pb, s), t));
  return `#${((1 << 24) | (c(16) << 16) | (c(8) << 8) | c(0)).toString(16).slice(1)}`;
}
/** Cor com alfa (0..1) em notação #rrggbbaa. */
export function withAlpha(hex: string, a: number): string {
  const v = Math.max(0, Math.min(255, Math.round(a * 255)));
  return hex.slice(0, 7) + v.toString(16).padStart(2, "0");
}
