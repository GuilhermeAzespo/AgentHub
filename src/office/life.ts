// Vida dos personagens no escritório: máquina de estados visual, por agente,
// derivada do status REAL (state.ts). Só no cliente e só visual: não grava
// posição em lugar nenhum e não altera status, tarefas nem orquestração.
//
//   sentado ──(ocioso, depois de um tempo)──▶ levanta ─▶ anda ─▶ atividade ─▶ (outra atividade | volta e senta)
//   qualquer estado ──(chegou trabalho)──▶ volta andando para a mesa ─▶ senta ─▶ digita
//   aguardando aprovação / erro ──▶ em pé ao lado da própria mesa, com o indicador
//
// Um relógio interno avança com o tempo real, mas com passo limitado: com a aba
// oculta nada acontece e, ao voltar, cada um continua de onde estava.
import type { DayPhase } from "./daycycle";
import { floorAreas, type Cell, type Pt, type RoomSlot } from "./geometry";
import {
  ACTIVITY_DURATION,
  CALLED_BACK_PACE,
  CELEBRATE_S,
  CHECK_S,
  OTHER_BOARD_FACTOR,
  OWN_BOARD_BONUS,
  PHASE_RHYTHM,
  personalityFor,
  WALK_SPEED,
  WALK_SPEED_JITTER,
  type Personality,
} from "./life-config";
import { allFurniture, buildPois, seatOf, standOf, type ActivityKind, type Dir, type Furniture, type Poi, type PoiSlot } from "./scene-config";
import type { Visual } from "./state";
import { buildWalkMap, cellCenter, cellIndex, findPath, isFree, type WalkMap } from "./walkmap";

export type ActorPose = "seated" | "stand" | "walk" | "drink" | "read" | "stretch" | "water" | "talk" | "sit" | "sitRead" | "look" | "cheer" | "yawn";
export type ActorIcon = null | "coffee" | "book" | "talk" | "zzz" | "check";

/** O que o renderizador precisa para desenhar um personagem. */
export interface ActorView {
  id: string;
  /** sentado na própria cadeira (desenho de sempre, de costas para a tela) */
  seated: boolean;
  /** posição dos pés, em tiles */
  pos: Pt;
  /** altura extra do desenho (px), ex.: sentado no sofá */
  lift: number;
  dir: Dir;
  pose: ActorPose;
  /** quadro da animação (andar: 0..3; demais: 0..1) */
  frame: number;
  icon: ActorIcon;
  /** pulinho (px) */
  hop: number;
  /** comemorando (concluiu uma tarefa há pouco) */
  cheer: boolean;
  moving: boolean;
}

export interface LifeAgentIn {
  id: string;
  slug: string;
  departmentSlug: string;
  isOrchestrator: boolean;
  isReviewer: boolean;
}

type Need = "seat" | "desk" | "free";
/** Trabalho prende na cadeira; aprovação e erro deixam em pé ao lado da mesa; o resto circula. */
export function needOf(v: Visual): Need {
  if (v === "working" || v === "reviewing" || v === "queued" || v === "offline") return "seat";
  if (v === "awaiting_approval" || v === "error") return "desk";
  return "free";
}

type State = "seated" | "trans" | "walk" | "act" | "wait";

interface Goal {
  kind: "home" | "desk" | "poi" | "talk" | "patrol";
  target: Pt;
  poi?: Poi;
  slot?: number;
  face?: Dir;
  partner?: string;
  meetKey?: string;
  stops?: { poi: Poi; slot: number }[];
  stop?: number;
}

interface Actor {
  id: string;
  slug: string;
  p: Personality;
  seat: Pt;
  stand: Pt;
  rng: () => number;
  speed: number;
  pos: Pt;
  dir: Dir;
  state: State;
  /** transição curta (levantar, sentar, entrar/sair do sofá) */
  trans: { from: Pt; to: Pt; t0: number; dur: number; pose: ActorPose; then: () => void } | null;
  path: Pt[];
  claim: number | null;
  goal: Goal | null;
  act: ActivityKind | "desk" | null;
  actT0: number;
  until: number;
  at: Pt | null;
  lift: number;
  nextAt: number;
  blockedSince: number | null;
  ghostUntil: number;
  walked: number;
  celebrateUntil: number;
  checkUntil: number;
  lastVisual: Visual | null;
  need: Need;
  talkReady: boolean;
}

function rngFrom(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
const between = (r: () => number, [a, b]: [number, number]) => a + r() * (b - a);
const dist = (a: Pt, b: Pt) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const same = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Par de pontos de conversa: um de frente para o outro. */
interface MeetSpot {
  key: string;
  a: Pt;
  b: Pt;
}

export class OfficeLife {
  readonly map: WalkMap;
  readonly pois: Poi[];
  readonly furniture: Furniture[];
  readonly meets: MeetSpot[];
  private actors: Actor[] = [];
  private byId = new Map<string, Actor>();
  private reserved = new Map<string, string>();
  private occ = new Map<number, string>();
  private t = 0;
  private lastReal: number | null = null;
  private phase: DayPhase = "afternoon";

  constructor(opts: { rooms: RoomSlot[]; freeCells: Cell[]; agents: LifeAgentIn[]; seed?: number }) {
    this.furniture = allFurniture(opts.rooms, opts.freeCells);
    this.map = buildWalkMap(this.furniture, floorAreas(opts.rooms));
    this.pois = buildPois(opts.rooms, opts.freeCells).map((p) => ({ ...p, slots: p.slots.filter((s) => isFree(this.map, s.from)) })).filter((p) => p.slots.length);
    this.meets = this.findMeetSpots(opts.rooms);
    const seed = opts.seed ?? 1;
    opts.agents.forEach((a, i) => {
      const room = opts.rooms.find((r) => r.agentId === a.id);
      if (!room) return; // sem sala na cena (overflow): não circula
      const rng = rngFrom(hash(a.id) ^ Math.imul(seed, 2654435761));
      const seat = seatOf(room);
      const actor: Actor = {
        id: a.id,
        slug: a.slug,
        p: personalityFor(a.slug, a.departmentSlug, a.isOrchestrator),
        seat,
        stand: standOf(room),
        rng,
        speed: WALK_SPEED * (1 + (rng() * 2 - 1) * WALK_SPEED_JITTER),
        pos: seat,
        dir: "NE",
        state: "seated",
        trans: null,
        path: [],
        claim: null,
        goal: null,
        act: null,
        actT0: 0,
        until: 0,
        at: null,
        lift: 0,
        // Escalonado: cada um levanta num momento diferente.
        nextAt: 2 + i * 1.7 + rng() * 9,
        blockedSince: null,
        ghostUntil: 0,
        walked: 0,
        celebrateUntil: 0,
        checkUntil: 0,
        lastVisual: null,
        need: "free",
        talkReady: false,
      };
      this.actors.push(actor);
      this.byId.set(a.id, actor);
    });
  }

  // ------------------------------------------------------------ tempo

  /** Chamado a cada quadro com o relógio real (segundos). */
  update(nowSec: number, visuals: Record<string, Visual | undefined>, phase: DayPhase) {
    let dt = this.lastReal == null ? 0 : nowSec - this.lastReal;
    this.lastReal = nowSec;
    // Aba oculta/cena fora da tela: retoma de onde parou, sem "teletransporte".
    if (dt < 0 || dt > 0.25) dt = 1 / 30;
    this.step(dt, visuals, phase);
  }

  /** Avança a simulação dt segundos (usado direto nos testes). */
  step(dt: number, visuals: Record<string, Visual | undefined>, phase: DayPhase) {
    this.t += dt;
    this.phase = phase;
    this.rebuildOccupancy();
    for (const a of this.actors) this.stepActor(a, dt, visuals[a.id] ?? "idle");
  }

  get time() {
    return this.t;
  }

  // ------------------------------------------------------------ leitura

  view(id: string): ActorView | null {
    const a = this.byId.get(id);
    return a ? this.viewOf(a) : null;
  }

  views(): ActorView[] {
    return this.actors.map((a) => this.viewOf(a));
  }

  /** Alguém se mexendo (andando, levantando, comemorando)? A cena desenha mais quadros. */
  anyMoving(): boolean {
    return this.actors.some((a) => a.state === "walk" || a.state === "trans" || a.celebrateUntil > this.t);
  }

  /** Estado interno resumido (testes e depuração). */
  debug(id: string) {
    const a = this.byId.get(id);
    if (!a) return null;
    return { state: a.state, goal: a.goal?.kind ?? null, act: a.act, pos: { ...a.pos }, at: a.at, need: a.need, poi: a.goal?.poi?.id ?? null };
  }

  // ------------------------------------------------------------ ocupação

  private rebuildOccupancy() {
    this.occ.clear();
    for (const a of this.actors) {
      if (a.state === "seated") continue;
      // a cadeira e o assento do sofá não são células de passagem
      if (isFree(this.map, a.pos)) this.occ.set(cellIndex(a.pos), a.id);
    }
    for (const a of this.actors) {
      if (a.claim != null && !this.occ.has(a.claim)) this.occ.set(a.claim, a.id);
    }
  }

  private release(a: Actor) {
    for (const [k, v] of this.reserved) if (v === a.id) this.reserved.delete(k);
  }

  private slotKey(poi: Poi, i: number) {
    return `${poi.id}#${i}`;
  }

  // ------------------------------------------------------------ máquina de estados

  private stepActor(a: Actor, dt: number, v: Visual) {
    const t = this.t;
    if (v === "done" && a.lastVisual !== "done") {
      a.celebrateUntil = t + CELEBRATE_S;
      a.checkUntil = t + CHECK_S;
    }
    a.lastVisual = v;
    const need = needOf(v);
    const changed = need !== a.need;
    a.need = need;

    // 1) O status manda: trabalho chama de volta para a mesa, alerta deixa ao lado dela.
    if (need === "seat") {
      if (a.state !== "seated" && a.goal?.kind !== "home") this.goHome(a);
    } else if (need === "desk") {
      if (a.goal?.kind !== "desk") this.goDesk(a);
    } else if (changed && a.goal?.kind === "desk") {
      // Aprovação decidida: volta a sentar e só depois decide o que fazer.
      this.goHome(a);
    }

    // 2) Avança o estado atual.
    switch (a.state) {
      case "seated":
        if (need === "free" && t >= a.nextAt && t >= a.celebrateUntil) this.decide(a);
        break;
      case "trans": {
        const tr = a.trans!;
        if (t >= tr.t0 + tr.dur) {
          a.trans = null;
          tr.then();
        }
        break;
      }
      case "walk":
        if (t < a.celebrateUntil) break; // pulinho no lugar
        this.walk(a, dt);
        break;
      case "act":
        if (t >= a.until) this.finishAct(a);
        break;
      case "wait":
        this.waitTalk(a);
        break;
    }
  }

  /** Volta para a própria mesa e senta. */
  private goHome(a: Actor) {
    this.release(a);
    a.act = null;
    a.talkReady = false;
    if (a.state === "seated") return;
    const leaveSeatSpot = () => this.walkTo(a, { kind: "home", target: a.stand });
    if (a.at) {
      // sai do sofá/banco antes de andar
      const from = a.at;
      a.at = null;
      a.lift = 0;
      this.transition(a, from, a.pos, 0.3, "stand", leaveSeatSpot);
      a.goal = { kind: "home", target: a.stand };
      return;
    }
    if (a.state === "trans") {
      const tr = a.trans!;
      a.goal = { kind: "home", target: a.stand };
      if (tr.to === a.stand && tr.from === a.seat) {
        // estava levantando: volta a sentar na hora
        this.seatNow(a);
        return;
      }
      tr.then = leaveSeatSpot;
      return;
    }
    leaveSeatSpot();
  }

  private seatNow(a: Actor) {
    a.trans = null;
    a.pos = a.seat;
    a.state = "seated";
    a.goal = null;
    a.claim = null;
    a.dir = "NE";
    a.nextAt = this.t + between(a.rng, a.p.sit) * PHASE_RHYTHM[this.phase].sitFactor;
  }

  /** Aguardando aprovação/erro: em pé ao lado da própria mesa. */
  private goDesk(a: Actor) {
    this.release(a);
    a.act = null;
    a.talkReady = false;
    const goal: Goal = { kind: "desk", target: a.stand, face: "SW" };
    if (a.state === "seated") {
      a.goal = goal;
      this.standUp(a, () => this.arrive(a));
      return;
    }
    if (a.at) {
      const from = a.at;
      a.at = null;
      a.lift = 0;
      a.goal = goal;
      this.transition(a, from, a.pos, 0.3, "stand", () => this.walkTo(a, goal));
      return;
    }
    if (a.state === "trans") {
      a.goal = goal;
      a.trans!.then = () => this.walkTo(a, goal);
      return;
    }
    this.walkTo(a, goal);
  }

  private standUp(a: Actor, then: () => void) {
    a.pos = a.seat;
    a.dir = "NE";
    a.claim = cellIndex(a.stand); // ninguém pisa onde ele vai ficar em pé
    this.transition(a, a.seat, a.stand, 0.35, "stand", () => {
      a.pos = a.stand;
      then();
    });
  }

  private sitDown(a: Actor) {
    const rhythm = PHASE_RHYTHM[this.phase];
    a.dir = "NE";
    this.transition(a, a.pos, a.seat, 0.35, "stand", () => {
      a.pos = a.seat;
      a.state = "seated";
      a.goal = null;
      a.claim = null;
      a.nextAt = this.t + between(a.rng, a.p.sit) * rhythm.sitFactor;
    });
  }

  /** Caminho a partir da posição atual; no meio de um passo, termina o passo antes. */
  private pathFrom(a: Actor, target: Pt, avoid?: Set<number>): Pt[] | null {
    const here = cellCenter(cellIndex(a.pos));
    const mid = !same(a.pos, here) && a.claim != null;
    const start = mid ? cellCenter(a.claim!) : a.pos;
    if (same(start, target)) return mid ? [start] : [];
    const rest = findPath(this.map, start, target, avoid);
    if (!rest) return null;
    return mid ? [start, ...rest] : rest;
  }

  private transition(a: Actor, from: Pt, to: Pt, dur: number, pose: ActorPose, then: () => void) {
    a.state = "trans";
    a.trans = { from, to, t0: this.t, dur, pose, then };
  }

  private walkTo(a: Actor, goal: Goal) {
    a.goal = goal;
    a.state = "walk";
    a.blockedSince = null;
    const path = this.pathFrom(a, goal.target);
    if (path == null) {
      // Sem caminho (não deveria acontecer): desiste do destino.
      this.release(a);
      if (goal.kind === "home" || same(a.pos, a.stand)) {
        a.path = [];
        this.arrive(a);
      } else this.goHome(a);
      return;
    }
    a.path = path;
    if (!path.length) this.arrive(a);
  }

  /** Escolhe a próxima pausa conforme personalidade, período do dia e o que está livre. */
  private decide(a: Actor) {
    const t = this.t;
    const rhythm = PHASE_RHYTHM[this.phase];
    const away = this.actors.filter((x) => x.state !== "seated").length;
    const cap = Math.max(1, Math.ceil(this.actors.length * rhythm.awayShare));
    const fromSeat = a.state === "seated";
    if (fromSeat && (away >= cap || a.rng() < rhythm.stay)) {
      a.nextAt = t + between(a.rng, a.p.sit) * rhythm.sitFactor * 0.6;
      return;
    }
    const plan = this.pickActivity(a, fromSeat ? away + 1 : away, cap);
    if (!plan) {
      if (fromSeat) a.nextAt = t + 3 + a.rng() * 5;
      else this.goHome(a);
      return;
    }
    const go = () => {
      if (plan.kind === "talk") this.startTalkWalk(a, plan);
      else this.walkTo(a, plan);
    };
    if (fromSeat) {
      a.goal = plan;
      this.standUp(a, go);
    } else go();
  }

  private pickActivity(a: Actor, awayAfter: number, cap: number): Goal | null {
    const rhythm = PHASE_RHYTHM[this.phase];
    const weights: [ActivityKind, number][] = [];
    for (const [kind, w0] of Object.entries(a.p.weights) as [ActivityKind, number][]) {
      const w = w0 * (rhythm.mult[kind] ?? 1);
      if (w > 0) weights.push([kind, w]);
    }
    // Tenta algumas vezes: se a atividade sorteada não tiver vaga, sorteia outra.
    for (let attempt = 0; attempt < 4 && weights.length; attempt++) {
      const total = weights.reduce((s, [, w]) => s + w, 0);
      let r = a.rng() * total;
      let kind = weights[0][0];
      for (const [k, w] of weights) {
        r -= w;
        if (r <= 0) {
          kind = k;
          break;
        }
      }
      const goal = this.goalFor(a, kind, awayAfter, cap);
      if (goal) return goal;
      weights.splice(
        weights.findIndex(([k]) => k === kind),
        1,
      );
    }
    return null;
  }

  private goalFor(a: Actor, kind: ActivityKind, awayAfter: number, cap: number): Goal | null {
    if (kind === "talk") return this.talkGoal(a, awayAfter, cap);
    if (kind === "patrol") return this.patrolGoal(a);
    if (kind === "stretch" && a.rng() < 0.5) {
      // alongamento rápido ao lado da própria mesa
      const self: Poi = { id: `${a.id}:self`, kind: "stretch", slots: [{ from: a.stand, at: a.stand, lift: 0, face: "SW" }] };
      return { kind: "poi", target: a.stand, poi: self, slot: 0, face: "SW" };
    }
    const myTheme = this.themeOf(a);
    const cands: { poi: Poi; slot: number; w: number }[] = [];
    for (const poi of this.pois) {
      if (poi.kind !== kind) continue;
      if (kind === "plants" && poi.roomId && poi.roomId !== a.id && this.isBusyRoom(poi.roomId)) continue;
      let w = 1 / (1 + dist(a.stand, poi.slots[0].from) / 10);
      if (kind === "board") w *= poi.theme && poi.theme === myTheme ? OWN_BOARD_BONUS : OTHER_BOARD_FACTOR;
      poi.slots.forEach((s, i) => {
        if (!this.reserved.has(this.slotKey(poi, i))) cands.push({ poi, slot: i, w });
      });
    }
    if (!cands.length) return null;
    const total = cands.reduce((s, c) => s + c.w, 0);
    let r = a.rng() * total;
    const pick = cands.find((c) => (r -= c.w) <= 0) ?? cands[cands.length - 1];
    this.reserved.set(this.slotKey(pick.poi, pick.slot), a.id);
    const s = pick.poi.slots[pick.slot];
    return { kind: "poi", target: s.from, poi: pick.poi, slot: pick.slot, face: s.face };
  }

  /** Tema da sala do agente (para preferir o próprio quadro). */
  private themeOf(a: Actor) {
    const own = this.pois.find((p) => p.roomId === a.id);
    return own?.theme;
  }

  /** Sala de alguém trabalhando agora (evita entrar para regar a planta). */
  private isBusyRoom(roomId: string) {
    const o = this.byId.get(roomId);
    return !!o && o.need === "seat";
  }

  private patrolGoal(a: Actor): Goal | null {
    const doors = this.pois.filter((p) => p.kind === "patrol" && p.roomId !== a.id && !this.reserved.has(this.slotKey(p, 0)));
    if (!doors.length) return null;
    const [mn, mx] = a.p.patrolStops ?? [2, 3];
    const n = Math.min(doors.length, Math.round(mn + a.rng() * (mx - mn)));
    // Ronda: percorre as salas em ordem (ao redor da sala central), começando de um ponto sorteado.
    const ordered = [...doors].sort((p, q) => Math.atan2(p.slots[0].from.y - 12, p.slots[0].from.x - 12) - Math.atan2(q.slots[0].from.y - 12, q.slots[0].from.x - 12));
    const start = Math.floor(a.rng() * ordered.length);
    const stops = Array.from({ length: n }, (_, i) => ({ poi: ordered[(start + i) % ordered.length], slot: 0 }));
    for (const s of stops) this.reserved.set(this.slotKey(s.poi, 0), a.id);
    const first = stops[0];
    return { kind: "patrol", target: first.poi.slots[0].from, poi: first.poi, slot: 0, face: first.poi.slots[0].face, stops, stop: 0 };
  }

  // ------------------------------------------------------------ conversa

  private talkGoal(a: Actor, awayAfter: number, cap: number): Goal | null {
    const partners = this.actors.filter(
      (b) =>
        b !== a &&
        b.need === "free" &&
        b.celebrateUntil <= this.t &&
        b.goal?.kind !== "talk" &&
        b.goal?.kind !== "patrol" &&
        (b.state === "act" || (b.state === "seated" && awayAfter < cap)),
    );
    if (!partners.length) return null;
    const b = partners[Math.floor(a.rng() * partners.length)];
    const mid = { x: (a.stand.x + b.pos.x) / 2, y: (a.stand.y + b.pos.y) / 2 };
    const free = this.meets.filter((m) => !this.reserved.has(m.key)).sort((m, n) => dist(m.a, mid) - dist(n.a, mid));
    const spot = free[Math.floor(a.rng() * Math.min(3, free.length))];
    if (!spot) return null;
    this.reserved.set(spot.key, a.id);
    return { kind: "talk", target: spot.a, face: "SE", partner: b.id, meetKey: spot.key };
  }

  private startTalkWalk(a: Actor, goal: Goal) {
    const b = this.byId.get(goal.partner!)!;
    const spot = this.meets.find((m) => m.key === goal.meetKey)!;
    this.walkTo(a, goal);
    // O colega interrompe a pausa (ou levanta) e vai ao encontro.
    const bGoal: Goal = { kind: "talk", target: spot.b, face: "NW", partner: a.id, meetKey: spot.key };
    this.release(b);
    this.reserved.set(spot.key, a.id);
    b.act = null;
    if (b.state === "seated") {
      b.goal = bGoal;
      this.standUp(b, () => this.walkTo(b, bGoal));
    } else if (b.at) {
      const from = b.at;
      b.at = null;
      b.lift = 0;
      b.goal = bGoal;
      this.transition(b, from, b.pos, 0.3, "stand", () => this.walkTo(b, bGoal));
    } else this.walkTo(b, bGoal);
  }

  private waitTalk(a: Actor) {
    const g = a.goal;
    const b = g?.partner ? this.byId.get(g.partner) : undefined;
    // Parceiro chamado para trabalhar (ou mudou de ideia): cada um segue seu caminho.
    if (!b || b.goal?.kind !== "talk" || b.goal.partner !== a.id) {
      this.endActivity(a);
      return;
    }
    if (b.talkReady) {
      const dur = between(a.rng, ACTIVITY_DURATION.talk);
      for (const x of [a, b]) {
        x.state = "act";
        x.act = "talk";
        x.actT0 = this.t;
        x.until = this.t + dur;
        x.talkReady = false;
      }
    } else if (this.t - a.actT0 > 15) this.endActivity(a);
  }

  // ------------------------------------------------------------ caminhada

  private walk(a: Actor, dt: number) {
    // Chamado para trabalhar (ou alerta/erro): volta apressado, sem o ritmo calmo da hora.
    const pace = a.need === "free" ? PHASE_RHYTHM[this.phase].pace : CALLED_BACK_PACE;
    let left = a.speed * pace * dt;
    while (left > 1e-9 && a.path.length) {
      const next = a.path[0];
      const nk = cellIndex(next);
      const owner = this.occ.get(nk);
      if (owner && owner !== a.id && this.t >= a.ghostUntil) {
        this.blocked(a);
        return;
      }
      a.blockedSince = null;
      this.occ.set(nk, a.id);
      a.claim = nk;
      const dx = next.x - a.pos.x;
      const dy = next.y - a.pos.y;
      const d = Math.abs(dx) + Math.abs(dy);
      if (d > 1e-9) a.dir = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "SE" : "NW") : dy > 0 ? "SW" : "NE";
      if (d <= left) {
        const prevCell = cellIndex(a.pos);
        a.pos = next;
        a.path.shift();
        a.walked += d;
        left -= d;
        if (this.occ.get(prevCell) === a.id && prevCell !== nk) this.occ.delete(prevCell);
        a.claim = null;
      } else {
        a.pos = { x: a.pos.x + (dx / d) * left, y: a.pos.y + (dy / d) * left };
        a.walked += left;
        left = 0;
      }
    }
    if (!a.path.length) this.arrive(a);
  }

  /** Caminho ocupado: espera; depois de um tempo desvia; se nada der certo, desiste. */
  private blocked(a: Actor) {
    const t = this.t;
    if (a.blockedSince == null) a.blockedSince = t;
    const waited = t - a.blockedSince;
    if (waited > 0.6 && a.goal) {
      const avoid = new Set<number>();
      for (const [k, id] of this.occ) if (id !== a.id) avoid.add(k);
      const detour = this.pathFrom(a, a.goal.target, avoid);
      if (detour && detour.length) {
        a.path = detour;
        a.blockedSince = t - 0.3;
        return;
      }
    }
    if (waited > 6 && a.goal && a.goal.kind !== "home" && a.goal.kind !== "desk") {
      this.release(a);
      this.goHome(a);
    } else if (waited > 9) {
      // Último recurso (não trava a cena): passa mesmo assim por um instante.
      a.ghostUntil = t + 1.2;
      a.blockedSince = null;
    }
  }

  private arrive(a: Actor) {
    const g = a.goal;
    a.claim = null;
    if (!g) {
      this.goHome(a);
      return;
    }
    switch (g.kind) {
      case "home":
        this.sitDown(a);
        return;
      case "desk":
        a.state = "act";
        a.act = "desk";
        a.dir = g.face ?? "SW";
        a.actT0 = this.t;
        a.until = Infinity;
        return;
      case "talk":
        a.state = "wait";
        a.dir = g.face ?? "SE";
        a.actT0 = this.t;
        a.talkReady = true;
        return;
      case "poi":
      case "patrol": {
        const poi = g.poi!;
        const slot: PoiSlot = poi.slots[g.slot ?? 0];
        a.dir = slot.face;
        a.act = poi.kind;
        a.actT0 = this.t;
        a.until = this.t + between(a.rng, ACTIVITY_DURATION[poi.kind]);
        if (!same(slot.at, slot.from)) {
          // senta no sofá/banco
          a.at = slot.at;
          a.lift = slot.lift;
          this.transition(a, slot.from, slot.at, 0.3, "stand", () => {
            a.state = "act";
          });
          a.until += 0.3;
        } else a.state = "act";
        return;
      }
    }
  }

  private finishAct(a: Actor) {
    const g = a.goal;
    if (g?.kind === "patrol" && g.stops && (g.stop ?? 0) + 1 < g.stops.length) {
      this.reserved.delete(this.slotKey(g.poi!, 0));
      const i = (g.stop ?? 0) + 1;
      const s = g.stops[i];
      a.act = null;
      this.walkTo(a, { ...g, target: s.poi.slots[0].from, poi: s.poi, slot: 0, face: s.poi.slots[0].face, stop: i });
      return;
    }
    if (g?.kind === "talk") {
      const b = g.partner ? this.byId.get(g.partner) : undefined;
      if (b && b.goal?.kind === "talk" && b.goal.partner === a.id) {
        // os dois encerram juntos e cada um segue
        b.goal = { ...b.goal, partner: undefined };
      }
    }
    this.endActivity(a);
  }

  /** Fim da atividade: emenda outra (às vezes) ou volta para a mesa. */
  private endActivity(a: Actor) {
    this.release(a);
    a.act = null;
    a.talkReady = false;
    const leave = () => {
      if (a.need !== "free") return this.goHome(a);
      const chain = a.p.chain * PHASE_RHYTHM[this.phase].chainFactor;
      a.goal = null;
      a.state = "act"; // estado neutro até decidir
      if (a.rng() < chain) this.decide(a);
      else this.goHome(a);
    };
    if (a.at) {
      const from = a.at;
      a.at = null;
      a.lift = 0;
      this.transition(a, from, a.pos, 0.3, "stand", leave);
    } else leave();
  }

  // ------------------------------------------------------------ pontos de conversa

  /** Pares de células livres e visíveis, fora das salas, um tile de distância. */
  private findMeetSpots(rooms: RoomSlot[]): MeetSpot[] {
    const n = this.map.n * this.map.h;
    const inRoom = (p: Pt) => rooms.some((r) => p.x > r.rect.x0 - 0.3 && p.x < r.rect.x1 + 0.3 && p.y > r.rect.y0 - 0.3 && p.y < r.rect.y1 + 0.3);
    const poiCells = new Set(this.pois.flatMap((p) => p.slots.map((s) => cellIndex(s.from))));
    const ok = (p: Pt) => isFree(this.map, p) && this.map.cost[cellIndex(p)] === 0 && !inRoom(p) && !poiCells.has(cellIndex(p));
    const out: MeetSpot[] = [];
    for (let k = 0; k < n; k++) {
      const a = cellCenter(k);
      const b = { x: a.x + 1, y: a.y };
      if (!ok(a) || !ok(b)) continue;
      // vizinhos livres para não bloquear passagem estreita
      if (!isFree(this.map, { x: a.x + 0.5, y: a.y }) || !isFree(this.map, { x: a.x, y: a.y + 0.5 }) || !isFree(this.map, { x: a.x, y: a.y - 0.5 })) continue;
      if (out.some((m) => dist(m.a, a) < 4)) continue;
      out.push({ key: `meet${out.length}`, a, b });
    }
    return out;
  }

  // ------------------------------------------------------------ visão

  private viewOf(a: Actor): ActorView {
    const t = this.t;
    const celebrating = t < a.celebrateUntil;
    const icon: ActorIcon = t < a.checkUntil ? "check" : null;
    const base = { id: a.id, lift: 0, dir: a.dir, frame: 0, icon, hop: 0, cheer: celebrating, moving: false };
    const hop = celebrating ? (Math.floor(t * 6) % 2 === 0 ? 2 : 0) : 0;

    if (a.state === "seated") {
      // sentado: o desenho de sempre (digitando, comemorando etc. vem do status)
      return { ...base, seated: true, pos: a.seat, pose: "seated", dir: "NE" };
    }
    if (a.state === "trans" && a.trans) {
      const tr = a.trans;
      const k = Math.min(1, (t - tr.t0) / tr.dur);
      const pos = lerp(tr.from, tr.to, k);
      const lift = a.at ? a.lift * k : 0;
      // Atrás da cadeira: de costas; nos demais casos mantém a direção.
      return { ...base, seated: false, pos, lift, pose: tr.pose, moving: true };
    }
    if (celebrating) {
      const pos = a.at ?? a.pos;
      return { ...base, seated: false, pos, lift: a.at ? a.lift : 0, pose: "cheer", hop, dir: a.dir === "NE" || a.dir === "NW" ? "SW" : a.dir, moving: true };
    }
    if (a.state === "walk") {
      return { ...base, seated: false, pos: a.pos, pose: "walk", frame: Math.floor(a.walked / 0.25) % 4, moving: a.blockedSince == null };
    }
    if (a.state === "wait") return { ...base, seated: false, pos: a.pos, pose: "stand" };

    // em atividade
    const el = t - a.actT0;
    const slow = Math.floor(el / 0.7) % 2;
    const night = this.phase === "night";
    const pos = a.at ?? a.pos;
    const lift = a.at ? a.lift : 0;
    const v = { ...base, seated: false, pos, lift };
    switch (a.act) {
      case "coffee":
        return { ...v, pose: "drink", frame: Math.floor(el / 1.6) % 2, icon: icon ?? "coffee" };
      case "sofa":
      case "bench": {
        const reading = a.slug === "leo" || a.p.weights.books;
        const yawn = (night || this.phase === "dusk") && Math.floor(el) % 9 === 4;
        return {
          ...v,
          pose: yawn ? "yawn" : reading && a.act === "sofa" ? "sitRead" : "sit",
          frame: Math.floor(el / 1.8) % 2,
          icon: icon ?? (night ? "zzz" : reading && a.act === "sofa" ? "book" : null),
        };
      }
      case "books":
        // olha a estante e depois folheia o livro virado para a sala
        return el < 2.2 ? { ...v, pose: "look" } : { ...v, pose: "read", dir: "SW", icon: icon ?? "book" };
      case "plants":
        return { ...v, pose: "water", frame: slow };
      case "stretch":
        return { ...v, pose: "stretch", frame: slow };
      case "talk":
        return { ...v, pose: "talk", frame: Math.floor(el / 0.5) % 2, icon: icon ?? (Math.floor(el / 1.5) % 2 === (a.goal?.face === "SE" ? 0 : 1) ? "talk" : null) };
      case "view":
      case "window":
      case "board":
      case "equipment":
      case "patrol": {
        const front = a.dir === "SE" || a.dir === "SW";
        const yawn = night && Math.floor(el) % 10 === 6;
        return { ...v, pose: yawn ? "yawn" : front ? "stand" : "look" };
      }
      case "desk":
        return { ...v, pose: "stand", dir: "SW" };
      default:
        return { ...v, pose: "stand" };
    }
  }
}
