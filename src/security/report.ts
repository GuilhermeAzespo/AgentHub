// Relatório de segurança de uma execução (Markdown para exportar; a versão
// para PDF é a página /seguranca/varreduras/[id]/imprimir, impressa pelo navegador).
// SOMENTE NO SERVIDOR. Evidências já chegam mascaradas do banco.
import type { PrismaClient, SecurityFinding } from "@prisma/client";
import { formatSP } from "./schedule";
import { aiNotice, readAnalysis, scanResultLabel } from "./ai-status";
import { effectiveStatus, SEVERITY_LABEL, SEVERITY_RANK, STATUS_LABEL, type ToolRun } from "./types";

import { SCAN_KIND_LABEL, TOOL_STATUS_LABEL } from "./report-labels";

/** Achados que a execução viu (abertos por ela ou revistos nela). */
export async function scanFindings(db: PrismaClient, scanId: string): Promise<SecurityFinding[]> {
  const list = await db.securityFinding.findMany({ where: { OR: [{ scanId }, { lastSeenScanId: scanId }] } });
  return list.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.title.localeCompare(b.title));
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export async function scanReportMarkdown(db: PrismaClient, scanId: string): Promise<{ fileName: string; markdown: string }> {
  const scan = await db.securityScan.findUniqueOrThrow({ where: { id: scanId }, include: { repository: true, mission: true } });
  const findings = await scanFindings(db, scanId);
  const tools = (Array.isArray(scan.tools) ? scan.tools : []) as unknown as ToolRun[];
  const lines: string[] = [];
  lines.push(`# Relatório de segurança — ${scan.repository?.name ?? "projeto"}`);
  lines.push("");
  if (scan.isSimulated) lines.push("> **SIMULAÇÃO.** Ferramentas e respostas do Rex/Bia simuladas (MockProvider). Nada aqui vem de um teste real.", "");
  lines.push(`- **Tipo:** ${SCAN_KIND_LABEL[scan.kind] ?? scan.kind} (${scan.trigger})${scan.round > 1 ? ` · rodada ${scan.round}` : ""}`);
  if (scan.mission) lines.push(`- **Missão:** ${scan.mission.title}`);
  const notice = aiNotice(readAnalysis(scan.aiAnalysis), scan.aiStatus, formatSP);
  if (notice) lines.push(`> **${scan.aiStatus === "pending" ? "Análise de IA pendente" : "Sem análise de IA"}.** ${notice}`, "");
  lines.push(`- **Resultado:** ${scan.status === "BLOCKED" && !notice ? "BLOQUEADO (crítico/alto aberto)" : scanResultLabel(scan.status, scan.aiStatus).label}`);
  lines.push(`- **Início:** ${formatSP(scan.startedAt)} (America/Sao_Paulo) · **Duração:** ${Math.round(scan.durationMs / 1000)} s`);
  lines.push(`- **Escopo testado:** ${scan.scope || "—"}`);
  lines.push("");
  if (scan.summary) lines.push("## Resumo", "", scan.summary, "");
  if (scan.verdict) lines.push("## Parecer da Bia (Blue Team)", "", scan.verdict, "");

  lines.push("## Ferramentas", "", "| Ferramenta | Tipo | Situação | Achados | Duração | Observação |", "|---|---|---|---|---|---|");
  for (const t of tools) {
    lines.push(`| ${cell(t.name)} | ${cell(t.kind)} | ${TOOL_STATUS_LABEL[t.status] ?? t.status} | ${t.findings} | ${Math.round(t.durationMs)} ms | ${cell(t.note ?? "")} |`);
  }
  const missing = tools.filter((t) => t.status === "unavailable").map((t) => t.name);
  if (missing.length) lines.push("", `**Não rodaram por não estarem instaladas no servidor:** ${missing.join(", ")}. Veja docs/deploy-easypanel.md para instalar.`);
  lines.push("");

  lines.push("## Achados", "");
  if (!findings.length) lines.push("Nenhum achado nesta execução.", "");
  for (const f of findings) {
    const st = effectiveStatus(f);
    lines.push(`### [${SEVERITY_LABEL[f.severity]}] ${f.title}`);
    lines.push("");
    lines.push(`- **Situação:** ${STATUS_LABEL[st]}${f.dueAt && !["FIXED", "FALSE_POSITIVE"].includes(st) ? ` · prazo ${formatSP(f.dueAt)}` : ""}`);
    lines.push(`- **Ferramenta:** ${f.tool} (${f.ruleId}) · **Categoria:** ${f.category}${f.cwe ? ` · **${f.cwe}**` : ""}${f.cvss != null ? ` · CVSS ${f.cvss}` : ""}`);
    if (f.location) lines.push(`- **Local:** \`${f.location}\``);
    if (f.description) lines.push(`- **Descrição:** ${f.description}`);
    if (f.evidence) lines.push(`- **Evidência (mascarada):** \`${f.evidence.replace(/`/g, "'")}\``);
    if (f.impact) lines.push(`- **Impacto:** ${f.impact}`);
    if (f.recommendation) lines.push(`- **Recomendação da Bia:** ${f.recommendation}`);
    if (f.triageNote) lines.push(`- **Triagem:** ${f.triageNote}`);
    if (st === "RISK_ACCEPTED" && f.riskAcceptedUntil) lines.push(`- **Risco aceito** por ${f.riskAcceptedBy} até ${formatSP(f.riskAcceptedUntil)}: ${f.riskJustification}`);
    if (f.retestCount) lines.push(`- **Retestes que ainda reproduziram:** ${f.retestCount}`);
    lines.push("");
  }

  if (scan.log) lines.push("## Log", "", "```", scan.log.slice(0, 20_000), "```", "");
  lines.push("---", "Gerado pelo AgentHub. Rex (Red Team) ataca e prova; Bia (Blue Team) faz a triagem e define a correção.");
  const fileName = `seguranca-${(scan.repository?.name ?? "projeto").replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}-${scan.startedAt.toISOString().slice(0, 10)}-${scan.id.slice(-6)}.md`;
  return { fileName, markdown: lines.join("\n") };
}
