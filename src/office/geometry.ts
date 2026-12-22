// Geometria do escritório: grade isométrica 2:1 (tile 16×8 px), salas em uma
// grade 3×3 de células de 8 tiles com corredores entre elas, e rotas das linhas
// de rede até a sala do Atlas (centro). Tudo em pixels lógicos; a tela escala
// por um fator inteiro (pixel art nítido).

export const SCENE_W = 360;
export const SCENE_H = 236;
export const OX = SCENE_W / 2;
export const OY = 40;
export const WALL_H = 26;

export type Theme = "diretoria" | "projetos" | "pesquisa" | "engenharia" | "dados" | "qualidade" | "operacoes" | "redteam" | "blueteam" | "generic";
export const THEMES: Theme[] = ["diretoria", "projetos", "pesquisa", "engenharia", "dados", "qualidade", "operacoes"];

export interface Pt {
  x: number;
  y: number;
}

/** Projeção isométrica: tile (x, y) no chão, z em pixels para cima. */
export function iso(x: number, y: number, z = 0): Pt {
  return { x: OX + (x - y) * 8, y: OY + (x + y) * 4 - z };
}

export interface RoomRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Cell {
  cx: number;
  cy: number;
}

/** Célula preferida de cada departamento (centro = Atlas). */
const PREFERRED_CELL: Record<string, Cell> = {
  pesquisa: { cx: 0, cy: 0 },
  engenharia: { cx: 1, cy: 0 },
  projetos: { cx: 0, cy: 1 },
  operacoes: { cx: 2, cy: 1 },
  dados: { cx: 1, cy: 2 },
  qualidade: { cx: 2, cy: 2 },
};
/** Células livres para departamentos novos (ocupam o lounge/jardim). */
const SPARE_CELLS: Cell[] = [
  { cx: 2, cy: 0 },
  { cx: 0, cy: 2 },
];
export const CENTER: Cell = { cx: 1, cy: 1 };

export function roomRect(cell: Cell): RoomRect {
  if (cell.cx === 1 && cell.cy === 1) return { x0: 8.5, y0: 8.5, x1: 15.5, y1: 15.5 };
  const x0 = cell.cx * 8 + 1;
  const y0 = cell.cy * 8 + 1;
  return { x0, y0, x1: x0 + 6, y1: y0 + 6 };
}

export interface RoomSlot {
  agentId: string;
  cell: Cell;
  rect: RoomRect;
  theme: Theme;
  /** meia sala da ala de Segurança (sem parede esquerda; mesa estreita) */
  half?: boolean;
}

/**
 * Ala de Segurança: anexo à direita da plataforma (célula 3,1), com duas meias
 * salas lado a lado e sem divisória — Rex (Red Team) e Bia (Blue Team).
 * Cabe na cena sem mudar o tamanho: o canto mais à direita fica em x = 356 px.
 */
export const SECURITY_CELL: Cell = { cx: 3, cy: 1 };
export const SECURITY_DEPARTMENT = "seguranca";
export const WING_FLOOR: RoomRect = { x0: 24, y0: 9, x1: 31, y1: 16 };
export const PLATFORM_FLOOR: RoomRect = { x0: 0, y0: 0, x1: 24, y1: 24 };
const WING_RED: RoomRect = { x0: 24.75, y0: 9.75, x1: 27.75, y1: 15.5 };
const WING_BLUE: RoomRect = { x0: 27.75, y0: 9.75, x1: 30.75, y1: 15.5 };

/** Áreas de piso caminháveis (plataforma + ala, se houver). */
export function floorAreas(rooms: RoomSlot[]): RoomRect[] {
  return rooms.some((r) => r.half) ? [PLATFORM_FLOOR, WING_FLOOR] : [PLATFORM_FLOOR];
}

/**
 * Distribui os agentes nas salas: orquestrador no centro, departamentos
 * conhecidos nas células preferidas, novos nas células livres. Quem não couber
 * fica em `overflow` (aparece em cards abaixo da cena). O departamento de
 * Segurança ocupa a ala anexa: Rex no lado vermelho, Bia no azul.
 */
export function assignRooms(agents: { id: string; isOrchestrator: boolean; departmentSlug: string; slug?: string }[]): {
  rooms: RoomSlot[];
  overflow: string[];
  freeCells: Cell[];
} {
  const used = new Set<string>();
  const key = (c: Cell) => `${c.cx},${c.cy}`;
  const rooms: RoomSlot[] = [];
  const overflow: string[] = [];
  const pending: typeof agents = [];

  // Ala de Segurança: até dois agentes (red = rex ou o primeiro; blue = bia ou o segundo).
  const sec = agents.filter((a) => !a.isOrchestrator && a.departmentSlug === SECURITY_DEPARTMENT);
  const red = sec.find((a) => a.slug === "rex") ?? sec.find((a) => a.slug !== "bia");
  const blue = sec.find((a) => a.slug === "bia" && a !== red) ?? sec.find((a) => a !== red);
  if (red) rooms.push({ agentId: red.id, cell: SECURITY_CELL, rect: WING_RED, theme: "redteam", half: true });
  if (blue) rooms.push({ agentId: blue.id, cell: SECURITY_CELL, rect: WING_BLUE, theme: "blueteam", half: true });
  const inWing = new Set([red?.id, blue?.id].filter(Boolean));

  for (const a of agents) {
    if (inWing.has(a.id)) continue;
    const theme = (THEMES as string[]).includes(a.departmentSlug) ? (a.departmentSlug as Theme) : "generic";
    const cell = a.isOrchestrator ? CENTER : PREFERRED_CELL[a.departmentSlug];
    if (cell && !used.has(key(cell))) {
      used.add(key(cell));
      rooms.push({ agentId: a.id, cell, rect: roomRect(cell), theme: a.isOrchestrator ? "diretoria" : theme });
    } else pending.push(a);
  }
  for (const a of pending) {
    const free = [...SPARE_CELLS, ...Object.values(PREFERRED_CELL)].find((c) => !used.has(key(c)));
    if (!free) {
      overflow.push(a.id);
      continue;
    }
    used.add(key(free));
    const theme = (THEMES as string[]).includes(a.departmentSlug) ? (a.departmentSlug as Theme) : "generic";
    rooms.push({ agentId: a.id, cell: free, rect: roomRect(free), theme });
  }
  const freeCells = SPARE_CELLS.filter((c) => !used.has(key(c)));
  // Ordem de desenho: de trás para frente.
  rooms.sort((a, b) => a.cell.cx + a.cell.cy - (b.cell.cx + b.cell.cy) || a.cell.cx - b.cell.cx || a.rect.x0 - b.rect.x0);
  return { rooms, overflow, freeCells };
}

/**
 * Rota no chão (em tiles) do centro de uma sala até a sala do Atlas,
 * passando pelos corredores (linhas x=8/16 e y=8/16). A ala de Segurança
 * (célula 3,1) desce até o corredor y=16 e segue por ele.
 */
export function pathToCenter(cell: Cell, rect?: RoomRect): Pt[] {
  if (cell.cx >= 3) {
    const r = rect ?? WING_FLOOR;
    const c = { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
    return [c, { x: c.x, y: 16 }, { x: 12, y: 16 }, { x: 12, y: 12 }];
  }
  const c = { x: cell.cx * 8 + 4, y: cell.cy * 8 + 4 };
  const corridor = (n: number) => (n < 1 ? 8 : 16);
  if (cell.cx === 1 && cell.cy === 1) return [{ x: 12, y: 12 }];
  if (cell.cy !== 1) {
    const yc = corridor(cell.cy);
    return [c, { x: c.x, y: yc }, { x: 12, y: yc }, { x: 12, y: 12 }];
  }
  const xc = corridor(cell.cx);
  return [c, { x: xc, y: c.y }, { x: xc, y: 12 }, { x: 12, y: 12 }];
}

export function pathLength(path: Pt[]): number {
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].y - path[i - 1].y);
  return len;
}

/** Ponto a uma distância d (em tiles) ao longo da rota. */
export function pointAt(path: Pt[], d: number): Pt {
  let rest = d;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const seg = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (rest <= seg) {
      const t = seg === 0 ? 0 : rest / seg;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    rest -= seg;
  }
  return path[path.length - 1];
}

export function insideRect(p: Pt, r: RoomRect, pad = 0): boolean {
  return p.x > r.x0 - pad && p.x < r.x1 + pad && p.y > r.y0 - pad && p.y < r.y1 + pad;
}

/** Converte um ponto da tela (px lógicos) para tile no chão. */
export function unproject(sx: number, sy: number): Pt {
  const a = (sx - OX) / 8; // x - y
  const b = (sy - OY) / 4; // x + y
  return { x: (a + b) / 2, y: (b - a) / 2 };
}

/** Âncoras (px lógicos) usadas pela camada HTML: balão e plaquinha. */
export function roomAnchors(rect: RoomRect) {
  const top = iso(rect.x0, rect.y0, WALL_H);
  const front = iso(rect.x1, rect.y1, 0);
  const left = iso(rect.x0, rect.y1, 0);
  const right = iso(rect.x1, rect.y0, 0);
  return { top, front, left, right, center: iso((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2, 0) };
}
