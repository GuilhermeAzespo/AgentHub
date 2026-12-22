// MockProvider — SIMULAÇÃO. Não chama nenhuma IA: gera respostas
// determinísticas a partir dos "hints" para que o fluxo completo
// (planejar → delegar → executar → revisar → entregar) rode sem chave de API.
import type { MissionPlan, PlannedTask } from "@/domain/types";
import { mockCodeOutput, mockCodeReview } from "@/code/mock-code";
import { mockRedTeam, mockTriage, type GateItem } from "@/security/ai";
import { approxTokens, estimateCostUsd } from "./pricing";
import type { LLMProvider, LLMRequest, LLMResponse } from "./types";

export interface MockProviderOptions {
  /** Latência artificial por chamada (ms). */
  latencyMs?: number;
  /**
   * Chave da tarefa cuja 1ª entrega a revisora devolve, para demonstrar o
   * ciclo de correção. null desativa.
   */
  rejectFirstAttemptOfTask?: string | null;
}

const SOFTWARE_HINTS = /(c[oó]digo|software|sistema|app|aplicativo|site|api|bug|backend|frontend|integra|automa)/i;

export class MockProvider implements LLMProvider {
  readonly id = "mock";
  readonly isMock = true;
  readonly defaultModel = "mock-1";
  private latencyMs: number;
  private rejectKey: string | null;

  constructor(opts: MockProviderOptions = {}) {
    this.latencyMs = opts.latencyMs ?? 0;
    this.rejectKey = opts.rejectFirstAttemptOfTask === undefined ? "T3" : opts.rejectFirstAttemptOfTask;
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    if (this.latencyMs > 0) await sleep(this.latencyMs, req.signal);
    const text = this.respond(req);
    const model = req.model ?? this.defaultModel;
    const inputTokens = approxTokens(req.system + req.prompt);
    const outputTokens = approxTokens(text);
    return { text, model, inputTokens, outputTokens, costUsd: estimateCostUsd(model, inputTokens, outputTokens) };
  }

  private respond(req: LLMRequest): string {
    const h = req.hints ?? {};
    switch (req.purpose) {
      case "plan":
        return JSON.stringify(
          h.code ? buildMockCodePlan(String(h.title ?? ""), String(h.objective ?? "")) : buildMockPlan(String(h.title ?? ""), String(h.objective ?? "")),
        );
      case "code_review":
        return JSON.stringify(
          mockCodeReview({ round: Number(h.round ?? 1), testsFailed: Boolean(h.testsFailed), files: Array.isArray(h.files) ? (h.files as string[]) : [] }),
        );
      case "red_team":
        return JSON.stringify(
          mockRedTeam({
            patch: String(h.patch ?? ""),
            retest: Array.isArray(h.retest) ? (h.retest as { id: string; title: string; location: string }[]) : [],
            deep: Boolean(h.deep),
          }),
        );
      case "triage":
        return JSON.stringify(mockTriage({ items: Array.isArray(h.items) ? (h.items as GateItem[]) : [] }));
      case "execute": {
        if (h.code) {
          return mockCodeOutput({
            agentSlug: String(h.agentSlug ?? ""),
            taskKey: String(h.taskKey ?? ""),
            taskTitle: String(h.taskTitle ?? ""),
            missionTitle: String(h.missionTitle ?? ""),
            objective: String(h.objective ?? ""),
            attempt: Number(h.attempt ?? 1),
            reviewNotes: (h.reviewNotes as string | null) ?? null,
          });
        }
        const notes = h.reviewNotes ? `\nCorreções aplicadas conforme revisão: ${h.reviewNotes}` : "";
        return (
          `[SIMULADO] ${h.agentName ?? "Agente"} executou "${h.taskTitle ?? "tarefa"}" (tentativa ${h.attempt ?? 1}).\n` +
          `- Entendimento: ${h.taskDescription ?? ""}\n` +
          `- Critério de aceite atendido: ${h.acceptanceCriteria ?? ""}` +
          (h.toolName ? `\n- Ferramenta usada (simulada): ${h.toolName}` : "") +
          notes
        );
      }
      case "review": {
        const reject = this.rejectKey !== null && h.taskKey === this.rejectKey && Number(h.attempt) === 1;
        return JSON.stringify(
          reject
            ? {
                approved: false,
                notes: "[SIMULADO] Faltam detalhes de riscos e testes. Complete e reenvie.",
              }
            : { approved: true, notes: "[SIMULADO] Entrega atende aos critérios de aceite." },
        );
      }
      case "consolidate": {
        const results = Array.isArray(h.results) ? (h.results as { title: string; agent: string }[]) : [];
        return [
          `# Resultado final (SIMULADO) — ${h.title ?? "Missão"}`,
          "",
          `Objetivo: ${h.objective ?? ""}`,
          "",
          "## O que foi feito",
          ...results.map((r) => `- **${r.title}** — ${r.agent}`),
          "",
          ...(h.code
            ? [
                "## Entrega de código",
                "Arquivos, diff, commits, testes e artefatos estão na aba **Entrega de código**. O merge depende da sua aprovação.",
                "",
              ]
            : []),
          "## Observações",
          "Este resultado foi gerado pelo MockProvider. Configure uma chave gratuita em Provedores de IA (perfil free) para obter conteúdo de verdade.",
        ].join("\n");
      }
      case "health":
        return "OK";
      case "benchmark":
        return mockBenchmark(String(h.case ?? ""));
      default:
        return "[SIMULADO] ok";
    }
  }
}

/** Respostas simuladas do benchmark (mesmo formato esperado dos modelos reais). */
function mockBenchmark(kind: string): string {
  if (kind === "plan") return JSON.stringify(buildMockPlan("Lançamento do newsletter", "Planejar o lançamento do newsletter mensal da empresa."));
  if (kind === "code") {
    return [
      "```js",
      "function slugify(text) {",
      "  return String(text)",
      "    .normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')",
      "    .toLowerCase().trim()",
      "    .replace(/[^a-z0-9]+/g, '-')",
      "    .replace(/^-+|-+$/g, '');",
      "}",
      "```",
    ].join("\n");
  }
  if (kind === "review") {
    return JSON.stringify({
      approved: false,
      summary: "[SIMULADO] A função divide por zero quando a lista está vazia.",
      approvedPoints: ["Código curto e legível"],
      risks: ["Divisão por zero com lista vazia retorna NaN"],
      requestedChanges: ["Tratar lista vazia (retornar 0) antes de dividir"],
    });
  }
  return "[SIMULADO] ok";
}

/** Plano simulado: varia um pouco conforme o objetivo envolver software ou não. */
export function buildMockPlan(title: string, objective: string): MissionPlan {
  const isSoftware = SOFTWARE_HINTS.test(`${title} ${objective}`);
  const tasks: PlannedTask[] = [
    {
      key: "T1",
      title: "Pesquisar contexto e referências",
      description: `Levantar informações e referências relevantes para: ${objective}`,
      acceptanceCriteria: "Pelo menos 3 referências resumidas e comparadas.",
      assignee: "leo",
      dependsOn: [],
      tool: "web_search",
      priority: 1,
    },
    {
      key: "T2",
      title: "Levantar dados e métricas",
      description: "Organizar os dados disponíveis e definir métricas de sucesso.",
      acceptanceCriteria: "Tabela de métricas com fonte de cada número.",
      assignee: "mia",
      dependsOn: [],
      tool: "data_analysis",
      priority: 1,
    },
    isSoftware
      ? {
          key: "T3",
          title: "Propor arquitetura e implementação",
          description: "Desenhar a solução técnica, escrever o código principal e os testes.",
          acceptanceCriteria: "Arquitetura descrita, código revisável e testes cobrindo o fluxo principal.",
          assignee: "kai",
          dependsOn: ["T1"],
          tool: "code_sandbox",
          priority: 1,
        }
      : {
          key: "T3",
          title: "Estruturar proposta e recomendações",
          description: "Transformar pesquisa e dados em uma proposta com recomendações e riscos.",
          acceptanceCriteria: "Proposta com recomendações priorizadas e riscos identificados.",
          assignee: "sofia",
          dependsOn: ["T1"],
          tool: null,
          priority: 1,
        },
    {
      key: "T4",
      title: "Consolidar entrega e cronograma",
      description: "Juntar resultados, definir próximos passos e prazos.",
      acceptanceCriteria: "Documento único com resumo executivo, próximos passos e prazos.",
      assignee: "sofia",
      dependsOn: ["T2", "T3"],
      tool: "write_memory",
      priority: 2,
    },
    {
      key: "T5",
      title: "Enviar entrega aos interessados",
      description: "Enviar o resumo final por mensagem aos interessados.",
      acceptanceCriteria: "Mensagem enviada após aprovação humana.",
      assignee: "otto",
      dependsOn: ["T4"],
      tool: "send_message",
      priority: 3,
    },
  ];
  return {
    summary: `[SIMULADO] Plano em ${tasks.length} tarefas: pesquisa e dados em paralelo, ${
      isSoftware ? "implementação técnica" : "proposta"
    }, consolidação e envio (com aprovação humana).`,
    tasks,
  };
}

/** Plano simulado de missão de DESENVOLVIMENTO (com workspace de código). */
export function buildMockCodePlan(title: string, objective: string): MissionPlan {
  const tasks: PlannedTask[] = [
    {
      key: "T1",
      title: "Pesquisar referências técnicas",
      description: `Levantar referências de implementação para: ${objective}`,
      acceptanceCriteria: "docs/referencias.md com referências e a decisão técnica.",
      assignee: "leo",
      dependsOn: [],
      tool: "web_search",
      priority: 1,
    },
    {
      key: "T2",
      title: "Plano técnico e critérios de pronto",
      description: "Definir etapas, responsáveis e o que precisa passar para a entrega estar pronta.",
      acceptanceCriteria: "docs/plano-tecnico.md e README com os comandos do projeto.",
      assignee: "sofia",
      dependsOn: [],
      tool: "write_memory",
      priority: 1,
    },
    {
      key: "T3",
      title: "Implementar a página e a validação",
      description: "Escrever HTML, CSS e JavaScript da página e a validação do formulário, com testes.",
      acceptanceCriteria: "Código revisável e testes automatizados cobrindo a validação.",
      assignee: "kai",
      dependsOn: ["T1", "T2"],
      tool: "code_sandbox",
      priority: 1,
    },
    {
      key: "T4",
      title: "Script de métricas de conversão",
      description: "Criar os dados de exemplo e o script que calcula a conversão.",
      acceptanceCriteria: "scripts/metricas.mjs roda e imprime a conversão.",
      assignee: "mia",
      dependsOn: ["T1"],
      tool: "data_analysis",
      priority: 2,
    },
    {
      key: "T5",
      title: "Scripts de lint, teste, build e preview",
      description: "Configurar os comandos do projeto e garantir o preview da página.",
      acceptanceCriteria: "npm run lint, npm test e npm run build configurados.",
      assignee: "otto",
      dependsOn: ["T3"],
      tool: null,
      priority: 2,
    },
  ];
  return {
    summary: `[SIMULADO] Plano de desenvolvimento em ${tasks.length} tarefas para "${title}": pesquisa e plano em paralelo, implementação com testes, métricas, build/preview; Vera revisa o diff e roda os testes antes da sua aprovação.`,
    tasks,
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });
}
