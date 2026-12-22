// Benchmark reproduzível: 3 missões de exemplo (planejamento simples, tarefa de
// código pequena e revisão de código) rodadas nos provedores disponíveis, com
// tempo, tokens, sucesso e qualidade básica (saída válida, testes passando,
// revisão correta). Respeita a fila/limites e avisa antes de consumir cota.
// SOMENTE NO SERVIDOR.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/persistence/db";
import { parseCodeReview, parsePlan, validatePlan } from "@/orchestrator/prompts";
import { LoggedMockProvider } from "@/providers";
import { PROVIDERS, type ProviderId } from "@/providers/catalog";
import { sharedRegistry } from "@/providers/control";
import { MockProvider } from "@/providers/mock";
import { RouterProvider } from "@/providers/router";
import { currentLlmConfig, resolveProfile } from "@/providers/settings";
import type { LLMProvider } from "@/providers/types";
import { ensureLlmSettings, paidSpentUsd, prismaCallLogger } from "@/lib/llm-server";

export const BENCH_CASES = [
  { id: "plan", label: "Planejamento simples" },
  { id: "code", label: "Tarefa de código pequena" },
  { id: "review", label: "Revisão de código" },
] as const;
type CaseId = (typeof BENCH_CASES)[number]["id"];

const AGENTS = ["atlas", "sofia", "leo", "kai", "mia", "otto", "vera", "rex", "bia"];

const PROMPTS: Record<CaseId, { system: string; prompt: string; maxTokens: number }> = {
  plan: {
    system: "Você é Sofia, planejadora do AgentHub. Responda em português do Brasil e apenas com JSON válido.",
    prompt: [
      'Missão: "Lançamento do newsletter mensal da empresa". Objetivo: planejar conteúdo, lista de contatos, design simples e métricas de abertura.',
      `Quebre em 3 a 6 tarefas. Responsáveis possíveis (slug): ${AGENTS.filter((a) => a !== "atlas").join(", ")}.`,
      'Formato: {"summary": string, "tasks": [{"key": "T1", "title": string, "description": string, "acceptanceCriteria": string, "assignee": slug, "dependsOn": ["T1"...], "priority": 1-3}]}',
      "Use dependsOn só com keys anteriores. Nada fora do JSON.",
    ].join("\n"),
    maxTokens: 1500,
  },
  code: {
    system: "Você é Kai, engenheiro de software. Responda apenas com o código pedido.",
    prompt: [
      "Escreva em JavaScript (sem dependências) a função `slugify(text)` que:",
      "- remove acentos; - deixa tudo minúsculo; - troca qualquer sequência de caracteres que não seja letra/número por um único hífen;",
      "- remove hífens do começo e do fim.",
      'Exemplos: slugify("Olá, Mundo!") === "ola-mundo"; slugify("  Ação  Rápida 2026 ") === "acao-rapida-2026".',
      "Responda SOMENTE com um bloco ```js contendo a função (sem export, sem testes).",
    ].join("\n"),
    maxTokens: 800,
  },
  review: {
    system: "Você é Vera, revisora de código. Responda apenas com JSON válido.",
    prompt: [
      "Revise este código e diga se pode ir para produção:",
      "```js",
      "function media(valores) {",
      "  let soma = 0;",
      "  for (const v of valores) soma += v;",
      "  return soma / valores.length;",
      "}",
      "```",
      'Formato: {"approved": boolean, "summary": string, "approvedPoints": string[], "risks": string[], "requestedChanges": string[]}',
    ].join("\n"),
    maxTokens: 800,
  },
};

const CODE_TESTS: [string, string][] = [
  ["Olá, Mundo!", "ola-mundo"],
  ["  Ação  Rápida 2026 ", "acao-rapida-2026"],
  ["--Já-É--", "ja-e"],
  ["São Paulo/SP", "sao-paulo-sp"],
];

/** Roda a função gerada num processo separado sem acesso a arquivos, processos ou variáveis. */
async function runSlugifyTests(code: string): Promise<{ passed: number; total: number; error: string | null }> {
  const harness = `${code}\n;(() => { const cases = ${JSON.stringify(CODE_TESTS)}; let ok = 0; for (const [i, o] of cases) { try { if (slugify(i) === o) ok++; } catch {} } process.stdout.write("@@RESULT@@" + ok); })();`;
  const attempt = (flag: string) =>
    new Promise<{ out: string; err: string; code: number | null }>((resolve) => {
      const child = spawn(process.execPath, [flag, "--disallow-code-generation-from-strings", "-e", harness], { env: {} as NodeJS.ProcessEnv, cwd: tmpdir(), timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout?.on("data", (d: Buffer) => (out += String(d).slice(0, 2000)));
      child.stderr?.on("data", (d: Buffer) => (err += String(d).slice(0, 2000)));
      child.on("close", (c: number | null) => resolve({ out, err, code: c }));
      child.on("error", (e: Error) => resolve({ out, err: e.message, code: 1 }));
    });
  let r = await attempt("--permission");
  if (/bad option/i.test(r.err)) r = await attempt("--experimental-permission");
  const m = /@@RESULT@@(\d+)/.exec(r.out);
  if (!m) return { passed: 0, total: CODE_TESTS.length, error: (r.err || "sem resultado").split("\n").slice(0, 3).join(" ").slice(0, 300) };
  return { passed: Number(m[1]), total: CODE_TESTS.length, error: null };
}

function extractCode(text: string): string {
  const m = /```(?:js|javascript)?\s*\n([\s\S]*?)```/i.exec(text);
  return (m ? m[1] : text).trim().slice(0, 8000);
}

export interface BenchTarget {
  provider: string;
  model: string;
  label: string;
}

/** Provedores/modelos que o benchmark vai usar no perfil atual. */
export function benchmarkTargets(): { profile: string; targets: BenchTarget[] } {
  const cfg = currentLlmConfig();
  const r = resolveProfile(cfg);
  if (r.profile === "mock") return { profile: "mock", targets: [{ provider: "mock", model: "mock-1", label: "Simulação (MockProvider)" }] };
  const reg = sharedRegistry();
  const targets: BenchTarget[] = r.freeReady
    .filter((p) => reg.state(p)?.kind !== "misconfigured")
    .map((p) => ({ provider: p, model: cfg.models[p].main, label: `${PROVIDERS[p].name} · ${cfg.models[p].main}` }));
  if (r.profile === "paid") {
    for (const pr of new Set(Object.values(cfg.paidRouting).map((x) => `${x.provider}|${x.model}`))) {
      const [p, m] = pr.split("|");
      targets.push({ provider: p, model: m, label: `${PROVIDERS[p as ProviderId].name} · ${m}` });
    }
  }
  return { profile: r.profile, targets };
}

export interface CaseResult {
  case: CaseId;
  ok: boolean;
  valid: boolean;
  quality: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  attempts: number;
  error: string | null;
}

async function runCase(provider: LLMProvider, t: BenchTarget, c: CaseId, benchmarkId: string): Promise<CaseResult> {
  const p = PROMPTS[c];
  const validate =
    c === "plan"
      ? (text: string) => {
          const plan = parsePlan(text);
          const errs = validatePlan(plan, AGENTS);
          if (errs.length) throw new Error(errs.join(" "));
        }
      : c === "review"
        ? (text: string) => void parseCodeReview(text)
        : (text: string) => {
            if (!/function\s+slugify|slugify\s*=/.test(text)) throw new Error("sem a função slugify");
          };
  const t0 = Date.now();
  try {
    const res = await provider.complete({
      purpose: "benchmark",
      system: p.system,
      prompt: p.prompt,
      maxTokens: p.maxTokens,
      hints: { case: c },
      validate,
      only: t.provider === "mock" ? undefined : { provider: t.provider, model: t.model },
      benchmarkId,
      agentSlug: c === "plan" ? "sofia" : c === "code" ? "kai" : "vera",
      signal: AbortSignal.timeout(120_000),
    });
    const latencyMs = Date.now() - t0;
    let ok = true;
    let quality = "saída válida";
    if (c === "plan") {
      const plan = parsePlan(res.text);
      quality = `plano válido com ${plan.tasks.length} tarefa(s)`;
    } else if (c === "code") {
      const r = await runSlugifyTests(extractCode(res.text));
      ok = r.passed === r.total;
      quality = `testes: ${r.passed}/${r.total}${r.error ? ` (${r.error})` : ""}`;
    } else {
      const v = parseCodeReview(res.text);
      const found = /vazi|zero|length|nan|divis/i.test([v.summary, ...v.risks, ...v.requestedChanges].join(" "));
      ok = !v.approved && found;
      quality = !v.approved ? (found ? "reprovou e apontou a divisão por zero" : "reprovou sem apontar o bug") : "aprovou código com bug";
    }
    return { case: c, ok, valid: true, quality, latencyMs, inputTokens: res.inputTokens, outputTokens: res.outputTokens, costUsd: res.costUsd, attempts: res.meta?.attempts ?? 1, error: null };
  } catch (e) {
    return { case: c, ok: false, valid: false, quality: "sem saída válida", latencyMs: Date.now() - t0, inputTokens: 0, outputTokens: 0, costUsd: 0, attempts: 0, error: (e as Error).message.slice(0, 300) };
  }
}

export function benchmarkReport(run: { id: string; profile: string; startedAt: Date; finishedAt: Date | null }, results: { target: BenchTarget; cases: CaseResult[] }[]): string {
  const lines = [
    `# Benchmark de provedores — ${run.startedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`,
    "",
    `Perfil: **${run.profile}**${run.profile === "mock" ? " (SIMULAÇÃO: respostas do MockProvider, nenhuma IA real chamada)" : ""} · id ${run.id}`,
    "",
    "| Provedor · modelo | Missão | Sucesso | Qualidade | Tempo (s) | Tokens entrada | Tokens saída | Tentativas | Custo |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of results) {
    for (const c of r.cases) {
      lines.push(
        `| ${r.target.label} | ${BENCH_CASES.find((x) => x.id === c.case)?.label} | ${c.ok ? "✅" : "❌"} | ${c.error ? `erro: ${c.error.replace(/\|/g, "/")}` : c.quality} | ${(c.latencyMs / 1000).toFixed(1)} | ${c.inputTokens} | ${c.outputTokens} | ${c.attempts} | US$ ${c.costUsd.toFixed(4)} |`,
      );
    }
  }
  lines.push("", "## Resumo por provedor", "", "| Provedor · modelo | Sucesso | Tempo total (s) | Tokens |", "|---|---|---|---|");
  for (const r of results) {
    const ok = r.cases.filter((c) => c.ok).length;
    lines.push(`| ${r.target.label} | ${ok}/${r.cases.length} | ${(r.cases.reduce((a, c) => a + c.latencyMs, 0) / 1000).toFixed(1)} | ${r.cases.reduce((a, c) => a + c.inputTokens + c.outputTokens, 0)} |`);
  }
  return lines.join("\n");
}

const g = globalThis as unknown as { __agenthubBenchmark?: string | null };

export function benchmarkRunning() {
  return g.__agenthubBenchmark ?? null;
}

/** Inicia em segundo plano e devolve o id. Um benchmark por vez. */
export async function startBenchmark(by: string): Promise<string> {
  if (g.__agenthubBenchmark) throw new Error("Já há um benchmark rodando.");
  await ensureLlmSettings(true);
  const { profile, targets } = benchmarkTargets();
  if (!targets.length) throw new Error("Nenhum provedor disponível para o benchmark (configure uma chave em Provedores de IA).");
  const run = await prisma.benchmarkRun.create({ data: { profile, startedBy: by, providers: targets as unknown as Prisma.InputJsonValue } });
  g.__agenthubBenchmark = run.id;
  void (async () => {
    const results: { target: BenchTarget; cases: CaseResult[] }[] = [];
    try {
      const cfg = currentLlmConfig();
      const provider: LLMProvider =
        profile === "mock"
          ? new LoggedMockProvider(new MockProvider({ latencyMs: Number(process.env.MOCK_LATENCY_MS ?? 0) || 0 }), prismaCallLogger)
          : new RouterProvider({ config: cfg, profile: profile as "free" | "paid", registry: sharedRegistry(), logger: prismaCallLogger, paidSpentUsd });
      for (const t of targets) {
        const cases: CaseResult[] = [];
        for (const c of BENCH_CASES) cases.push(await runCase(provider, t, c.id, run.id));
        results.push({ target: t, cases });
        await prisma.benchmarkRun.update({ where: { id: run.id }, data: { results: results as unknown as Prisma.InputJsonValue } });
      }
      const finishedAt = new Date();
      await prisma.benchmarkRun.update({
        where: { id: run.id },
        data: { status: "DONE", finishedAt, results: results as unknown as Prisma.InputJsonValue, report: benchmarkReport({ ...run, finishedAt }, results) },
      });
      await prisma.event.create({ data: { type: "BENCHMARK_DONE", summary: `Benchmark de provedores concluído (${targets.length} provedor(es), perfil ${profile}).` } });
    } catch (e) {
      await prisma.benchmarkRun.update({ where: { id: run.id }, data: { status: "ERROR", finishedAt: new Date(), error: (e as Error).message.slice(0, 500), results: results as unknown as Prisma.InputJsonValue } });
    } finally {
      g.__agenthubBenchmark = null;
    }
  })();
  return run.id;
}
