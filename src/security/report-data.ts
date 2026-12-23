// Dados do relatório de segurança de UMA execução, montados só a partir do que
// está salvo (dá para regenerar o PDF de uma execução antiga). Evidências já
// chegam mascaradas do banco e são mascaradas de novo aqui. SOMENTE NO SERVIDOR.
import type { Prisma, PrismaClient } from "@prisma/client";
import { defaultRetest } from "./ai";
import { aiNotice, readAnalysis, scanResultLabel, type DeterministicPlan } from "./ai-status";
import { SCAN_KIND_LABEL, TOOL_STATUS_LABEL } from "./report-labels";
import { describeSchedule, FREQUENCY_LABEL, formatSP, type Frequency } from "./schedule";
import { phasesOf, type ScanPhase } from "./phases";
import { PHASE_LABEL, PROFILE_LABEL, slugify, TEST_TYPE_LABEL, type PhaseKey, type ScanProfile, type TestType } from "./target";
import type { TargetSnapshot } from "./targets";
import { effectiveStatus, isActive, isBlocking, maskEvidence, securityScore, SEVERITY_RANK, STATUS_LABEL, type Severity, type ToolRun } from "./types";

export interface ReportFinding {
  code: string;
  title: string;
  severity: Severity;
  category: string;
  where: string;
  description: string;
  impact: string;
  evidence: string;
  recommendation: string;
  owner: string;
  retest: string;
  status: string;
  due: string | null;
  tool: string;
  phase: string | null;
  triageNote: string | null;
  earlier: string | null;
  riskAccepted: { by: string; until: string; justification: string } | null;
}

export interface ReportData {
  scanId: string;
  simulated: boolean;
  generatedAt: Date;
  fileName: string;
  company: string;
  companyMissing: boolean;
  system: string;
  target: (Partial<TargetSnapshot> & { ips: string[]; pinnedIp?: string | null; requests?: number; blocked?: string | null; stopped?: string | null }) | null;
  dynamicTested: boolean;
  codeOnlyReason: string | null;
  kindLabel: string;
  profileLabel: string;
  startedAt: Date;
  finishedAt: Date | null;
  durationS: number;
  status: string;
  statusTitle: string;
  statusText: string;
  blockingCount: number;
  score: number;
  counts: Record<Severity, number>;
  total: number;
  findings: ReportFinding[];
  fixed: { title: string; severity: Severity; note: string }[];
  falsePositives: { title: string; justification: string; origin: string }[];
  /** Como os números foram reconciliados: duplicados mesclados, reincidências, falsos positivos e riscos aceitos. */
  reconciliation: string[];
  recommendations: { when: string; text: string }[];
  plan: { when: string; actions: string; owners: string; retest: string }[];
  summary: string[];
  scopeChecked: string[];
  scopeRules: string[];
  limitations: string[];
  verdict: string;
  schedules: { frequency: string; when: string; what: string; next: string; target: string; state: string }[];
  phases: ScanPhase[];
  tools: ToolRun[];
  requestedBy: string | null;
  /** versão deste PDF para a execução (as anteriores ficam no histórico) */
  version: number;
  aiStatus: string;
  /** aviso da capa e do resumo quando o Rex/Bia não rodaram */
  aiNotice: string | null;
  /** triagem determinística (sem IA), quando aplicada */
  deterministicPlan: DeterministicPlan | null;
}

const clip = (s: string | null | undefined, n: number) => {
  const v = (s ?? "").replace(/\s+\n/g, "\n").trim();
  return v.length > n ? `${v.slice(0, n - 1)}…` : v;
};

const range = (codes: string[]) => (codes.length === 0 ? "" : codes.length === 1 ? codes[0] : codes.length === 2 ? `${codes[0]} e ${codes[1]}` : `${codes[0]} a ${codes[codes.length - 1]}`);

function fpOrigin(f: { triageNote: string | null; suppression: { decidedBy: string; source: string; validUntil: Date; revokedAt: Date | null } | null }): string {
  if (f.suppression) {
    const who = f.suppression.source === "usuario" ? `decisão de ${f.suppression.decidedBy}` : f.suppression.source === "bia" ? "triagem da Bia" : "regra de contexto";
    return `${who}, válida até ${formatSP(f.suppression.validUntil)}${f.suppression.revokedAt ? " (revogada)" : ""}`;
  }
  return "regra de contexto da Bia, reavaliada a cada checagem";
}

export async function buildReportData(db: PrismaClient, scanId: string, opts: { version?: number } = {}): Promise<ReportData> {
  const scan = await db.securityScan.findUniqueOrThrow({
    where: { id: scanId },
    include: { repository: { include: { company: true, securitySchedules: { include: { target: true } } } }, mission: true, target: true },
  });
  const scope: Prisma.SecurityFindingWhereInput = scan.workspaceId ? { workspaceId: scan.workspaceId } : { repositoryId: scan.repositoryId, workspaceId: null };
  const now = new Date();
  const raw = await db.securityFinding.findMany({
    where: { OR: [{ scanId }, { lastSeenScanId: scanId }, { ...scope, status: { in: ["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"] } }] },
    include: { assigneeAgent: { select: { name: true } }, scan: { select: { startedAt: true } }, suppression: { select: { decidedBy: true, source: true, validUntil: true, revokedAt: true } } },
  });
  // Achados que existiam DEPOIS desta execução não entram (regenerar um relatório antigo não mistura dado novo).
  const relevant = raw.filter((f) => f.createdAt.getTime() <= (scan.finishedAt ?? now).getTime() + 1000);
  const sorted = relevant.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
  // Uma linha por falha: mesma impressão digital no mesmo escopo nunca aparece duas vezes.
  const seenFp = new Set<string>();
  const listed = sorted.filter((f) => {
    if (!["OPEN", "IN_FIX", "AWAITING_RETEST", "RISK_ACCEPTED"].includes(effectiveStatus(f, now))) return false;
    if (seenFp.has(f.fingerprint)) return false;
    seenFp.add(f.fingerprint);
    return true;
  });
  const duplicates = await db.securityFinding.count({ where: { ...scope, status: "DUPLICATE", createdAt: { lte: new Date((scan.finishedAt ?? now).getTime() + 1000) } } });
  const fixedList = sorted.filter((f) => f.status === "FIXED" && (f.lastSeenScanId === scanId || f.scanId === scanId));
  const fpList = sorted.filter((f) => f.status === "FALSE_POSITIVE" && (f.lastSeenScanId === scanId || f.scanId === scanId));

  const snap = (scan.targetSnapshot ?? null) as (Partial<TargetSnapshot> & { ips?: string[]; pinnedIp?: string | null; requests?: number; blocked?: string | null; stopped?: string | null }) | null;
  const company = snap?.company ?? scan.repository?.company?.name ?? null;
  const repo = scan.repository;
  const system = repo ? `${repo.name}${repo.owner && repo.repo ? ` — ${repo.owner}/${repo.repo}` : ""}` : "Projeto";
  const phases = phasesOf(scan);
  const tools = (Array.isArray(scan.tools) ? scan.tools : []) as unknown as ToolRun[];
  const dynDone = phases.filter((p) => ["dns", "tls_headers", "surface", "auth", "ports"].includes(p.key) && p.status === "done");
  const dynamicTested = dynDone.length > 0;
  const hasTarget = !!(snap && snap.url);
  const codeOnlyReason = dynamicTested
    ? null
    : !hasTarget
      ? "nenhum alvo selecionado (checagem só de código/repositório)"
      : scan.profile === "code"
        ? "perfil “Somente código/repositório” escolhido"
        : (phases.find((p) => ["dns", "tls_headers"].includes(p.key) && p.note)?.note ?? snap?.blocked ?? "as fases dinâmicas não rodaram");

  const codes = new Map<string, string>();
  listed.forEach((f, i) => codes.set(f.id, `SEC-${String(i + 1).padStart(3, "0")}`));
  const findings: ReportFinding[] = listed.map((f) => {
    const st = effectiveStatus(f, now);
    const dyn = !!f.targetHost;
    const where = dyn
      ? `${f.targetHost}${f.targetPort && ![443, 80].includes(f.targetPort) ? `:${f.targetPort}` : ""}${f.targetPath ?? ""}${f.targetIp ? ` (IP ${f.targetIp})` : ""} · ${PHASE_LABEL[(f.phase ?? "tls_headers") as PhaseKey] ?? f.phase} · ${f.tool}`
      : `${f.location || "—"} · ${f.tool}${f.phase === "code" || !f.phase ? "" : ` · ${f.phase}`}`;
    const earlier = f.lastSeenScanId !== scanId && f.scanId !== scanId ? `pendência de checagem anterior (${formatSP(f.scan.startedAt)}), não reavaliada nesta execução` : null;
    return {
      code: codes.get(f.id)!,
      title: clip(f.title, 160),
      severity: f.severity,
      category: f.category,
      where: `${where}${f.updatedAt ? ` · visto em ${formatSP(f.updatedAt)}` : ""}`,
      description: clip(f.description, 700),
      impact: clip(f.impact, 500),
      evidence: maskEvidence(clip(f.evidence, 300)),
      recommendation: clip(f.recommendation, 700) || "A Bia ainda não registrou a recomendação: corrigir a causa e retestar.",
      owner: f.assigneeAgent ? `${f.assigneeAgent.name} + Bia (reteste)` : "A definir na triagem da Bia",
      retest: clip(f.retestCriteria, 400) || defaultRetest(f),
      status: `${STATUS_LABEL[st]}${f.triaged ? "" : " · sem triagem"}`,
      due: f.dueAt ? formatSP(f.dueAt) : null,
      tool: f.tool,
      phase: f.phase,
      triageNote: f.triageNote ? clip(f.triageNote, 300) : null,
      earlier,
      riskAccepted:
        st === "RISK_ACCEPTED" && f.riskAcceptedUntil
          ? { by: f.riskAcceptedBy ?? "—", until: formatSP(f.riskAcceptedUntil), justification: clip(f.riskJustification, 400) }
          : null,
    };
  });

  const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 } as Record<Severity, number>;
  for (const f of listed) counts[f.severity]++;
  const activeCounts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 } as Record<Severity, number>;
  for (const f of listed.filter((x) => isActive(x, now))) activeCounts[f.severity]++;
  const blocking = listed.filter((f) => isBlocking(f, now));
  const total = listed.length;
  const score = securityScore(activeCounts);

  const st = scan.status;
  const analysis = readAnalysis(scan.aiAnalysis);
  const result = scanResultLabel(st, scan.aiStatus);
  const notice = aiNotice(analysis, scan.aiStatus, formatSP);
  const statusTitle = result.title;
  const statusText =
    st === "PASSED" && (scan.aiStatus === "pending" || scan.aiStatus === "deterministic")
      ? `Nenhum achado crítico ou alto nas ferramentas automáticas, mas a análise de IA (Rex/Bia) ${scan.aiStatus === "pending" ? "está pendente" : "não foi feita por decisão do usuário"}: este resultado não é uma aprovação.`
      : st === "BLOCKED"
      ? `${blocking.length} achado(s) crítico(s)/alto(s) precisam ser corrigidos e retestados antes de qualquer merge, entrega ou deploy.`
      : st === "PASSED"
        ? "Nenhum achado crítico ou alto aberto. Médias e baixas seguem no plano de 30 dias, com responsável e prazo."
        : st === "STOPPED"
          ? `A checagem foi parada antes do fim${scan.stoppedBy ? ` por ${scan.stoppedBy}` : ""}. O resultado é parcial e não libera entrega.`
          : st === "ERROR"
            ? "A execução falhou antes de terminar. O resultado é parcial; rode a checagem de novo."
            : "A execução ainda está rodando.";

  const sev = (s: Severity) => findings.filter((f) => f.severity === s);
  const crit = sev("CRITICAL");
  const high = sev("HIGH");
  const med = sev("MEDIUM");
  const low = sev("LOW");
  const ownersOf = (list: ReportFinding[]) => [...new Set(listed.filter((f) => list.some((x) => x.code === codes.get(f.id))).map((f) => f.assigneeAgent?.name).filter(Boolean))].join(", ") || "Kai, Otto (a confirmar pela Bia)";
  const topCats = (list: ReportFinding[]) => [...new Set(list.map((f) => f.category))].slice(0, 4).join(", ");

  const recommendations: { when: string; text: string }[] = [];
  if (crit.length) recommendations.push({ when: "Hoje", text: `${crit.slice(0, 2).map((f) => `${f.title.replace(/\s*\(simulado\)$/, "")} (${f.code})`).join("; ")}${crit.length > 2 ? ` e mais ${crit.length - 2} crítico(s)` : ""}: conter e corrigir.` });
  if (high.length) recommendations.push({ when: "Em até 7 dias", text: `corrigir e retestar os ${high.length} achado(s) alto(s) (${range(high.map((f) => f.code))}).` });
  if (med.length + low.length) recommendations.push({ when: "Em até 30 dias", text: `tratar ${med.length} média(s) e ${low.length} baixa(s), começando por ${topCats([...med, ...low])}.` });
  if (!dynamicTested) recommendations.push({ when: "Próxima checagem", text: hasTarget ? `rodar o teste dinâmico no alvo ${snap?.value ?? snap?.url} (${codeOnlyReason}).` : "cadastrar e autorizar o alvo (DNS/FQDN, IP ou URL) para incluir DNS, TLS, headers e superfície exposta." });
  if (!total) recommendations.push({ when: "Contínuo", text: "manter a rotina de testes regulares; nenhuma pendência aberta nesta checagem." });
  recommendations.push({ when: "Sempre", text: "nenhum achado crítico/alto é fechado sem reteste da Bia registrado neste relatório." });

  const plan = [
    {
      when: "Imediato / 24h",
      actions: crit.length ? `${crit.map((f) => `${f.code} ${f.title}`).join("; ")}` : "Nenhum achado crítico aberto.",
      owners: crit.length ? ownersOf(crit) : "—",
      retest: crit.length ? `Bia retesta os ${crit.length} crítico(s); nenhum pode reproduzir` : "—",
    },
    {
      when: "Até 7 dias",
      actions: high.length ? `Corrigir ${range(high.map((f) => f.code))}: ${high.map((f) => f.title).slice(0, 6).join("; ")}${high.length > 6 ? "…" : ""}` : "Nenhum achado alto aberto.",
      owners: high.length ? ownersOf(high) : "—",
      retest: high.length ? "Rex repete os cenários; Bia valida e registra evidência mascarada" : "—",
    },
    {
      when: "Até 30 dias",
      actions: med.length + low.length ? `Médias e baixas (${range([...med, ...low].map((f) => f.code))}), começando por ${topCats([...med, ...low])}` : "Nenhuma média ou baixa aberta.",
      owners: med.length + low.length ? ownersOf([...med, ...low]) : "—",
      retest: med.length + low.length ? "Varredura completa sem regressão; score recalculado" : "—",
    },
    { when: "Contínuo", actions: "Rotina diária, semanal e mensal do apêndice; portão em toda entrega/PR e checagem de release", owners: "Rex + Bia", retest: "Relatório novo a cada checagem, comparando com a anterior" },
  ];

  const kindLabel = SCAN_KIND_LABEL[scan.kind] ?? scan.kind;
  const profileLabel = scan.profile ? PROFILE_LABEL[scan.profile as ScanProfile] ?? scan.profile : "—";
  const targetName = hasTarget ? `${snap?.value ?? snap?.url}` : null;
  const summary: string[] = [];
  summary.push(
    `Nesta checagem (${kindLabel.toLowerCase()}, perfil ${profileLabel.toLowerCase()}) de ${formatSP(scan.startedAt)}, Rex procurou formas de invadir, vazar dados e burlar as regras de ${system}${targetName && dynamicTested ? `, com testes direcionados ao alvo ${targetName}` : ""}; Bia revisou as defesas, classificou o risco e definiu como corrigir e retestar cada ponto.`,
  );
  if (total) {
    summary.push(
      `O resultado é **${total} vulnerabilidade(s)** em aberto: ${counts.CRITICAL} crítica(s), ${counts.HIGH} alta(s), ${counts.MEDIUM} média(s) e ${counts.LOW} baixa(s)${counts.INFO ? `, além de ${counts.INFO} informativa(s)` : ""}. ${
        blocking.length
          ? `As mais graves: ${blocking
              .slice(0, 3)
              .map((f) => f.title.replace(/\s*\(simulado\)$/, "").toLowerCase())
              .join("; ")}. Por isso, a entrega fica **bloqueada**: corrigir primeiro, retestar depois, liberar só com o parecer da Bia.`
          : "Nenhuma crítica ou alta está aberta: esta checagem não bloqueia a entrega."
      }`,
    );
    summary.push(`As médias e baixas não bloqueiam sozinhas, mas reduzem a superfície de ataque e entram no plano de 30 dias. Todas as ${total} falhas estão escritas neste relatório, uma a uma, com recomendação própria.`);
  } else {
    summary.push("Nenhuma vulnerabilidade ficou aberta nesta checagem. Ausência de achado não é garantia absoluta: é o retrato desta checagem, nesta data e neste escopo.");
  }
  if (!dynamicTested) summary.push(`**Atenção: checagem só de código/repositório.** Nenhum teste dinâmico foi feito no site (DNS, TLS, headers, superfície exposta): ${codeOnlyReason}.`);
  if (notice) summary.unshift(`**${scan.aiStatus === "pending" ? "Análise de IA pendente" : "Sem análise de IA"}.** ${notice}`);
  if (st === "STOPPED") summary.push(`**Execução interrompida${scan.stoppedBy ? ` por ${scan.stoppedBy}` : ""}.** O que rodou até a parada está registrado; nenhum achado foi dado como corrigido com base nela.`);
  if (st === "ERROR") summary.push("**A execução falhou antes de terminar.** Veja o histórico no apêndice e rode de novo.");
  if (fpList.length) summary.push(`${fpList.length} ocorrência(s) foram registradas como falso positivo justificado e não entram na contagem (lista e motivo na conclusão).`);
  if (scan.isSimulated) summary.push("**Execução de simulação:** ferramentas, alvo e respostas do Rex/Bia são de exemplo. Nada aqui vem de um teste real.");

  const ran = (k: PhaseKey) => phases.some((p) => p.key === k && p.status === "done");
  const scopeChecked: string[] = [];
  if (hasTarget && dynamicTested) {
    scopeChecked.push(`Alvo ${snap?.kindLabel ?? ""} ${snap?.value ?? ""} → ${snap?.url}${snap?.ips?.length ? ` (IPs ${snap.ips.join(", ")})` : ""}`);
    for (const p of dynDone) scopeChecked.push(PHASE_LABEL[p.key]);
  }
  if (ran("code")) {
    scopeChecked.push(`Código e repositório ${system}`);
    scopeChecked.push(scan.kind === "DAILY" || scan.profile === "quick" ? "Segredos, dependências e licenças" : "Segredos, dependências, licenças, SAST, container e configuração de deploy");
  }
  if (ran("red_team")) scopeChecked.push("Exercício Red Team do Rex (inclui prompt injection contra os agentes)");
  if (ran("triage")) scopeChecked.push("Triagem da Bia: severidade, falsos positivos, recomendação e reteste");
  if (!scopeChecked.length) scopeChecked.push("Nenhuma fase concluída (veja limitações)");

  const scopeRules: string[] = [];
  if (hasTarget) {
    scopeRules.push(
      snap?.authorization?.by
        ? `Autorização de ${snap.authorization.by}${snap.authorization.at ? ` em ${formatSP(new Date(snap.authorization.at))}` : ""}, válida até ${snap.authorization.expiresAt ? formatSP(new Date(snap.authorization.expiresAt)) : "—"}.`
        : "Alvo sem autorização registrada: nenhum teste dinâmico foi feito.",
    );
    scopeRules.push(
      `Escopo: só ${snap?.host}${snap?.port && ![443, 80].includes(snap.port) ? `:${snap.port}` : ""}, caminho ${snap?.basePath ?? "/"}${snap?.includePaths?.length ? `, incluídos ${snap.includePaths.join(", ")}` : ""}${snap?.excludePaths?.length ? `, excluídos ${snap.excludePaths.join(", ")}` : ""}${snap?.allowSubdomains ? ", subdomínios permitidos" : ", sem subdomínios"}. Redirecionamento para outro domínio é registrado e não seguido.`,
    );
    if (snap?.allowedTests?.length) scopeRules.push(`Testes liberados: ${snap.allowedTests.map((t) => TEST_TYPE_LABEL[t as TestType] ?? t).join("; ")}.`);
    if (snap?.limits) scopeRules.push(`Limites: até ${snap.limits.maxRps} req/s, ${snap.limits.maxConcurrency} simultânea(s), duração máx. ${snap.limits.maxDurationMin} min${snap.limits.windowStart ? `, janela ${snap.limits.windowStart}–${snap.limits.windowEnd} (Brasília)` : ""}${typeof snap.requests === "number" ? `; ${snap.requests} requisição(ões) feitas` : ""}.`);
    scopeRules.push("Tráfego identificado pelo User-Agent AgentHub-Security; conexões fixadas no IP validado (sem metadados de nuvem nem rede interna não autorizada).");
  } else {
    scopeRules.push("Sem alvo dinâmico: nenhuma requisição foi feita a sites ou IPs.");
  }
  scopeRules.push("Evidências sempre mascaradas: segredos e dados pessoais nunca aparecem inteiros.");
  scopeRules.push("Sem instruções de exploração passo a passo neste relatório.");
  scopeRules.push("Ausência de achado não é garantia absoluta: é o retrato desta checagem, nesta data.");

  const limitations: string[] = [];
  for (const p of phases) if (["skipped", "stopped", "error"].includes(p.status)) limitations.push(`${p.label}: ${p.status === "skipped" ? "não rodou" : p.status === "stopped" ? "interrompida" : "erro"}${p.note ? ` (${p.note})` : ""}.`);
  for (const t of tools) if (["unavailable", "skipped", "error"].includes(t.status)) limitations.push(`${t.name}: ${TOOL_STATUS_LABEL[t.status] ?? t.status}${t.note ? ` (${t.note})` : ""}.`);
  if (!dynamicTested) limitations.push(`Teste dinâmico não feito: ${codeOnlyReason}.`);
  if (analysis.rex.status === "pending") limitations.push(`Rex (Red Team) não rodou${analysis.rex.note ? `: ${clip(analysis.rex.note, 200)}` : ""}.`);
  if (analysis.bia.status === "pending") limitations.push(`Triagem da Bia não feita${analysis.bia.note ? `: ${clip(analysis.bia.note, 200)}` : ""}; aplicada a triagem determinística (severidade da regra, dono e prazo padrão).`);
  if (hasTarget && !(snap?.allowedTests ?? []).includes("authenticated")) limitations.push("Área autenticada não testada (teste autenticado não liberado no escopo do alvo).");
  if (hasTarget && !(snap?.allowedTests ?? []).includes("ports")) limitations.push("Portas além da porta do alvo não foram checadas (checagem de portas não liberada).");
  limitations.push("Testes ativos com payload de ataque (injeção, força bruta, negação de serviço) não fazem parte desta versão: só leitura e verificação de configuração.");

  const schedules = (repo?.securitySchedules ?? [])
    .sort((a, b) => ["DAILY", "WEEKLY", "MONTHLY"].indexOf(a.frequency) - ["DAILY", "WEEKLY", "MONTHLY"].indexOf(b.frequency))
    .map((s) => ({
      frequency: { DAILY: "Diário", WEEKLY: "Semanal", MONTHLY: "Mensal" }[s.frequency],
      when: describeSchedule({ ...s, frequency: s.frequency as Frequency }),
      what: FREQUENCY_LABEL[s.frequency as Frequency].replace(/^[^:]+:\s*/, ""),
      next: s.enabled ? formatSP(s.nextRunAt) : "desligado",
      target: s.target ? s.target.value || s.target.url : "só código",
      state: !s.enabled ? "desligado" : s.pausedReason ? `pausado: ${s.pausedReason}` : "ativo",
    }));
  schedules.push({ frequency: "Por entrega / PR", when: "sempre", what: "Portão completo de segurança antes do merge", next: "a cada entrega", target: "alvo autorizado do projeto", state: "ativo" });
  schedules.push({ frequency: "Release", when: "antes de subir", what: "Checagem final depois do merge", next: "a cada release", target: "alvo selecionado", state: "ativo" });

  const blockLine = blocking.length
    ? `Bloqueado. O sistema só volta a entregar depois que ${blocking.length === 1 ? "o achado crítico/alto for corrigido e retestado" : `os ${blocking.length} achados críticos/altos forem corrigidos e retestados`}, com evidência registrada.`
    : st === "PASSED" && scan.aiStatus === "pending"
      ? "Concluído com ressalvas, sem liberação: as ferramentas não acharam crítico/alto, mas a análise do Rex/Bia está pendente. Um novo PDF sai quando a análise for refeita."
      : st === "PASSED" && scan.aiStatus === "deterministic"
        ? "Concluído só com a análise determinística, por decisão registrada do usuário. Sem crítico/alto nas ferramentas; o Rex e a Bia não analisaram esta execução."
        : st === "PASSED"
          ? "Liberado. Não há achado crítico ou alto aberto; médias e baixas seguem o plano de 30 dias, com responsáveis e prazos."
          : "Sem liberação: a checagem não terminou, então não serve de base para entregar.";
  const verdict = `${blockLine}${scan.verdict ? `\n\n${clip(scan.verdict.replace(/^\[SIMULADO\]\s*/, ""), 1500)}` : ""}`;

  // Reconciliação: explica por que o número de linhas não é o número de detecções brutas.
  const repeated = listed.filter((f) => (f.seenCount ?? 1) > 1);
  const acceptedNow = listed.filter((f) => effectiveStatus(f, now) === "RISK_ACCEPTED");
  const reconciliation: string[] = [
    `Cada falha aparece uma vez: a impressão digital (regra + projeto/alvo + arquivo/rota normalizado + identificador) junta a mesma ocorrência em execuções diferentes. Os ${total} achado(s) listados são os mesmos que o painel conta para este ${scan.workspaceId ? "escopo de entrega" : "projeto"}.`,
    repeated.length ? `${repeated.length} achado(s) foram vistos de novo nesta ou em execuções anteriores (contador "visto N vezes"), sem virar linha nova.` : "",
    duplicates ? `${duplicates} registro(s) antigos duplicados foram mesclados ao achado original e não entram na contagem.` : "",
    fpList.length ? `${fpList.length} falso(s) positivo(s) justificado(s) nesta execução não contam no score nem bloqueiam (motivo, responsável e validade na lista abaixo).` : "",
    acceptedNow.length ? `${acceptedNow.length} risco(s) aceito(s) vigente(s) aparecem na lista e no score, mas não bloqueiam até a data de expiração.` : "",
  ].filter(Boolean);

  // data no horário de Brasília (en-CA dá AAAA-MM-DD)
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(scan.finishedAt ?? scan.startedAt);
  const fileName = `relatorio-seguranca-${slugify(company ?? "empresa")}-${slugify(targetName ?? repo?.name ?? "projeto")}-${date}${scan.isSimulated ? "-simulacao" : ""}${(opts.version ?? 1) > 1 ? `-v${opts.version}` : ""}.pdf`;

  return {
    scanId: scan.id,
    simulated: scan.isSimulated,
    generatedAt: now,
    fileName,
    company: company ?? "Empresa não informada",
    companyMissing: !company,
    system,
    target: hasTarget ? { ...snap!, ips: snap?.ips ?? [] } : null,
    dynamicTested,
    codeOnlyReason,
    kindLabel,
    profileLabel,
    startedAt: scan.startedAt,
    finishedAt: scan.finishedAt,
    durationS: Math.round(scan.durationMs / 1000),
    status: st,
    statusTitle,
    statusText,
    blockingCount: blocking.length,
    score,
    counts,
    total,
    findings,
    fixed: fixedList.map((f) => ({ title: clip(f.title, 160), severity: f.severity, note: "corrigido com reteste nesta execução" })),
    falsePositives: fpList.map((f) => ({ title: clip(f.title, 160), justification: clip(f.triageNote, 300) || "justificativa não registrada", origin: fpOrigin(f) })),
    reconciliation,
    recommendations,
    plan,
    summary,
    scopeChecked,
    scopeRules,
    limitations,
    verdict,
    schedules,
    phases,
    tools,
    requestedBy: scan.requestedBy,
    version: opts.version ?? 1,
    aiStatus: scan.aiStatus,
    aiNotice: notice,
    deterministicPlan: analysis.plan,
  };
}
