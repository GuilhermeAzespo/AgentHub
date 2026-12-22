// Posicionamento das etiquetas HTML sobre a cena (balões de status e pílulas
// com o nome), sem cobrir personagens, mesas nem umas às outras.
//
// Lógica pura (testável): para cada etiqueta há uma lista de posições
// candidatas em ordem de preferência; escolhe-se a primeira que não colide com
// nada já colocado nem com os obstáculos (personagens e mesas com monitores).
// Se nenhuma servir, fica a de menor área de colisão. Tudo em pixels de tela.
import { iso, SCENE_H, SCENE_W, type RoomSlot } from "./geometry";
import type { Visual } from "./state";
import { seatOf as seatTile } from "./scene-config";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Só há balão quando há algo relevante: trabalho, alerta ou conclusão recente. */
const BUBBLE_VISUALS = new Set<Visual>(["working", "reviewing", "awaiting_approval", "error", "done"]);
export function showsBubble(v: Visual | undefined): boolean {
  return v != null && BUBBLE_VISUALS.has(v);
}

export interface LabelInput {
  room: RoomSlot;
  /** null = sem balão (agente ocioso/aguardando) */
  bubble: { w: number; h: number } | null;
  plaque: { w: number; h: number };
}

export interface LabelPlacement {
  bubble: Rect | null;
  plaque: Rect;
}

/** Ponto onde o personagem se senta (mesma conta do renderer), em px da cena. */
export function seatOf(room: RoomSlot) {
  const s = seatTile(room);
  return iso(s.x, s.y, 0);
}

/** Retângulo do sprite (12×18, base 3 px abaixo do assento) em pixels de tela. */
export function spriteRect(room: RoomSlot, scale: number): Rect {
  const s = seatOf(room);
  return { x: (s.x - 6) * scale, y: (s.y - 15) * scale, w: 12 * scale, h: 18 * scale };
}

/**
 * A mesa (com monitores e luminária) em pixels de tela. Ela corre na diagonal,
 * então é descrita por 4 faixas em "escadinha" em vez de uma caixa única (que
 * engoliria o piso livre ao redor do personagem).
 */
export function deskRects(room: RoomSlot, scale: number): Rect[] {
  const { x0, x1, y0 } = room.rect;
  const a0 = room.half ? x0 + 0.2 : x0 + 0.9;
  const a1 = room.half ? x1 - 0.2 : x1 - 0.6;
  const n = 4;
  return Array.from({ length: n }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    const b = a0 + ((a1 - a0) * (i + 1)) / n;
    const pts = [a, b].flatMap((x) => [y0 + 0.3, y0 + 1.35].flatMap((y) => [iso(x, y, 0), iso(x, y, 17)]));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x: x * scale, y: y * scale, w: (Math.max(...xs) - x) * scale, h: (Math.max(...ys) - y) * scale };
  });
}

/** Caixa envolvente da mesa (para posicionar acima dos monitores). */
export function deskBounds(room: RoomSlot, scale: number): Rect {
  const rs = deskRects(room, scale);
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
}

export function overlapArea(a: Rect, b: Rect, margin = 0): number {
  const w = Math.min(a.x + a.w, b.x + b.w) + margin - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) + margin - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function layoutLabels(inputs: LabelInput[], scale: number, margin = 3): Map<string, LabelPlacement> {
  const obstacles = inputs.flatMap((i) => [spriteRect(i.room, scale), ...deskRects(i.room, scale)]);
  const placed: Rect[] = [];
  const W = SCENE_W * scale;
  const H = SCENE_H * scale;
  const clamp = (r: Rect): Rect => ({ ...r, x: Math.max(2, Math.min(W - r.w - 2, r.x)), y: Math.max(2, Math.min(H - r.h - 2, r.y)) });
  const cost = (r: Rect) => [...placed, ...obstacles].reduce((s, o) => s + overlapArea(r, o, margin), 0);
  const pick = (cands: Rect[]): Rect => {
    let best = clamp(cands[0]);
    let bestCost = Infinity;
    for (const c of cands.map(clamp)) {
      const k = cost(c);
      if (k === 0) return c;
      if (k < bestCost) {
        bestCost = k;
        best = c;
      }
    }
    return best;
  };

  const order = [...inputs.keys()].sort((a, b) => seatOf(inputs[a].room).y - seatOf(inputs[b].room).y);
  const out = new Map<string, LabelPlacement>();

  // 1) Balões (só para quem tem algo a mostrar): acima dos monitores, na parede
  //    da própria sala; senão no piso livre na frente da mesa. Vêm primeiro
  //    porque são maiores e têm menos lugares possíveis.
  const bubbles = new Map<number, Rect | null>();
  for (const i of order) {
    const { room, bubble } = inputs[i];
    let b: Rect | null = null;
    if (bubble) {
      const sp = spriteRect(room, scale);
      const desk = deskBounds(room, scale);
      const { w, h } = bubble;
      const cx = desk.x + desk.w / 2;
      const above = desk.y - h - 3;
      const cands: Rect[] = [];
      // Acima dos monitores, varrendo da posição centralizada para os lados.
      for (const dy of [0, 4 * scale, -3 * scale]) {
        for (const fx of [0.5, 0.3, 0.7, 0.1, 0.9, 0, 1]) cands.push({ x: cx - w * fx, y: above + dy, w, h });
      }
      // No piso livre, na frente da mesa ou à esquerda do personagem.
      cands.push(
        { x: sp.x + sp.w + 4, y: desk.y + desk.h + 2, w, h },
        { x: sp.x - w - 4, y: sp.y + sp.h - h, w, h },
        { x: sp.x - w - 4, y: sp.y + sp.h + 4, w, h },
      );
      b = pick(cands);
      placed.push(b);
    }
    bubbles.set(i, b);
  }

  // 2) Pílulas com o nome: logo abaixo/ao lado do personagem, no piso livre.
  for (const i of order) {
    const { room, plaque } = inputs[i];
    const sp = spriteRect(room, scale);
    const { w, h } = plaque;
    const cx = sp.x + sp.w / 2;
    const below = sp.y + sp.h + 2;
    const p = pick([
      { x: cx - w / 2, y: below, w, h },
      { x: sp.x - w - 3, y: sp.y + sp.h - h, w, h },
      { x: sp.x + sp.w + 3, y: sp.y + sp.h - h, w, h },
      { x: cx - w / 2, y: below + 6 * scale, w, h },
      { x: sp.x - w - 3, y: below, w, h },
      { x: sp.x + sp.w + 3, y: below, w, h },
      { x: sp.x - w - 3, y: below + 6 * scale, w, h },
      { x: sp.x + sp.w + 3, y: below + 6 * scale, w, h },
    ]);
    placed.push(p);
    out.set(room.agentId, { bubble: bubbles.get(i) ?? null, plaque: p });
  }
  return out;
}

/** Tamanhos por escala (os mesmos das classes usadas no HTML). */
export function plaqueSize(scale: number, name: string) {
  // Em 2× só o ponto de status (o nome aparece ao passar o mouse/focar/selecionar).
  if (scale < 3) return { w: 16, h: 16 };
  // padding (16) + ponto (8) + espaço (6) + texto (~7,6 px por letra em 12px negrito) + folga
  return { w: Math.round(36 + name.length * 7.6), h: 20 };
}

/** Balão de 1 linha (+ barra de progresso). O link de aprovação fica na mesma linha. */
export function bubbleSize(scale: number, hasProgress: boolean, hasLink: boolean) {
  const small = scale < 3;
  const w = (small ? 108 : 140) + (hasLink ? (small ? 22 : 64) : 0);
  return { w, h: (small ? 20 : 22) + (hasProgress ? 5 : 0) };
}
