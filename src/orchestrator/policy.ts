// Regras de permissão e aprovação. Funções puras: fáceis de testar e de
// reaproveitar (orquestrador, API e interface usam as mesmas regras).
import type { AgentProfile, ToolInfo } from "@/domain/types";

/** O agente só pode usar ferramentas autorizadas para o seu cargo. */
export function canUseTool(agent: Pick<AgentProfile, "tools">, toolSlug: string): boolean {
  return agent.tools.includes(toolSlug);
}

export type ApprovalDecision =
  | { required: false }
  | { required: true; reason: string };

/**
 * Decide se usar uma ferramenta exige aprovação humana.
 * - Ferramentas sensíveis/irreversíveis: SEMPRE exigem (independe da autonomia).
 * - Agentes com autonomia LOW: qualquer ferramenta exige.
 */
export function approvalRequiredForTool(
  agent: Pick<AgentProfile, "autonomy" | "name">,
  tool: Pick<ToolInfo, "sensitive" | "name">,
): ApprovalDecision {
  if (tool.sensitive) {
    return {
      required: true,
      reason: `"${tool.name}" é uma ação sensível ou irreversível e sempre exige aprovação humana.`,
    };
  }
  if (agent.autonomy === "LOW") {
    return {
      required: true,
      reason: `${agent.name} tem autonomia baixa: o uso de "${tool.name}" precisa de aprovação.`,
    };
  }
  return { required: false };
}
