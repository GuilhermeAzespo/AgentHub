// Montagem dos prompts enviados ao provedor de IA. Os mesmos prompts servem
// para provedores reais; o MockProvider ignora o texto e usa os hints.
import { z } from "zod";
import type { AgentProfile, MissionPlan, MissionRecord, TaskRecord, ToolInfo } from "@/domain/types";
import { FILE_FORMAT_INSTRUCTIONS } from "@/code/blocks";

export function agentSystemPrompt(agent: AgentProfile): string {
  return [
    `Você é ${agent.name}, ${agent.role} na corporação de agentes AgentHub.`,
    agent.description,
    `Responsabilidades: ${agent.responsibilities.join("; ")}.`,
    `Ferramentas autorizadas para o seu cargo: ${agent.tools.join(", ") || "nenhuma"}.`,
    "Nunca execute ações sensíveis sem aprovação humana registrada. Responda em português do Brasil.",
  ].join("\n");
}

export function planPrompt(mission: MissionRecord, team: AgentProfile[], tools: ToolInfo[], hasWorkspace = false): string {
  const teamList = team
    .filter((a) => !a.isOrchestrator)
    .map((a) => `- ${a.slug}: ${a.name}, ${a.role} — ${a.specialty}. Ferramentas: ${a.tools.join(", ")}`)
    .join("\n");
  const toolList = tools.map((t) => `- ${t.slug}${t.sensitive ? " (SENSÍVEL: exige aprovação)" : ""}: ${t.description}`).join("\n");
  return [
    `Missão: ${mission.title}`,
    `Objetivo: ${mission.objective}`,
    mission.context ? `Contexto: ${mission.context}` : "",
    mission.deadline ? `Prazo: ${mission.deadline.toISOString()}` : "",
    `Limite de custo: US$ ${mission.costLimitUsd}`,
    "",
    "Equipe disponível:",
    teamList,
    "",
    "Ferramentas:",
    toolList,
    "",
    hasWorkspace
      ? "Esta é uma missão de DESENVOLVIMENTO com workspace e branch próprios: cada tarefa deve produzir arquivos do projeto (código, testes, scripts, docs). Kai escreve o código, Mia dados/scripts, Leo pesquisa e referências, Sofia o plano, Otto build e preview. A Vera revisa o diff e roda os testes no final."
      : "",
    "Quebre a missão em tarefas. Tarefas independentes não devem depender umas das outras (rodam em paralelo).",
    "Atribua cada tarefa a um agente cujo cargo permita a ferramenta escolhida.",
    'Responda APENAS com JSON no formato: {"summary": string, "tasks": [{"key": "T1", "title": string, "description": string, "acceptanceCriteria": string, "assignee": slug, "dependsOn": [keys], "tool": slug|null, "priority": 1-3}]}',
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Corta textos longos mantendo começo e fim (onde costumam estar o resumo e a
 * conclusão). Menos contexto repetido = menos tokens de entrada por chamada.
 */
export function clip(text: string | null | undefined, max: number): string {
  const s = text ?? "";
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.7);
  return `${s.slice(0, head)}\n… (${s.length - max} caracteres omitidos) …\n${s.slice(-(max - head))}`;
}

/** Limites de contexto por bloco do prompt. */
export const CONTEXT_LIMITS = { depOutput: 2_500, reviewNotes: 2_000, reviewOutput: 16_000, consolidateOutput: 3_000, files: 200 };

export function executePrompt(
  mission: MissionRecord,
  task: TaskRecord,
  deps: TaskRecord[],
  tool: ToolInfo | null,
  workspace: { branch: string; files: string[] } | null = null,
): string {
  return [
    workspace
      ? `${FILE_FORMAT_INSTRUCTIONS}\nBranch da missão: ${workspace.branch}\nArquivos atuais do projeto:\n${workspace.files.slice(0, CONTEXT_LIMITS.files).join("\n")}${workspace.files.length > CONTEXT_LIMITS.files ? `\n… e mais ${workspace.files.length - CONTEXT_LIMITS.files} arquivo(s)` : ""}`
      : "",
    `Missão: ${mission.title} — ${mission.objective}`,
    `Sua tarefa: ${task.title}`,
    task.description,
    `Critério de aceite: ${task.acceptanceCriteria}`,
    tool ? `Ferramenta disponível: ${tool.name}` : "",
    deps.length ? "Resultados das tarefas anteriores:\n" + deps.map((d) => `### ${d.title}\n${clip(d.output, CONTEXT_LIMITS.depOutput)}`).join("\n") : "",
    task.reviewNotes ? `A revisão devolveu sua entrega anterior com estas observações (não repita a mesma entrega): ${clip(task.reviewNotes, CONTEXT_LIMITS.reviewNotes)}` : "",
    "Entregue o resultado completo da tarefa.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function reviewPrompt(task: TaskRecord, output: string): string {
  return [
    `Revise a entrega da tarefa "${task.title}".`,
    `Critério de aceite: ${task.acceptanceCriteria}`,
    `Entrega:\n${clip(output, CONTEXT_LIMITS.reviewOutput)}`,
    'Responda APENAS com JSON: {"approved": boolean, "notes": string}',
  ].join("\n\n");
}

export function consolidatePrompt(mission: MissionRecord, tasks: TaskRecord[]): string {
  return [
    `Consolide o resultado final da missão "${mission.title}" para o usuário.`,
    `Objetivo: ${mission.objective}`,
    ...tasks.map((t) => `### ${t.title} (${t.status})\n${t.output ? clip(t.output, CONTEXT_LIMITS.consolidateOutput) : "(sem entrega)"}`),
    "Escreva um resumo executivo em Markdown: o que foi feito, resultado, riscos e próximos passos.",
  ].join("\n\n");
}

export function codeReviewPrompt(
  mission: MissionRecord,
  material: { patch: string; files: string[]; additions: number; deletions: number },
  checks: { command: string; status: string; summary: string }[],
): string {
  const patch = material.patch.length > 60_000 ? material.patch.slice(0, 60_000) + "\n… (diff truncado)" : material.patch;
  return [
    `Revise o código entregue na missão "${mission.title}".`,
    `Objetivo: ${mission.objective}`,
    `Arquivos: ${material.files.length} (+${material.additions} −${material.deletions})`,
    "Testes e build:",
    checks.length ? checks.map((c) => `- ${c.command}: ${c.status} — ${c.summary}`).join("\n") : "- nenhum comando configurado",
    "Diff:",
    patch,
    'Responda APENAS com JSON: {"approved": boolean, "summary": string, "approvedPoints": [string], "risks": [string], "requestedChanges": [string]}',
    "Peça ajustes (approved=false) se houver bug, teste falhando, segredo no código ou algo fora do escopo.",
  ].join("\n\n");
}

const codeReviewSchema = z.object({
  approved: z.boolean(),
  summary: z.string().default(""),
  approvedPoints: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  requestedChanges: z.array(z.string()).default([]),
});

export type CodeReviewVerdict = z.infer<typeof codeReviewSchema>;

export function parseCodeReview(text: string): CodeReviewVerdict {
  return codeReviewSchema.parse(extractJson(text));
}

// ---------- parsing das respostas ----------

const planSchema = z.object({
  summary: z.string().min(1),
  tasks: z
    .array(
      z.object({
        key: z.string().min(1),
        title: z.string().min(1),
        description: z.string().default(""),
        acceptanceCriteria: z.string().default(""),
        assignee: z.string().min(1),
        dependsOn: z.array(z.string()).default([]),
        tool: z.string().nullish(),
        priority: z.number().int().min(1).max(3).optional(),
      }),
    )
    .min(1)
    .max(30),
});

const reviewSchema = z.object({ approved: z.boolean(), notes: z.string().default("") });

/** Extrai o primeiro objeto JSON do texto (modelos às vezes envolvem em ```json). */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Resposta sem JSON");
  return JSON.parse(text.slice(start, end + 1));
}

export function parsePlan(text: string): MissionPlan {
  return planSchema.parse(extractJson(text));
}

export function parseReview(text: string): { approved: boolean; notes: string } {
  return reviewSchema.parse(extractJson(text));
}

/** Valida o grafo do plano: chaves únicas, dependências existentes, agentes existentes e sem ciclos. */
export function validatePlan(plan: MissionPlan, agentSlugs: string[]): string[] {
  const errors: string[] = [];
  const keys = new Set<string>();
  for (const t of plan.tasks) {
    if (keys.has(t.key)) errors.push(`Chave de tarefa duplicada: ${t.key}`);
    keys.add(t.key);
    if (!agentSlugs.includes(t.assignee)) errors.push(`Agente inexistente em ${t.key}: ${t.assignee}`);
  }
  for (const t of plan.tasks) {
    for (const d of t.dependsOn) if (!keys.has(d)) errors.push(`${t.key} depende de tarefa inexistente: ${d}`);
  }
  // detecção de ciclo (DFS)
  const graph = new Map(plan.tasks.map((t) => [t.key, t.dependsOn]));
  const state = new Map<string, 1 | 2>();
  const visit = (k: string): boolean => {
    if (state.get(k) === 1) return true;
    if (state.get(k) === 2) return false;
    state.set(k, 1);
    for (const d of graph.get(k) ?? []) if (graph.has(d) && visit(d)) return true;
    state.set(k, 2);
    return false;
  };
  for (const k of graph.keys()) {
    if (visit(k)) {
      errors.push("O plano contém dependências circulares.");
      break;
    }
  }
  return errors;
}
