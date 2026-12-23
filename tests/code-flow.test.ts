// Fluxo da entrega de código no orquestrador, com uma entrega em memória
// (a implementação real usa Prisma + disco + GitHub e é validada no smoke test).
import { describe, expect, it } from "vitest";
import { Orchestrator } from "@/orchestrator/engine";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";
import { parseAgentOutput } from "@/code/blocks";
import type { AppliedOutput, CheckResult, CodeDeliveryPort, DeliveryStatus, PreparedDelivery, ReviewInput, WorkspaceInfo } from "@/code/port";

class FakeCode implements CodeDeliveryPort {
  ws = new Map<string, WorkspaceInfo>();
  files = new Map<string, string>();
  commits: { message: string; files: string[]; agent: string }[] = [];
  reviews: ReviewInput[] = [];
  checkRounds: number[] = [];
  /** rodadas (1-based) em que os testes falham */
  failRounds = new Set<number>();
  merged: { acceptRisk: boolean }[] = [];
  rejected = 0;
  changes: string[] = [];

  async getWorkspace(missionId: string) {
    return this.ws.get(missionId) ?? null;
  }
  async projectFiles() {
    return [...this.files.keys()];
  }
  async applyTaskOutput(p: { missionId: string; agent: { name: string }; output: string; fallbackMessage: string }): Promise<AppliedOutput> {
    const parsed = parseAgentOutput(p.output);
    for (const w of parsed.writes) this.files.set(w.path, w.content);
    for (const d of parsed.deletes) this.files.delete(d);
    const files = [...parsed.writes.map((w) => w.path), ...parsed.deletes];
    if (files.length) this.commits.push({ message: parsed.commitMessage ?? p.fallbackMessage, files, agent: p.agent.name });
    return { report: parsed.text, files, rejected: [], commitSha: files.length ? "abc" : null };
  }
  async runChecks(p: { round: number }): Promise<CheckResult> {
    this.checkRounds.push(p.round);
    const fail = this.failRounds.has(p.round);
    return {
      runs: [{ command: "npm test", status: fail ? "FAILED" : "PASSED", summary: fail ? "1 falhou" : "ok" }],
      failed: fail,
      passing: !fail,
    };
  }
  async reviewMaterial() {
    return { patch: "", files: [...this.files.keys()], additions: 1, deletions: 0 };
  }
  async recordReview(r: ReviewInput) {
    this.reviews.push(r);
  }
  async setStatus(missionId: string, status: DeliveryStatus, extra: { reviewRounds?: number } = {}) {
    const w = this.ws.get(missionId)!;
    this.ws.set(missionId, { ...w, status, reviewRounds: extra.reviewRounds ?? w.reviewRounds });
  }
  async prepareDelivery(p: { missionId: string }): Promise<PreparedDelivery> {
    await this.setStatus(p.missionId, "AWAITING_APPROVAL");
    const passing = !this.failRounds.has(this.checkRounds[this.checkRounds.length - 1]);
    return { blocked: null, testsPassing: passing, prAvailable: false, prUnavailableReason: "Projeto novo" };
  }
  async merge(p: { missionId: string; acceptRisk: boolean }) {
    this.merged.push({ acceptRisk: p.acceptRisk });
    await this.setStatus(p.missionId, "MERGED");
    return { detail: "ok" };
  }
  async reject(p: { missionId: string }) {
    this.rejected++;
    await this.setStatus(p.missionId, "REJECTED");
  }
  async requestChanges(p: { missionId: string; note: string }) {
    this.changes.push(p.note);
    await this.setStatus(p.missionId, "IN_PROGRESS");
  }
}

async function setup() {
  const store = new MemoryStore();
  const code = new FakeCode();
  const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 }, code);
  const m = await orch.createMission({ title: "Landing page", objective: "Criar a landing page com formulário", costLimitUsd: 5 });
  code.ws.set(m.id, { id: "ws", status: "IN_PROGRESS", reviewRounds: 0, isSimulated: true, branch: "agenthub/missao-x-landing" });
  return { store, code, orch, m };
}

const pendingMerge = async (store: MemoryStore, missionId: string) =>
  (await store.listApprovals({ missionId, status: "PENDING" })).find((a) => a.kind === "MERGE");

describe("entrega de código no orquestrador", () => {
  it("agentes entregam arquivos, Vera revisa com testes e a missão espera o MERGE", async () => {
    const { store, code, orch, m } = await setup();
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL");

    const tasks = await store.listTasks(m.id);
    expect(tasks.map((t) => t.key)).toEqual(["T1", "T2", "T3", "T4", "T5"]);
    expect(tasks.every((t) => t.status === "DONE")).toBe(true);
    // nada de ação sensível (send_message) numa missão de código
    expect(tasks.some((t) => t.toolSlug === "send_message")).toBe(false);

    // arquivos dos agentes foram para o workspace, com commits por agente
    expect(code.files.has("index.html")).toBe(true);
    expect(code.files.has("tests/validate.test.mjs")).toBe(true); // 2ª tentativa do Kai, após a revisão
    expect(new Set(code.commits.map((c) => c.agent))).toEqual(new Set(["Leo", "Sofia", "Kai", "Mia", "Otto"]));
    // a tarefa guarda o relatório, não os blocos de arquivo
    expect(tasks.find((t) => t.key === "T3")!.output).not.toContain("<<<ARQUIVO");

    expect(code.reviews).toHaveLength(1);
    expect(code.reviews[0].approved).toBe(true);
    const ap = await pendingMerge(store, m.id);
    expect(ap?.payload?.testsPassing).toBe(true);
    expect(code.ws.get(m.id)!.status).toBe("AWAITING_APPROVAL");

    const d = await orch.decideApproval(ap!.id, "APPROVED", "ok", "dono@x.com", { action: "merge" });
    expect(d.mission.status).toBe("COMPLETED");
    expect(d.resume).toBe(false);
    expect(code.merged).toEqual([{ acceptRisk: false }]);
  });

  it("teste falhando: Vera devolve para o Kai, que corrige, e só então vai para aprovação", async () => {
    const { store, code, orch, m } = await setup();
    code.failRounds.add(1);
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL");
    expect(code.checkRounds).toEqual([1, 2]);
    expect(code.reviews.map((x) => x.approved)).toEqual([false, true]);
    const fix = (await store.listTasks(m.id)).find((t) => t.key === "F1")!;
    expect(fix.assigneeId).toBe("agent_kai");
    expect(fix.status).toBe("DONE");
    expect(fix.description).toMatch(/npm test/);
    expect((await pendingMerge(store, m.id))?.payload?.testsPassing).toBe(true);
  });

  it("merge com testes falhando exige aceite explícito do risco", async () => {
    const { store, code, orch, m } = await setup();
    code.failRounds = new Set([1, 2, 3]); // nunca passa
    await orch.runMission(m.id);
    // Rodada 2 pede os mesmos ajustes da 1: pausa por falta de progresso, antes de gastar mais.
    const [np] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(np.kind).toBe("NO_PROGRESS");
    expect(code.checkRounds).toEqual([1, 2]);
    await orch.decideApproval(np.id, "APPROVED", "Rode os testes localmente antes de entregar", "dono@x.com", { option: "small" });
    await orch.runMission(m.id);
    // Depois da 3ª rodada a decisão é do usuário, com os riscos à vista.
    const ap = (await pendingMerge(store, m.id))!;
    expect(ap.payload?.testsPassing).toBe(false);
    await expect(orch.decideApproval(ap.id, "APPROVED", undefined, "dono@x.com", { action: "merge" })).rejects.toThrow(/aceite do risco/);
    expect((await store.getApproval(ap.id))!.status).toBe("PENDING");
    const d = await orch.decideApproval(ap.id, "APPROVED", undefined, "dono@x.com", { action: "merge", acceptRisk: true });
    expect(d.mission.status).toBe("COMPLETED");
    expect(code.merged).toEqual([{ acceptRisk: true }]);
    expect((await store.getApproval(ap.id))!.decisionNote).toMatch(/Risco aceito/);
  });

  it("pedir ajustes vira tarefa para o Kai e a entrega volta para aprovação", async () => {
    const { store, code, orch, m } = await setup();
    await orch.runMission(m.id);
    const ap = (await pendingMerge(store, m.id))!;
    await expect(orch.decideApproval(ap.id, "REJECTED", "", "dono@x.com", { action: "changes" })).rejects.toThrow(/ajustes/);
    const d = await orch.decideApproval(ap.id, "REJECTED", "Trocar a cor do botão", "dono@x.com", { action: "changes" });
    expect(d.resume).toBe(true);
    expect(code.changes).toEqual(["Trocar a cor do botão"]);
    const fix = (await store.listTasks(m.id)).find((t) => t.key === "F1")!;
    expect(fix.description).toContain("Trocar a cor do botão");

    const again = await orch.runMission(m.id);
    expect(again.status).toBe("AWAITING_APPROVAL");
    expect((await store.listTasks(m.id)).find((t) => t.key === "F1")!.status).toBe("DONE");
    expect(code.files.get("CHANGELOG.md")).toContain("Trocar a cor do botão");
    expect(code.reviews).toHaveLength(2);
    expect(await pendingMerge(store, m.id)).toBeTruthy();
  });

  it("rejeitar entrega encerra a missão sem merge", async () => {
    const { store, code, orch, m } = await setup();
    await orch.runMission(m.id);
    const ap = (await pendingMerge(store, m.id))!;
    const d = await orch.decideApproval(ap.id, "REJECTED", "Fora do escopo", "dono@x.com", { action: "reject" });
    expect(d.mission.status).toBe("CANCELLED");
    expect(code.rejected).toBe(1);
    expect(code.merged).toHaveLength(0);
  });

  it("sem workspace o fluxo de sempre não muda", async () => {
    const store = new MemoryStore();
    const code = new FakeCode();
    const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 }, code);
    const m = await orch.createMission({ title: "Pesquisa de mercado", objective: "Entender concorrentes do produto", costLimitUsd: 5 });
    const r = await orch.runMission(m.id);
    expect(r.status).toBe("AWAITING_APPROVAL"); // aprovação sensível do Otto, como antes
    expect(code.commits).toHaveLength(0);
    expect(code.reviews).toHaveLength(0);
  });
});
