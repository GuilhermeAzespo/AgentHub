import { describe, expect, it } from "vitest";
import { approvalRequiredForTool, canUseTool } from "@/orchestrator/policy";
import { checkMissionGuards, TimeoutError, withTimeout } from "@/orchestrator/guards";
import { validatePlan } from "@/orchestrator/prompts";
import { buildMockPlan } from "@/providers/mock";
import { DEFAULT_MISSION_CEILINGS, type MissionRecord } from "@/domain/types";
import seed from "../prisma/seed-data.json";

const agent = (slug: string) => seed.agents.find((a) => a.slug === slug)!;
const tool = (slug: string) => seed.tools.find((t) => t.slug === slug)!;

describe("permissões por cargo", () => {
  it("cada agente só usa as ferramentas do seu cargo", () => {
    expect(canUseTool(agent("leo"), "web_search")).toBe(true);
    expect(canUseTool(agent("leo"), "send_message")).toBe(false);
    expect(canUseTool(agent("vera"), "code_sandbox")).toBe(false);
    expect(canUseTool(agent("otto"), "spend_money")).toBe(true);
  });

  it("somente Otto (Operações) tem ferramentas sensíveis", () => {
    const sensitive = seed.tools.filter((t) => t.sensitive).map((t) => t.slug);
    for (const a of seed.agents) {
      const has = a.tools.some((t) => sensitive.includes(t));
      expect(has, a.slug).toBe(a.slug === "otto");
    }
  });

  it("toda permissão do seed aponta para uma ferramenta existente", () => {
    const slugs = seed.tools.map((t) => t.slug);
    for (const a of seed.agents) for (const t of a.tools) expect(slugs).toContain(t);
  });
});

describe("política de aprovação", () => {
  it("ferramenta sensível sempre exige aprovação, mesmo com autonomia alta", () => {
    for (const s of ["send_message", "publish_content", "spend_money", "delete_data", "shell_exec"]) {
      const d = approvalRequiredForTool({ name: "Otto", autonomy: "HIGH" }, tool(s));
      expect(d.required, s).toBe(true);
    }
  });

  it("ferramenta comum não exige aprovação para autonomia média/alta", () => {
    expect(approvalRequiredForTool({ name: "Leo", autonomy: "MEDIUM" }, tool("web_search")).required).toBe(false);
    expect(approvalRequiredForTool({ name: "Leo", autonomy: "HIGH" }, tool("web_search")).required).toBe(false);
  });

  it("autonomia baixa exige aprovação até para ferramenta comum", () => {
    expect(approvalRequiredForTool({ name: "Leo", autonomy: "LOW" }, tool("web_search")).required).toBe(true);
  });
});

describe("guards", () => {
  const base: MissionRecord = {
    id: "m",
    title: "t",
    objective: "o",
    context: "",
    deadline: null,
    autonomy: "SUPERVISED",
    status: "RUNNING",
    runnerId: null,
    heartbeatAt: null,
    queuedAt: null,
    recoveries: 0,
    stage: null,
    lastError: null, idleWaves: 0, lastReviewSig: null,
    costLimitUsd: 1,
    tokenLimit: 1000,
    maxIterations: 5,
    iterations: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    provider: "mock",
    planSummary: null,
    result: null,
    startedAt: null,
    completedAt: null,
    ...DEFAULT_MISSION_CEILINGS,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    modelMs: 0,
    sensitive: false,
    allowDataUse: false,
    waitReason: null,
    resumeAt: null,
  };

  it("sem violação dentro dos limites", () => expect(checkMissionGuards(base)).toBeNull());

  it("tetos de uso: chamadas, tokens de entrada/saída e tempo de modelo", () => {
    expect(checkMissionGuards({ ...base, calls: base.maxCalls })).toMatchObject({ kind: "USAGE", limit: "calls" });
    expect(checkMissionGuards({ ...base, inputTokens: base.maxInputTokens })).toMatchObject({ kind: "USAGE", limit: "inputTokens" });
    expect(checkMissionGuards({ ...base, outputTokens: base.maxOutputTokens })).toMatchObject({ kind: "USAGE", limit: "outputTokens" });
    expect(checkMissionGuards({ ...base, modelMs: base.maxMinutes * 60_000 })).toMatchObject({ kind: "USAGE", limit: "minutes" });
  });
  it("limite de iterações", () => expect(checkMissionGuards({ ...base, iterations: 5 })?.kind).toBe("ITERATION_LIMIT"));
  it("limite de custo", () => expect(checkMissionGuards({ ...base, totalCostUsd: 1 })?.kind).toBe("BUDGET"));
  it("limite de tokens", () => expect(checkMissionGuards({ ...base, totalTokens: 1000 })?.kind).toBe("BUDGET"));

  it("withTimeout rejeita com TimeoutError e aborta o sinal", async () => {
    let aborted = false;
    await expect(
      withTimeout(20, (signal) => {
        signal.addEventListener("abort", () => (aborted = true));
        return new Promise(() => {});
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });
});

describe("validação do plano", () => {
  const slugs = seed.agents.map((a) => a.slug);

  it("plano do mock é válido", () => {
    expect(validatePlan(buildMockPlan("Site", "Criar um site"), slugs)).toEqual([]);
  });

  it("detecta ciclo, dependência e agente inexistentes", () => {
    const errors = validatePlan(
      {
        summary: "x",
        tasks: [
          { key: "A", title: "a", description: "", acceptanceCriteria: "", assignee: "leo", dependsOn: ["B"] },
          { key: "B", title: "b", description: "", acceptanceCriteria: "", assignee: "leo", dependsOn: ["A"] },
          { key: "C", title: "c", description: "", acceptanceCriteria: "", assignee: "ninguem", dependsOn: ["Z"] },
        ],
      },
      slugs,
    );
    expect(errors.some((e) => e.includes("circulares"))).toBe(true);
    expect(errors.some((e) => e.includes("inexistente: Z"))).toBe(true);
    expect(errors.some((e) => e.includes("ninguem"))).toBe(true);
  });
});
