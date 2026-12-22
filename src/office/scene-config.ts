// Planta do escritório para a circulação dos personagens: móveis (o que bloqueia
// a passagem), assentos e pontos de interesse (destinos das pausas).
//
// É o arquivo para AJUSTAR a cena: as caixas abaixo são as mesmas usadas pelo
// renderizador para desenhar os móveis, então colisão e desenho não divergem.
// Coordenadas em tiles do chão (x cresce para baixo-direita na tela, y para
// baixo-esquerda). Abra o escritório com ?grade=1 para ver a grade por cima.
import type { Cell, Pt, RoomSlot, Theme } from "./geometry";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Direções isométricas: SE = +x (frente-direita), SW = +y (frente-esquerda), NE = −y, NW = −x (de costas). */
export type Dir = "SE" | "SW" | "NE" | "NW";

export type FurnitureKind =
  | "wallL"
  | "wallR"
  | "desk"
  | "chair"
  | "plant"
  | "shelf"
  | "rack"
  | "cooler"
  | "sofaD"
  | "sofa"
  | "armchair"
  | "table"
  | "coffee"
  | "tree"
  | "bench"
  /** quadro de ameaças do Rex (de pé, voltado para +x) */
  | "threatBoard"
  /** painel de monitoramento da Bia (de pé, voltado para +y) */
  | "monitorPanel";

export interface Furniture {
  id: string;
  kind: FurnitureKind;
  box: Box;
  /** sala dona do móvel (agentId), quando houver */
  roomId?: string;
  theme?: Theme;
  /** false = não bloqueia a passagem (ex.: nada por enquanto; reservado para tapetes) */
  blocks: boolean;
}

/**
 * Tamanho da grade de caminhada: 0,5 tile. Cobre a plataforma 24×24 e a ala de
 * Segurança à direita (x até 32): 64×48 células. O que fica fora do piso é bloqueado.
 */
export const GRID_RES = 2;
export const GRID_W = 32 * GRID_RES;
export const GRID_H = 24 * GRID_RES;
/** Folga ao redor dos móveis (tiles) para o personagem não "entrar" neles. */
export const FURNITURE_PAD = 0;

export const cellOf = (v: number) => Math.floor(v * GRID_RES);
export const centerOf = (i: number) => (i + 0.5) / GRID_RES;
/** Ajusta um ponto ao centro da célula da grade. */
export const snap = (p: Pt): Pt => ({ x: centerOf(cellOf(p.x)), y: centerOf(cellOf(p.y)) });

const around = (x: number, y: number, r: number): Box => ({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });

/** Onde o agente senta (mesma conta do desenho da cadeira). */
export function seatOf(room: RoomSlot): Pt {
  const { x0, x1, y0 } = room.rect;
  return { x: (x0 + x1) / 2 + (room.half ? 0.15 : 0.9), y: y0 + 1.9 };
}

/** Extensão da mesa no eixo x (meia sala: mesa estreita quase de parede a parede). */
export function deskSpan(room: RoomSlot): { x0: number; x1: number } {
  const { x0, x1 } = room.rect;
  return room.half ? { x0: x0 + 0.2, x1: x1 - 0.2 } : { x0: x0 + 1, x1: x1 - 1 };
}

/** Ponto em pé logo atrás da cadeira: de onde ele sai e para onde volta. */
export function standOf(room: RoomSlot): Pt {
  const s = seatOf(room);
  return snap({ x: s.x, y: s.y + 0.8 });
}

/** Posição da luminária na mesa (salas com 3 monitores a levam para a frente-esquerda). */
export function lampPos(room: RoomSlot, monitors: number): Pt {
  const { x0, x1, y0 } = room.rect;
  if (room.half) return { x: x0 + 0.5, y: y0 + 0.75 };
  return monitors >= 3 ? { x: x0 + 1.4, y: y0 + 1.1 } : { x: x1 - 1.3, y: y0 + 0.75 };
}

/** Quadro de ameaças (Rex) e painel de monitoramento (Bia), móveis de pé na meia sala. */
export function wingBoardBox(room: RoomSlot): Box | null {
  const { x0, y0, x1 } = room.rect;
  if (room.theme === "redteam") return { x0: x0 + 0.15, y0: y0 + 2.6, x1: x0 + 0.35, y1: y0 + 4.4 };
  if (room.theme === "blueteam") return { x0: x1 - 1.9, y0: y0 + 3.2, x1: x1 - 0.2, y1: y0 + 3.4 };
  return null;
}

export function roomFurniture(room: RoomSlot): Furniture[] {
  const { x0, y0, x1, y1 } = room.rect;
  const id = room.agentId;
  const f = (kind: FurnitureKind, box: Box): Furniture => ({ id: `${id}:${kind}`, kind, box, roomId: id, theme: room.theme, blocks: true });
  const seat = seatOf(room);
  const desk = deskSpan(room);
  const out: Furniture[] = [
    // Meia sala da ala: só a parede do fundo (as duas metades ficam abertas uma para a outra).
    ...(room.half ? [] : [f("wallL", { x0: x0 - 0.25, y0: y0 - 0.25, x1: x0, y1 })]),
    f("wallR", { x0, y0: y0 - 0.25, x1, y1: y0 }),
    f("desk", { x0: desk.x0, y0: y0 + 0.3, x1: desk.x1, y1: y0 + 1.3 }),
    f("chair", { x0: seat.x - 0.3, y0: seat.y - 0.25, x1: seat.x + 0.3, y1: seat.y + 0.3 }),
    f("plant", around(x0 + 0.6, y1 - 0.7, 0.28)),
  ];
  const board = wingBoardBox(room);
  if (board) out.push(f(room.theme === "redteam" ? "threatBoard" : "monitorPanel", board));
  if (room.theme === "projetos" || room.theme === "diretoria") out.push(f("shelf", { x0: x0 + 0.05, y0: y0 + 1.6, x1: x0 + 0.5, y1: y0 + 3.2 }));
  if (room.theme === "operacoes") out.push(f("rack", { x0: x1 - 0.9, y0: y0 + 0.1, x1: x1 - 0.1, y1: y0 + 0.9 }));
  if (room.theme === "dados" || room.theme === "diretoria") out.push(f("cooler", { x0: x1 - 0.7, y0: y0 + 0.2, x1: x1 - 0.2, y1: y0 + 0.7 }));
  if (room.theme === "diretoria") out.push(f("sofaD", { x0: x0 + 0.3, y0: y1 - 2.4, x1: x0 + 1.1, y1: y1 - 0.9 }));
  return out;
}

/** Lounge (coluna 0) ou jardim (demais), nas células que sobram. */
export function decorKind(cell: Cell): "lounge" | "garden" {
  return cell.cx === 0 ? "lounge" : "garden";
}

export function decorFurniture(cell: Cell): Furniture[] {
  const x0 = cell.cx * 8 + 1;
  const y0 = cell.cy * 8 + 1;
  const key = `cell${cell.cx}${cell.cy}`;
  const f = (kind: FurnitureKind, box: Box, n = ""): Furniture => ({ id: `${key}:${kind}${n}`, kind, box, blocks: true });
  if (decorKind(cell) === "lounge") {
    return [
      f("sofa", { x0: x0 + 0.7, y0: y0 + 1.2, x1: x0 + 1.6, y1: y0 + 4.8 }),
      f("table", { x0: x0 + 2.6, y0: y0 + 2.4, x1: x0 + 3.6, y1: y0 + 3.6 }),
      f("armchair", { x0: x0 + 4.2, y0: y0 + 3.8, x1: x0 + 5.1, y1: y0 + 4.8 }),
      // Canto do café (único objeto novo da cena): bancada com a máquina.
      f("coffee", { x0: x0 + 2.9, y0: y0 + 0.2, x1: x0 + 4.3, y1: y0 + 0.8 }),
      f("plant", around(x0 + 0.5, y0 + 5.3, 0.28), "1"),
      f("plant", around(x0 + 5.2, y0 + 0.6, 0.28), "2"),
    ];
  }
  return [
    f("tree", around(x0 + 1.5, y0 + 1.5, 0.3), "1"),
    f("tree", around(x0 + 4.5, y0 + 2, 0.3), "2"),
    f("tree", around(x0 + 2.5, y0 + 4.6, 0.3), "3"),
    f("bench", { x0: x0 + 3.6, y0: y0 + 4.2, x1: x0 + 5.2, y1: y0 + 4.7 }),
  ];
}

/** Plantas nas bordas da plataforma. */
export const PLATFORM_PLANTS: Pt[] = [
  { x: 0.6, y: 8 },
  { x: 0.6, y: 16 },
  { x: 8, y: 0.6 },
  { x: 16, y: 0.6 },
  { x: 23.2, y: 8.2 },
  { x: 8.2, y: 23.2 },
  { x: 23.2, y: 16.5 },
  { x: 16.5, y: 23.2 },
];

export function platformFurniture(): Furniture[] {
  return PLATFORM_PLANTS.map((p, i) => ({ id: `edge:plant${i}`, kind: "plant", box: around(p.x, p.y, 0.28), blocks: true }));
}

export function allFurniture(rooms: RoomSlot[], freeCells: Cell[]): Furniture[] {
  return [...rooms.flatMap(roomFurniture), ...freeCells.flatMap(decorFurniture), ...platformFurniture()];
}

// ------------------------------------------------------------------ destinos

export type ActivityKind =
  | "coffee"
  | "sofa"
  | "bench"
  | "view"
  | "window"
  | "books"
  | "board"
  | "plants"
  | "equipment"
  | "stretch"
  | "talk"
  | "patrol";

export interface PoiSlot {
  /** célula onde o personagem chega andando (sempre livre na grade) */
  from: Pt;
  /** onde ele fica durante a atividade (ex.: sentado no sofá); igual a from se for em pé */
  at: Pt;
  /** altura extra do desenho (px), ex.: assento do sofá */
  lift: number;
  face: Dir;
}

export interface Poi {
  id: string;
  kind: ActivityKind;
  slots: PoiSlot[];
  /** tema da sala onde fica (para preferências: Sofia → quadro de projetos) */
  theme?: Theme;
  /** sala dona (agentId) */
  roomId?: string;
}

const stand = (x: number, y: number, face: Dir): PoiSlot => {
  const p = snap({ x, y });
  return { from: p, at: p, lift: 0, face };
};
const sit = (at: Pt, from: Pt, face: Dir, lift: number): PoiSlot => ({ from: snap(from), at, lift, face });

/** Pontos de interesse derivados da planta atual. */
export function buildPois(rooms: RoomSlot[], freeCells: Cell[]): Poi[] {
  const pois: Poi[] = [];
  for (const room of rooms) {
    const { x0, y0, x1, y1 } = room.rect;
    const base = { theme: room.theme, roomId: room.agentId };
    // Quadros na parede esquerda: kanban (projetos), métricas (dados), checklist (qualidade), telão (diretoria).
    if (room.theme === "projetos") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x0 + 1.25, y1 - 1.75, "NW")], ...base });
    if (room.theme === "dados") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x0 + 1.25, y1 - 2.25, "NW")], ...base });
    if (room.theme === "qualidade") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x0 + 1.25, y1 - 1.75, "NW")], ...base });
    if (room.theme === "diretoria") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x0 + 1.75, y1 - 3.25, "NW")], ...base });
    // Estantes.
    if (room.theme === "projetos" || room.theme === "diretoria") pois.push({ id: `${room.agentId}:books`, kind: "books", slots: [stand(x0 + 1.25, y0 + 2.4, "NW")], ...base });
    // Água/café nos bebedouros.
    if (room.theme === "dados" || room.theme === "diretoria") pois.push({ id: `${room.agentId}:cooler`, kind: "coffee", slots: [stand(x1 - 0.45, y0 + 1.25, "NE")], ...base });
    // Equipamentos (rack de operações).
    if (room.theme === "operacoes") pois.push({ id: `${room.agentId}:rack`, kind: "equipment", slots: [stand(x1 - 0.5, y0 + 1.25, "NE")], ...base });
    // Ala de Segurança: quadro de ameaças (Rex, olhando para NW) e painel de monitoramento (Bia, olhando para NE).
    if (room.theme === "redteam") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x0 + 1.0, y0 + 3.5, "NW")], ...base });
    if (room.theme === "blueteam") pois.push({ id: `${room.agentId}:board`, kind: "board", slots: [stand(x1 - 1.05, y0 + 4.25, "NE")], ...base });
    // Planta da sala.
    // (na diretoria o sofá ocupa o lado da planta: rega pela frente)
    pois.push({ id: `${room.agentId}:plant`, kind: "plants", slots: [room.theme === "diretoria" ? stand(x0 + 1.25, y1 - 0.25, "NW") : stand(x0 + 1.25, y1 - 0.75, "NW")], ...base });
    // Parada da ronda: dentro da sala, olhando a mesa (as portas são a frente aberta).
    pois.push({ id: `${room.agentId}:door`, kind: "patrol", slots: [stand((x0 + x1) / 2, y0 + (room.half ? 4.5 : 3.25), "NE")], ...base });
  }
  const wing = rooms.some((r) => r.half);

  for (const cell of freeCells) {
    const x0 = cell.cx * 8 + 1;
    const y0 = cell.cy * 8 + 1;
    const key = `cell${cell.cx}${cell.cy}`;
    if (decorKind(cell) === "lounge") {
      pois.push({ id: `${key}:coffee`, kind: "coffee", slots: [stand(x0 + 3.6, y0 + 1.25, "NE")] });
      pois.push({
        id: `${key}:sofa`,
        kind: "sofa",
        slots: [sit({ x: x0 + 1.3, y: y0 + 2.3 }, { x: x0 + 2.25, y: y0 + 2.25 }, "SE", 4), sit({ x: x0 + 1.3, y: y0 + 3.9 }, { x: x0 + 2.25, y: y0 + 4.25 }, "SE", 4)],
      });
      pois.push({ id: `${key}:plant1`, kind: "plants", slots: [stand(x0 + 1.25, y0 + 5.25, "NW")] });
      pois.push({ id: `${key}:plant2`, kind: "plants", slots: [stand(x0 + 5.25, y0 + 1.25, "NE")] });
      pois.push({ id: `${key}:stretch`, kind: "stretch", slots: [stand(x0 + 5.25, y0 + 2.25, "SE")] });
    } else {
      pois.push({
        id: `${key}:bench`,
        kind: "bench",
        slots: [sit({ x: x0 + 4.0, y: y0 + 4.45 }, { x: x0 + 4.25, y: y0 + 5.25 }, "SW", 2), sit({ x: x0 + 4.85, y: y0 + 4.45 }, { x: x0 + 4.75, y: y0 + 5.25 }, "SW", 2)],
      });
      pois.push({ id: `${key}:view`, kind: "view", slots: [stand(x0 + 1.75, y0 + 0.25, "NE"), stand(x0 + 5.25, y0 + 0.25, "NE")] });
      pois.push({ id: `${key}:stretch`, kind: "stretch", slots: [stand(x0 + 3.25, y0 + 3.25, "SW")] });
    }
  }

  // "Janela": a borda da frente da plataforma, olhando a cidade (a de trás fica escondida atrás das paredes).
  pois.push({ id: "edge:window-y", kind: "window", slots: [3.75, 11.75, 19.75].map((x) => stand(x, 23.75, "SW")) });
  // (com a ala de Segurança, o trecho do meio da borda direita vira passagem para ela)
  pois.push({ id: "edge:window-x", kind: "window", slots: (wing ? [4.25, 20.25] : [4.25, 12.25, 20.25]).map((y) => stand(23.75, y, "SE")) });
  if (wing) {
    // Janelas da ala: a frente (y = 16) e a lateral direita (x = 31).
    pois.push({ id: "wing:window", kind: "window", slots: [stand(26.25, 15.75, "SW"), stand(29.75, 15.75, "SW"), stand(30.75, 12.25, "SE")] });
  }
  // Plantas da borda (as que ficam na frente da plataforma).
  pois.push({ id: "edge:plant-a", kind: "plants", slots: [stand(8.25 + 0.75, 23.25, "NW")] });
  pois.push({ id: "edge:plant-b", kind: "plants", slots: [stand(23.25, 8.25 + 0.75, "NE")] });
  return pois;
}
