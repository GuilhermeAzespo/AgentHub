// Sprites pixel art dos personagens, definidos como mapas de caracteres + paleta.
// Uma única base (sentado, visto de costas, de frente para o computador) é
// combinada com variações de cabelo, acessório, pele e roupa por agente.
// Cada estado tem poucos frames (digitando 4, ocioso 2, comemorando 2...).

export const SPRITE_W = 12;
export const SPRITE_H = 18;

export type HairStyle = "short" | "long" | "curly" | "bun" | "hood" | "ponytail";
export type Accessory = "none" | "headset" | "cap";

export interface Appearance {
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  shirt: string;
  accessory: Accessory;
  accessoryColor: string;
}

// Paleta: . transparente · H cabelo · h cabelo sombra · S pele · s pele sombra
// C roupa · c roupa sombra · K cadeira · k cadeira brilho · A acessório
// M caneca · m café · W branco · X alerta
type Grid = string[];

const HEAD_SHORT: Grid = [
  "............",
  "....hhhh....",
  "...hHHHHh...",
  "...HHHHHH...",
  "...hHHHHh...",
  "....sSSs....",
];
const HEAD_LONG: Grid = [
  "............",
  "....hhhh....",
  "...hHHHHh...",
  "...HHHHHH...",
  "...HHHHHH...",
  "...hHSSHh...",
];
const HEAD_CURLY: Grid = [
  "....h..h....",
  "..hHhHHhHh..",
  "..HHHHHHHH..",
  "..hHHHHHHh..",
  "...hHHHHh...",
  "....sSSs....",
];
const HEAD_BUN: Grid = [
  ".....HH.....",
  "....hHHh....",
  "...hHHHHh...",
  "...HHHHHH...",
  "...hHHHHh...",
  "....sSSs....",
];
const HEAD_HOOD: Grid = [
  "............",
  "....cccc....",
  "...cCCCCc...",
  "...cHHHHc...",
  "...cHHHHc...",
  "....cSSc....",
];
const HEAD_PONYTAIL: Grid = [
  "............",
  "....hhhh....",
  "...hHHHHh...",
  "...HHHHHH...",
  "...hHHHHh...",
  "....sHHs....",
];

const HEADS: Record<HairStyle, Grid> = {
  short: HEAD_SHORT,
  long: HEAD_LONG,
  curly: HEAD_CURLY,
  bun: HEAD_BUN,
  hood: HEAD_HOOD,
  ponytail: HEAD_PONYTAIL,
};

// Tronco + cadeira (a cadeira, vista por trás, cobre a parte de baixo).
const TORSO: Grid = [
  "..cCCCCCCc..",
  ".cCCCCCCCCc.",
  ".cCCCCCCCCc.",
  ".cCCCCCCCCc.",
  "..KKKKKKKK..",
  "..KkkkkkkK..",
  "..KKKKKKKK..",
  "..KKKKKKKK..",
  ".....KK.....",
  "...KK..KK...",
  "............",
  "............",
];

/** Poses sentado na própria mesa (de costas, com a cadeira). */
export type SeatPose = "type1" | "type2" | "type3" | "type4" | "idle1" | "idle2" | "cheer1" | "cheer2" | "alert" | "slump" | "review1" | "review2";
/** Poses fora da cadeira (em pé, andando, sofá). Base virada para a direita; o espelho dá a esquerda. */
export type StandPose =
  | "standF"
  | "standB"
  | "walkF1"
  | "walkF2"
  | "walkF3"
  | "walkF4"
  | "walkB1"
  | "walkB2"
  | "walkB3"
  | "walkB4"
  | "drink1"
  | "drink2"
  | "read"
  | "stretch1"
  | "stretch2"
  | "water1"
  | "water2"
  | "talk1"
  | "talk2"
  | "sit1"
  | "sit2"
  | "sitRead"
  | "yawn"
  | "chair";
export type Pose = SeatPose | StandPose;
export const STAND_POSES: StandPose[] = [
  "standF",
  "standB",
  "walkF1",
  "walkF2",
  "walkF3",
  "walkF4",
  "walkB1",
  "walkB2",
  "walkB3",
  "walkB4",
  "drink1",
  "drink2",
  "read",
  "stretch1",
  "stretch2",
  "water1",
  "water2",
  "talk1",
  "talk2",
  "sit1",
  "sit2",
  "sitRead",
  "yawn",
  "chair",
];

/** Sequências de frames por estado visual. */
export const ANIMATIONS: Record<string, Pose[]> = {
  working: ["type1", "type2", "type3", "type4"],
  reviewing: ["review1", "review1", "review2", "review2"],
  waiting_review: ["idle1", "idle1", "idle2", "idle2"],
  queued: ["type1", "idle1", "type3", "idle1"],
  idle: ["idle1", "idle1", "idle1", "idle2"],
  done: ["cheer1", "cheer2"],
  awaiting_approval: ["alert", "alert", "idle1", "alert"],
  error: ["slump"],
  offline: ["slump"],
};

/** Monta o grid de um frame (sentado ou fora da cadeira). */
function compose(style: HairStyle, accessory: Accessory, pose: Pose): Grid {
  return (STAND_POSES as string[]).includes(pose) ? composeStand(style, accessory, pose as StandPose) : composeSeat(style, accessory, pose as SeatPose);
}

// ---------- fora da cadeira (em pé, andando, sofá) ----------

/** Cabeça de frente: o rosto aparece no lugar do cabelo (olhos virados para a direita). */
function headFront(style: HairStyle): Grid {
  const g = HEADS[style].map((r) => r.split(""));
  for (let x = 4; x <= 7; x++) g[3][x] = "S";
  g[4][4] = "S";
  g[4][5] = "E";
  g[4][6] = "S";
  g[4][7] = "E";
  if (style === "ponytail") {
    g[5][5] = "S";
    g[5][6] = "S";
  }
  return g.map((r) => r.join(""));
}

const BODY_STAND: Grid = [
  "...cCCCCc...",
  "..cCCCCCCc..",
  "..CCCCCCCC..",
  "..CCCCCCCC..",
  "..SCCCCCCS..",
  "...PPPPPP...",
];
const LEGS: Record<"stand" | "stride" | "liftL" | "liftR", Grid> = {
  stand: ["...PP..PP...", "...PP..PP...", "...PP..PP...", "...BB..BB..."],
  stride: ["...PP..PP...", "..PP....PP..", "..PP....PP..", "..BB....BB.."],
  liftL: ["...PP..PP...", "...PP..PP...", "...BB..PP...", ".......BB..."],
  liftR: ["...PP..PP...", "...PP..PP...", "...PP..BB...", "...BB......."],
};

function composeStand(style: HairStyle, accessory: Accessory, pose: StandPose): Grid {
  const g: string[][] = Array.from({ length: SPRITE_H }, () => Array(SPRITE_W).fill("."));
  const set = (x: number, y: number, ch: string) => {
    if (y >= 0 && y < SPRITE_H && x >= 0 && x < SPRITE_W) g[y][x] = ch;
  };
  const put = (rows: Grid, top: number) =>
    rows.forEach((row, i) => {
      for (let x = 0; x < row.length; x++) if (row[x] !== ".") set(x, top + i, row[x]);
    });

  if (pose === "chair") {
    // Cadeira vazia, no mesmo lugar em que aparece no sprite sentado.
    put(TORSO.slice(4, 10), 10);
    return g.map((r) => r.join(""));
  }

  const back = pose === "standB" || pose.startsWith("walkB");
  const sitting = pose === "sit1" || pose === "sit2" || pose === "sitRead";
  const headTop = sitting ? 5 : 2;
  put(back ? HEADS[style] : headFront(style), headTop);
  // Cabelo comprido / rabo de cavalo / acessórios (mesmas regras do sentado).
  if (style === "long") {
    set(3, headTop + 6, "H");
    set(8, headTop + 6, "H");
  }
  if (style === "ponytail" && back) {
    set(6, headTop + 6, "H");
    set(6, headTop + 7, "h");
  }
  if (accessory === "headset") {
    for (const [x, y] of [[3, 2], [4, 1], [5, 1], [6, 1], [7, 1], [8, 2], [2, 3], [9, 3]]) set(x, headTop + y, "A");
  } else if (accessory === "cap") {
    for (let x = 3; x <= 8; x++) set(x, headTop + 1, "A");
    for (let x = 3; x <= 9; x++) set(x, headTop + 2, "A");
  }

  if (sitting) {
    // Sentado no sofá/banco, de frente, pernas para a frente-direita.
    put(["...cCCCCc...", "..cCCCCCCc..", "..SCCCCCCS..", "...PPPPPPPP.", "...PPPPPPPP.", "........PP..", "........BB.."], 11);
    if (pose === "sit2") set(9, 13, "C"); // respira/ajeita a mão
    if (pose === "sitRead") {
      put(["....AWWA....", "...SAWWAS..."], 12);
      set(2, 13, "C");
      set(9, 13, "C");
    }
    return g.map((r) => r.join(""));
  }

  put(BODY_STAND, 8);
  const legKind: keyof typeof LEGS =
    pose === "walkF1" || pose === "walkF3" || pose === "walkB1" || pose === "walkB3"
      ? "stride"
      : pose === "walkF2" || pose === "walkB2"
        ? "liftL"
        : pose === "walkF4" || pose === "walkB4"
          ? "liftR"
          : "stand";
  put(LEGS[legKind], 14);
  const noHands = () => {
    set(2, 12, "C");
    set(9, 12, "C");
  };
  switch (pose) {
    case "walkF2":
    case "walkB2":
      // balanço dos braços
      set(2, 12, "C");
      set(2, 13, "S");
      break;
    case "walkF4":
    case "walkB4":
      set(9, 12, "C");
      set(9, 13, "S");
      break;
    case "drink1":
      // caneca na boca
      set(9, 12, "C");
      put(["........MM..", "........MMS."], 7);
      break;
    case "drink2":
      // caneca na altura da mão
      put([".........MM.", ".........MS."], 11);
      break;
    case "read":
      noHands();
      put(["....AWWA....", "...SAWWAS..."], 10);
      break;
    case "stretch1":
      // braços para cima (também é a comemoração)
      noHands();
      set(1, 1, "S");
      set(10, 1, "S");
      for (let y = 2; y <= 8; y++) {
        set(1, y, "c");
        set(10, y, "c");
      }
      set(2, 8, "c");
      set(9, 8, "c");
      break;
    case "stretch2":
      noHands();
      put(["S.c......c.S"], 9);
      set(1, 9, "c");
      set(10, 9, "c");
      break;
    case "water1":
      put([".........SG.", ".........GGG"], 12);
      break;
    case "water2":
      put([".........SGG", ".........GG.", "...........D", "............", "...........D"], 12);
      break;
    case "talk1":
      set(9, 12, "C");
      set(10, 10, "S");
      break;
    case "yawn":
      set(5, 6, "s");
      set(7, 6, "s");
      set(6, 7, "E");
      set(9, 12, "C");
      set(8, 7, "S");
      break;
  }
  return g.map((r) => r.join(""));
}

// ---------- sentado na própria mesa ----------

function composeSeat(style: HairStyle, accessory: Accessory, pose: SeatPose): Grid {
  const head = HEADS[style].map((r) => r.split(""));
  const torso = TORSO.map((r) => r.split(""));
  const g: string[][] = [...head, ...torso];
  const set = (x: number, y: number, ch: string) => {
    if (y >= 0 && y < g.length && x >= 0 && x < SPRITE_W) g[y][x] = ch;
  };

  // Cabelo comprido cai sobre os ombros.
  if (style === "long") {
    set(3, 6, "H");
    set(8, 6, "H");
    set(3, 7, "h");
    set(8, 7, "h");
  }
  if (style === "ponytail") {
    set(6, 6, "H");
    set(6, 7, "h");
  }

  // Acessórios
  if (accessory === "headset") {
    set(3, 2, "A");
    set(4, 1, "A");
    set(5, 1, "A");
    set(6, 1, "A");
    set(7, 1, "A");
    set(8, 2, "A");
    set(2, 3, "A");
    set(9, 3, "A");
  } else if (accessory === "cap") {
    for (let x = 3; x <= 8; x++) set(x, 1, "A");
    for (let x = 3; x <= 9; x++) set(x, 2, "A");
  }

  // Braços (S = mão). Linhas 7-9 são ombros/braços.
  switch (pose) {
    case "type1":
      set(0, 7, "S");
      set(11, 8, "S");
      break;
    case "type2":
      set(0, 8, "S");
      set(11, 7, "S");
      break;
    case "type3":
      set(0, 7, "S");
      set(11, 7, "S");
      shift(g, 0, 6, 1); // cabeça acompanha
      break;
    case "type4":
      set(0, 8, "S");
      set(11, 8, "S");
      break;
    case "idle1":
      break;
    case "idle2":
      // respiração + caneca de café
      set(11, 8, "M");
      set(11, 9, "M");
      set(10, 9, "S");
      shift(g, 0, 6, 1);
      break;
    case "review1":
      // segura prancheta/checklist
      set(0, 8, "W");
      set(0, 9, "W");
      set(1, 9, "S");
      set(11, 8, "S");
      break;
    case "review2":
      set(0, 7, "W");
      set(0, 8, "W");
      set(1, 8, "S");
      set(11, 7, "S");
      break;
    case "cheer1":
      set(1, 3, "S");
      set(10, 3, "S");
      set(1, 4, "c");
      set(10, 4, "c");
      set(1, 5, "c");
      set(10, 5, "c");
      break;
    case "cheer2":
      set(1, 2, "S");
      set(10, 2, "S");
      set(1, 3, "c");
      set(10, 3, "c");
      set(1, 4, "c");
      set(10, 4, "c");
      shift(g, 0, 6, -1);
      break;
    case "alert":
      // vira o rosto para o lado (pede atenção)
      set(8, 3, "S");
      set(8, 4, "S");
      set(9, 4, "s");
      break;
    case "slump":
      shift(g, 0, 6, 1);
      break;
  }
  return g.map((r) => r.join(""));
}

/** Desloca verticalmente um bloco de linhas (ex.: cabeça balançando). */
function shift(g: string[][], from: number, to: number, dy: number) {
  const block = g.slice(from, to).map((r) => [...r]);
  for (let y = from; y < to; y++) g[y] = Array(SPRITE_W).fill(".");
  block.forEach((row, i) => {
    const y = from + i + dy;
    if (y >= 0 && y < g.length) {
      row.forEach((ch, x) => {
        if (ch !== ".") g[y][x] = ch;
      });
    }
  });
}

// ---------- aparência por agente ----------

const SKINS = ["#f1c7a5", "#e0a47c", "#c68558", "#a0663f", "#7a4a2b", "#5a3520"];

/** Personagens das 7 vagas iniciais (combinam com o cargo e a cor de cada um). */
const PRESETS: Record<string, Omit<Appearance, "shirt">> = {
  atlas: { skin: SKINS[3], hair: "#2a1a12", hairStyle: "curly", accessory: "none", accessoryColor: "#22d3ee" },
  sofia: { skin: SKINS[1], hair: "#6b3a1c", hairStyle: "bun", accessory: "none", accessoryColor: "#a78bfa" },
  leo: { skin: SKINS[2], hair: "#2b1d14", hairStyle: "short", accessory: "headset", accessoryColor: "#38bdf8" },
  kai: { skin: SKINS[2], hair: "#111318", hairStyle: "hood", accessory: "none", accessoryColor: "#818cf8" },
  mia: { skin: SKINS[4], hair: "#1d1410", hairStyle: "long", accessory: "none", accessoryColor: "#2dd4bf" },
  vera: { skin: SKINS[0], hair: "#5a3220", hairStyle: "ponytail", accessory: "none", accessoryColor: "#f472b6" },
  otto: { skin: SKINS[1], hair: "#3b2a1e", hairStyle: "short", accessory: "cap", accessoryColor: "#fbbf24" },
};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Aparência do agente: preset pelo slug ou gerada de forma estável para agentes novos. */
export function appearanceFor(slug: string, color: string): Appearance {
  const shirt = shade(color, -0.25);
  const p = PRESETS[slug];
  if (p) return { ...p, shirt };
  const h = hash(slug);
  const styles: HairStyle[] = ["short", "long", "curly", "bun", "ponytail", "hood"];
  const hairs = ["#1d1410", "#2b1d14", "#5a3220", "#7a4a20", "#c9a36a", "#3a3a44"];
  return {
    skin: SKINS[h % SKINS.length],
    hair: hairs[(h >> 3) % hairs.length],
    hairStyle: styles[(h >> 6) % styles.length],
    accessory: (["none", "headset", "cap"] as Accessory[])[(h >> 9) % 3],
    accessoryColor: color,
    shirt,
  };
}

/** Clareia (amt>0) ou escurece (amt<0) uma cor hex. */
export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const ch = (v: number) => Math.round(Math.min(255, Math.max(0, amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  const r = ch((n >> 16) & 255);
  const g = ch((n >> 8) & 255);
  const b = ch(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function paletteFor(a: Appearance): Record<string, string> {
  return {
    H: a.hair,
    h: shade(a.hair, -0.35),
    S: a.skin,
    s: shade(a.skin, -0.2),
    C: a.shirt,
    c: shade(a.shirt, -0.3),
    K: "#1b2340",
    k: "#2c3a66",
    A: a.accessoryColor,
    M: "#e2e8f0",
    m: "#7c4a2a",
    W: "#f8fafc",
    X: "#fbbf24",
    P: "#222b4d", // calça
    B: "#0b0f1a", // sapato
    E: "#0b1020", // olhos/boca
    G: "#5f7a8a", // regador
    D: "#38bdf8", // gota d'água
  };
}

/**
 * Renderiza (uma vez) todos os frames de um agente num sprite sheet em canvas.
 * Retorna uma função que desenha o frame de uma pose na posição pedida.
 */
export function buildSpriteSheet(appearance: Appearance): {
  canvas: HTMLCanvasElement;
  /** `flip` espelha o frame (pose virada para a esquerda). */
  draw: (ctx: CanvasRenderingContext2D, pose: Pose, x: number, y: number, flip?: boolean) => void;
} {
  const poses = ALL_POSES;
  const canvas = document.createElement("canvas");
  canvas.width = SPRITE_W * poses.length;
  canvas.height = SPRITE_H * 2; // linha de baixo: frames espelhados
  const ctx = canvas.getContext("2d")!;
  const pal = paletteFor(appearance);
  poses.forEach((pose, i) => {
    const grid = compose(appearance.hairStyle, appearance.accessory, pose);
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch === "." || !pal[ch]) continue;
        ctx.fillStyle = pal[ch];
        ctx.fillRect(i * SPRITE_W + x, y, 1, 1);
        ctx.fillRect(i * SPRITE_W + (SPRITE_W - 1 - x), SPRITE_H + y, 1, 1);
      }
    });
  });
  return {
    canvas,
    draw: (target, pose, x, y, flip = false) =>
      target.drawImage(
        canvas,
        POSE_INDEX[pose] * SPRITE_W,
        flip ? SPRITE_H : 0,
        SPRITE_W,
        SPRITE_H,
        Math.round(x),
        Math.round(y),
        SPRITE_W,
        SPRITE_H,
      ),
  };
}

const SEAT_POSES: SeatPose[] = ["type1", "type2", "type3", "type4", "idle1", "idle2", "cheer1", "cheer2", "alert", "slump", "review1", "review2"];
const ALL_POSES: Pose[] = [...SEAT_POSES, ...STAND_POSES];
const POSE_INDEX = Object.fromEntries(ALL_POSES.map((p, i) => [p, i])) as Record<Pose, number>;

/** Usado nos testes: grid de texto de um frame. */
export function frameGrid(style: HairStyle, accessory: Accessory, pose: Pose): string[] {
  return compose(style, accessory, pose);
}
