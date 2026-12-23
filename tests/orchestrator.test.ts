import { describe, expect, it } from "vitest";
import { Orchestrator } from "@/orchestrator/engine";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";
import type { LLMProvider, LLMRequest, LLMResponse } from "@/providers/types";

function setup(opts: { reject?: string | null; provider?: LLMProvider; taskTimeoutMs?: number } = {}) {
  const store = new MemoryStore();
  const provider = opts.provider ?? new MockProvider({ latencyMs: 0, rejectFirstAttemptOfTask: opts.reject });
  const orch = new Orchestrator(store, provider, { taskTimeoutMs: opts.taskTimeoutMs ?? 2_000 });
  return { store, orch };
}

const missionInput = {
  title: "Lançar landing page",
  objective: "Criar um site simples para o novo produto",
  costLimitUsd: 5,
};

describe("fluxo completo da missão (MockProvider)", () => {
  it("planeja, executa em paralelo, revisa, pede aprovação da ação sensível e entrega", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(missionInput);

    let result = await orch.runMission(m.id);
    // Otto precisa enviar mensagem (sensível) → pausa pedindo aprovação.
    expect(result.status).toBe("AWAITING_APPROVAL");
    const tasks = await store.listTasks(m.id);
    expect(tasks).toHaveLength(5);
    const t5 = tasks.find((t) => t.key === "T5")!;
    expect(t5.status).toBe("AWAITING_APPROVAL");
    expect(tasks.filter((t) => t.key !== "T5").every((t) => t.status === "DONE")).toBe(true);

    // T1 e T2 são independentes: rodaram na mesma onda (iteração 1).
    const wave1 = store.events.find((e) => e.type === "WAVE_STARTED");
    expect(wave1?.data?.tasks).toEqual(["T1", "T2"]);

    // Vera devolveu T3 uma vez (ciclo de revisão do mock).
    const t3 = tasks.find((t) => t.key === "T3")!;
    expect(t3.attempts).toBe(2);
    expect(store.events.some((e) => e.type === "TASK_RETURNED" && e.taskId === t3.id)).toBe(true);

    const [approval] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(approval.kind).toBe("SENSITIVE_ACTION");

    const decision = await orch.decideApproval(approval.id, "APPROVED");
    expect(decision.resume).toBe(true);
    result = await orch.runMission(m.id);

    expect(result.status).toBe("COMPLETED");
    expect(result.result).toContain("SIMULADO");
    expect(result.totalTokens).toBeGreaterThan(0);
    expect(result.totalCostUsd).toBeGreaterThan(0);
    // Cada chamada ficou registrada como Run marcada como mock.
    expect(store.runs.length).toBeGreaterThanOrEqual(12);
    expect(store.runs.every((r) => r.isMock)).toBe(true);
    expect(store.messages.some((msg) => msg.kind === "FINAL")).toBe(true);
  });

  it("recusar a ação sensível cancela só aquela tarefa e a missão conclui", async () => {
    const { store, orch } = setup({ reject: null });
    const m = await orch.createMission(missionInput);
    await orch.runMission(m.id);
    const [approval] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    await orch.decideApproval(approval.id, "REJECTED", "Não enviar ainda");
    const result = await orch.runMission(m.id);
    expect(result.status).toBe("COMPLETED");
    const t5 = (await store.listTasks(m.id)).find((t) => t.key === "T5")!;
    expect(t5.status).toBe("CANCELLED");
  });

  it("autonomia RESTRICTED exige aprovar o plano antes de executar", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission({ ...missionInput, autonomy: "RESTRICTED" });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL");
    expect(store.runs.filter((x) => x.kind === "EXECUTE")).toHaveLength(0);
    const [plan] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(plan.kind).toBe("PLAN");

    await orch.decideApproval(plan.id, "REJECTED");
    expect((await store.getMission(m.id))!.status).toBe("CANCELLED");
  });
});

describe("proteções", () => {
  it("estourar o orçamento pausa a missão e pede aprovação; aprovar aumenta o limite", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission({ ...missionInput, costLimitUsd: 0.000001 });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL");
    const [a] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(a.kind).toBe("BUDGET");

    await orch.decideApproval(a.id, "APPROVED");
    const after = (await store.getMission(m.id))!;
    expect(after.costLimitUsd).toBeGreaterThan(0.000001);
  });

  it("recusar aumento de orçamento encerra a missão", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission({ ...missionInput, costLimitUsd: 0.000001 });
    await orch.runMission(m.id);
    const [a] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    const d = await orch.decideApproval(a.id, "REJECTED");
    // Encerra mantendo o trabalho parcial (não é falha da equipe).
    expect(d.mission.status).toBe("CANCELLED");
    expect(d.mission.lastError).toMatch(/entrega parcial/);
    expect(d.resume).toBe(false);
  });

  it("limite de iterações interrompe a missão", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission({ ...missionInput, maxIterations: 1 });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL");
    expect(r.iterations).toBe(1);
    const pending = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(pending.map((p) => p.kind)).toContain("ITERATION_LIMIT");
  });

  it("timeout: cada tentativa é registrada e a tarefa falha após o máximo de tentativas", async () => {
    // Provedor que planeja normalmente, mas trava na execução.
    const mock = new MockProvider({ latencyMs: 0 });
    const hanging: LLMProvider = {
      id: "test",
      isMock: true,
      defaultModel: "mock-1",
      complete(req: LLMRequest): Promise<LLMResponse> {
        return req.purpose === "execute" ? new Promise(() => {}) : mock.complete(req);
      },
    };
    const { store, orch } = setup({ provider: hanging, taskTimeoutMs: 30 });
    const m = await orch.createMission(missionInput);
    const r = await orch.runMission(m.id);

    expect(r.status).toBe("AWAITING_APPROVAL");
    const timeouts = store.runs.filter((x) => x.status === "TIMEOUT");
    // T1 e T2 rodam; 3 tentativas cada.
    expect(timeouts).toHaveLength(6);
    const [blocked] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(blocked.kind).toBe("BLOCKED");
    const tasks = await store.listTasks(m.id);
    expect(tasks.filter((t) => t.status === "FAILED").map((t) => t.key).sort()).toEqual(["T1", "T2"]);
  });

  it("permissão negada: agente sem a ferramenta não executa", async () => {
    const { store, orch } = setup();
    store.patchAgent("leo", { tools: ["read_docs"] }); // remove web_search do Leo
    const m = await orch.createMission(missionInput);
    await orch.runMission(m.id);
    expect(store.events.some((e) => e.type === "PERMISSION_DENIED")).toBe(true);
    const t1 = (await store.listTasks(m.id)).find((t) => t.key === "T1")!;
    expect(t1.status).toBe("FAILED");
    expect(store.runs.some((r) => r.taskId === t1.id)).toBe(false);
  });

  it("agente com autonomia baixa pede aprovação até para ferramenta comum", async () => {
    const { store, orch } = setup();
    store.patchAgent("leo", { autonomy: "LOW" });
    const m = await orch.createMission(missionInput);
    await orch.runMission(m.id);
    const pending = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(pending.some((p) => p.kind === "SENSITIVE_ACTION" && p.title.includes("Leo"))).toBe(true);
  });

  it("runMission concorrente reaproveita a mesma execução", async () => {
    const { orch } = setup();
    const m = await orch.createMission(missionInput);
    const [a, b] = await Promise.all([orch.runMission(m.id), orch.runMission(m.id)]);
    expect(a).toBe(b);
  });
});
