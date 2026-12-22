// Renderizador pixel art do escritório (Canvas 2D, sem bibliotecas).
//
// Desenho em resolução lógica (SCENE_W × SCENE_H) e escala inteira via CSS
// (image-rendering: pixelated). Tudo é preenchido coluna a coluna, o que gera
// as "escadinhas" 2:1 nítidas do pixel art isométrico, sem antialiasing.
//
// Camadas, de trás para a frente:
//   céu (gradiente da hora, em cache por minuto) → sol/lua → estrelas → nuvens
//   → "mundo" (camada própria): cidade + janelas acesas → plataforma e
//     corredores (cache) → fluxos da rede → cada sala em ordem de profundidade
//     (sala estática em cache + luz natural, sombras, luminária, telas,
//     personagem e detalhes) → luz ambiente da hora aplicada só sobre o mundo.
// O visual noturno é o original (luz ambiente zero); o dia clareia por cima.
import { lightAt, mixHex, withAlpha, type DayLight } from "./daycycle";
import {
  iso,
  pathToCenter,
  pathLength,
  pointAt,
  insideRect,
  SCENE_H,
  SCENE_W,
  WALL_H,
  type Cell,
  type Pt,
  type RoomRect,
  type RoomSlot,
  type Theme,
} from "./geometry";
import { ANIMATIONS, buildSpriteSheet, SPRITE_H, SPRITE_W, shade, type Appearance, type Pose } from "./sprites";
import type { Flow, Visual } from "./state";

export interface SceneAgent {
  id: string;
  color: string;
  appearance: Appearance;
  visual: Visual;
  involved: boolean;
}

export interface SceneData {
  agents: Map<string, SceneAgent>;
  flows: Flow[];
  /** ids dos agentes que participam da missão ativa (destaque no telão do Atlas) */
  orchestratorId: string | null;
}

// ---------------------------------------------------------------- paleta
const P = {
  bg: "#040814",
  star: "#3b4a7a",
  ground: "#0a1230",
  groundAlt: "#0b1535",
  groundSide: "#060b20",
  corridor: "#16306a",
  wallL: "#18244f",
  wallR: "#121c40",
  wallCap: "#2b3c7a",
  wallEnd: "#0d1533",
  floorA: "#141d42",
  floorB: "#17214a",
  woodTop: "#b5733a",
  woodFront: "#8a5228",
  woodSide: "#6b3e1e",
  monitor: "#0a0f1f",
  monitorEdge: "#232f55",
  screenOff: "#0d1430",
  keyboard: "#cbd5e1",
  plantPot: "#9a5a32",
  leaf: "#2f8f5b",
  leafDark: "#1f6b42",
  cyan: "#22d3ee",
  violet: "#a78bfa",
  amber: "#fbbf24",
  rose: "#fb7185",
  emerald: "#34d399",
  white: "#e2e8f0",
};

// ---------------------------------------------------------------- primitivas
type Ctx = CanvasRenderingContext2D;

/** Preenche um polígono convexo coluna a coluna (bordas 2:1 nítidas). */
function fillPoly(ctx: Ctx, pts: Pt[], color: string) {
  ctx.fillStyle = color;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
  }
  for (let c = Math.floor(minX); c < Math.ceil(maxX); c++) {
    const x = c + 0.5;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (a.x === b.x) continue;
      if ((x - a.x) * (x - b.x) > 0) continue;
      const y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x);
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    if (hi > lo) {
      const top = Math.round(lo);
      const h = Math.round(hi) - top;
      if (h > 0) ctx.fillRect(c, top, 1, h);
    }
  }
}

function floorQuad(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, z: number, color: string) {
  fillPoly(ctx, [iso(x0, y0, z), iso(x1, y0, z), iso(x1, y1, z), iso(x0, y1, z)], color);
}

/** Caixa isométrica: topo + face frontal-esquerda (y=y1) + face frontal-direita (x=x1). */
function box(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, top: string, left: string, right: string) {
  fillPoly(ctx, [iso(x0, y1, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x0, y1, z1)], left);
  fillPoly(ctx, [iso(x1, y0, z0), iso(x1, y1, z0), iso(x1, y1, z1), iso(x1, y0, z1)], right);
  fillPoly(ctx, [iso(x0, y0, z1), iso(x1, y0, z1), iso(x1, y1, z1), iso(x0, y1, z1)], top);
}

/** Linha fina no chão/plano (1 px de espessura). */
function line(ctx: Ctx, a: Pt, b: Pt, color: string, thick = 1) {
  fillPoly(ctx, [a, b, { x: b.x, y: b.y + thick }, { x: a.x, y: a.y + thick }], color);
  if (a.x === b.x) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(a.x), Math.round(Math.min(a.y, b.y)), thick, Math.abs(Math.round(b.y - a.y)) + 1);
  }
}

/**
 * Plano de parede para desenhar "pixels" de decoração, em coordenadas de
 * leitura (r da esquerda para a direita na tela, v para cima).
 * dir = +1: plano paralelo ao eixo x (parede direita/telas); -1: eixo y (parede esquerda).
 */
interface Plane {
  ox: number;
  oy: number;
  dir: 1 | -1;
}
const planeR = (x: number, y: number, z: number): Plane => {
  const p = iso(x, y, z);
  return { ox: p.x, oy: p.y, dir: 1 };
};
/** Parede esquerda (x = X), lida da frente (y1) para o fundo (y0). */
const planeL = (X: number, yFront: number, z: number): Plane => {
  const p = iso(X, yFront, z);
  return { ox: p.x, oy: p.y, dir: -1 };
};
function ppx(ctx: Ctx, pl: Plane, r: number, v: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(pl.ox + r, pl.oy + pl.dir * Math.floor(r / 2) - v, 1, 1);
}
function prect(ctx: Ctx, pl: Plane, r0: number, v0: number, w: number, h: number, color: string) {
  ctx.fillStyle = color;
  for (let r = r0; r < r0 + w; r++) ctx.fillRect(pl.ox + r, pl.oy + pl.dir * Math.floor(r / 2) - (v0 + h - 1), 1, h);
}
function pbitmap(ctx: Ctx, pl: Plane, r0: number, v0: number, rows: string[], pal: Record<string, string>) {
  const h = rows.length;
  rows.forEach((row, i) => {
    for (let j = 0; j < row.length; j++) {
      const c = pal[row[j]];
      if (c) ppx(ctx, pl, r0 + j, v0 + (h - 1 - i), c);
    }
  });
}

// ---------------------------------------------------------------- ícones (bitmaps)
const ICON: Record<string, string[]> = {
  code: [
    "..#....#..#..",
    ".#....#....#.",
    "#....#......#",
    ".#..#......#.",
    "..##.......#.",
  ],
  codeSign: [
    "...#.....#.#....",
    "..#.....#...#...",
    ".#.....#.....#..",
    "#.....#.......#.",
    ".#...#.......#..",
    "..#.#.......#...",
    "...#.......#....",
  ],
  shield: [
    ".#####.",
    "#######",
    "##.#.##",
    "###.###",
    ".#####.",
    "..###..",
    "...#...",
  ],
  gear: [
    "..#.#..",
    ".#####.",
    "###.###",
    "##...##",
    "###.###",
    ".#####.",
    "..#.#..",
  ],
  search: [
    ".###...",
    "#...#..",
    "#...#..",
    ".###...",
    "....#..",
    ".....#.",
  ],
  chart: [
    ".....#",
    "...#.#",
    "...#.#",
    ".#.#.#",
    ".#.#.#",
    "######",
  ],
  check: [
    "......#",
    ".....#.",
    "#...#..",
    ".#.#...",
    "..#....",
  ],
  kanban: [
    "###.###.###",
    "#.#.#.#.#.#",
    "###.###.###",
  ],
  hex: [
    "..###..",
    ".#...#.",
    "#..#..#",
    ".#...#.",
    "..###..",
  ],
};

// ---------------------------------------------------------------- tema por departamento
interface ThemeStyle {
  accent: string;
  floorTint: string;
  monitors: number;
  icon: keyof typeof ICON;
}
const THEME: Record<Theme, ThemeStyle> = {
  diretoria: { accent: P.cyan, floorTint: "#132656", monitors: 2, icon: "hex" },
  projetos: { accent: P.violet, floorTint: "#1a1f4e", monitors: 2, icon: "check" },
  pesquisa: { accent: "#38bdf8", floorTint: "#122449", monitors: 3, icon: "search" },
  engenharia: { accent: "#818cf8", floorTint: "#171d4d", monitors: 3, icon: "code" },
  dados: { accent: "#2dd4bf", floorTint: "#10274a", monitors: 2, icon: "chart" },
  qualidade: { accent: "#f472b6", floorTint: "#1d1d4a", monitors: 2, icon: "shield" },
  operacoes: { accent: P.amber, floorTint: "#1c2146", monitors: 2, icon: "gear" },
  generic: { accent: P.cyan, floorTint: "#152048", monitors: 2, icon: "hex" },
};

// ---------------------------------------------------------------- RNG estável
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const mix = mixHex;

/** Bitmap em coordenadas de tela (céu, ícones soltos). */
function bitmap(ctx: Ctx, x: number, y: number, rows: string[], pal: Record<string, string>) {
  rows.forEach((row, i) => {
    for (let j = 0; j < row.length; j++) {
      const c = pal[row[j]];
      if (c) {
        ctx.fillStyle = c;
        ctx.fillRect(x + j, y + i, 1, 1);
      }
    }
  });
}

// ---------------------------------------------------------------- céu (bitmaps)
const SUN_PX = [
  "..###..",
  ".#+++#.",
  "#+++++#",
  "#+++++#",
  "#+++++#",
  ".#+++#.",
  "..###..",
];
const MOON_PX = [
  "..###..",
  ".###...",
  "###....",
  "###....",
  "##+....",
  ".###...",
  "..###..",
];
const CLOUD_PX = [
  ["....###.......", "..#######.###.", ".############.", "++++++++++++++"],
  [".....###...", "..########.", "###########", ".+++++++++."],
  ["...####......", ".#########...", "############.", "..++++++++++."],
];
const Z_PX = ["###", "..#", ".#.", "###"];
const CLOUDS = [
  { x: 40, y: 16, speed: 0.06 },
  { x: 190, y: 30, speed: 0.04 },
  { x: 300, y: 10, speed: 0.05 },
  { x: 120, y: 44, speed: 0.03 },
];

function makeLayer(): { canvas: HTMLCanvasElement; ctx: Ctx } {
  const canvas = document.createElement("canvas");
  canvas.width = SCENE_W;
  canvas.height = SCENE_H;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx };
}

// ================================================================ renderer
export class OfficeRenderer {
  /** Contexto do "mundo" (tudo menos o céu); os métodos de desenho usam este. */
  private readonly ctx: Ctx;
  private readonly world: HTMLCanvasElement;
  private city: HTMLCanvasElement;
  private cityWindows: HTMLCanvasElement;
  private platform: HTMLCanvasElement;
  private sky: { key: string; canvas: HTMLCanvasElement } | null = null;
  private stars: { x: number; y: number; bright: boolean; phase: number }[] = [];
  private roomLayers = new Map<string, HTMLCanvasElement>();
  private roomOrder = new Map<string, number>();
  private decorLayers: { cell: Cell; canvas: HTMLCanvasElement }[] = [];
  private sheets = new Map<string, ReturnType<typeof buildSpriteSheet>>();
  private paths = new Map<string, Pt[]>();
  private light: DayLight = lightAt(22 * 60);

  constructor(
    private readonly out: Ctx,
    private readonly rooms: RoomSlot[],
    freeCells: Cell[],
    agents: { id: string; appearance: Appearance }[],
  ) {
    this.out.imageSmoothingEnabled = false;
    const w = makeLayer();
    this.world = w.canvas;
    this.ctx = w.ctx;
    const r = rng(7);
    for (let i = 0; i < 70; i++) {
      this.stars.push({ x: Math.floor(r() * SCENE_W), y: Math.floor(r() * 70), bright: r() > 0.85, phase: Math.floor(r() * 40) });
    }
    this.city = makeLayer().canvas;
    this.cityWindows = makeLayer().canvas;
    this.drawCity();
    this.platform = this.drawPlatform();
    // Ordem estável (embaralhada) em que as luminárias acendem no entardecer.
    [...rooms]
      .sort((a, b) => hash(a.agentId) - hash(b.agentId))
      .forEach((room, i) => this.roomOrder.set(room.agentId, i));
    for (const room of rooms) {
      this.roomLayers.set(room.agentId, this.drawRoom(room));
      this.paths.set(room.agentId, pathToCenter(room.cell));
    }
    for (const cell of freeCells) this.decorLayers.push({ cell, canvas: this.drawDecorCell(cell) });
    for (const a of agents) this.sheets.set(a.id, buildSpriteSheet(a.appearance));
  }

  /** Define a luz da hora (chamado quando o minuto muda ou com ?hora=). */
  setLight(light: DayLight) {
    this.light = light;
  }

  /** Desenha um frame. tick avança ~12 vezes por segundo. */
  render(tick: number, data: SceneData) {
    const L = this.light;
    const out = this.out;
    out.clearRect(0, 0, SCENE_W, SCENE_H);
    out.drawImage(this.skyCanvas(L), 0, 0);
    this.drawCelestial(out, L);
    this.drawStars(out, L, tick);
    this.drawClouds(out, L, tick);

    const ctx = this.ctx;
    ctx.clearRect(0, 0, SCENE_W, SCENE_H);
    ctx.drawImage(this.city, 0, 0);
    // Cidade ao fundo: de dia ganha a cor do céu (perspectiva atmosférica).
    // Neste ponto só a cidade está no mundo, então o source-atop pinta só ela.
    const haze = 0.55 * (1 - Math.min(1, L.windows));
    if (haze > 0.01) {
      ctx.globalCompositeOperation = "source-atop";
      ctx.fillStyle = withAlpha(mix(L.skyMid, L.skyHorizon, 0.5), haze);
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.globalCompositeOperation = "source-over";
    }
    if (L.windows > 0.01) {
      ctx.globalAlpha = Math.min(1, L.windows);
      ctx.drawImage(this.cityWindows, 0, 0);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(this.platform, 0, 0);
    this.drawFlows(tick, data);

    // Salas e áreas livres em ordem de profundidade.
    const items: { depth: number; draw: () => void }[] = [];
    for (const room of this.rooms) {
      items.push({ depth: room.cell.cx + room.cell.cy, draw: () => this.drawRoomFrame(room, tick, data) });
    }
    for (const d of this.decorLayers) {
      items.push({
        depth: d.cell.cx + d.cell.cy,
        draw: () => {
          ctx.drawImage(d.canvas, 0, 0);
          this.drawDecorFrame(d.cell, tick);
        },
      });
    }
    items.sort((a, b) => a.depth - b.depth).forEach((i) => i.draw());

    // Ajuste de cor global, sempre sutil (≤ MAX_GRADE): só "temperatura", sem lavar.
    if (L.tintA > 0.005) {
      ctx.globalCompositeOperation = "source-atop";
      ctx.fillStyle = withAlpha(L.tint, L.tintA);
      ctx.fillRect(0, 0, SCENE_W, SCENE_H);
      ctx.globalCompositeOperation = "source-over";
    }
    out.drawImage(this.world, 0, 0);
  }

  // ---------------------------------------------------------------- céu
  /** Gradiente do céu em faixas de 3 px (visual pixel art), refeito 1x por minuto. */
  private skyCanvas(L: DayLight): HTMLCanvasElement {
    if (this.sky?.key === L.key) return this.sky.canvas;
    const { canvas, ctx } = this.sky?.canvas ? { canvas: this.sky.canvas, ctx: this.sky.canvas.getContext("2d")! } : makeLayer();
    const horizon = 78;
    // Abaixo do horizonte: névoa da cidade escurecendo até a base (a plataforma "flutua").
    const ground = mix(L.skyTop, "#050a1c", 0.7);
    for (let y = 0; y < SCENE_H; y += 3) {
      if (y < horizon) {
        const t = y / horizon;
        ctx.fillStyle = t < 0.5 ? mix(L.skyTop, L.skyMid, t * 2) : mix(L.skyMid, L.skyHorizon, (t - 0.5) * 2);
      } else {
        ctx.fillStyle = mix(L.skyHorizon, ground, Math.min(1, (y - horizon) / 36));
      }
      ctx.fillRect(0, y, SCENE_W, 3);
    }
    this.sky = { key: L.key, canvas };
    return canvas;
  }

  /** Sol e lua em arco, atrás dos prédios. */
  private drawCelestial(ctx: Ctx, L: DayLight) {
    const pos = (t: number) => ({ x: Math.round(14 + t * (SCENE_W - 28)), y: Math.round(74 - Math.sin(Math.PI * t) * 62) });
    if (L.sun != null) {
      const p = pos(L.sun);
      const low = 1 - L.sunAltitude;
      const core = mix("#fff7c2", "#fb923c", Math.min(1, low * 1.3));
      ctx.fillStyle = withAlpha(core, 0.22);
      ctx.fillRect(p.x - 6, p.y - 4, 13, 9);
      ctx.fillRect(p.x - 4, p.y - 6, 9, 13);
      bitmap(ctx, p.x - 3, p.y - 3, SUN_PX, { "#": core, "+": mix(core, "#ffffff", 0.5) });
    }
    if (L.moon != null) {
      const p = pos(L.moon);
      ctx.fillStyle = "#c7d2fe14";
      ctx.fillRect(p.x - 5, p.y - 3, 11, 7);
      ctx.fillRect(p.x - 3, p.y - 5, 7, 11);
      bitmap(ctx, p.x - 3, p.y - 3, MOON_PX, { "#": "#e2e8f0", "+": "#94a3b8" });
    }
  }

  private drawStars(ctx: Ctx, L: DayLight, tick: number) {
    if (L.stars < 0.02) return;
    for (const s of this.stars) {
      // Brilho suave: cada estrela "respira" no seu ritmo (estático com movimento reduzido).
      const tw = (tick + s.phase) % 40 < 4 ? 0.45 : 1;
      ctx.fillStyle = withAlpha(s.bright ? "#8ea2e0" : "#4a5a92", L.stars * tw);
      ctx.fillRect(s.x, s.y, 1, 1);
      if (s.bright && L.stars > 0.6 && (tick + s.phase) % 40 < 2) {
        ctx.fillStyle = withAlpha("#c7d2fe", L.stars * 0.7);
        ctx.fillRect(s.x - 1, s.y, 3, 1);
        ctx.fillRect(s.x, s.y - 1, 1, 3);
      }
    }
  }

  /** Nuvens pixeladas passando devagar (paradas com movimento reduzido). */
  private drawClouds(ctx: Ctx, L: DayLight, tick: number) {
    if (L.clouds < 0.02) return;
    const span = SCENE_W + 40;
    CLOUDS.forEach((c, i) => {
      const x = Math.round(((c.x + tick * c.speed) % span + span) % span) - 30;
      bitmap(ctx, x, c.y, CLOUD_PX[i % CLOUD_PX.length], {
        "#": withAlpha(L.cloudColor, L.clouds * 0.9),
        "+": withAlpha(mix(L.cloudColor, L.skyMid, 0.35), L.clouds * 0.9),
      });
    });
  }

  // ---------------------------------------------------------------- cidade e plataforma
  /** Silhueta da cidade (mundo) + janelas acesas em camada separada (acendem no entardecer). */
  private drawCity() {
    const sil = this.city.getContext("2d")!;
    const win = this.cityWindows.getContext("2d")!;
    const city = (x0: number, w: number, seed: number) => {
      const rr = rng(seed);
      let x = x0;
      while (x < x0 + w) {
        const bw = 6 + Math.floor(rr() * 8);
        const bh = 18 + Math.floor(rr() * 34);
        sil.fillStyle = "#081030";
        sil.fillRect(x, 70 - bh, bw, bh + 30);
        sil.fillStyle = "#0c1640";
        sil.fillRect(x, 70 - bh, 1, bh + 30); // aresta iluminada
        for (let wy = 70 - bh + 3; wy < 70; wy += 3) {
          for (let wx = x + 1; wx < x + bw - 1; wx += 2) {
            const lit = rr();
            const warm = rr() > 0.5;
            sil.fillStyle = "#0e1a48"; // janela apagada (de dia)
            sil.fillRect(wx, wy, 1, 1);
            if (lit > 0.72) {
              win.fillStyle = warm ? "#f59e0b88" : "#22d3ee66";
              win.fillRect(wx, wy, 1, 1);
            }
          }
        }
        x += bw + 1;
      }
    };
    city(262, 98, 11);
    city(0, 70, 23);
  }

  private drawPlatform(): HTMLCanvasElement {
    const { canvas, ctx } = makeLayer();
    // Plataforma
    box(ctx, 0, 0, 24, 24, -7, 0, P.ground, P.groundSide, "#050918");
    for (let x = 0; x < 24; x++) for (let y = 0; y < 24; y++) if ((x + y) % 2) floorQuad(ctx, x, y, x + 1, y + 1, 0, P.groundAlt);
    // Bordas neon da plataforma
    line(ctx, iso(0, 24), iso(24, 24), "#22d3ee55");
    line(ctx, iso(24, 0), iso(24, 24), "#a78bfa55");

    // Corredores (linhas de rede) de todas as salas até o Atlas, em tom apagado
    for (const room of this.rooms) {
      const path = pathToCenter(room.cell);
      for (let i = 1; i < path.length; i++) {
        line(ctx, iso(path[i - 1].x, path[i - 1].y), iso(path[i].x, path[i].y), "#1d3f86", 2);
      }
    }
    // Plantas nas bordas da plataforma
    const plants: [number, number][] = [[0.6, 8], [0.6, 16], [8, 0.6], [16, 0.6], [23.2, 8.2], [8.2, 23.2], [23.2, 16.5], [16.5, 23.2]];
    for (const [x, y] of plants) this.plant(ctx, x, y, 1);
    return canvas;
  }

  // ---------------------------------------------------------------- sala estática
  private drawRoom(room: RoomSlot): HTMLCanvasElement {
    const { canvas, ctx } = makeLayer();
    const { x0, y0, x1, y1 } = room.rect;
    const t = THEME[room.theme];
    const glass = room.theme === "diretoria";

    // Piso xadrez sutil
    floorQuad(ctx, x0, y0, x1, y1, 0, t.floorTint);
    for (let x = x0; x < x1; x++)
      for (let y = y0; y < y1; y++) if ((Math.floor(x) + Math.floor(y)) % 2) floorQuad(ctx, x, y, Math.min(x + 1, x1), Math.min(y + 1, y1), 0, shade(t.floorTint, 0.06));
    // Base da sala (espessura do piso)
    fillPoly(ctx, [iso(x0, y1, 0), iso(x1, y1, 0), iso(x1, y1, -2), iso(x0, y1, -2)], "#0a1130");
    fillPoly(ctx, [iso(x1, y0, 0), iso(x1, y1, 0), iso(x1, y1, -2), iso(x1, y0, -2)], "#070d26");

    // Paredes do fundo (com espessura): esquerda (x = x0) e direita (y = y0)
    const wl = glass ? "#1b3a6e" : P.wallL;
    const wr = glass ? "#16305f" : P.wallR;
    box(ctx, x0 - 0.25, y0 - 0.25, x0, y1, 0, WALL_H, P.wallCap, P.wallEnd, wl);
    box(ctx, x0, y0 - 0.25, x1, y0, 0, WALL_H, P.wallCap, wr, P.wallEnd);
    if (glass) {
      // Caixilhos de vidro
      for (let y = y0 + 1.75; y < y1; y += 1.75) line(ctx, iso(x0, y, 0), iso(x0, y, WALL_H), "#2f5aa0");
      for (let x = x0 + 1.75; x < x1; x += 1.75) line(ctx, iso(x, y0, 0), iso(x, y0, WALL_H), "#2f5aa0");
      line(ctx, iso(x0, y0, WALL_H - 1), iso(x0, y1, WALL_H - 1), "#22d3ee66");
      line(ctx, iso(x0, y0, WALL_H - 1), iso(x1, y0, WALL_H - 1), "#22d3ee66");
    }
    // Rodapé com luz do departamento
    line(ctx, iso(x0, y0, 1), iso(x0, y1, 1), t.accent + "55");
    line(ctx, iso(x0, y0, 1), iso(x1, y0, 1), t.accent + "55");

    this.wallDecorStatic(ctx, room);

    // Mesa encostada na parede direita
    const dx0 = x0 + 1;
    const dx1 = x1 - 1;
    box(ctx, dx0, y0 + 0.3, dx1, y0 + 1.3, 0, 7, P.woodTop, P.woodFront, P.woodSide);
    // Monitores (molduras); o conteúdo da tela é desenhado a cada frame
    for (const m of this.monitorSlots(room)) {
      box(ctx, m.x0, y0 + 0.45, m.x1, y0 + 0.6, 7, 17, P.monitorEdge, P.monitor, "#141b33");
      box(ctx, (m.x0 + m.x1) / 2 - 0.1, y0 + 0.5, (m.x0 + m.x1) / 2 + 0.1, y0 + 0.7, 7, 9, "#26304f", "#1a2240", "#141b33");
    }
    // Teclado e itens na mesa
    const mid = (x0 + x1) / 2;
    floorQuad(ctx, mid + 0.2, y0 + 0.85, mid + 1.4, y0 + 1.15, 7, P.keyboard);
    floorQuad(ctx, mid + 1.6, y0 + 0.9, mid + 1.8, y0 + 1.1, 7, "#94a3b8"); // mouse
    if (room.theme === "pesquisa") this.globe(ctx, dx0 + 0.3, y0 + 0.75);
    else box(ctx, dx0 + 0.2, y0 + 0.7, dx0 + 0.45, y0 + 0.95, 7, 10, "#e2e8f0", "#cbd5e1", "#94a3b8"); // caneca
    // Luminária de mesa (a luz é desenhada a cada frame, conforme a hora)
    const lamp = this.lampPos(room);
    box(ctx, lamp.x - 0.15, lamp.y - 0.15, lamp.x + 0.15, lamp.y + 0.15, 7, 8, "#334155", "#1e293b", "#172033");
    const stem = iso(lamp.x, lamp.y, 8);
    ctx.fillStyle = "#475569";
    ctx.fillRect(stem.x, stem.y - 6, 1, 6);

    // Props de chão
    this.plant(ctx, x0 + 0.6, y1 - 0.7, 0);
    if (room.theme === "projetos" || room.theme === "diretoria") this.shelf(ctx, x0 + 0.05, y0 + 1.6, y0 + 3.2);
    if (room.theme === "operacoes") {
      box(ctx, x1 - 0.9, y0 + 0.1, x1 - 0.1, y0 + 0.9, 0, 22, "#2a3560", "#151c3a", "#0f1530");
    }
    if (room.theme === "dados" || room.theme === "diretoria") this.waterCooler(ctx, x1 - 0.7, y0 + 0.2);
    if (room.theme === "diretoria") {
      // Sofá e anel central (o núcleo da rede)
      box(ctx, x0 + 0.3, y1 - 2.4, x0 + 1.1, y1 - 0.9, 0, 5, "#3b2f74", "#2c2358", "#221b47");
      box(ctx, x0 + 0.3, y1 - 2.4, x0 + 0.55, y1 - 0.9, 5, 9, "#4a3b8f", "#2c2358", "#221b47");
    }
    return canvas;
  }

  /** Posição da luminária na mesa: ponta direita, ou frente-esquerda se houver 3 monitores. */
  private lampPos(room: RoomSlot): { x: number; y: number } {
    const { x0, x1, y0 } = room.rect;
    return THEME[room.theme].monitors >= 3 ? { x: x0 + 1.4, y: y0 + 1.1 } : { x: x1 - 1.3, y: y0 + 0.75 };
  }

  private monitorSlots(room: RoomSlot): { x0: number; x1: number }[] {
    const { x0, x1 } = room.rect;
    const mid = (x0 + x1) / 2 + 0.4;
    const n = THEME[room.theme].monitors;
    const w = 1.15;
    const gap = 0.1;
    const total = n * w + (n - 1) * gap;
    return Array.from({ length: n }, (_, i) => {
      const s = mid - total / 2 + i * (w + gap);
      return { x0: s, x1: s + w };
    });
  }

  /** Decoração fixa das paredes, por tema. */
  private wallDecorStatic(ctx: Ctx, room: RoomSlot) {
    const { x0, y0, y1, x1 } = room.rect;
    const t = THEME[room.theme];
    const L = planeL(x0, y1, 0);
    const lenL = (y1 - y0) * 8;
    const R = planeR(x0, y0, 0);
    const lenR = (x1 - x0) * 8;

    switch (room.theme) {
      case "projetos": {
        // Quadro kanban: a fazer / fazendo / feito
        prect(ctx, L, 6, 8, 34, 15, "#0b1027");
        const cols = ["#64748b", P.cyan, P.emerald];
        cols.forEach((c, i) => prect(ctx, L, 8 + i * 11, 20, 9, 2, c));
        const r = rng(3);
        cols.forEach((c, i) => {
          const n = 3 - i + 1;
          for (let k = 0; k < n; k++) prect(ctx, L, 9 + i * 11 + (k % 2) * 4, 16 - Math.floor(k / 2) * 3 - (k % 2), 3, 2, shade(c, 0.2 + r() * 0.2));
        });
        break;
      }
      case "pesquisa": {
        // Grade de telas com buscas e mapa
        for (let i = 0; i < 3; i++) prect(ctx, L, 5 + i * 12, 12, 10, 9, "#0b1027");
        prect(ctx, L, 6, 13, 8, 7, "#0f2d4a");
        break;
      }
      case "engenharia": {
        pbitmap(ctx, L, 14, 9, ICON.codeSign, { "#": "#818cf8" });
        break;
      }
      case "dados": {
        prect(ctx, L, 6, 9, 32, 13, "#0b1027");
        break;
      }
      case "qualidade": {
        prect(ctx, L, 6, 7, 16, 15, "#0b1027"); // checklist
        pbitmap(ctx, L, 27, 11, ICON.shield, { "#": "#f472b6" });
        break;
      }
      case "operacoes": {
        prect(ctx, L, 6, 9, 18, 12, "#05080f"); // terminal
        break;
      }
      case "diretoria": {
        prect(ctx, L, 5, 6, lenL - 12, 17, "#081530"); // telão
        prect(ctx, L, 5, 6, lenL - 12, 1, P.cyan + "88");
        break;
      }
      default:
        prect(ctx, L, 8, 9, 26, 12, "#d7dde8"); // quadro branco
    }
    // Placa com o ícone do departamento na parede direita, à direita dos monitores
    const signR = lenR - 12;
    prect(ctx, R, signR, 15, 9, 9, "#0b1027");
    pbitmap(ctx, R, signR + 1, 16, ICON[t.icon], { "#": t.accent });
  }

  // ---------------------------------------------------------------- frame da sala
  private drawRoomFrame(room: RoomSlot, tick: number, data: SceneData) {
    const ctx = this.ctx;
    const agent = data.agents.get(room.agentId);
    const layer = this.roomLayers.get(room.agentId);
    if (layer) ctx.drawImage(layer, 0, 0);
    if (!agent) return;
    const { x0, y0, x1, y1 } = room.rect;
    const t = THEME[room.theme];
    const v = agent.visual;
    const on = v !== "idle" && v !== "offline";

    // Contorno do piso: mais forte quando o agente participa da missão
    const edge = v === "error" ? P.rose : v === "awaiting_approval" ? P.amber : t.accent;
    const pulse = agent.involved ? (tick % 12 < 6 ? "ee" : "99") : "44";
    line(ctx, iso(x0, y1), iso(x1, y1), edge + pulse);
    line(ctx, iso(x1, y0), iso(x1, y1), edge + pulse);

    const L = this.light;
    const seatW = { x: (x0 + x1) / 2 + 0.9, y: y0 + 1.9 };

    // Luz natural entrando pela fachada (feixe no piso) e sombra do personagem:
    // de manhã aponta para oeste, à tarde para leste; mais longa com o sol baixo.
    if (L.daylight > 0.02 && L.sun != null) {
      const long = 1 - L.sunAltitude;
      const dir = L.sun < 0.5 ? -1 : 1;
      const d = L.daylight;
      // Quinas das paredes iluminadas pelo sol (devolvem o volume da sala).
      line(ctx, iso(x0, y0, WALL_H), iso(x0, y1, WALL_H), withAlpha(L.daylightColor, d * 0.75));
      line(ctx, iso(x0, y0, WALL_H), iso(x1, y0, WALL_H), withAlpha(L.daylightColor, d * 0.45));
      // Feixe de sol no piso: luz SOMADA (lighter), que clareia sem apagar a cor
      // do piso; núcleo + borda mais forte, deslocado conforme a hora.
      const bx = dir < 0 ? x1 - 2.6 - long * 1.2 : x0 + 0.6;
      const bw = 1.6 + long * 1.2;
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = d * 0.16;
      floorQuad(ctx, bx, y0 + 2.2, bx + bw, y1 - 0.4, 0, L.daylightColor);
      ctx.globalAlpha = d * 0.22;
      floorQuad(ctx, bx, y0 + 2.2, bx + 0.25, y1 - 0.4, 0, L.daylightColor);
      ctx.globalCompositeOperation = "source-over";
      // Sombras: mesa e personagem (curtas de manhã, longas à tarde).
      const len = 0.5 + long * 2.4;
      ctx.globalAlpha = d * 0.4;
      floorQuad(ctx, Math.max(x0 + 0.1, x0 + 1 - dir * len * 0.4), y0 + 1.3, Math.min(x1 - 0.1, x1 - 1 - dir * len * 0.4), y0 + 1.6 + long * 0.5, 0, "#020617");
      ctx.globalAlpha = d * 0.55;
      floorQuad(ctx, Math.min(seatW.x, seatW.x - dir * len), seatW.y - 0.15, Math.max(seatW.x, seatW.x - dir * len), seatW.y + 0.35, 0, "#020617");
      ctx.globalAlpha = 1;
    }

    // Luminária: acende no entardecer, uma sala de cada vez; quem trabalha
    // fica com a luz acesa sempre que já está escuro.
    const order = this.roomOrder.get(room.agentId) ?? 0;
    const n = Math.max(1, this.rooms.length);
    let lampOn = Math.max(0, Math.min(1, (L.lamps - order / (n + 1)) * (n + 1)));
    if ((v === "working" || v === "reviewing") && L.lamps > 0.05) lampOn = 1;
    const lamp = this.lampPos(room);
    const bulb = iso(lamp.x, lamp.y, 14);
    if (lampOn > 0.02) {
      ctx.globalAlpha = lampOn * 0.16;
      floorQuad(ctx, lamp.x - 1.6, lamp.y + 0.3, lamp.x + 1.4, lamp.y + 2.6, 0, "#fde68a");
      ctx.globalAlpha = lampOn * 0.3;
      floorQuad(ctx, lamp.x - 0.9, y0 + 0.3, lamp.x + 0.9, y0 + 1.3, 7, "#fde68a");
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = lampOn > 0.5 ? "#fde68a" : lampOn > 0.02 ? "#a89a6a" : "#64748b";
    ctx.fillRect(bulb.x - 1, bulb.y, 3, 1);
    ctx.fillStyle = "#475569";
    ctx.fillRect(bulb.x - 1, bulb.y - 1, 3, 1);

    if (room.theme === "diretoria") this.atlasCore(room, tick, data);
    this.wallDecorFrame(room, tick, v);

    // Telas dos monitores
    for (const [i, m] of this.monitorSlots(room).entries()) {
      const pl = planeR(m.x0, y0 + 0.6, 8);
      const w = Math.round((m.x1 - m.x0) * 8) - 2;
      this.screen(pl, w, 8, room.theme, v, tick + i * 5, i);
    }

    // Personagem na cadeira, de frente para os monitores
    const seat = iso((x0 + x1) / 2 + 0.9, y0 + 1.9, 0);
    const frames = ANIMATIONS[v] ?? ANIMATIONS.idle;
    const speed = v === "working" ? 2 : 4;
    const pose: Pose = frames[Math.floor(tick / speed) % frames.length];
    const sheet = this.sheets.get(agent.id);
    const sx = seat.x - SPRITE_W / 2;
    const sy = seat.y - SPRITE_H + 3;
    sheet?.draw(ctx, pose, sx, sy);

    // Marcadores pixel acima da cabeça
    if (v === "awaiting_approval" && tick % 8 < 5) {
      ctx.fillStyle = P.amber;
      ctx.fillRect(sx + 5, sy - 8, 2, 4);
      ctx.fillRect(sx + 5, sy - 3, 2, 1);
    } else if (v === "error") {
      ctx.fillStyle = P.rose;
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(sx + 4 + i, sy - 7 + i, 1, 1);
        ctx.fillRect(sx + 7 - i, sy - 7 + i, 1, 1);
      }
    } else if (v === "done") {
      ctx.fillStyle = P.emerald;
      const ck = [[0, 2], [1, 3], [2, 4], [3, 3], [4, 2], [5, 1], [6, 0]];
      for (const [cx, cy] of ck) ctx.fillRect(sx + 3 + cx, sy - 8 + cy, 1, 1);
    } else if (on && v === "working" && tick % 16 < 2) {
      ctx.fillStyle = "#ffffff55"; // brilho da tela refletido
      ctx.fillRect(sx + 3, sy + 1, 6, 1);
    }

    // Detalhes vivos do período (só visuais; não mudam status nem regras).
    if (v === "idle") {
      if ((L.phase === "morning" || L.phase === "dawn") && room.theme !== "pesquisa") {
        // Vapor do café na caneca
        const mug = iso(x0 + 1 + 0.32, y0 + 0.82, 10);
        const f = tick % 12;
        ctx.fillStyle = "#e2e8f0aa";
        ctx.fillRect(mug.x + (f < 6 ? 0 : 1), mug.y - 2 - Math.floor(f / 4), 1, 1);
        ctx.fillStyle = "#e2e8f066";
        ctx.fillRect(mug.x + (f < 6 ? 1 : 0), mug.y - 4 - Math.floor(f / 4), 1, 1);
      } else if (L.phase === "night") {
        // "Zzz" discreto subindo
        const f = tick % 36;
        const zs: [number, number][] = [[0, 0], [4, -5], [8, -10]];
        zs.forEach(([dx, dy], i) => {
          if (f < i * 8) return;
          const rise = Math.floor((f - i * 8) / 6);
          bitmap(ctx, sx + 10 + dx, sy - 2 + dy - rise, Z_PX, { "#": i === 2 ? "#c7d2fe" : "#c7d2fe88" });
        });
      }
    }
  }

  /** Conteúdo animado da tela, conforme a função e o estado. */
  private screen(pl: Plane, w: number, h: number, theme: Theme, v: Visual, tick: number, idx: number) {
    const ctx = this.ctx;
    const bg = v === "error" ? "#2a0f1c" : v === "awaiting_approval" ? "#2a1f08" : v === "idle" || v === "offline" ? P.screenOff : "#071a33";
    prect(ctx, pl, 1, 0, w, h, bg);
    if (v === "offline") return;
    if (v === "idle" || v === "waiting_review" || v === "queued") {
      // Descanso de tela: um ponto da logo pulsando
      if (tick % 24 < 12) ppx(ctx, pl, 1 + Math.floor(w / 2), Math.floor(h / 2), "#22d3ee88");
      return;
    }
    if (v === "awaiting_approval") {
      if (tick % 8 < 5) {
        prect(ctx, pl, Math.floor(w / 2), 2, 2, 4, P.amber);
        prect(ctx, pl, Math.floor(w / 2), 0, 2, 1, P.amber);
      }
      return;
    }
    if (v === "error") {
      prect(ctx, pl, 2, 3, w - 2, 2, P.rose + "aa");
      return;
    }
    if (v === "done") {
      pbitmap(ctx, pl, Math.max(1, Math.floor(w / 2) - 3), 1, ICON.check, { "#": P.emerald });
      return;
    }
    // Trabalhando / revisando
    const r = rng(idx * 97 + Math.floor(tick / 3));
    switch (theme) {
      case "engenharia":
      case "operacoes": {
        const colors = theme === "operacoes" ? ["#34d399", "#a7f3d0"] : ["#818cf8", "#22d3ee", "#f472b6"];
        for (let row = 0; row < 4; row++) {
          const len = 2 + Math.floor(r() * (w - 3));
          const indent = Math.floor(r() * 3);
          prect(ctx, pl, 1 + indent, h - 2 - row * 2, Math.min(len, w - indent), 1, colors[row % colors.length]);
        }
        if (tick % 6 < 3) prect(ctx, pl, 1 + Math.floor(r() * (w - 2)), 0, 1, 1, "#ffffff");
        break;
      }
      case "dados": {
        for (let b = 0; b < Math.floor(w / 2); b++) {
          const bh = 1 + Math.floor((Math.sin((tick + b * 3) / 4) * 0.5 + 0.5) * (h - 2));
          prect(ctx, pl, 1 + b * 2, 0, 1, bh, b % 2 ? "#2dd4bf" : "#a78bfa");
        }
        break;
      }
      case "pesquisa": {
        prect(ctx, pl, 2, h - 2, w - 3, 1, "#38bdf8");
        for (let row = 0; row < 3; row++) prect(ctx, pl, 2, h - 4 - row * 2, 2 + Math.floor(r() * (w - 4)), 1, "#7dd3fc88");
        const scan = tick % h;
        prect(ctx, pl, 1, scan, w, 1, "#38bdf844");
        break;
      }
      case "qualidade": {
        for (let row = 0; row < 3; row++) {
          const checked = (Math.floor(tick / 4) + row) % 4 !== 0;
          prect(ctx, pl, 2, h - 2 - row * 3, 1, 1, checked ? P.emerald : "#64748b");
          prect(ctx, pl, 4, h - 2 - row * 3, w - 5, 1, "#f9a8d4aa");
        }
        break;
      }
      case "projetos": {
        for (let c = 0; c < 3; c++) {
          const n = 1 + ((Math.floor(tick / 6) + c) % 3);
          for (let k = 0; k < n; k++) prect(ctx, pl, 1 + c * 3, h - 2 - k * 2, 2, 1, [P.violet, P.cyan, P.emerald][c]);
        }
        break;
      }
      default: {
        for (let row = 0; row < 3; row++) prect(ctx, pl, 2, h - 2 - row * 2, 2 + Math.floor(r() * (w - 4)), 1, "#22d3eeaa");
      }
    }
  }

  /** Partes animadas da decoração das paredes. */
  private wallDecorFrame(room: RoomSlot, tick: number, v: Visual) {
    const ctx = this.ctx;
    const { x0, y0, y1, x1 } = room.rect;
    const L = planeL(x0, y1, 0);
    const active = v === "working" || v === "reviewing";
    switch (room.theme) {
      case "pesquisa": {
        // Mapa com pontos de busca piscando
        for (let i = 0; i < 4; i++) {
          if ((tick + i * 5) % 12 < 6) ppx(ctx, L, 7 + ((i * 3) % 7), 14 + (i % 3) * 2, "#38bdf8");
        }
        for (let s = 1; s < 3; s++) {
          prect(ctx, L, 6 + s * 12, 18, 7, 1, active ? "#7dd3fc" : "#334155");
          prect(ctx, L, 6 + s * 12, 15, 2 + ((tick + s * 2) % 6), 1, active ? "#a78bfa" : "#334155");
        }
        break;
      }
      case "dados": {
        for (let b = 0; b < 7; b++) {
          const bh = 3 + Math.floor((Math.sin((tick / 3 + b) * (active ? 1 : 0.2)) * 0.5 + 0.5) * 7);
          prect(ctx, L, 8 + b * 3, 10, 2, bh, b % 2 ? "#2dd4bf" : "#a78bfa");
        }
        // donut
        const cols = ["#2dd4bf", "#a78bfa", P.amber];
        for (let i = 0; i < 8; i++) ppx(ctx, L, 31 + [0, 1, 2, 2, 2, 1, 0, 0][i], 14 + [0, 0, 1, 2, 3, 4, 4, 2][i], cols[(i + (active ? Math.floor(tick / 3) : 0)) % 3]);
        break;
      }
      case "qualidade": {
        for (let row = 0; row < 4; row++) {
          const checked = active ? (Math.floor(tick / 5) + row) % 5 !== 0 : row < 2;
          prect(ctx, L, 8, 18 - row * 3, 2, 2, checked ? P.emerald : "#334155");
          prect(ctx, L, 11, 19 - row * 3, 9, 1, "#94a3b8");
        }
        break;
      }
      case "operacoes": {
        // Terminal + engrenagem girando (alterna 2 frames) + LEDs do servidor
        for (let row = 0; row < 4; row++) prect(ctx, L, 8, 11 + row * 2, 2 + ((tick + row * 3) % 12), 1, active ? "#34d399" : "#1e3a2f");
        pbitmap(ctx, L, 30, 12, ICON.gear, { "#": active && tick % 4 < 2 ? "#fde68a" : P.amber });
        const rack = planeR(x1 - 0.9, y0 + 0.9, 0);
        for (let i = 0; i < 6; i++) ppx(ctx, rack, 2 + (i % 2) * 2, 4 + i * 3, (tick + i) % 5 < 2 ? "#34d399" : "#0f766e");
        break;
      }
      case "engenharia": {
        if (active && tick % 10 < 5) pbitmap(ctx, L, 14, 9, ICON.codeSign, { "#": "#c7d2fe" });
        break;
      }
      case "projetos": {
        if (active) {
          const k = Math.floor(tick / 8) % 3;
          prect(ctx, L, 9 + k * 11, 16, 3, 2, "#ffffff");
        }
        break;
      }
    }
  }

  /** Telão do Atlas com o organograma (nós acendem para quem está envolvido) e o anel central. */
  private atlasCore(room: RoomSlot, tick: number, data: SceneData) {
    const ctx = this.ctx;
    const { x0, y0, y1, x1 } = room.rect;
    const L = planeL(x0, y1, 0);
    const len = (y1 - y0) * 8;
    const cxr = Math.floor((len - 12) / 2) + 5;
    const ids = [...data.agents.keys()].filter((id) => id !== data.orchestratorId);
    // Nó central
    pbitmap(ctx, L, cxr - 3, 15, ICON.hex, { "#": tick % 12 < 6 ? P.cyan : "#67e8f9" });
    ids.slice(0, 6).forEach((id, i) => {
      const a = data.agents.get(id)!;
      const r = cxr - 15 + i * 6;
      const vv = 9;
      prect(ctx, L, cxr, 14, 1, 1, "#22d3ee66");
      prect(ctx, L, r + 1, vv + 3, 1, 3, "#22d3ee44");
      prect(ctx, L, r, vv, 3, 3, a.involved ? (tick % 8 < 4 ? a.color : shade(a.color, 0.4)) : "#1e293b");
    });
    // Anel no piso (elipse 2:1) pulsando quando há missão ativa
    const c = iso((x0 + x1) / 2 + 0.3, (y0 + y1) / 2 + 1.2, 0);
    const active = data.flows.length > 0 || [...data.agents.values()].some((a) => a.involved);
    const rad = 13;
    ctx.fillStyle = active ? (tick % 10 < 5 ? "#22d3eecc" : "#22d3ee77") : "#22d3ee33";
    for (let a = 0; a < 64; a++) {
      const ang = (a / 64) * Math.PI * 2;
      ctx.fillRect(Math.round(c.x + Math.cos(ang) * rad), Math.round(c.y + Math.sin(ang) * rad * 0.5), 1, 1);
    }
  }

  // ---------------------------------------------------------------- fluxos da rede
  private flowPath(f: Flow, centerId: string | null): Pt[] | null {
    const fromP = f.from === centerId ? null : this.paths.get(f.from);
    const toP = f.to === centerId ? null : this.paths.get(f.to);
    if (f.from !== centerId && !fromP) return null;
    if (f.to !== centerId && !toP) return null;
    const a = fromP ?? [];
    const b = toP ? [...toP].reverse() : [];
    const path = [...a, ...b];
    return path.length >= 2 ? path : null;
  }

  private drawFlows(tick: number, data: SceneData) {
    const ctx = this.ctx;
    const color: Record<Flow["kind"], string> = { delegation: P.cyan, review: P.violet, approval: P.amber, delivery: P.emerald };
    for (const f of data.flows) {
      const path = this.flowPath(f, data.orchestratorId);
      if (!path) continue;
      const c = color[f.kind];
      for (let i = 1; i < path.length; i++) line(ctx, iso(path[i - 1].x, path[i - 1].y), iso(path[i].x, path[i].y), c + "66", 2);
      const len = pathLength(path);
      for (let k = 0; k < 3; k++) {
        const d = ((tick * 0.35 + k * (len / 3)) % len + len) % len;
        const p = pointAt(path, d);
        if (this.rooms.some((r) => insideRect(p, r.rect, 0.1))) continue;
        const s = iso(p.x, p.y, 1);
        ctx.fillStyle = c + "55";
        ctx.fillRect(Math.round(s.x) - 2, Math.round(s.y) - 1, 4, 2);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(Math.round(s.x) - 1, Math.round(s.y) - 1, 2, 1);
        ctx.fillStyle = c;
        ctx.fillRect(Math.round(s.x) - 1, Math.round(s.y), 2, 1);
      }
    }
  }

  // ---------------------------------------------------------------- áreas livres
  private drawDecorCell(cell: Cell): HTMLCanvasElement {
    const { canvas, ctx } = makeLayer();
    const x0 = cell.cx * 8 + 1;
    const y0 = cell.cy * 8 + 1;
    if (cell.cx === 0) {
      // Lounge: tapete, sofá, poltrona e mesa de centro com holograma
      floorQuad(ctx, x0 + 0.5, y0 + 0.5, x0 + 5.5, y0 + 5.5, 0, "#1d1f52");
      floorQuad(ctx, x0 + 1, y0 + 1, x0 + 5, y0 + 5, 0, "#24276a");
      box(ctx, x0 + 0.7, y0 + 1.2, x0 + 1.6, y0 + 4.8, 0, 5, "#3b2f74", "#2c2358", "#221b47");
      box(ctx, x0 + 0.7, y0 + 1.2, x0 + 1.0, y0 + 4.8, 5, 9, "#4a3b8f", "#2c2358", "#221b47");
      for (let k = 0; k < 3; k++) box(ctx, x0 + 1.1, y0 + 1.5 + k * 1.1, x0 + 1.4, y0 + 2.2 + k * 1.1, 5, 7, "#8b5cf6", "#6d28d9", "#5b21b6");
      box(ctx, x0 + 2.6, y0 + 2.4, x0 + 3.6, y0 + 3.6, 0, 4, "#1e2a52", "#141d3d", "#0f1730");
      box(ctx, x0 + 4.2, y0 + 3.8, x0 + 5.1, y0 + 4.8, 0, 5, "#334155", "#1e293b", "#172033");
      this.plant(ctx, x0 + 0.5, y0 + 5.3, 0);
      this.plant(ctx, x0 + 5.2, y0 + 0.6, 0);
    } else {
      // Jardim com árvores e banco
      floorQuad(ctx, x0 + 0.3, y0 + 0.3, x0 + 5.7, y0 + 5.7, 0, "#0f2a2a");
      for (const [x, y] of [[1.5, 1.5], [4.5, 2], [2.5, 4.6]] as [number, number][]) this.tree(ctx, x0 + x, y0 + y);
      box(ctx, x0 + 3.6, y0 + 4.2, x0 + 5.2, y0 + 4.7, 0, 3, "#8a5228", "#6b3e1e", "#5a3318");
    }
    return canvas;
  }

  private drawDecorFrame(cell: Cell, tick: number) {
    if (cell.cx !== 0) return;
    const ctx = this.ctx;
    const x0 = cell.cx * 8 + 1;
    const y0 = cell.cy * 8 + 1;
    const p = iso(x0 + 3.1, y0 + 3, 6);
    const h = 3 + (tick % 12 < 6 ? 1 : 0);
    ctx.fillStyle = "#22d3ee55";
    ctx.fillRect(p.x - 2, p.y - h - 3, 5, h + 2);
    ctx.fillStyle = "#67e8f9";
    ctx.fillRect(p.x, p.y - h - 2, 1, 1);
  }

  // ---------------------------------------------------------------- objetos
  private plant(ctx: Ctx, x: number, y: number, big: number) {
    box(ctx, x - 0.25, y - 0.25, x + 0.25, y + 0.25, 0, 4, "#7c4525", P.plantPot, "#7c4525");
    const p = iso(x, y, 4);
    const r = rng(Math.floor(x * 31 + y * 17));
    const size = 4 + big * 2;
    for (let i = 0; i < 18 + big * 8; i++) {
      const dx = Math.round((r() - 0.5) * size * 1.6);
      const dy = -Math.round(r() * (size + 3));
      ctx.fillStyle = r() > 0.5 ? P.leaf : P.leafDark;
      ctx.fillRect(p.x + dx, p.y + dy, 1 + (r() > 0.7 ? 1 : 0), 1);
    }
  }

  private tree(ctx: Ctx, x: number, y: number) {
    box(ctx, x - 0.12, y - 0.12, x + 0.12, y + 0.12, 0, 9, "#5a3318", "#6b3e1e", "#4a2a12");
    const p = iso(x, y, 9);
    const r = rng(Math.floor(x * 13 + y * 7));
    for (let i = 0; i < 70; i++) {
      const ang = r() * Math.PI * 2;
      const rad = r() * 7;
      ctx.fillStyle = r() > 0.6 ? "#2f8f5b" : r() > 0.5 ? "#1f6b42" : "#3fae6e";
      ctx.fillRect(Math.round(p.x + Math.cos(ang) * rad), Math.round(p.y - 4 + Math.sin(ang) * rad * 0.8), 1, 1);
    }
  }

  private shelf(ctx: Ctx, x: number, ya: number, yb: number) {
    box(ctx, x, ya, x + 0.45, yb, 0, 20, "#5b3a22", "#4a2e1a", "#3b2414");
    const r = rng(Math.floor(ya * 10));
    const pl = planeL(x + 0.45, yb, 0);
    const len = Math.round((yb - ya) * 8);
    for (const v of [3, 9, 15]) {
      for (let k = 1; k < len - 1; k++) {
        if (r() > 0.25) {
          const c = ["#38bdf8", "#a78bfa", "#f472b6", "#fbbf24", "#e2e8f0"][Math.floor(r() * 5)];
          prect(ctx, pl, k, v, 1, 3 + (r() > 0.6 ? 1 : 0), c);
        }
      }
    }
  }

  private waterCooler(ctx: Ctx, x: number, y: number) {
    box(ctx, x, y, x + 0.5, y + 0.5, 0, 10, "#cbd5e1", "#94a3b8", "#64748b");
    box(ctx, x + 0.05, y + 0.05, x + 0.45, y + 0.45, 10, 17, "#7dd3fc", "#38bdf8", "#0ea5e9");
  }

  private globe(ctx: Ctx, x: number, y: number) {
    const p = iso(x, y, 8);
    const px: [number, number, string][] = [
      [-1, -4, "#38bdf8"], [0, -4, "#38bdf8"], [-2, -3, "#22c55e"], [-1, -3, "#38bdf8"], [0, -3, "#22c55e"], [1, -3, "#38bdf8"],
      [-2, -2, "#38bdf8"], [-1, -2, "#22c55e"], [0, -2, "#38bdf8"], [1, -2, "#22c55e"], [-1, -1, "#38bdf8"], [0, -1, "#38bdf8"],
      [0, 0, "#94a3b8"], [-1, 1, "#64748b"], [0, 1, "#64748b"], [1, 1, "#64748b"],
    ];
    for (const [dx, dy, c] of px) {
      ctx.fillStyle = c;
      ctx.fillRect(p.x + dx, p.y + dy, 1, 1);
    }
  }
}

/** Desenha um único personagem (usado nos cards da versão mobile). */
export function drawCharacterCard(canvas: HTMLCanvasElement, appearance: Appearance, visual: Visual, tick: number) {
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // mesa simples atrás do personagem
  ctx.fillStyle = "#8a5228";
  ctx.fillRect(2, 9, 20, 3);
  ctx.fillStyle = visual === "working" || visual === "reviewing" ? "#22d3ee" : visual === "error" ? "#fb7185" : visual === "awaiting_approval" ? "#fbbf24" : "#1e293b";
  ctx.fillRect(7, 2, 10, 6);
  ctx.fillStyle = "#0a0f1f";
  ctx.fillRect(11, 8, 2, 1);
  const sheet = buildSpriteSheetCached(appearance);
  const frames = ANIMATIONS[visual] ?? ANIMATIONS.idle;
  sheet.draw(ctx, frames[Math.floor(tick / (visual === "working" ? 2 : 4)) % frames.length], 6, 6);
}

const sheetCache = new WeakMap<Appearance, ReturnType<typeof buildSpriteSheet>>();
function buildSpriteSheetCached(a: Appearance) {
  let s = sheetCache.get(a);
  if (!s) {
    s = buildSpriteSheet(a);
    sheetCache.set(a, s);
  }
  return s;
}

export type { RoomRect };
