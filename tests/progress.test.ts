import { afterEach, describe, expect, it } from "vitest";
import { Orchestrator } from "@/orchestrator/engine";
import { isRepeat, limitOptions, pickOption, safePatch, signature } from "@/orchestrator/progress";
import { clip } from "@/orchestrator/prompts";
import { tokensByStage } from "@/lib/performance";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";
import type { LLMProvider, LLMRequest, LLMResponse } from "@/providers/types";
import type { MissionRecord } from "@/domain/types";

const input = { title: "Criar uma página web", objective: "Criar uma página web simples", costLimitUsd: 5 };

/** Provedor que planeja com o mock, mas responde execução/revisão como o teste mandar. */
function scripted(opts: { execute?: (n: number) => string; review?: (n: number) => string; hang?: boolean }): LLMProvider {
  const mock = new MockProvider({ latencyMs: 0 });
  let e = 0;
  let r = 0;
  return {
    id: "test",
    isMock: true,
    defaultModel: "mock-1",
    async complete(req: LLMRequest): Promise<LLMResponse> {
      if (req.purpose === "execute") {
        if (opts.hang) return new Promise(() => {});
        if (opts.execute) return { text: opts.execute(++e), model: "mock-1", inputTokens: 10, outputTokens: 10, costUsd: 0 };
      }
      if (req.purpose === "review" && opts.review) return { text: opts.review(++r), model: "mock-1", inputTokens: 10, outputTokens: 10, costUsd: 0 };
      return mock.complete(req);
    },
  };
}

function setup(provider: LLMProvider = new MockProvider({ latencyMs: 0, rejectFirstAttemptOfTask: null }), taskTimeoutMs = 2_000) {
  const store = new MemoryStore();
  return { store, orch: new Orchestrator(store, provider, { taskTimeoutMs }) };
}

const pending = async (store: MemoryStore, missionId: string) => (await store.listApprovals({ missionId, status: "PENDING" }))[0];

afterEach(() => {
  delete process.env.MISSION_NO_PROGRESS_WAVES;
});

describe("assinatura e repetição", () => {
  it("ignora caixa, espaços e número de tentativa/rodada", () => {
    expect(signature("Falta o  botão (tentativa 2/3)")).toBe(signature("falta o botão (tentativa 3/3)"));
    expect(isRepeat("Ajuste A", "ajuste a")).toBe(true);
    expect(isRepeat("Ajuste A", "Ajuste B")).toBe(false);
    expect(isRepeat(null, "x")).toBe(false);
  });

  it("clip corta o meio e mantém começo e fim", () => {
    const s = "A".repeat(5000) + "FIM";
    const c = clip(s, 1000);
    expect(c.length).toBeLessThan(1100);
    expect(c.startsWith("AAA")).toBe(true);
    expect(c.endsWith("FIM")).toBe(true);
    expect(c).toContain("omitidos");
  });
});

describe("opções de limite: sempre um valor fechado", () => {
  const m = { iterations: 12, maxIterations: 12, calls: 37, maxCalls: 40, maxCallsPerAgent: 15, inputTokens: 0, outputTokens: 0, modelMs: 0, totalCostUsd: 0, costLimitUsd: 1, totalTokens: 0, tokenLimit: 200_000 } as MissionRecord;

  it("iterações: +5/+10 e o teto de chamadas fica em chamadas atuais + 10/+20", () => {
    const [small, large] = limitOptions("ITERATION_LIMIT", m);
    expect(small.label).toBe("+5 iterações e até +10 chamadas");
    expect(small.patch).toMatchObject({ maxIterations: 17, maxCalls: 47 });
    expect(large.label).toBe("+10 iterações e até +20 chamadas");
    expect(large.patch).toMatchObject({ maxIterations: 22, maxCalls: 57 });
  });

  it("com folga no teto de chamadas, mantém o teto configurado e diz quanto resta", () => {
    const [small] = limitOptions("ITERATION_LIMIT", { ...m, calls: 10, maxCalls: 40 });
    expect(small.label).toBe("+5 iterações e teto de chamadas mantido em 40 (restam 30)");
    expect(small.patch.maxCalls).toBeUndefined();
  });

  it("opção desconhecida cai na pequena; patch só aceita números positivos dos campos conhecidos", () => {
    const opts = limitOptions("ITERATION_LIMIT", m);
    expect(pickOption(opts, "infinito")?.key).toBe("small");
    expect(pickOption([], "small")).toBeNull();
    expect(safePatch({ maxCalls: Number.POSITIVE_INFINITY, maxIterations: -1, maxMinutes: 5, ...({ status: "COMPLETED" } as object) } as never)).toEqual({ maxMinutes: 5 });
  });

  it("aprovar aplica exatamente a opção escolhida e registra o que foi liberado", async () => {
    const { store, orch } = setup();
    const mission = await orch.createMission({ ...input, maxIterations: 1 });
    await orch.runMission(mission.id);
    const a = await pending(store, mission.id);
    expect(a.kind).toBe("ITERATION_LIMIT");
    expect(a.reason).toContain("+5 iterações e ");
    expect(a.reason).toContain("Uma iteração é uma onda");
    expect(a.payload?.partial).toMatchObject({ totalTasks: 5 });
    const before = (await store.getMission(mission.id))!;
    const d = await orch.decideApproval(a.id, "APPROVED", undefined, "dono@x.com", { option: "large" });
    expect(d.resume).toBe(true);
    const after = (await store.getMission(mission.id))!;
    expect(after.maxIterations).toBe(before.iterations + 10);
    // Com folga no teto, ele é mantido (nunca reduz o que foi configurado); sem folga, vira chamadas + 20.
    expect(after.maxCalls).toBe(before.maxCalls - before.calls >= 20 ? before.maxCalls : before.calls + 20);
    expect(d.approval.decisionNote).toContain("Liberado: +10 iterações e ");
    expect(store.events.some((e) => e.type === "LIMIT_RAISED")).toBe(true);
  });

  it("recusar encerra a missão mantendo o trabalho parcial", async () => {
    const { store, orch } = setup();
    const mission = await orch.createMission({ ...input, maxIterations: 2 });
    await orch.runMission(mission.id);
    const a = await pending(store, mission.id);
    const d = await orch.decideApproval(a.id, "REJECTED", undefined, "dono@x.com");
    expect(d.mission.status).toBe("CANCELLED");
    expect(d.mission.lastError).toMatch(/entrega parcial/);
    // Histórico preservado: o que foi concluído continua concluído.
    expect((await store.listTasks(mission.id)).some((t) => t.status === "DONE")).toBe(true);
  });
});

describe("detecção de falta de progresso (antes do teto)", () => {
  it("mesma entrega e mesma devolução da revisão: pausa com opções e orientação", async () => {
    const provider = scripted({ execute: () => "Página com título.", review: () => JSON.stringify({ approved: false, notes: "Falta o botão de contato." }) });
    const { store, orch } = setup(provider);
    const mission = await orch.createMission(input);
    const r = await orch.runMission(mission.id);
    expect(r.status).toBe("AWAITING_APPROVAL");
    const a = await pending(store, mission.id);
    expect(a.kind).toBe("NO_PROGRESS");
    expect(a.reason).toMatch(/andando em círculo/);
    // Parou bem antes dos tetos.
    expect(r.iterations).toBeLessThan(r.maxIterations);
    expect(r.calls).toBeLessThan(r.maxCalls);
    const stuck = (a.payload?.stuckTasks as string[]) ?? [];
    expect(stuck.length).toBeGreaterThan(0);

    await orch.decideApproval(a.id, "APPROVED", "Inclua um <button> de contato no rodapé", "dono@x.com", { option: "small" });
    const t = (await store.getTask(stuck[0]))!;
    expect(t.status).toBe("TODO");
    expect(t.stallCount).toBe(0);
    expect(t.attempts).toBe(t.maxAttempts - 1); // exatamente 1 tentativa a mais
    expect(t.reviewNotes).toContain("Orientação do usuário: Inclua um <button>");
  });

  it("várias iterações sem nenhuma tarefa concluída pausam antes de esgotar as tentativas", async () => {
    process.env.MISSION_NO_PROGRESS_WAVES = "2";
    let n = 0;
    const provider = scripted({ execute: (i) => `versão ${i}`, review: () => JSON.stringify({ approved: false, notes: `ajuste diferente ${++n}` }) });
    const { store, orch } = setup(provider);
    const mission = await orch.createMission(input);
    const r = await orch.runMission(mission.id);
    const a = await pending(store, mission.id);
    expect(a.kind).toBe("NO_PROGRESS");
    expect(a.reason).toMatch(/2 iterações seguidas sem nenhuma tarefa concluída/);
    expect(r.iterations).toBe(2);
    expect((await store.listTasks(mission.id)).some((t) => t.status === "FAILED")).toBe(false);
  });

  it("travou de novo pelo mesmo motivo depois de liberar mais tentativas: sem progresso, não outro BLOCKED", async () => {
    const { store, orch } = setup(scripted({ hang: true }), 20);
    const mission = await orch.createMission(input);
    await orch.runMission(mission.id);
    const b = await pending(store, mission.id);
    expect(b.kind).toBe("BLOCKED");
    expect(b.reason).toMatch(/Mais 1 tentativa para 2 tarefa\(s\) com falha: /);
    await orch.decideApproval(b.id, "APPROVED", undefined, "dono@x.com", { option: "small" });
    // só 1 tentativa extra por tarefa
    expect((await store.listTasks(mission.id)).filter((t) => t.status === "TODO" && t.attempts === t.maxAttempts - 1)).toHaveLength(2);
    await orch.runMission(mission.id);
    const again = await pending(store, mission.id);
    expect(again.kind).toBe("NO_PROGRESS");
    expect(again.reason).toMatch(/mesmo motivo/);
  });
});

describe("tokens por agente e etapa", () => {
  it("ordena do mais caro e marca a etapa mais cara", () => {
    const rows = tokensByStage(
      [
        { agentSlug: "kai", purpose: "execute", inputTokens: 900, outputTokens: 100, status: "SUCCESS" },
        { agentSlug: "vera", purpose: "review", inputTokens: 200, outputTokens: 50, status: "SUCCESS" },
        { agentSlug: "kai", purpose: "execute", inputTokens: 500, outputTokens: 0, status: "ERROR" },
        { agentSlug: "kai", purpose: "execute", inputTokens: 999, outputTokens: 0, status: "BLOCKED" },
      ],
      new Map([["kai", "Kai"]]),
    );
    expect(rows[0]).toMatchObject({ agent: "Kai", label: "Execução de tarefas", calls: 2, tokens: 1500, top: true });
    expect(rows[1].top).toBe(false);
    expect(rows[0].share).toBeCloseTo(85.7, 1);
  });
});
