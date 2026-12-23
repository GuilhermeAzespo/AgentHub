// Divisão entre hosts sem banco: reivindicação no Store em memória, orquestrador
// que não roda missão de outro worker vivo e para quando outro host assume,
// configuração do worker, estado na tela e sincronização dos breakers.
import { describe, expect, it } from "vitest";
import { Orchestrator, RUNNER_ID } from "@/orchestrator/engine";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";
import type { LLMProvider, LLMRequest, LLMResponse } from "@/providers/types";
import { workerConfig, workerStaleMs } from "@/cluster/queue";
import { runnerHost } from "@/cluster/identity";
import { deriveMissionLife, hostOfRunner } from "@/domain/lifecycle";
import { syncBreakers } from "@/lib/llm-jobs";
import { ProviderRegistry } from "@/providers/control";

const input = { title: "Missão de teste", objective: "Testar a divisão entre hosts", costLimitUsd: 5 };

describe("Store em memória: reivindicação e sinal de vida", () => {
  it("só um dono vivo; dono sem sinal perde; heartbeat/release de outro não mexem", async () => {
    const store = new MemoryStore();
    const m = await store.createMission({ ...input, context: "", deadline: null, autonomy: "SUPERVISED", tokenLimit: 1000, maxIterations: 5, provider: "mock", sensitive: false } as never);
    expect(await store.claimMission(m.id, "a:1:x", 60_000)).not.toBeNull();
    expect(await store.claimMission(m.id, "b:2:y", 60_000)).toBeNull();
    expect(await store.heartbeat(m.id, "b:2:y")).toBe(false);
    await store.releaseMission(m.id, "b:2:y");
    expect((await store.getMission(m.id))!.runnerId).toBe("a:1:x");
    await store.updateMission(m.id, { heartbeatAt: new Date(Date.now() - 120_000) });
    expect(await store.claimMission(m.id, "b:2:y", 60_000)).not.toBeNull();
    expect(await store.heartbeat(m.id, "b:2:y")).toBe(true);
    await store.updateMission(m.id, { status: "COMPLETED" });
    expect(await store.claimMission(m.id, "c:3:z", 1)).toBeNull();
  });
});

describe("orquestrador entre hosts", () => {
  it("missão com outro worker vivo não roda aqui (nada é planejado nem chamado)", async () => {
    const store = new MemoryStore();
    const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 });
    const m = await orch.createMission(input);
    await store.updateMission(m.id, { runnerId: "outro-host:9:abc", heartbeatAt: new Date() });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("DRAFT");
    expect(await store.listTasks(m.id)).toHaveLength(0);
    expect(store.runs).toHaveLength(0);
    expect((await store.getMission(m.id))!.runnerId).toBe("outro-host:9:abc");
  });

  it("missão parada de um host morto é assumida e concluída aqui, tirando-a da fila", async () => {
    const store = new MemoryStore();
    const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 });
    const m = await orch.createMission(input);
    await store.updateMission(m.id, { runnerId: "morto:1:abc", heartbeatAt: new Date(Date.now() - 3_600_000), queuedAt: new Date() });
    const r = await orch.runMission(m.id);
    expect(["AWAITING_APPROVAL", "COMPLETED"]).toContain(r.status);
    const after = (await store.getMission(m.id))!;
    expect(after.queuedAt).toBeNull();
    // terminou a etapa e largou a missão
    expect(after.runnerId).toBeNull();
  });

  it("se outro host assume no meio, este para na próxima etapa sem encerrar nem largar a missão do outro", async () => {
    const store = new MemoryStore();
    const mock = new MockProvider({ latencyMs: 0 });
    let missionId = "";
    let flipped = false;
    const provider: LLMProvider = {
      id: "test",
      isMock: true,
      defaultModel: "mock-1",
      async complete(req: LLMRequest): Promise<LLMResponse> {
        if (req.purpose === "execute" && !flipped) {
          flipped = true;
          // Simula: este host ficou sem sinal e outro reivindicou a missão.
          await store.updateMission(missionId, { runnerId: "outro-host:7:def", heartbeatAt: new Date() });
        }
        return mock.complete(req);
      },
    };
    const orch = new Orchestrator(store, provider, { taskTimeoutMs: 2_000 });
    const m = await orch.createMission(input);
    missionId = m.id;
    const r = await orch.runMission(m.id);
    expect(flipped).toBe(true);
    expect(r.status).toBe("RUNNING"); // não concluiu nem falhou: o outro host segue
    const after = (await store.getMission(m.id))!;
    expect(after.runnerId).toBe("outro-host:7:def");
    expect(after.status).toBe("RUNNING");
    expect(store.events.some((e) => e.type === "MISSION_COMPLETED")).toBe(false);
  });

  it("pausar tira da fila; reenfileirar recusa missão rodando em outro worker", async () => {
    const store = new MemoryStore();
    const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 });
    const m = await orch.createMission(input);
    await store.updateMission(m.id, { status: "PAUSED", queuedAt: new Date() });
    await store.updateMission(m.id, { status: "RUNNING" });
    const p = await orch.pauseByUser(m.id, "eu@teste");
    expect(p.queuedAt).toBeNull();
    await store.updateMission(m.id, { runnerId: "outro-host:1:x", heartbeatAt: new Date() });
    await expect(orch.requeueMission(m.id, "eu@teste")).rejects.toThrow(/outro worker/);
  });
});

describe("configuração e identidade do worker", () => {
  it("padrões seguros e limites", () => {
    expect(workerConfig({})).toEqual({ enabled: true, concurrency: 3, pollMs: 5_000, maxRecoveries: 2 });
    expect(workerConfig({ MISSION_WORKER_ENABLED: "false" }).enabled).toBe(false);
    expect(workerConfig({ MISSION_WORKER_CONCURRENCY: "999", MISSION_QUEUE_POLL_MS: "10", MISSION_AUTO_RECOVERIES: "-3" })).toMatchObject({ concurrency: 20, pollMs: 1_000, maxRecoveries: 0 });
    expect(workerConfig({ MISSION_WORKER_CONCURRENCY: "abc" }).concurrency).toBe(3);
    expect(workerStaleMs(workerConfig({}))).toBe(30_000);
  });

  it("host a partir do runnerId", () => {
    expect(hostOfRunner("web-2:123:ab12cd")).toBe("web-2");
    expect(hostOfRunner("srv:x:1:ab")).toBe("srv:x");
    expect(hostOfRunner(null)).toBeNull();
    expect(runnerHost(RUNNER_ID)).toBeTruthy();
    expect(RUNNER_ID.split(":").length).toBeGreaterThanOrEqual(3);
  });
});

describe("estado na tela", () => {
  const base = { pending: [], tasks: [] };
  it("na fila: mostra desde quando e não oferece 'retomar' de novo", () => {
    const l = deriveMissionLife({ ...base, status: "PAUSED", queuedAt: new Date("2026-12-23T15:00:00Z"), waitReason: null });
    expect(l.key).toBe("queued");
    expect(l.detail).toContain("Na fila desde 12:00");
    expect(l.actions).toEqual(["cancel"]);
    const draft = deriveMissionLife({ ...base, status: "DRAFT", queuedAt: new Date() });
    expect(draft.key).toBe("queued");
  });
  it("retomada automática: motivo da queda + fila", () => {
    const l = deriveMissionLife({ ...base, status: "PAUSED", queuedAt: new Date(), waitReason: "Travada: nenhum sinal do worker em web-1. Retomando automaticamente em outro worker (retomada 1 de 2)." });
    expect(l.label).toBe("Na fila");
    expect(l.detail).toContain("web-1");
  });
  it("cota com horário manda mais que a fila", () => {
    const l = deriveMissionLife({ ...base, status: "PAUSED", queuedAt: new Date(), resumeAt: new Date(Date.now() + 60_000), waitReason: "cota" });
    expect(l.key).toBe("paused_quota");
  });
  it("executando mostra o host do worker", () => {
    const l = deriveMissionLife({ ...base, status: "RUNNING", heartbeatAt: new Date(), runnerId: "web-3:44:zz" });
    expect(l.key).toBe("running");
    expect(l.host).toBe("web-3");
  });
});

describe("breakers sincronizados entre hosts", () => {
  it("cota vista por outro host abre aqui; 'ok' mais novo libera; configuração não é copiada", () => {
    let t = 1_000_000;
    const reg = new ProviderRegistry(() => t);
    const rows = [
      { provider: "gemini", status: "quota", cooldownUntil: new Date(t + 3_600_000), breakerReason: "cota diária", lastError: null, lastOkAt: null },
      { provider: "groq", status: "misconfigured", cooldownUntil: null, breakerReason: "chave inválida", lastError: null, lastOkAt: null },
    ];
    expect(syncBreakers(rows, reg, t)).toEqual({ opened: 1, released: 0 });
    expect(reg.state("gemini")?.kind).toBe("quota");
    expect(reg.state("groq")).toBeNull();
    // Mesma informação de novo: não reabre.
    expect(syncBreakers(rows, reg, t).opened).toBe(0);

    // Outro host conseguiu chamar depois que o breaker abriu aqui → libera.
    t += 10_000;
    expect(syncBreakers([{ provider: "gemini", status: "ok", cooldownUntil: null, breakerReason: null, lastError: null, lastOkAt: new Date(t) }], reg, t)).toEqual({ opened: 0, released: 1 });
    expect(reg.state("gemini")).toBeNull();

    // "ok" antigo (anterior ao breaker local) não libera um breaker recém-aberto aqui.
    reg.open("groq", 60_000, "quota", "cota");
    expect(syncBreakers([{ provider: "groq", status: "ok", cooldownUntil: null, breakerReason: null, lastError: null, lastOkAt: new Date(t - 5_000) }], reg, t).released).toBe(0);
    expect(reg.state("groq")?.kind).toBe("quota");
  });
});
