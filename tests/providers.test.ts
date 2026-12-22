import { describe, expect, it } from "vitest";
import { Orchestrator } from "@/orchestrator/engine";
import { MemoryStore } from "@/persistence/memory-store";
import { MockProvider } from "@/providers/mock";
import { parseRetryAfter, scrubSecrets, type FetchFn } from "@/providers/adapters";
import { ProviderRegistry, ResponseCache, trimContext } from "@/providers/control";
import { RouterProvider, type LlmCallLog } from "@/providers/router";
import { buildLlmConfig, resolveProfile } from "@/providers/settings";
import { createProvider } from "@/providers";
import {
  ProviderDecisionError,
  QuotaExhaustedError,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
} from "@/providers/types";

// Chaves fictícias: nunca saem do teste (o fetch é falso).
const FAKE_KEYS = { GEMINI_API_KEY: "test-gemini-0000000000", GROQ_API_KEY: "test-groq-0000000000", OPENROUTER_API_KEY: "test-or-0000000000" };

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
const hostOf = (url: string) =>
  url.includes("generativelanguage") ? "gemini" : url.includes("groq.com") ? "groq" : url.includes("openrouter.ai") ? "openrouter" : "outro";

/** fetch falso: cada provedor responde com a fila de respostas dada (a última se repete). */
function fakeFetch(script: Partial<Record<string, Reply[]>>) {
  const calls: { provider: string; model: string; prompt: string }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const provider = hostOf(url);
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ provider, model: body.model, prompt: body.messages?.[1]?.content ?? "" });
    const queue = script[provider] ?? [{ status: 500, body: { error: "sem roteiro" } }];
    const r = queue.length > 1 ? queue.shift()! : queue[0];
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), {
      status: r.status,
      headers: { "content-type": "application/json", ...(r.headers ?? {}) },
    });
  }) as FetchFn;
  return { fn, calls };
}

const ok = (text: string, model = "m") => ({ status: 200, body: { model, choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });

function setup(opts: { env?: Record<string, string>; script: Partial<Record<string, Reply[]>>; profile?: "free" | "paid"; stored?: Parameters<typeof buildLlmConfig>[1] }) {
  let clock = 1_000_000;
  const slept: number[] = [];
  const registry = new ProviderRegistry(
    () => clock,
    async (ms) => {
      slept.push(ms);
      clock += ms;
    },
  );
  const logs: LlmCallLog[] = [];
  const { fn, calls } = fakeFetch(opts.script);
  const config = buildLlmConfig({ ...FAKE_KEYS, ...(opts.env ?? {}) } as unknown as NodeJS.ProcessEnv, opts.stored ?? {});
  const router = new RouterProvider({
    config,
    profile: opts.profile ?? "free",
    registry,
    fetchFn: fn,
    logger: { log: (e) => logs.push(e), health() {} },
  });
  return { router, registry, logs, calls, slept, config };
}

const req = (over: Partial<LLMRequest> = {}): LLMRequest => ({ system: "sys", prompt: "faça X", purpose: "execute", agentSlug: "atlas", ...over });

describe("RouterProvider: roteamento e fallback só entre gratuitos", () => {
  it("usa o primeiro provedor da cadeia do agente (Atlas → Gemini principal)", async () => {
    const t = setup({ script: { gemini: [ok("resposta gemini")] } });
    const r = await t.router.complete(req());
    expect(r.text).toBe("resposta gemini");
    expect(t.calls[0]).toMatchObject({ provider: "gemini", model: t.config.models.gemini.main });
    expect(r.meta?.fallbacks).toBe(0);
    expect(r.costUsd).toBe(0);
  });

  it("Leo e Otto começam pelo Groq rápido", async () => {
    const t = setup({ script: { groq: [ok("ok groq")] } });
    await t.router.complete(req({ agentSlug: "leo" }));
    expect(t.calls[0]).toMatchObject({ provider: "groq", model: t.config.models.groq.fast });
  });

  it("429 sem Retry-After curto → fallback para o próximo gratuito e breaker aberto", async () => {
    const t = setup({
      script: { gemini: [{ status: 429, body: { error: { message: "quota" } }, headers: { "retry-after": "120" } }], groq: [ok("ok groq")] },
    });
    const r = await t.router.complete(req());
    expect(r.text).toBe("ok groq");
    expect(r.meta?.fallbacks).toBe(1);
    expect(t.logs.find((l) => l.provider === "gemini")).toMatchObject({ status: "ERROR", errorKind: "quota", httpStatus: 429 });
    expect(t.logs.find((l) => l.provider === "groq")).toMatchObject({ status: "SUCCESS", isFallback: true });
    expect(t.registry.state("gemini")?.kind).toBe("quota");
    // Próxima chamada nem tenta o Gemini enquanto o breaker estiver aberto.
    await t.router.complete(req({ prompt: "outra coisa" }));
    expect(t.calls.filter((c) => c.provider === "gemini")).toHaveLength(1);
  });

  it("429 com Retry-After curto → espera e tenta de novo no mesmo provedor", async () => {
    const t = setup({ script: { gemini: [{ status: 429, headers: { "retry-after": "2" } }, ok("depois da espera")] } });
    const r = await t.router.complete(req());
    expect(r.text).toBe("depois da espera");
    expect(t.slept).toContain(2000);
    expect(r.meta?.retries).toBe(1);
    expect(r.meta?.fallbacks).toBe(0);
  });

  it("401 marca o provedor como mal configurado e pede decisão, sem fallback silencioso", async () => {
    const t = setup({ script: { gemini: [{ status: 401, body: { error: "bad key" } }], groq: [ok("não deveria")] } });
    await expect(t.router.complete(req())).rejects.toMatchObject({ name: "ProviderDecisionError", reason: "auth" });
    expect(t.calls.some((c) => c.provider === "groq")).toBe(false);
    expect(t.registry.state("gemini")?.kind).toBe("misconfigured");
  });

  it("todos sem cota → QuotaExhaustedError com previsão de retorno", async () => {
    const q = { status: 429, headers: { "retry-after": "300" } };
    const t = setup({ script: { gemini: [q], groq: [q], openrouter: [q] } });
    const err = await t.router.complete(req()).catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExhaustedError);
    expect((err as QuotaExhaustedError).retryAt).toBeInstanceOf(Date);
    expect(t.logs.filter((l) => l.errorKind === "quota")).toHaveLength(3);
  });

  it("saída inválida → um reparo no mesmo provedor e depois fallback", async () => {
    const t = setup({ script: { gemini: [ok("lixo")], groq: [ok('{"ok":true}')] } });
    const r = await t.router.complete(
      req({
        validate: (text) => {
          JSON.parse(text);
        },
      }),
    );
    expect(r.text).toBe('{"ok":true}');
    const gem = t.calls.filter((c) => c.provider === "gemini");
    expect(gem).toHaveLength(2);
    expect(gem[1].prompt).toContain("não seguiu o formato");
    expect(t.logs.filter((l) => l.provider === "gemini" && l.errorKind === "invalid")).toHaveLength(2);
  });

  it("missão sensível não envia nada ao Gemini gratuito; só Gemini → pede decisão", async () => {
    const t = setup({ env: { GROQ_API_KEY: "", OPENROUTER_API_KEY: "" }, script: { gemini: [ok("não deveria")] } });
    await expect(t.router.complete(req({ sensitive: true }))).rejects.toMatchObject({ name: "ProviderDecisionError", reason: "sensitive" });
    expect(t.calls).toHaveLength(0);
    expect(t.logs[0]).toMatchObject({ provider: "gemini", status: "BLOCKED", errorKind: "sensitive_blocked" });
  });

  it("missão sensível com Groq disponível vai direto ao Groq", async () => {
    const t = setup({ script: { groq: [ok("seguro")] } });
    const r = await t.router.complete(req({ sensitive: true }));
    expect(r.text).toBe("seguro");
    expect(t.calls.map((c) => c.provider)).toEqual(["groq"]);
  });

  it("pago fica bloqueado com ALLOW_PAID_MODELS=false: registra BLOCKED e usa o gratuito", async () => {
    const t = setup({
      env: { ANTHROPIC_API_KEY: "test-anthropic-000000" },
      stored: { paidRouting: { atlas: { provider: "anthropic", model: "claude-sonnet-5-5" } } },
      script: { gemini: [ok("grátis")] },
    });
    const r = await t.router.complete(req());
    expect(r.text).toBe("grátis");
    expect(t.logs[0]).toMatchObject({ provider: "anthropic", status: "BLOCKED", errorKind: "paid_blocked" });
    expect(t.calls.every((c) => c.provider !== "outro")).toBe(true);
  });

  it("pedido explícito a um modelo pago bloqueado → decisão 'paid'", async () => {
    const t = setup({ env: { OPENAI_API_KEY: "test-openai-000000" }, script: {} });
    await expect(t.router.complete(req({ only: { provider: "openai", model: "gpt-x" } }))).rejects.toBeInstanceOf(ProviderDecisionError);
  });

  it("pedido idêntico vem do cache sem nova chamada", async () => {
    const t = setup({ script: { gemini: [ok("uma vez")] } });
    await t.router.complete(req());
    const again = await t.router.complete(req());
    expect(again.meta?.cached).toBe(true);
    expect(again.inputTokens).toBe(0);
    expect(t.calls).toHaveLength(1);
  });

  it("sem nenhuma chave → decisão de configuração", async () => {
    const t = setup({ env: { GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "" }, script: {} });
    await expect(t.router.complete(req())).rejects.toMatchObject({ reason: "config" });
  });
});

describe("perfis e configuração", () => {
  it("sem chave → simulação, explicando por quê", () => {
    const r = resolveProfile(buildLlmConfig({ LLM_PROFILE: "free" } as unknown as NodeJS.ProcessEnv));
    expect(r.profile).toBe("mock");
    expect(r.note).toMatch(/Nenhuma chave gratuita/);
    expect(createProvider({} as unknown as NodeJS.ProcessEnv).isMock).toBe(true);
  });

  it("automático sem chave também explica a simulação", () => {
    const r = resolveProfile(buildLlmConfig({} as unknown as NodeJS.ProcessEnv));
    expect(r.profile).toBe("mock");
    expect(r.note).toMatch(/Nenhuma chave gratuita/);
  });

  it("com chave gratuita o padrão é free", () => {
    expect(resolveProfile(buildLlmConfig({ GROQ_API_KEY: "test-groq-000000" } as unknown as NodeJS.ProcessEnv)).profile).toBe("free");
  });

  it("perfil pago pedido com ALLOW_PAID_MODELS=false cai para gratuito e lista bloqueios", () => {
    const r = resolveProfile(buildLlmConfig({ ...FAKE_KEYS, LLM_PROFILE: "paid", ALLOW_PAID_MODELS: "false" } as unknown as NodeJS.ProcessEnv));
    expect(r.profile).toBe("free");
    expect(r.paidBlockers.join(" ")).toMatch(/ALLOW_PAID_MODELS/);
  });

  it("LLM_PROFILE=mock força simulação mesmo com chave", () => {
    expect(resolveProfile(buildLlmConfig({ ...FAKE_KEYS, LLM_PROFILE: "mock" } as unknown as NodeJS.ProcessEnv)).profile).toBe("mock");
  });

  it("valores da tela têm prioridade sobre o ambiente", () => {
    const cfg = buildLlmConfig({ ...FAKE_KEYS, GROQ_MODEL: "env-model", MISSION_MAX_CALLS: "10" } as unknown as NodeJS.ProcessEnv, {
      models: { groq: { main: "tela-model" } },
      ceilings: { maxCalls: 7 },
    });
    expect(cfg.models.groq.main).toBe("tela-model");
    expect(cfg.ceilings.maxCalls).toBe(7);
  });
});

describe("utilitários", () => {
  it("parseRetryAfter entende segundos, data e retryDelay do Gemini", () => {
    expect(parseRetryAfter("3", "")).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), "", 5_000)).toBe(5000);
    expect(parseRetryAfter(null, '{"retryDelay": "42s"}')).toBe(42_000);
    expect(parseRetryAfter(null, "Please try again in 1.5s")).toBe(1500);
    expect(parseRetryAfter(null, "nada")).toBeNull();
  });

  it("scrubSecrets remove chaves de mensagens de erro", () => {
    const s = scrubSecrets("erro com gsk_abcdefghijklmnop e AIzaSyA1234567890123456789012 e Bearer abc.def");
    expect(s).not.toMatch(/gsk_abc|AIzaSy|abc\.def/);
  });

  it("trimContext corta o meio e informa quanto cortou", () => {
    const long = "a".repeat(5000) + "MEIO" + "b".repeat(5000);
    const r = trimContext(long, 4000);
    expect(r.trimmed).toBeGreaterThan(0);
    expect(r.prompt.length).toBeLessThan(long.length);
    expect(trimContext("curto", 4000).trimmed).toBe(0);
  });

  it("ResponseCache expira", () => {
    const c = new ResponseCache();
    const k = ResponseCache.key(["a"]);
    c.set(k, { text: "x", model: "m", provider: "groq", inputTokens: 1, outputTokens: 1 }, 0);
    expect(c.get(k, 1000)?.text).toBe("x");
    expect(c.get(k, 3 * 3600_000)).toBeFalsy();
  });
});

// ---------------------------------------------------------------- motor
class ScriptedProvider implements LLMProvider {
  readonly id = "free";
  readonly isMock = false;
  readonly defaultModel = "fake";
  private inner = new MockProvider({ latencyMs: 0 });
  calls = 0;
  constructor(private readonly failAt: number, private readonly error: () => Error) {}
  async complete(r: LLMRequest): Promise<LLMResponse> {
    this.calls++;
    if (this.calls === this.failAt) throw this.error();
    return this.inner.complete(r);
  }
}

const missionInput = { title: "Missão de teste", objective: "Criar um site simples para o novo produto", costLimitUsd: 5 };

describe("motor: pausas por cota, decisão e teto de chamadas", () => {
  it("teto de chamadas pausa a missão pedindo decisão com o consumo", async () => {
    const store = new MemoryStore();
    const orch = new Orchestrator(store, new MockProvider({ latencyMs: 0 }), { taskTimeoutMs: 2_000 });
    const m = await orch.createMission({ ...missionInput, ceilings: { maxCalls: 2 } });
    const out = await orch.runMission(m.id);
    expect(out.status).toBe("AWAITING_APPROVAL");
    const [a] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(a.kind).toBe("BUDGET");
    expect(a.reason).toMatch(/chamadas/i);
    expect(out.calls).toBeLessThanOrEqual(3);
  });

  it("cota gratuita esgotada → PAUSED com motivo e horário de retomada", async () => {
    const store = new MemoryStore();
    const at = new Date(Date.now() + 10 * 60_000);
    const provider = new ScriptedProvider(2, () => new QuotaExhaustedError("Groq: sem cota", at));
    const orch = new Orchestrator(store, provider, { taskTimeoutMs: 2_000 });
    const m = await orch.createMission(missionInput);
    const out = await orch.runMission(m.id);
    expect(out.status).toBe("PAUSED");
    expect(out.waitReason).toMatch(/cota gratuita/i);
    expect(out.resumeAt?.getTime()).toBe(at.getTime());
    expect(store.events.some((e) => e.type === "QUOTA_WAIT")).toBe(true);
    // Retomar depois conclui sem repetir trabalho perdido.
    const tasks = await store.listTasks(m.id);
    expect(tasks.every((t) => t.status !== "IN_PROGRESS")).toBe(true);
  });

  it("missão sensível sem provedor permitido → aprovação PROVIDER; aprovar libera o uso só nela", async () => {
    const store = new MemoryStore();
    const provider = new ScriptedProvider(1, () => new ProviderDecisionError("sensitive", "Só Gemini disponível.", "gemini"));
    const orch = new Orchestrator(store, provider, { taskTimeoutMs: 2_000 });
    const m = await orch.createMission({ ...missionInput, sensitive: true });
    const out = await orch.runMission(m.id);
    expect(out.status).toBe("AWAITING_APPROVAL");
    const [a] = await store.listApprovals({ missionId: m.id, status: "PENDING" });
    expect(a.kind).toBe("PROVIDER");
    const d = await orch.decideApproval(a.id, "APPROVED");
    expect(d.resume).toBe(true);
    expect((await store.getMission(m.id))?.allowDataUse).toBe(true);
    const done = await orch.runMission(m.id);
    expect(["COMPLETED", "AWAITING_APPROVAL"]).toContain(done.status);
  });
});
