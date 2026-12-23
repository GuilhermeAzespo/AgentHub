// Bloco B: resultado honesto sem IA, fila de reanálise, triagem determinística,
// reserva de cota por tipo de trabalho e nada de segredo cru para o modelo.
import { describe, expect, it } from "vitest";
import { redTeamPrompt, triagePrompt } from "@/security/ai";
import {
  aiNotice,
  classifyAiFailure,
  deterministicTriage,
  emptyAnalysis,
  MAX_AI_ATTEMPTS,
  nextRetry,
  scanResultLabel,
} from "@/security/ai-status";
import { QuotaLedger, quotaDayStart, workClassOf } from "@/providers/budget";
import { ProviderRegistry } from "@/providers/control";
import { RouterProvider, type LlmCallLog } from "@/providers/router";
import { buildLlmConfig } from "@/providers/settings";
import { QuotaExhaustedError } from "@/providers/types";
import type { FetchFn } from "@/providers/adapters";

const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
const fmt = (d: Date) => d.toISOString();

describe("resultado honesto: sem Rex/Bia nunca é 'aprovado'", () => {
  it("PASSED com IA pendente vira 'concluído com ressalvas'; BLOCKED continua bloqueado", () => {
    const passPending = scanResultLabel("PASSED", "pending");
    expect(passPending.approved).toBe(false);
    expect(passPending.label).toBe(
      "concluído com ressalvas — análise de IA pendente",
    );
    expect(passPending.title).not.toMatch(/LIBERADO|APROVADO/);
    const blockPending = scanResultLabel("BLOCKED", "pending");
    expect(blockPending.label).toBe("bloqueado — análise de IA pendente");
    expect(blockPending.approved).toBe(false);
    expect(scanResultLabel("PASSED", "deterministic")).toMatchObject({
      approved: false,
      label: "concluído sem IA (decisão do usuário)",
    });
    expect(scanResultLabel("PASSED", "done")).toMatchObject({
      approved: true,
      label: "aprovado",
    });
    // execução antiga (sem o campo) mantém o comportamento anterior
    expect(scanResultLabel("PASSED", "").approved).toBe(true);
  });

  it("aviso diz o que não rodou, por quê e quando tenta de novo", () => {
    const a = {
      ...emptyAnalysis(),
      rex: { status: "pending" as const },
      bia: { status: "pending" as const },
      cause: "quota" as const,
      nextRetryAt: new Date(NOW + 3_600_000).toISOString(),
      retrySource: "provider" as const,
    };
    const n = aiNotice(a, "pending", fmt)!;
    expect(n).toMatch(/Rex \(Red Team\) não rodou/);
    expect(n).toMatch(/Bia \(Blue Team\) não fez a triagem/);
    expect(n).toMatch(/sem cota gratuita/);
    expect(n).toMatch(/NÃO é uma aprovação/);
    expect(n).toMatch(/crítico\/alto encontrado por elas continua bloqueando/);
    expect(n).toMatch(/reset informado pelo provedor/);
    expect(aiNotice(emptyAnalysis(), "done", fmt)).toBeNull();
  });
});

describe("fila de reanálise: backoff, reset do provedor e limite", () => {
  it("espera cresce (2, 4, 8 min…) e nunca passa de 6 h", () => {
    expect(nextRetry(0, null, NOW)!.at.getTime()).toBe(NOW + 2 * 60_000);
    expect(nextRetry(1, null, NOW)!.at.getTime()).toBe(NOW + 4 * 60_000);
    expect(nextRetry(3, null, NOW)!.at.getTime()).toBe(NOW + 16 * 60_000);
    expect(nextRetry(5, null, NOW)!.at.getTime() - NOW).toBeLessThanOrEqual(
      6 * 3_600_000,
    );
  });

  it("respeita o reset informado pelo provedor e para depois do limite", () => {
    const reset = new Date(NOW + 9 * 3_600_000);
    expect(nextRetry(0, reset, NOW)).toMatchObject({ source: "provider" });
    expect(nextRetry(0, reset, NOW)!.at.getTime()).toBeGreaterThanOrEqual(
      reset.getTime(),
    );
    expect(nextRetry(MAX_AI_ATTEMPTS, null, NOW)).toBeNull();
  });

  it("classifica a falha: cota (com reset), formato inválido, sem provedor", () => {
    const q = classifyAiFailure(
      new QuotaExhaustedError(
        "Provedores gratuitos sem resposta: Gemini: cota diária esgotada",
        new Date(NOW + 1000),
      ),
    );
    expect(q.cause).toBe("quota");
    expect(q.retryAt?.getTime()).toBe(NOW + 1000);
    expect(
      classifyAiFailure(new Error("Rex devolveu formato inválido.")).cause,
    ).toBe("invalid_output");
    expect(
      classifyAiFailure(new Error("provedor de IA indisponível")).cause,
    ).toBe("no_provider");
    // nunca devolve chave na mensagem
    expect(
      classifyAiFailure(new Error("falhou com sk-ant-abcdefghijklmnop"))
        .message,
    ).not.toContain("abcdefghijklmnop");
  });
});

describe("triagem determinística (sem IA)", () => {
  const item = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: "Header de segurança ausente",
    severity: "MEDIUM" as const,
    category: "headers",
    cwe: null,
    location: "/",
    evidence: "",
    tool: "agenthub-dast",
    description: "",
    ...over,
  });

  it("mantém a severidade, define dono e prazo, agrupa o mesmo problema e monta o plano", () => {
    const r = deterministicTriage([
      item("a"),
      item("b", { location: "/login" }),
      item("c", {
        title: "Segredo no código",
        severity: "CRITICAL",
        category: "segredo",
        tool: "gitleaks",
        recommendation: "Revogar e trocar a chave.",
      }),
    ]);
    expect(r.decisions.find((d) => d.id === "a")).toMatchObject({
      owner: "otto",
      dueDays: 14,
    });
    expect(r.decisions.find((d) => d.id === "c")).toMatchObject({
      owner: "kai",
      dueDays: 1,
      recommendation: "Revogar e trocar a chave.",
    });
    expect(r.plan.groups).toHaveLength(2);
    expect(r.plan.groups[0]).toMatchObject({ severity: "CRITICAL", count: 1 });
    expect(r.plan.groups[1]).toMatchObject({ count: 2, ids: ["a", "b"] });
    expect(r.plan.plan[0]).toMatch(
      /^Hoje · \[Crítica\] Segredo no código → Kai$/,
    );
    expect(r.plan.plan[1]).toMatch(/\(2 lugares\) → Otto$/);
  });
});

describe("nada de segredo cru para o modelo", () => {
  it("diff, relatório das ferramentas e evidências vão mascarados para o Rex e a Bia", () => {
    const secret = "ghp_" + "A".repeat(36);
    const rex = redTeamPrompt({
      missionTitle: "x",
      objective: "",
      patch: `+const t = "${secret}";`,
      files: [],
      toolReport: `- token ${secret}`,
      retest: [],
      target: null,
    });
    expect(rex).not.toContain(secret);
    const bia = triagePrompt({
      scope: "x",
      items: [
        {
          id: "1",
          title: "t",
          severity: "HIGH",
          category: "segredo",
          cwe: null,
          location: "a.ts:1",
          evidence: `token=${secret} ${"x".repeat(2000)}`,
          tool: "gitleaks",
          description: "d".repeat(3000),
        },
      ],
    });
    expect(bia).not.toContain(secret);
    expect(bia.length).toBeLessThan(3000);
  });
});

describe("reserva da cota gratuita para segurança e aprovações", () => {
  it("tipo de trabalho por propósito", () => {
    expect(workClassOf("red_team")).toBe("security");
    expect(workClassOf("triage")).toBe("security");
    expect(workClassOf("plan")).toBe("approval");
    expect(workClassOf("code_review")).toBe("approval");
    expect(workClassOf("execute")).toBe("general");
  });

  it("trabalho comum para no teto; segurança e aprovação usam a reserva; o dia vira no fuso do provedor", () => {
    const l = new QuotaLedger();
    for (let i = 0; i < 70; i++) l.add("openrouter", "general", 1, NOW);
    expect(l.check("openrouter", "general", 100, 30, NOW)).toMatchObject({
      allowed: false,
      generalCap: 70,
    });
    expect(l.check("openrouter", "security", 100, 30, NOW).allowed).toBe(true);
    expect(l.check("openrouter", "approval", 100, 30, NOW).allowed).toBe(true);
    // dia seguinte (meia-noite UTC para o OpenRouter): zera
    const tomorrow = quotaDayStart("openrouter", NOW) + 86_400_000 + 1000;
    expect(l.check("openrouter", "general", 100, 30, tomorrow).allowed).toBe(
      true,
    );
    // Gemini vira à meia-noite do Pacífico (08:00 UTC em dezembro)
    expect(new Date(quotaDayStart("gemini", NOW)).toISOString()).toBe(
      "2026-12-23T08:00:00.000Z",
    );
  });

  it("roteador: trabalho comum pula o provedor na reserva; segurança passa; nada pago", async () => {
    let clock = NOW;
    const registry = new ProviderRegistry(
      () => clock,
      async (ms) => {
        clock += ms;
      },
    );
    const calls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => {
      const u = String(input);
      calls.push(
        u.includes("generativelanguage")
          ? "gemini"
          : u.includes("groq.com")
            ? "groq"
            : u.includes("openrouter.ai")
              ? "openrouter"
              : "pago",
      );
      return new Response(
        JSON.stringify({
          model: "m",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as FetchFn;
    const config = buildLlmConfig({
      GEMINI_API_KEY: "test-gemini-0000000000",
      LLM_GEMINI_DAILY_CALLS: "10",
      LLM_FREE_RESERVE_PCT: "30",
      ALLOW_PAID_MODELS: "false",
    } as unknown as NodeJS.ProcessEnv);
    const logs: LlmCallLog[] = [];
    const router = new RouterProvider({
      config,
      profile: "free",
      registry,
      fetchFn,
      logger: { log: (e) => logs.push(e), health() {} },
    });
    for (let i = 0; i < 7; i++)
      registry.ledger.add("gemini", "general", 1, clock);
    const err = await router
      .complete({
        system: "s",
        prompt: "comum",
        purpose: "execute",
        agentSlug: "atlas",
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExhaustedError);
    expect(logs.find((l) => l.provider === "gemini")).toMatchObject({
      status: "SKIPPED",
      errorKind: "reserved",
    });
    expect(calls).toHaveLength(0);
    const ok = await router.complete({
      system: "s",
      prompt: "triagem",
      purpose: "triage",
      agentSlug: "bia",
    });
    expect(ok.text).toBe("ok");
    expect(calls).toEqual(["gemini"]);
    expect(registry.ledger.usage("gemini", clock)).toMatchObject({
      general: 7,
      security: 1,
    });
    expect(calls.filter((c) => c === "pago")).toHaveLength(0);
  });
});
