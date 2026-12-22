// MockProvider — SIMULAÇÃO. Não chama nenhuma IA: gera respostas
// determinísticas a partir dos "hints" para que o fluxo completo
// (planejar → delegar → executar → revisar → entregar) rode sem chave de API.
import type { MissionPlan, PlannedTask } from "@/domain/types";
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
        return JSON.stringify(buildMockPlan(String(h.title ?? ""), String(h.objective ?? "")));
      case "execute": {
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
          "## Observações",
          "Este resultado foi gerado pelo MockProvider. Conecte um provedor real (LLM_PROVIDER) para obter conteúdo de verdade.",
        ].join("\n");
      }
    }
  }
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });
}
