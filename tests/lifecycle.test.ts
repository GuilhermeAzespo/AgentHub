import { describe, expect, it } from "vitest";
import { canTransitionMission, canTransitionTask, deliveryChecklist, deriveMissionLife, type DeliveryFacts } from "@/domain/lifecycle";
import { Orchestrator, RUNNER_ID } from "@/orchestrator/engine";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";

const NOW = new Date("2026-12-23T15:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const STALE = 3 * 60_000;

function setup() {
  const store = new MemoryStore();
  const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0, rejectFirstAttemptOfTask: null }), { taskTimeoutMs: 2_000 });
  return { store, orch };
}
const input = { title: "Lançar landing page", objective: "Criar um site simples", costLimitUsd: 5 };

describe("transições", () => {
  it("tarefa e missão só seguem caminhos válidos", () => {
    expect(canTransitionTask("TODO", "IN_PROGRESS")).toBe(true);
    expect(canTransitionTask("DONE", "TODO")).toBe(false);
    expect(canTransitionTask("CANCELLED", "IN_PROGRESS")).toBe(false);
    expect(canTransitionMission("RUNNING", "PAUSED")).toBe(true);
    expect(canTransitionMission("COMPLETED", "RUNNING")).toBe(false);
    expect(canTransitionMission("FAILED", "RUNNING")).toBe(false);
  });
});

describe("estado real da missão (deriveMissionLife)", () => {
  const base = { pending: [], tasks: [{ status: "IN_PROGRESS" as const }], stage: "Kai executando T2" };

  it("executando sem heartbeat recente é TRAVADA, com retomar/cancelar", () => {
    const l = deriveMissionLife({ ...base, status: "RUNNING", heartbeatAt: ago(10 * 60_000) }, NOW, STALE);
    expect(l.key).toBe("stalled");
    expect(l.detail).toContain("Kai executando T2");
    expect(l.actions).toEqual(["resume", "cancel"]);
  });

  it("executando com worker vivo (heartbeat recente ou neste processo) é executando", () => {
    expect(deriveMissionLife({ ...base, status: "RUNNING", heartbeatAt: ago(20_000) }, NOW, STALE).key).toBe("running");
    expect(deriveMissionLife({ ...base, status: "RUNNING", heartbeatAt: ago(60 * 60_000), runningHere: true }, NOW, STALE).key).toBe("running");
  });

  it("limite pendente mostra pausa por limite e preserva a entrega parcial", () => {
    const l = deriveMissionLife({ ...base, status: "AWAITING_APPROVAL", pending: ["ITERATION_LIMIT"], workspace: { status: "IN_PROGRESS", changes: 9, commits: 10 } }, NOW, STALE);
    expect(l.key).toBe("paused_limit");
    expect(l.detail).toContain("9 arquivo(s), 10 commit(s)");
  });

  it("aguardando aprovação sem nenhuma pendente é inconsistente e oferece retomar", () => {
    const l = deriveMissionLife({ ...base, status: "AWAITING_APPROVAL" }, NOW, STALE);
    expect(l.key).toBe("interrupted");
    expect(l.actions).toContain("resume");
  });

  it("pausada por cota mostra o horário de retomada; pausada com falhas oferece reenfileirar", () => {
    expect(deriveMissionLife({ ...base, status: "PAUSED", resumeAt: ago(-60_000), waitReason: "Cota" }, NOW, STALE).key).toBe("paused_quota");
    const l = deriveMissionLife({ ...base, tasks: [{ status: "FAILED" }], status: "PAUSED", waitReason: "Interrompida: o servidor reiniciou" }, NOW, STALE);
    expect(l.key).toBe("interrupted");
    expect(l.actions).toContain("requeue");
  });

  it("falha mantém o erro real e a entrega parcial", () => {
    const l = deriveMissionLife({ ...base, status: "FAILED", lastError: "Provedor recusou", workspace: { status: "IN_PROGRESS", changes: 2, commits: 1 } }, NOW, STALE);
    expect(l.key).toBe("failed");
    expect(l.detail).toContain("Provedor recusou");
    expect(l.detail).toContain("entrega parcial");
  });

  it("merge pendente = entregue aguardando merge", () => {
    expect(deriveMissionLife({ ...base, status: "AWAITING_APPROVAL", pending: ["MERGE"] }, NOW, STALE).key).toBe("delivered");
  });
});

describe("critério de conclusão da entrega", () => {
  const facts: DeliveryFacts = {
    changes: 0,
    commits: 0,
    tests: [],
    reviewApproved: null,
    security: null,
    pr: null,
    merged: false,
    awaitingMerge: false,
  };

  it("entrega vazia diz que falta conteúdo", () => {
    const c = deliveryChecklist(facts);
    expect(c.complete).toBe(false);
    expect(c.missing?.key).toBe("files");
  });

  it("9 arquivos e 10 commits sem PR: o que falta é o próximo passo real", () => {
    const c = deliveryChecklist({ ...facts, changes: 9, commits: 10, tests: [{ status: "PASSED" }], reviewApproved: true, security: "passed" });
    expect(c.missing?.key).toBe("pr");
  });

  it("PR indisponível com motivo conta; só termina com a aprovação humana", () => {
    const c = deliveryChecklist({ ...facts, changes: 1, commits: 1, tests: [{ status: "PASSED" }], reviewApproved: true, security: "passed", prUnavailable: "projeto novo", awaitingMerge: true });
    expect(c.missing?.key).toBe("approval");
    expect(c.missing?.note).toBe("aguardando você");
    expect(deliveryChecklist({ ...facts, changes: 1, commits: 1, tests: [{ status: "PASSED" }], reviewApproved: true, security: "passed", prUnavailable: "x", merged: true }).complete).toBe(true);
  });

  it("testes que falharam e portão bloqueado aparecem como pendentes", () => {
    const c = deliveryChecklist({ ...facts, changes: 1, commits: 1, tests: [{ status: "FAILED" }], reviewApproved: true, security: "blocked" });
    expect(c.missing?.key).toBe("tests");
    expect(c.steps.find((s) => s.key === "security")?.done).toBe(false);
  });
});

describe("worker: reivindicação, órfãs, cancelar e reenfileirar", () => {
  it("claim é idempotente: o segundo worker não pega a mesma tarefa", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(input);
    await orch.runMission(m.id); // cria as tarefas (pausa em T5)
    const t5 = (await store.listTasks(m.id)).find((t) => t.key === "T5")!;
    await store.updateTask(t5.id, { status: "TODO" });
    const a = await store.claimTask(t5.id, "worker-a", 1);
    const b = await store.claimTask(t5.id, "worker-b", 1);
    expect(a?.claimedBy).toBe("worker-a");
    expect(a?.status).toBe("IN_PROGRESS");
    expect(b).toBeNull();
  });

  it("não roda a missão se outro worker vivo está com ela", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(input);
    await store.updateMission(m.id, { status: "RUNNING", runnerId: "outra-replica:1", heartbeatAt: new Date() });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("RUNNING");
    expect(await store.listTasks(m.id)).toHaveLength(0);
  });

  it("após reinício: tarefa 'Fazendo' de worker morto volta para a fila e a missão conclui", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(input);
    await orch.runMission(m.id);
    const [approval] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    await orch.decideApproval(approval.id, "APPROVED");
    const t5 = (await store.listTasks(m.id)).find((t) => t.key === "T5")!;
    const old = new Date(Date.now() - 60 * 60_000);
    // Estado deixado por um processo que morreu no meio da tarefa.
    await store.updateTask(t5.id, { status: "IN_PROGRESS", claimedBy: "morto:1", heartbeatAt: old });
    await store.updateMission(m.id, { status: "RUNNING", runnerId: "morto:1", heartbeatAt: old });

    const r = await orch.runMission(m.id);
    expect(r.status).toBe("COMPLETED");
    expect(store.events.some((e) => e.type === "TASK_REQUEUED" && e.taskId === t5.id)).toBe(true);
    const done = (await store.listTasks(m.id)).find((t) => t.key === "T5")!;
    expect(done.status).toBe("DONE");
    expect(done.claimedBy).toBe(RUNNER_ID);
    // Ao terminar, o worker larga a missão: nada fica "executando" sem dono.
    expect((await store.getMission(m.id))!.runnerId).toBeNull();
  });

  it("cancelar fecha tarefas abertas e aprovações pendentes, com motivo", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(input);
    await orch.runMission(m.id);
    const r = await orch.cancelMission(m.id, "usuario@teste.local");
    expect(r.status).toBe("CANCELLED");
    expect(r.lastError).toContain("usuario@teste.local");
    const tasks = await store.listTasks(m.id);
    expect(tasks.some((t) => ["TODO", "IN_PROGRESS", "IN_REVIEW", "AWAITING_APPROVAL"].includes(t.status))).toBe(false);
    expect(await store.listApprovals({ missionId: m.id, status: "PENDING" })).toHaveLength(0);
    expect(store.events.some((e) => e.type === "MISSION_CANCELLED")).toBe(true);
    await expect(orch.cancelMission(m.id, "x")).rejects.toThrow();
  });

  it("reenfileirar devolve tarefas com falha para a fila e deixa a missão pronta para retomar", async () => {
    const { store, orch } = setup();
    const m = await orch.createMission(input);
    await orch.runMission(m.id);
    const t1 = (await store.listTasks(m.id)).find((t) => t.key === "T1")!;
    await store.updateTask(t1.id, { status: "FAILED", attempts: 3 });
    await store.updateMission(m.id, { status: "PAUSED", waitReason: "falhou" });
    const { requeued } = await orch.requeueMission(m.id, "usuario@teste.local");
    expect(requeued).toBe(1);
    const again = (await store.listTasks(m.id)).find((t) => t.key === "T1")!;
    expect(again.status).toBe("TODO");
    expect(again.attempts).toBe(0);
    const mm = (await store.getMission(m.id))!;
    expect(mm.status).toBe("PAUSED");
    expect(mm.waitReason).toBeNull();
  });
});
