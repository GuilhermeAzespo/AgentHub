// Posicionamento das etiquetas HTML sobre a cena (balões de status e plaquinhas
// de nome), sem sobreposição entre si nem sobre os personagens.
//
// Lógica pura (testável): para cada etiqueta há uma lista de posições
// candidatas em ordem de preferência; escolhe-se a primeira que não colide com
// nada já colocado nem com nenhum personagem. Se nenhuma servir, fica a de menor
// área de colisão. Tudo em pixels de tela (já multiplicado pela escala).
import { iso, roomAnchors, SCENE_H, SCENE_W, type RoomSlot } from "./geometry";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelInput {
  room: RoomSlot;
  bubbleW: number;
  /** altura máxima estimada do balão (texto + barra + link) */
  bubbleH: number;
  plaqueW: number;
  plaqueH: number;
}

export interface LabelPlacement {
  bubble: Rect;
  plaque: Rect;
}

/** Ponto onde o personagem se senta (mesma conta do renderer). */
export function seatOf(room: RoomSlot) {
  const { x0, x1, y0 } = room.rect;
  return iso((x0 + x1) / 2 + 0.9, y0 + 1.9, 0);
}

/** Retângulo do sprite (12×18, base 3 px abaixo do assento) em pixels de tela. */
export function spriteRect(room: RoomSlot, scale: number): Rect {
  const s = seatOf(room);
  return { x: (s.x - 6) * scale, y: (s.y - 15) * scale, w: 12 * scale, h: 18 * scale };
}

export function overlapArea(a: Rect, b: Rect, margin = 0): number {
  const w = Math.min(a.x + a.w, b.x + b.w) + margin - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) + margin - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function layoutLabels(inputs: LabelInput[], scale: number, margin = 3): Map<string, LabelPlacement> {
  const sprites = inputs.map((i) => spriteRect(i.room, scale));
  const placed: Rect[] = [];
  const W = SCENE_W * scale;
  const H = SCENE_H * scale;
  const clamp = (r: Rect): Rect => ({ ...r, x: Math.max(2, Math.min(W - r.w - 2, r.x)), y: Math.max(2, Math.min(H - r.h - 2, r.y)) });
  const cost = (r: Rect) => [...placed, ...sprites].reduce((s, o) => s + overlapArea(r, o, margin), 0);
  const pick = (cands: Rect[]): Rect => {
    let best = cands[0];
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

  // Balões primeiro (mais importantes: dizem o que o agente está fazendo),
  // de cima para baixo na tela; depois as plaquinhas.
  const order = [...inputs.keys()].sort((a, b) => seatOf(inputs[a].room).y - seatOf(inputs[b].room).y);
  const bubbles = new Map<number, Rect>();
  for (const i of order) {
    const { room, bubbleW: w, bubbleH: h } = inputs[i];
    const s = seatOf(room);
    const head = (s.y - 15) * scale; // topo da cabeça
    const cx = s.x * scale;
    const top = roomAnchors(room.rect).top;
    const r = (x: number, bottom: number): Rect => ({ x, y: bottom - h, w, h });
    const b = pick([
      r(cx - w / 2, head - 4), // logo acima da cabeça
      r(cx - w * 0.15, head - 4),
      r(cx - w * 0.85, head - 4),
      r(cx + 7 * scale, head + h * 0.6), // ao lado do personagem (direita/esquerda)
      r(cx - w - 7 * scale, head + h * 0.6),
      r(cx + 7 * scale, head + 4),
      r(cx - w - 7 * scale, head + 4),
      r(cx - w / 2, head - 4 - 8 * scale),
      r(top.x * scale - w / 2, top.y * scale - 4), // acima do canto da parede
    ]);
    placed.push(b);
    bubbles.set(i, b);
  }

  const result = new Map<string, LabelPlacement>();
  for (const i of order) {
    const { room, plaqueW: w, plaqueH: h } = inputs[i];
    const a = roomAnchors(room.rect);
    const f = { x: a.front.x * scale, y: a.front.y * scale };
    const l = { x: a.left.x * scale, y: a.left.y * scale };
    const rt = { x: a.right.x * scale, y: a.right.y * scale };
    const p = pick([
      { x: f.x - w / 2, y: f.y - h - 3 * scale, w, h }, // na frente da sala, sobre o piso
      { x: l.x + 6 * scale, y: l.y - h / 2 - 2 * scale, w, h }, // canto esquerdo do piso
      { x: rt.x - w - 6 * scale, y: rt.y - h / 2 - 2 * scale, w, h }, // canto direito do piso
      { x: f.x - w / 2, y: f.y + 2, w, h }, // logo abaixo da quina da frente
      { x: f.x - w - 4 * scale, y: f.y - h - 10 * scale, w, h },
      { x: f.x + 4 * scale, y: f.y - h - 10 * scale, w, h },
    ]);
    placed.push(p);
    result.set(room.agentId, { bubble: bubbles.get(i)!, plaque: p });
  }
  return result;
}

/** Tamanhos das etiquetas por escala (as mesmas classes usadas no HTML). */
export function labelSizes(scale: number, hasProgress: boolean, hasLink: boolean) {
  const small = scale < 3;
  // Balão de 1 linha (o texto completo fica no painel do agente e no aria-label).
  const bubbleW = small ? 118 : 160;
  const bubbleH = (small ? 22 : 26) + (hasProgress ? 6 : 0) + (hasLink ? (small ? 18 : 20) : 0);
  return { bubbleW, bubbleH, plaqueW: small ? 76 : 140, plaqueH: small ? 20 : 30 };
}
