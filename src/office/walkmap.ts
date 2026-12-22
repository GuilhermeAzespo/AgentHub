// Grade de caminhada (0,5 tile) e busca de caminho A* leve, só no cliente.
// Bloqueios vêm de scene-config (as mesmas caixas usadas no desenho). Os
// movimentos são só nos eixos da grade, que na tela isométrica são as 4
// diagonais; uma penalidade por curva gera trajetos com retas longas.
import { PLATFORM_FLOOR, type Pt, type RoomRect } from "./geometry";
import { centerOf, FURNITURE_PAD, GRID_H, GRID_RES, GRID_W, type Box, type Furniture } from "./scene-config";

export interface WalkMap {
  /** largura da grade (células) */
  n: number;
  /** altura da grade (células) */
  h: number;
  /** 1 = livre */
  free: Uint8Array;
  /** custo extra das células escondidas atrás de paredes altas (preferir rotas visíveis) */
  cost: Float32Array;
}

const idx = (i: number, j: number) => j * GRID_W + i;
export const cellIndex = (p: Pt) => idx(Math.floor(p.x * GRID_RES), Math.floor(p.y * GRID_RES));
export const cellCenter = (k: number): Pt => ({ x: centerOf(k % GRID_W), y: centerOf(Math.floor(k / GRID_W)) });

function overlaps(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/**
 * Quanto uma posição fica escondida atrás de uma parede: distância (tiles) até a
 * parede, se ela estiver na frente na mesma coluna da tela; Infinity se não.
 */
function behindWall(p: Pt, w: Box): number {
  const alongY = w.x1 - w.x0 < w.y1 - w.y0; // parede esquerda (x constante)
  if (alongY) {
    const d = w.x0 - p.x;
    if (d <= 0) return Infinity;
    const y = p.y + d; // ponto da parede na mesma coluna da tela
    return y >= w.y0 && y <= w.y1 ? d : Infinity;
  }
  const d = w.y0 - p.y;
  if (d <= 0) return Infinity;
  const x = p.x + d;
  return x >= w.x0 && x <= w.x1 ? d : Infinity;
}

/**
 * Monta a grade. `areas`: pisos caminháveis (padrão: só a plataforma 24×24);
 * células fora deles ficam bloqueadas.
 */
export function buildWalkMap(furniture: Furniture[], areas: RoomRect[] = [PLATFORM_FLOOR]): WalkMap {
  const free = new Uint8Array(GRID_W * GRID_H);
  const cost = new Float32Array(GRID_W * GRID_H);
  const half = 0.5 / GRID_RES;
  const blocks = furniture.filter((f) => f.blocks).map((f) => ({ ...f.box, x0: f.box.x0 - FURNITURE_PAD, y0: f.box.y0 - FURNITURE_PAD, x1: f.box.x1 + FURNITURE_PAD, y1: f.box.y1 + FURNITURE_PAD }));
  const walls = furniture.filter((f) => f.kind === "wallL" || f.kind === "wallR").map((f) => f.box);
  const onFloor = (p: Pt) => areas.some((a) => p.x > a.x0 && p.x < a.x1 && p.y > a.y0 && p.y < a.y1);
  for (let j = 0; j < GRID_H; j++) {
    for (let i = 0; i < GRID_W; i++) {
      const c = { x: centerOf(i), y: centerOf(j) };
      const cellBox = { x0: c.x - half, y0: c.y - half, x1: c.x + half, y1: c.y + half };
      const ok = onFloor(c) && !blocks.some((b) => overlaps(cellBox, b));
      free[idx(i, j)] = ok ? 1 : 0;
      let d = Infinity;
      for (const w of walls) d = Math.min(d, behindWall(c, w));
      // até ~1,6 tile atrás da parede o personagem some quase inteiro
      cost[idx(i, j)] = d < 1.6 ? 2.5 : d < 2.6 ? 0.8 : 0;
    }
  }
  return { n: GRID_W, h: GRID_H, free, cost };
}

export function isFree(map: WalkMap, p: Pt): boolean {
  const i = Math.floor(p.x * GRID_RES);
  const j = Math.floor(p.y * GRID_RES);
  if (i < 0 || j < 0 || i >= map.n || j >= map.h) return false;
  return map.free[idx(i, j)] === 1;
}

// ---------------------------------------------------------------- A*

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const TURN = 0.6;

/** Heap binária mínima de (prioridade, valor). */
class Heap {
  private p: number[] = [];
  private v: number[] = [];
  get size() {
    return this.v.length;
  }
  push(pri: number, val: number) {
    const p = this.p;
    const v = this.v;
    p.push(pri);
    v.push(val);
    let i = v.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (p[up] <= p[i]) break;
      [p[up], p[i]] = [p[i], p[up]];
      [v[up], v[i]] = [v[i], v[up]];
      i = up;
    }
  }
  pop(): number {
    const p = this.p;
    const v = this.v;
    const top = v[0];
    const lp = p.pop()!;
    const lv = v.pop()!;
    if (v.length) {
      p[0] = lp;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < v.length && p[l] < p[m]) m = l;
        if (r < v.length && p[r] < p[m]) m = r;
        if (m === i) break;
        [p[m], p[i]] = [p[i], p[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Caminho de `from` até `to` (centros de célula, sem o ponto de partida).
 * `avoid`: células ocupadas por outros personagens (desvio). null se não houver.
 */
export function findPath(map: WalkMap, from: Pt, to: Pt, avoid?: Set<number>): Pt[] | null {
  const N = map.n;
  const M = map.h;
  const si = Math.floor(from.x * GRID_RES);
  const sj = Math.floor(from.y * GRID_RES);
  const ti = Math.floor(to.x * GRID_RES);
  const tj = Math.floor(to.y * GRID_RES);
  if (ti < 0 || tj < 0 || ti >= N || tj >= M || !map.free[idx(ti, tj)]) return null;
  if (si === ti && sj === tj) return [];
  const S = N * M;
  // estado = célula * 4 + direção de chegada
  const g = new Float32Array(S * 4).fill(Infinity);
  const prev = new Int32Array(S * 4).fill(-1);
  const heap = new Heap();
  const h = (i: number, j: number) => Math.abs(i - ti) + Math.abs(j - tj);
  const start = idx(si, sj);
  for (let d = 0; d < 4; d++) {
    g[start * 4 + d] = 0;
    heap.push(h(si, sj), start * 4 + d);
  }
  let goal = -1;
  while (heap.size) {
    const st = heap.pop();
    const cell = st >> 2;
    const dir = st & 3;
    const ci = cell % N;
    const cj = (cell - ci) / N;
    if (ci === ti && cj === tj) {
      goal = st;
      break;
    }
    const base = g[st];
    for (let d = 0; d < 4; d++) {
      const ni = ci + DIRS[d][0];
      const nj = cj + DIRS[d][1];
      if (ni < 0 || nj < 0 || ni >= N || nj >= M) continue;
      const nc = idx(ni, nj);
      if (!map.free[nc]) continue;
      if (avoid?.has(nc) && !(ni === ti && nj === tj)) continue;
      const step = 1 + map.cost[nc] + (d !== dir && cell !== start ? TURN : 0);
      const ns = nc * 4 + d;
      if (base + step < g[ns]) {
        g[ns] = base + step;
        prev[ns] = st;
        heap.push(base + step + h(ni, nj), ns);
      }
    }
  }
  if (goal < 0) return null;
  const cells: number[] = [];
  for (let st = goal; st >= 0 && st >> 2 !== start; st = prev[st]) cells.push(st >> 2);
  cells.reverse();
  return cells.map(cellCenter);
}

/** Reduz o caminho às quinas (pontos onde muda a direção), mais o destino. */
export function corners(from: Pt, path: Pt[]): Pt[] {
  const out: Pt[] = [];
  let prev = from;
  for (let k = 0; k < path.length; k++) {
    const cur = path[k];
    const next = path[k + 1];
    if (!next) {
      out.push(cur);
      break;
    }
    const d1 = [Math.sign(cur.x - prev.x), Math.sign(cur.y - prev.y)];
    const d2 = [Math.sign(next.x - cur.x), Math.sign(next.y - cur.y)];
    if (d1[0] !== d2[0] || d1[1] !== d2[1]) out.push(cur);
    prev = cur;
  }
  return out;
}
