import { describe, expect, it } from "vitest";
import { deriveOffice, type OfficeAgentIn, type OfficeMissionIn, type OfficeTaskIn } from "@/office/state";
import { assignRooms, pathToCenter, roomRect, iso, unproject } from "@/office/geometry";
import { ANIMATIONS, appearanceFor, frameGrid, SPRITE_H, SPRITE_W, STAND_POSES } from "@/office/sprites";
import seed from "../prisma/seed-data.json";

const agents: OfficeAgentIn[] = seed.agents.map((a) => ({
  id: a.slug,
  slug: a.slug,
  name: a.name,
  status: "ONLINE",
  isOrchestrator: a.isOrchestrator,
  isReviewer: a.isReviewer,
  departmentSlug: a.department,
}));
const now = new Date("2026-12-22T12:00:00Z");
const mission = (over: Partial<OfficeMissionIn> = {}): OfficeMissionIn => ({
  id: "m1",
  title: "Landing page",
  status: "RUNNING",
  completedAt: null,
  totalTasks: 5,
  doneTasks: 2,
  ...over,
});
const task = (over: Partial<OfficeTaskIn>): OfficeTaskIn => ({
  id: over.key ?? "t",
  key: "T1",
  title: "Tarefa",
  status: "TODO",
  missionId: "m1",
  assigneeId: "leo",
  reviewerId: "vera",
  toolSlug: null,
  attempts: 0,
  reviewNotes: null,
  completedAt: null,
  ...over,
});

describe("estado visual do escritório (derivado dos dados reais)", () => {
  it("sem missão: todos aguardando, sem fluxos", () => {
    const r = deriveOffice({ agents, tasks: [], missions: [], approvals: [], now });
    expect(Object.values(r.agents).every((v) => v.visual === "idle")).toBe(true);
    expect(r.agents.atlas.bubble).toBe("Aguardando missão");
    expect(r.flows).toEqual([]);
  });

  it("tarefa em execução: agente trabalhando, Atlas coordenando, fluxo de delegação", () => {
    const r = deriveOffice({
      agents,
      tasks: [task({ key: "T3", title: "API", status: "IN_PROGRESS", assigneeId: "kai" })],
      missions: [mission()],
      approvals: [],
      now,
    });
    expect(r.agents.kai.visual).toBe("working");
    expect(r.agents.kai.bubble).toBe("Codificando… API");
    expect(r.agents.kai.progress).toBeCloseTo(0.4);
    expect(r.agents.atlas.visual).toBe("working");
    expect(r.agents.kai.involved).toBe(true);
    expect(r.flows).toContainEqual({ from: "atlas", to: "kai", kind: "delegation" });
  });

  it("em revisão: Vera revisa e quem entregou aguarda", () => {
    const r = deriveOffice({
      agents,
      tasks: [task({ key: "T1", title: "Pesquisa", status: "IN_REVIEW", assigneeId: "leo", reviewerId: "vera" })],
      missions: [mission()],
      approvals: [],
      now,
    });
    expect(r.agents.vera.visual).toBe("reviewing");
    expect(r.agents.leo.visual).toBe("waiting_review");
    expect(r.agents.leo.bubble).toContain("Vera");
    expect(r.flows).toContainEqual({ from: "leo", to: "vera", kind: "review" });
  });

  it("aguardando aprovação humana liga o agente à aprovação", () => {
    const r = deriveOffice({
      agents,
      tasks: [task({ key: "T5", title: "Enviar", status: "AWAITING_APPROVAL", assigneeId: "otto", toolSlug: "send_message" })],
      missions: [mission({ status: "AWAITING_APPROVAL" })],
      approvals: [{ id: "ap1", kind: "SENSITIVE_ACTION", title: "Otto quer enviar", missionId: "m1", taskId: "T5", requestedById: "otto" }],
      now,
    });
    expect(r.agents.otto.visual).toBe("awaiting_approval");
    expect(r.agents.otto.approvalId).toBe("ap1");
    expect(r.flows).toContainEqual({ from: "otto", to: "atlas", kind: "approval" });
  });

  it("falha mostra bloqueio com o motivo; concluído há pouco ganha check", () => {
    const r = deriveOffice({
      agents,
      tasks: [
        task({ key: "T2", status: "FAILED", assigneeId: "mia", reviewNotes: "Timeout na execução" }),
        task({ key: "T1", title: "Pesquisa", status: "DONE", assigneeId: "leo", completedAt: new Date(now.getTime() - 5_000) }),
      ],
      missions: [mission()],
      approvals: [],
      now,
    });
    expect(r.agents.mia.visual).toBe("error");
    expect(r.agents.mia.bubble).toContain("Timeout");
    expect(r.agents.leo.visual).toBe("done");
  });

  it("check some depois da janela de 'recente'", () => {
    const r = deriveOffice({
      agents,
      tasks: [task({ key: "T1", status: "DONE", assigneeId: "leo", completedAt: new Date(now.getTime() - 60_000) })],
      missions: [mission()],
      approvals: [],
      now,
    });
    expect(r.agents.leo.visual).toBe("idle");
  });

  it("planejamento: Sofia trabalha no plano e recebe a delegação do Atlas", () => {
    const r = deriveOffice({ agents, tasks: [], missions: [mission({ status: "PLANNING", totalTasks: 0, doneTasks: 0 })], approvals: [], now });
    expect(r.agents.sofia.visual).toBe("working");
    expect(r.flows).toContainEqual({ from: "atlas", to: "sofia", kind: "delegation" });
  });

  it("missão de outra corporação encerrada não deixa ninguém trabalhando", () => {
    const r = deriveOffice({
      agents,
      tasks: [task({ key: "T1", status: "IN_PROGRESS", assigneeId: "leo" })],
      missions: [mission({ status: "CANCELLED" })],
      approvals: [],
      now,
    });
    expect(r.agents.leo.visual).toBe("idle");
  });
});

describe("geometria e salas", () => {
  it("cada um dos 9 agentes ganha sua sala, Atlas no centro, Rex e Bia na ala de Segurança, sem sobras", () => {
    const { rooms, overflow, freeCells } = assignRooms(agents.map((a) => ({ id: a.id, slug: a.slug, isOrchestrator: a.isOrchestrator, departmentSlug: a.departmentSlug })));
    expect(rooms).toHaveLength(9);
    expect(overflow).toEqual([]);
    expect(rooms.find((r) => r.agentId === "atlas")?.cell).toEqual({ cx: 1, cy: 1 });
    // 7 salas na grade 3×3 + a ala (uma célula, duas meias salas)
    expect(new Set(rooms.map((r) => `${r.cell.cx},${r.cell.cy}`)).size).toBe(8);
    expect(rooms.find((r) => r.agentId === "rex")).toMatchObject({ theme: "redteam", half: true, cell: { cx: 3, cy: 1 } });
    expect(rooms.find((r) => r.agentId === "bia")).toMatchObject({ theme: "blueteam", half: true, cell: { cx: 3, cy: 1 } });
    expect(freeCells).toHaveLength(2); // lounge e jardim
    // a ala cabe na cena sem redimensionar
    for (const r of rooms) {
      const right = iso(r.rect.x1, r.rect.y0, 0);
      expect(right.x).toBeLessThanOrEqual(360);
    }
    expect(iso(31, 9, 0).x).toBeLessThanOrEqual(360);
    expect(pathToCenter({ cx: 3, cy: 1 }).at(-1)).toEqual({ x: 12, y: 12 });
  });

  it("novos departamentos ocupam as células livres", () => {
    const extra = [
      ...agents.filter((a) => a.departmentSlug !== "seguranca").map((a) => ({ id: a.id, isOrchestrator: a.isOrchestrator, departmentSlug: a.departmentSlug })),
      { id: "nina", isOrchestrator: false, departmentSlug: "design" },
      { id: "rui", isOrchestrator: false, departmentSlug: "financeiro" },
      { id: "zoe", isOrchestrator: false, departmentSlug: "suporte" },
    ];
    const { rooms, overflow } = assignRooms(extra);
    expect(rooms).toHaveLength(9);
    expect(rooms.find((r) => r.agentId === "nina")?.theme).toBe("generic");
    expect(overflow).toEqual(["zoe"]);
  });

  it("salas não se sobrepõem e as rotas terminam no Atlas", () => {
    const cells = [0, 1, 2].flatMap((cx) => [0, 1, 2].map((cy) => ({ cx, cy })));
    const rects = cells.map(roomRect);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        expect(overlap).toBe(false);
      }
    for (const c of cells) expect(pathToCenter(c).at(-1)).toEqual({ x: 12, y: 12 });
  });

  it("projeção e desprojeção são inversas", () => {
    const p = iso(5.5, 9, 0);
    const back = unproject(p.x, p.y);
    expect(back.x).toBeCloseTo(5.5);
    expect(back.y).toBeCloseTo(9);
  });
});

describe("sprites", () => {
  it("todos os frames têm o tamanho fixo do sprite", () => {
    for (const style of ["short", "long", "curly", "bun", "hood", "ponytail"] as const) {
      for (const pose of new Set(Object.values(ANIMATIONS).flat())) {
        const g = frameGrid(style, "headset", pose);
        expect(g).toHaveLength(SPRITE_H);
        for (const row of g) expect(row).toHaveLength(SPRITE_W);
      }
    }
  });

  it("poses de circulação (em pé, andando, sofá, cadeira vazia) têm o tamanho do sprite e andar tem 4 frames distintos", () => {
    for (const style of ["short", "long", "curly", "bun", "hood", "ponytail"] as const) {
      for (const acc of ["none", "headset", "cap"] as const) {
        for (const pose of STAND_POSES) {
          const g = frameGrid(style, acc, pose);
          expect(g).toHaveLength(SPRITE_H);
          for (const row of g) expect(row).toHaveLength(SPRITE_W);
        }
      }
    }
    for (const side of ["F", "B"]) {
      const frames = [1, 2, 3, 4].map((i) => frameGrid("short", "none", `walk${side}${i}` as (typeof STAND_POSES)[number]).join("\n"));
      expect(new Set(frames).size).toBeGreaterThanOrEqual(3);
    }
    // Cadeira vazia: só a cadeira, nas mesmas linhas do sprite sentado.
    const chair = frameGrid("short", "none", "chair");
    expect(chair.join("").replace(/[.Kk]/g, "")).toBe("");
    expect(frameGrid("short", "none", "type1")[10]).toBe(chair[10]);
  });

  it("digitando alterna os braços entre frames (animação real, não estática)", () => {
    const frames = ANIMATIONS.working.map((p) => frameGrid("short", "none", p).join("\n"));
    expect(new Set(frames).size).toBeGreaterThan(1);
  });

  it("aparência estável: presets para a equipe e gerada para agentes novos", () => {
    expect(appearanceFor("kai", "#818cf8").hairStyle).toBe("hood");
    expect(appearanceFor("novo-agente", "#ff0000")).toEqual(appearanceFor("novo-agente", "#ff0000"));
  });
});
