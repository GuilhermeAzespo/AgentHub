import { describe, expect, it } from "vitest";
import { classify, type FetchFn } from "@/providers/adapters";
import { ProviderRegistry } from "@/providers/control";
import {
  CAUSE_LABEL,
  diagnoseHttp,
  diagnoseNetwork,
  estimateRetry,
  parseDuration,
  resetFromResponse,
} from "@/providers/diagnosis";
import { providerDiagnostic, type HealthRow } from "@/providers/diagnosis-view";
import {
  RouterProvider,
  type HealthPatch,
  type LlmCallLog,
} from "@/providers/router";
import { buildLlmConfig } from "@/providers/settings";
import { QuotaExhaustedError } from "@/providers/types";
import { failurePatch, rehydrateBreakers } from "@/lib/llm-jobs";
import { healthData } from "@/lib/llm-server";
import { ProviderCallError } from "@/providers/types";

// Chaves fictícias: o fetch é falso, nada sai do teste.
const FAKE_KEYS = {
  GEMINI_API_KEY: "test-gemini-0000000000",
  GROQ_API_KEY: "test-groq-0000000000",
  OPENROUTER_API_KEY: "test-or-0000000000",
};
const H = (h: Record<string, string> = {}) => new Headers(h);
const NOW = Date.UTC(2026, 11, 23, 15, 0, 0); // 23/12/2026 12:00 em Brasília

describe("diagnóstico HTTP: causa real, sem tratar configuração como cota", () => {
  it("Gemini 429 PerDay com retryDelay → cota diária, prazo informado pelo provedor", () => {
    const body = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message:
          "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 250",
        details: [
          {
            violations: [
              { quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" },
            ],
          },
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "43s",
          },
        ],
      },
    });
    const d = diagnoseHttp(429, H(), body, NOW);
    expect(d).toMatchObject({
      kind: "quota",
      cause: "quota_daily",
      retryAfterMs: 43_000,
      retrySource: "provider",
    });
  });

  it("Groq 429 por minuto: retry-after e x-ratelimit-reset-* (o que zerou manda)", () => {
    expect(
      diagnoseHttp(
        429,
        H({ "retry-after": "7" }),
        '{"error":{"message":"Rate limit reached for model in organization on requests per minute (RPM)"}}',
        NOW,
      ),
    ).toMatchObject({ cause: "rate_limit", retryAfterMs: 7000 });
    const headers = H({
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-reset-requests": "2m59.56s",
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-reset-tokens": "7.66s",
    });
    expect(resetFromResponse(headers, "", NOW)).toBe(179_560);
    // Groq diário (TPD) é cota diária, não limite por minuto.
    expect(
      diagnoseHttp(
        429,
        headers,
        "Rate limit reached ... on tokens per day (TPD): Limit 100000",
        NOW,
      ).cause,
    ).toBe("quota_daily");
  });

  it("OpenRouter 429 free-models-per-day com X-RateLimit-Reset em epoch ms", () => {
    const reset = NOW + 9 * 3_600_000;
    const d = diagnoseHttp(
      429,
      H({ "x-ratelimit-reset": String(reset) }),
      '{"error":{"message":"Rate limit exceeded: free-models-per-day"}}',
      NOW,
    );
    expect(d).toMatchObject({
      kind: "quota",
      cause: "quota_daily",
      retryAfterMs: 9 * 3_600_000,
      retrySource: "provider",
    });
  });

  it("402 é pedido de crédito (cota), nunca gasto", () => {
    expect(diagnoseHttp(402, H(), "Insufficient credits", NOW)).toMatchObject({
      kind: "quota",
      cause: "credits_required",
    });
  });

  it("401/403 de chave e 403 de acesso são configuração, não cota", () => {
    expect(diagnoseHttp(401, H(), "Invalid API Key", NOW)).toMatchObject({
      kind: "auth",
      cause: "auth_invalid",
      retryAfterMs: null,
    });
    expect(
      diagnoseHttp(403, H(), '{"error":{"message":"API key not valid"}}', NOW),
    ).toMatchObject({ kind: "auth", cause: "auth_invalid" });
    expect(
      diagnoseHttp(
        403,
        H(),
        "User location is not supported for the API use",
        NOW,
      ),
    ).toMatchObject({ kind: "auth", cause: "forbidden" });
    expect(
      diagnoseHttp(
        403,
        H(),
        "Quota exceeded for quota metric 'Requests per day'",
        NOW,
      ),
    ).toMatchObject({ kind: "quota", cause: "quota_daily" });
  });

  it("modelo inexistente/desativado → model_unavailable (configuração)", () => {
    expect(
      diagnoseHttp(404, H(), "models/gemini-x is not found", NOW).cause,
    ).toBe("model_unavailable");
    expect(
      diagnoseHttp(
        400,
        H(),
        "The model `llama-3.1-70b-versatile` has been decommissioned and is no longer supported",
        NOW,
      ),
    ).toMatchObject({ kind: "model_not_found", cause: "model_unavailable" });
    expect(
      diagnoseHttp(404, H(), "No endpoints found for meta-llama/x:free", NOW)
        .cause,
    ).toBe("model_unavailable");
  });

  it("5xx: sobrecarga, erro interno e timeout de gateway", () => {
    expect(
      diagnoseHttp(
        503,
        H({ "retry-after": "30" }),
        "The model is overloaded",
        NOW,
      ),
    ).toMatchObject({
      kind: "unavailable",
      cause: "overloaded",
      retryAfterMs: 30_000,
    });
    expect(diagnoseHttp(500, H(), "internal", NOW)).toMatchObject({
      kind: "unavailable",
      cause: "server_error",
    });
    expect(diagnoseHttp(504, H(), "", NOW)).toMatchObject({
      kind: "timeout",
      cause: "timeout",
    });
    expect(diagnoseHttp(413, H(), "", NOW).cause).toBe("request_too_large");
    expect(
      diagnoseHttp(
        400,
        H(),
        "This model's maximum context length is 8192 tokens",
        NOW,
      ).cause,
    ).toBe("request_too_large");
  });

  it("rede: DNS, TLS, timeout e conexão recusada pelo código de baixo nível", () => {
    const wrap = (code: string, message = "fetch failed") =>
      Object.assign(new TypeError(message), {
        cause: Object.assign(new Error(code), { code }),
      });
    expect(diagnoseNetwork(wrap("ENOTFOUND"))).toMatchObject({
      cause: "network_dns",
      code: "ENOTFOUND",
    });
    expect(
      diagnoseNetwork(wrap("UNABLE_TO_VERIFY_LEAF_SIGNATURE")),
    ).toMatchObject({ cause: "network_tls" });
    expect(diagnoseNetwork(wrap("UND_ERR_CONNECT_TIMEOUT"))).toMatchObject({
      kind: "timeout",
      cause: "timeout",
    });
    expect(diagnoseNetwork(wrap("ECONNREFUSED"))).toMatchObject({
      kind: "unavailable",
      cause: "network",
    });
    expect(
      diagnoseNetwork(Object.assign(new Error("x"), { name: "TimeoutError" })),
    ).toMatchObject({ cause: "timeout" });
  });

  it("parseDuration entende os formatos do Groq", () => {
    expect(parseDuration("2m59.56s")).toBe(179_560);
    expect(parseDuration("1h2m")).toBe(3_720_000);
    expect(parseDuration("120ms")).toBe(120);
    expect(parseDuration("lixo")).toBeNull();
  });
});

describe("estimativa de retorno quando o provedor não informa", () => {
  it("cota diária: Gemini à meia-noite do Pacífico, OpenRouter à meia-noite UTC", () => {
    const g = estimateRetry("gemini", "quota_daily", NOW)!;
    // 23/12 07:00 PST → próxima meia-noite PST = 24/12 08:00 UTC
    expect(new Date(g).toISOString()).toBe("2026-12-24T08:00:00.000Z");
    expect(
      new Date(estimateRetry("openrouter", "quota_daily", NOW)!).toISOString(),
    ).toBe("2026-12-24T00:00:00.000Z");
    expect(estimateRetry("groq", "quota_daily", NOW)).toBe(NOW + 3_600_000);
  });

  it("configuração errada não tem previsão (esperar não resolve)", () => {
    expect(estimateRetry("groq", "auth_invalid", NOW)).toBeNull();
    expect(estimateRetry("gemini", "model_unavailable", NOW)).toBeNull();
    expect(estimateRetry("gemini", "rate_limit", NOW)).toBe(NOW + 60_000);
  });
});

describe("classify do adaptador: mensagem acionável, sem chave", () => {
  it("cita a causa e o HTTP, e nunca ecoa a chave", async () => {
    const e = await classify(
      new Response(
        "Invalid API Key provided: gsk_live_zzzzzzzzzzzzzzzzzzzzzzzzzzzzzz",
        { status: 401 },
      ),
      "Groq",
    );
    expect(e.kind).toBe("auth");
    expect(e.cause).toBe("auth_invalid");
    expect(e.message).toContain(CAUSE_LABEL.auth_invalid.toLowerCase());
    expect(e.message).toContain("HTTP 401");
    expect(e.message).not.toContain("gsk_live_zzzz");
  });
});

// ---------------------------------------------------------------- roteador
type Reply =
  | { status: number; body?: unknown; headers?: Record<string, string> }
  | { throw: unknown };
const hostOf = (url: string) =>
  url.includes("generativelanguage")
    ? "gemini"
    : url.includes("groq.com")
      ? "groq"
      : url.includes("openrouter.ai")
        ? "openrouter"
        : "pago";

function setup(
  script: Partial<Record<string, Reply>>,
  env: Record<string, string> = {},
  stored: Parameters<typeof buildLlmConfig>[1] = {},
) {
  let clock = NOW;
  const registry = new ProviderRegistry(
    () => clock,
    async (ms) => {
      clock += ms;
    },
  );
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const p = hostOf(String(input));
    calls.push(p);
    const r = script[p] ?? { status: 500, body: { error: "sem roteiro" } };
    if ("throw" in r) throw r.throw;
    return new Response(
      typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}),
      {
        status: r.status,
        headers: { "content-type": "application/json", ...(r.headers ?? {}) },
      },
    );
  }) as FetchFn;
  const logs: LlmCallLog[] = [];
  const health: { provider: string; patch: HealthPatch }[] = [];
  const config = buildLlmConfig(
    { ...FAKE_KEYS, ...env } as unknown as NodeJS.ProcessEnv,
    stored,
  );
  const router = new RouterProvider({
    config,
    profile: "free",
    registry,
    fetchFn: fn,
    logger: {
      log: (e) => logs.push(e),
      health: (provider, patch) => health.push({ provider, patch }),
    },
  });
  return { router, registry, calls, logs, health, now: () => clock };
}

const req = {
  system: "sys",
  prompt: "triagem",
  purpose: "execute" as const,
  agentSlug: "atlas",
};

describe("todos os gratuitos fora: Gemini e OpenRouter sem cota, Groq indisponível", () => {
  const dnsFail = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.groq.com"), {
      code: "ENOTFOUND",
    }),
  });
  const scenario = () =>
    setup({
      gemini: {
        status: 429,
        body: {
          error: {
            message: "Quota exceeded for metric ... PerDay",
            details: [{ retryDelay: "7200s" }],
          },
        },
      },
      openrouter: {
        status: 429,
        body: {
          error: { message: "Rate limit exceeded: free-models-per-day" },
        },
        // epoch absoluto: o adaptador mede contra o relógio real, então o reset
        // é "real + 9 h" (com NOW fixo o teste quebrava conforme a hora do dia)
        headers: { "x-ratelimit-reset": String(Date.now() + 9 * 3_600_000) },
      },
      groq: { throw: dnsFail },
    });

  it("cada provedor sai com a causa classificada, horário de retorno e origem da previsão", async () => {
    const t = scenario();
    const err = await t.router.complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExhaustedError);
    const last = (p: string) =>
      t.health.filter((h) => h.provider === p).at(-1)!.patch;
    expect(last("gemini")).toMatchObject({
      status: "quota",
      cause: "quota_daily",
      httpStatus: 429,
      retrySource: "provider",
      breakerKind: "quota",
    });
    expect(last("openrouter")).toMatchObject({
      status: "quota",
      cause: "quota_daily",
      retrySource: "provider",
    });
    // o reset vem em epoch: ~9 h à frente (o relógio do teste é falso, o do adaptador é real)
    expect(last("openrouter").retryAt!.getTime()).toBeGreaterThan(
      NOW + 7 * 3_600_000,
    );
    // Groq: rede (DNS), não "sem cota"; previsão é estimativa.
    expect(last("groq")).toMatchObject({
      status: "down",
      cause: "network_dns",
      retrySource: "estimate",
      breakerKind: "down",
    });
    expect(
      t.logs
        .filter((l) => l.provider === "groq" && l.status === "ERROR")
        .every((l) => l.errorCause === "network_dns"),
    ).toBe(true);
    expect(t.registry.state("groq")?.reason).toBe(
      CAUSE_LABEL.network_dns.toLowerCase(),
    );
  });

  it("nenhuma chamada paga com ALLOW_PAID_MODELS=false, mesmo com rota paga configurada", async () => {
    const t = setup(
      {
        gemini: { status: 429, body: "PerDay quota" },
        openrouter: { status: 429, body: "free-models-per-day" },
        groq: { status: 503, body: "overloaded" },
      },
      {
        ALLOW_PAID_MODELS: "false",
        ANTHROPIC_API_KEY: "test-paid-0000000000",
        OPENAI_API_KEY: "test-paid-0000000000",
      },
      {
        paidRouting: {
          atlas: { provider: "anthropic", model: "claude-sonnet-5-5" },
        },
      },
    );
    await t.router.complete(req).catch(() => null);
    await t.router.complete({ ...req, prompt: "de novo" }).catch(() => null);
    expect(t.calls.filter((c) => c === "pago")).toHaveLength(0);
    expect(
      t.logs.filter((l) => l.status === "SUCCESS" || (l.costUsd ?? 0) > 0),
    ).toHaveLength(0);
    expect(
      t.logs
        .filter((l) => l.provider === "anthropic")
        .every((l) => l.status === "BLOCKED"),
    ).toBe(true);
  });

  it("chave recusada é configuração: breaker fica aberto até corrigir, sem previsão de cota", async () => {
    const t = setup({ gemini: { status: 401, body: "API key not valid" } });
    await t.router.complete(req).catch(() => null);
    const p = t.health.find((h) => h.provider === "gemini")!.patch;
    expect(p).toMatchObject({
      status: "misconfigured",
      cause: "auth_invalid",
      retryAt: null,
      breakerKind: "misconfigured",
    });
  });
});

// ---------------------------------------------------------------- persistência e tela
describe("gravação, reidratação e visão do painel", () => {
  it("healthData grava só o que veio; sucesso limpa o breaker", () => {
    const at = new Date(NOW);
    const bad = healthData(
      {
        status: "quota",
        error: "Gemini: cota diária esgotada",
        cause: "quota_daily",
        httpStatus: 429,
        model: "gemini-2.5-flash",
        cooldownUntil: new Date(NOW + 1000),
        retryAt: new Date(NOW + 2000),
        retrySource: "estimate",
        breakerKind: "quota",
      },
      at,
    );
    expect(bad).toMatchObject({
      status: "quota",
      lastErrorCause: "quota_daily",
      lastHttpStatus: 429,
      lastModel: "gemini-2.5-flash",
      retrySource: "estimate",
      breakerKind: "quota",
      lastErrorAt: at,
    });
    const good = healthData({ status: "ok", ok: true, model: "m" }, at);
    expect(good).toMatchObject({
      status: "ok",
      cooldownUntil: null,
      retryAt: null,
      breakerKind: null,
      lastOkAt: at,
    });
  });

  it("failurePatch: config vira misconfigured sem previsão; cota sem prazo vira estimativa", () => {
    expect(
      failurePatch("groq", new ProviderCallError("auth", "x", 401), "m", NOW),
    ).toMatchObject({
      status: "misconfigured",
      retryAt: null,
      retrySource: null,
    });
    const q = failurePatch(
      "gemini",
      new ProviderCallError("quota", "x", 429, null, "quota_daily"),
      "m",
      NOW,
    );
    expect(q).toMatchObject({ status: "quota", retrySource: "estimate" });
    expect(q.retryAt!.toISOString()).toBe("2026-12-24T08:00:00.000Z");
    expect(
      failurePatch(
        "groq",
        new ProviderCallError("quota", "x", 429, 5000),
        "m",
        NOW,
      ),
    ).toMatchObject({ retrySource: "provider" });
  });

  it("reinício reabre só cota/queda ainda vigentes (configuração é revalidada no boot)", () => {
    const opened: string[] = [];
    const reg = {
      open: (p: string, ms: number, kind: string) =>
        opened.push(`${p}:${kind}:${ms}`),
    };
    const n = rehydrateBreakers(
      [
        {
          provider: "gemini",
          status: "quota",
          cooldownUntil: new Date(NOW + 60_000),
          breakerReason: "cota diária esgotada",
          lastError: null,
        },
        {
          provider: "openrouter",
          status: "quota",
          cooldownUntil: new Date(NOW - 1),
          breakerReason: null,
          lastError: null,
        },
        {
          provider: "groq",
          status: "misconfigured",
          cooldownUntil: null,
          breakerReason: null,
          lastError: "x",
        },
      ],
      reg,
      NOW,
    );
    expect(n).toBe(1);
    expect(opened).toEqual(["gemini:quota:60000"]);
  });

  const row = (over: Partial<HealthRow>): HealthRow => ({
    status: "ok",
    lastCheckAt: null,
    lastOkAt: null,
    lastError: null,
    lastErrorCause: null,
    lastErrorAt: null,
    lastHttpStatus: null,
    lastModel: null,
    retryAt: null,
    retrySource: null,
    breakerKind: null,
    breakerReason: null,
    cooldownUntil: null,
    ...over,
  });

  it("painel: cota com previsão estimada marcada como estimativa, em Brasília", () => {
    const now = new Date(NOW);
    const d = providerDiagnostic(
      row({
        status: "quota",
        lastError: "Gemini: cota diária esgotada (HTTP 429).",
        lastErrorCause: "quota_daily",
        lastErrorAt: now,
        lastHttpStatus: 429,
        lastModel: "gemini-2.5-flash",
        cooldownUntil: new Date(NOW + 15 * 60_000),
        breakerKind: "quota",
        retryAt: new Date("2026-12-24T08:00:00Z"),
        retrySource: "estimate",
      }),
      [
        {
          status: "SUCCESS",
          errorCause: null,
          errorKind: null,
          count: 10,
          inputTokens: 1000,
          outputTokens: 200,
        },
        {
          status: "ERROR",
          errorCause: "quota_daily",
          errorKind: "quota",
          count: 3,
          inputTokens: 0,
          outputTokens: 0,
        },
        {
          status: "ERROR",
          errorCause: null,
          errorKind: "timeout",
          count: 1,
          inputTokens: 0,
          outputTokens: 0,
        },
        {
          status: "SKIPPED",
          errorCause: null,
          errorKind: null,
          count: 2,
          inputTokens: 0,
          outputTokens: 0,
        },
      ],
      true,
      now,
    );
    expect(d.state).toBe("quota");
    expect(d.isConfig).toBe(false);
    expect(d.lastError).toMatchObject({
      label: "Cota diária esgotada",
      httpStatus: 429,
      model: "gemini-2.5-flash",
    });
    expect(d.breaker.open).toBe(true);
    expect(d.nextAttemptAt).toBe(new Date(NOW + 15 * 60_000).toISOString());
    expect(d.forecast).toMatchObject({ source: "estimate" });
    expect(d.forecast!.label).toMatch(
      /^estimativa: por volta de 24\/12\/2026,? 05:00 \(o provedor não informou\)$/,
    );
    expect(d.usage).toMatchObject({
      calls: 14,
      ok: 10,
      errors: 4,
      skipped: 2,
      inputTokens: 1000,
      outputTokens: 200,
    });
    expect(d.usage.byCause[0]).toMatchObject({
      cause: "quota_daily",
      count: 3,
    });
  });

  it("painel: chave inválida é configuração, sem previsão de cota e sem próxima tentativa automática", () => {
    const d = providerDiagnostic(
      row({
        status: "misconfigured",
        lastError: "Groq: chave inválida (HTTP 401).",
        lastErrorCause: "auth_invalid",
        lastHttpStatus: 401,
        retryAt: new Date(NOW + 1000),
        retrySource: "estimate",
      }),
      [],
      true,
      new Date(NOW),
    );
    expect(d.isConfig).toBe(true);
    expect(d.forecast).toBeNull();
    expect(d.nextAttemptAt).toBeNull();
    expect(d.lastError!.action).toMatch(/^Configuração/);
    expect(d.breaker.label).toMatch(/até corrigir/);
  });
});
