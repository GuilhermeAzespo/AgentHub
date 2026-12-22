import { describe, expect, it } from "vitest";
import { assignRooms, floorAreas } from "@/office/geometry";
import { OfficeLife, needOf, type LifeAgentIn } from "@/office/life";
import { allFurniture, buildPois, seatOf, standOf } from "@/office/scene-config";
import { buildWalkMap, cellIndex, findPath, isFree } from "@/office/walkmap";
import type { DayPhase } from "@/office/daycycle";
import type { Visual } from "@/office/state";
import seed from "../prisma/seed-data.json";

const team: LifeAgentIn[] = seed.agents.map((a) => ({
  id: a.slug,
  slug: a.slug,
  departmentSlug: a.department,
  isOrchestrator: a.isOrchestrator,
  isReviewer: a.isReviewer,
}));
const layout = assignRooms(team.map((a) => ({ id: a.id, slug: a.slug, isOrchestrator: a.isOrchestrator, departmentSlug: a.departmentSlug })));
const furniture = allFurniture(layout.rooms, layout.freeCells);
const map = buildWalkMap(furniture, floorAreas(layout.rooms));
const make = (seedN = 1) => new OfficeLife({ rooms: layout.rooms, freeCells: layout.freeCells, agents: team, seed: seedN });
const idleAll = (): Record<string, Visual> => Object.fromEntries(team.map((a) => [a.id, "idle" as Visual]));

/** Roda a simulação por `secs` segundos a 20 Hz, chamando `check` a cada passo. */
function run(life: OfficeLife, secs: number, visuals: () => Record<string, Visual>, phase: DayPhase = "afternoon", check?: (t: number) => void) {
  for (let i = 0; i < secs * 20; i++) {
    life.step(0.05, visuals(), phase);
    check?.(i / 20);
  }
}

describe("planta e caminhos", () => {
  it("mesas, cadeiras, paredes e sofás bloqueiam; pontos de pé e destinos ficam livres", () => {
    for (const room of layout.rooms) {
      expect(isFree(map, seatOf(room)), "cadeira").toBe(false);
      expect(isFree(map, standOf(room)), "ponto em pé").toBe(true);
      const { x0, x1, y0 } = room.rect;
      expect(isFree(map, { x: (x0 + x1) / 2, y: y0 + 0.8 }), "mesa").toBe(false);
      // meia sala da ala de Segurança: só a parede do fundo
      if (room.half) expect(isFree(map, { x: (x0 + x1) / 2, y: y0 - 0.1 }), "parede do fundo").toBe(false);
      else expect(isFree(map, { x: x0 - 0.1, y: y0 + 3 }), "parede").toBe(false);
    }
    const pois = buildPois(layout.rooms, layout.freeCells);
    for (const p of pois) for (const s of p.slots) expect(isFree(map, s.from), `${p.id} livre`).toBe(true);
    // os destinos essenciais existem com a equipe padrão
    const kinds = new Set(pois.map((p) => p.kind));
    for (const k of ["coffee", "sofa", "bench", "view", "window", "books", "board", "plants", "equipment", "patrol"]) expect(kinds.has(k as never), k).toBe(true);
  });

  it("A* liga cada mesa a cada destino sem atravessar móveis e só anda nos eixos (diagonais na tela)", () => {
    const pois = buildPois(layout.rooms, layout.freeCells);
    for (const room of layout.rooms) {
      const from = standOf(room);
      for (const p of pois) {
        const path = findPath(map, from, p.slots[0].from);
        expect(path, `${room.agentId} → ${p.id}`).not.toBeNull();
        let prev = from;
        for (const c of path!) {
          expect(isFree(map, c)).toBe(true);
          const step = Math.abs(c.x - prev.x) + Math.abs(c.y - prev.y);
          expect(step).toBeCloseTo(0.5, 5);
          expect(c.x === prev.x || c.y === prev.y).toBe(true);
          prev = c;
        }
      }
    }
  });

  it("ala de Segurança: Rex e Bia lado a lado, com quadro de ameaças e painel, ligados ao resto do escritório", () => {
    const rex = layout.rooms.find((r) => r.agentId === "rex")!;
    const bia = layout.rooms.find((r) => r.agentId === "bia")!;
    expect(rex.theme).toBe("redteam");
    expect(bia.theme).toBe("blueteam");
    expect(rex.half && bia.half).toBe(true);
    expect(rex.rect.x1).toBe(bia.rect.x0); // lado a lado, sem divisória
    const pois = buildPois(layout.rooms, layout.freeCells);
    expect(pois.find((p) => p.id === "rex:board")).toBeTruthy();
    expect(pois.find((p) => p.id === "bia:board")).toBeTruthy();
    // Rex vai do quadro ao café do lounge; Bia vai à janela e ao painel.
    const coffee = pois.find((p) => p.kind === "coffee" && !p.roomId)!;
    expect(findPath(map, standOf(rex), coffee.slots[0].from)).not.toBeNull();
    expect(findPath(map, standOf(bia), pois.find((p) => p.id === "wing:window")!.slots[0].from)).not.toBeNull();
    // fora do piso (atrás da ala) é bloqueado
    expect(isFree(map, { x: 28, y: 5 })).toBe(false);
    expect(isFree(map, { x: 28, y: 20 })).toBe(false);
  });

  it("status real → necessidade visual", () => {
    expect(needOf("working")).toBe("seat");
    expect(needOf("reviewing")).toBe("seat");
    expect(needOf("awaiting_approval")).toBe("desk");
    expect(needOf("error")).toBe("desk");
    expect(needOf("idle")).toBe("free");
    expect(needOf("done")).toBe("free");
  });
});

describe("circulação", () => {
  it("equipe ociosa circula sem atravessar móveis, sem se sobrepor e sempre com alguém sentado", () => {
    const life = make(3);
    let maxAway = 0;
    let everAway = new Set<string>();
    let minSeated = Infinity;
    run(life, 240, idleAll, "afternoon", () => {
      const vs = life.views();
      const away = vs.filter((v) => !v.seated);
      maxAway = Math.max(maxAway, away.length);
      minSeated = Math.min(minSeated, vs.length - away.length);
      away.forEach((v) => everAway.add(v.id));
      for (const v of vs) {
        const d = life.debug(v.id)!;
        if (d.state === "walk") expect(isFree(map, d.pos), `${v.id} andando em célula livre`).toBe(true);
      }
      // ninguém divide a mesma célula andando/em pé
      const cells = new Map<number, string>();
      for (const v of away) {
        const d = life.debug(v.id)!;
        if (d.at || d.state === "trans" || !isFree(map, d.pos)) continue;
        const k = cellIndex(d.pos);
        expect(cells.get(k), `${v.id} e ${cells.get(k)} no mesmo ponto`).toBeUndefined();
        cells.set(k, v.id);
      }
    });
    expect(everAway.size).toBeGreaterThanOrEqual(5);
    expect(maxAway).toBeLessThanOrEqual(Math.ceil(team.length * 0.6));
    expect(minSeated).toBeGreaterThanOrEqual(2);
  });

  it("capacidade: máquina de café atende um por vez; sofá no máximo dois", () => {
    const life = make(5);
    run(life, 300, idleAll, "morning", () => {
      const at = (id: string) => team.filter((a) => life.debug(a.id)!.poi === id && life.debug(a.id)!.state === "act").length;
      const coffee = life.pois.find((p) => p.kind === "coffee" && !p.roomId)!;
      expect(at(coffee.id)).toBeLessThanOrEqual(1);
      const sofa = life.pois.find((p) => p.kind === "sofa")!;
      expect(at(sofa.id)).toBeLessThanOrEqual(2);
    });
  });

  it("quem está trabalhando não sai da mesa", () => {
    const life = make(7);
    const vis = () => ({ ...idleAll(), kai: "working" as Visual });
    run(life, 200, vis, "afternoon", () => expect(life.view("kai")!.seated).toBe(true));
  });

  it("chegou tarefa durante a pausa: volta andando para a mesa e senta", () => {
    const life = make(11);
    let visuals = idleAll();
    // espera o Kai sair da mesa e chegar a uma atividade
    let guard = 0;
    while (life.debug("kai")!.state !== "act" && guard++ < 20 * 400) life.step(0.05, visuals, "morning");
    expect(life.debug("kai")!.state).toBe("act");
    const away = life.debug("kai")!.pos;
    visuals = { ...visuals, kai: "working" };
    let walked = false;
    let seatedAfter = -1;
    for (let i = 0; i < 20 * 60; i++) {
      life.step(0.05, visuals, "morning");
      const d = life.debug("kai")!;
      if (d.state === "walk") walked = true;
      if (d.state === "seated") {
        seatedAfter = i / 20;
        break;
      }
    }
    expect(walked, "a volta é visível (anda até a mesa)").toBe(true);
    expect(seatedAfter).toBeGreaterThan(0);
    expect(Math.abs(away.x - standOf(layout.rooms.find((r) => r.agentId === "kai")!).x) + Math.abs(away.y - 0)).toBeGreaterThan(0);
  });

  it("aguardando aprovação: em pé ao lado da própria mesa, sem passear", () => {
    const life = make(13);
    const vis = () => ({ ...idleAll(), mia: "awaiting_approval" as Visual });
    const stand = standOf(layout.rooms.find((r) => r.agentId === "mia")!);
    run(life, 60, vis, "afternoon");
    run(life, 60, vis, "afternoon", () => {
      const d = life.debug("mia")!;
      expect(d.state).toBe("act");
      expect(d.act).toBe("desk");
      expect(d.pos).toEqual(stand);
    });
  });

  it("noite: bem menos circulação que à tarde", () => {
    const awayShare = (phase: DayPhase) => {
      let away = 0;
      let samples = 0;
      for (const s of [1, 2, 3]) {
        const life = make(s);
        run(life, 240, idleAll, phase, () => {
          samples += team.length;
          away += life.views().filter((v) => !v.seated).length;
        });
      }
      return away / samples;
    };
    const day = awayShare("afternoon");
    const night = awayShare("night");
    expect(night).toBeLessThan(day * 0.6);
  });

  it("concluiu: comemora uns segundos com ✓ e depois segue", () => {
    const life = make(17);
    life.step(0.05, { ...idleAll(), leo: "done" }, "afternoon");
    expect(life.view("leo")!.cheer).toBe(true);
    expect(life.view("leo")!.icon).toBe("check");
    run(life, 6, () => ({ ...idleAll(), leo: "done" }));
    expect(life.view("leo")!.cheer).toBe(false);
    expect(life.view("leo")!.icon).not.toBe("check");
  });

  it("retomada depois de pausa longa não teletransporta", () => {
    const life = make(19);
    life.update(0, idleAll(), "afternoon");
    for (let i = 1; i < 600; i++) life.update(i / 20, idleAll(), "afternoon");
    const before = life.views().map((v) => ({ ...v.pos }));
    life.update(600 / 20 + 120, idleAll(), "afternoon"); // 2 minutos com a aba oculta
    const after = life.views().map((v) => v.pos);
    after.forEach((p, i) => expect(Math.abs(p.x - before[i].x) + Math.abs(p.y - before[i].y)).toBeLessThan(0.3));
  });
});
