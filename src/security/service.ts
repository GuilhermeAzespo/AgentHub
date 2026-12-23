// Segurança sobre Prisma: varreduras, achados (deduplicados por impressão
// digital), reteste, triagem da Bia, portão da entrega, aceite de risco com
// expiração, agendas, alvos autorizados e alertas sem repetição.
// SOMENTE NO SERVIDOR.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Prisma, PrismaClient, SecurityFinding, SecurityScan } from "@prisma/client";
import type { PrismaCodeDelivery } from "@/code/delivery";
import { workspaceRoot } from "@/code/workspace";
import type { GateItem, RedTeamResult, TriageResult } from "./ai";
import { aiNotice, classifyAiFailure, deterministicTriage, MAX_AI_ATTEMPTS, nextRetry, readAnalysis, type AiAnalysis, type AiDecision, type AiStatus } from "./ai-status";
import { formatSP } from "./schedule";
import { collectFindings } from "./collect";
import type { GateStart, GateVerdict, SecurityPort } from "./port";
import { DEFAULT_SCHEDULES, nextRunAt, type ScheduleSpec } from "./schedule";
import { EXTERNAL_TOOLS, hasTool } from "./scanners/external";
import { runTargetedDast, type DastHooks, type DastResult, type PhaseStatus } from "./scanners/targeted";
import { findingFingerprint } from "./fingerprint";
import { authorizationState, DYNAMIC_PHASES, dynamicMode, PHASE_LABEL, phasePlan, type PhaseKey, type ScanProfile } from "./target";
import { SecurityTargets, targetSnapshot, targetToDast } from "./targets";

import { phasesOf, type ScanPhase } from "./phases";
export { phasesOf, type ScanPhase };

/** Ganchos da execução (fases na tela, botão de parar). */
export interface ScanHooks {
  shouldStop(): Promise<boolean>;
  signal?: AbortSignal;
}
import {
  countBySeverity,
  effectiveStatus,
  isActive,
  isBlocking,
  isBlockingSeverity,
  maskEvidence,
  MAX_RISK_DAYS,
  SUPPRESSION_DAYS,
  MAX_SECURITY_ROUNDS,
  SEVERITY_LABEL,
  SEVERITY_RANK,
  STATUS_LABEL,
  type FindingStatus,
  type RawFinding,
  type ScanKind,
  type Severity,
  type ToolRun,
} from "./types";

type HistoryEntry = { at: string; by: string; from?: string; to?: string; note: string };
type Scope = { workspaceId: string } | { repositoryId: string | null; workspaceId: null };

const hist = (f: { history: Prisma.JsonValue }) => (Array.isArray(f.history) ? (f.history as HistoryEntry[]) : []);
const addHist = (f: { history: Prisma.JsonValue; status: string }, by: string, note: string, to?: string): Prisma.InputJsonValue =>
  [...hist(f), { at: new Date().toISOString(), by, from: f.status, ...(to ? { to } : {}), note }].slice(-50) as unknown as Prisma.InputJsonValue;
const KIND_PT: Record<string, string> = { GATE: "portão", MANUAL: "manual", DAILY: "diário", WEEKLY: "semanal", MONTHLY: "mensal", RELEASE: "release" };
const toolsOf = (s: { tools: Prisma.JsonValue }) => (Array.isArray(s.tools) ? (s.tools as unknown as ToolRun[]) : []);
/** Substitui a linha da ferramenta (reanálise não duplica "Rex"/"Bia" na tabela). */
const putTool = (tools: ToolRun[], t: ToolRun) => [...tools.filter((x) => x.name !== t.name), t];
const scopeOf = (s: { workspaceId: string | null; repositoryId: string | null }): Scope => (s.workspaceId ? { workspaceId: s.workspaceId } : { repositoryId: s.repositoryId, workspaceId: null });

export function gateItem(f: SecurityFinding): GateItem {
  return { id: f.id, title: f.title, severity: f.severity, category: f.category, cwe: f.cwe, location: f.location, evidence: f.evidence, tool: f.tool, description: f.description, assigneeId: f.assigneeAgentId };
}

export class PrismaSecurity implements SecurityPort {
  readonly targets: SecurityTargets;

  constructor(
    private readonly db: PrismaClient,
    private readonly code: PrismaCodeDelivery,
  ) {
    this.targets = new SecurityTargets(db);
  }

  // ==================================================================
  // Varredura (comum a portão, manual e agendada)
  // ==================================================================

  async createScan(p: {
    kind: ScanKind;
    trigger: string;
    round?: number;
    repositoryId: string | null;
    workspaceId?: string | null;
    missionId?: string | null;
    scheduleId?: string | null;
    isSimulated: boolean;
    targetId?: string | null;
    profile?: ScanProfile;
    phases?: PhaseKey[];
    requestedBy?: string | null;
  }) {
    const target = p.targetId ? await this.db.securityTarget.findUnique({ where: { id: p.targetId }, include: { repository: { include: { company: true } } } }) : null;
    const repo = !target && p.repositoryId ? await this.db.repository.findUnique({ where: { id: p.repositoryId }, include: { company: true } }) : null;
    const snapshot = target
      ? targetSnapshot(target, { company: target.repository?.company?.name ?? null, project: target.repository?.name ?? null })
      : { company: repo?.company?.name ?? null, project: repo?.name ?? null };
    const phases: ScanPhase[] = (p.phases ?? []).map((key) => ({ key, label: PHASE_LABEL[key], status: "pending" }));
    return this.db.securityScan.create({
      data: {
        kind: p.kind,
        trigger: p.trigger,
        round: p.round ?? 1,
        repositoryId: p.repositoryId,
        workspaceId: p.workspaceId ?? null,
        missionId: p.missionId ?? null,
        scheduleId: p.scheduleId ?? null,
        isSimulated: p.isSimulated,
        targetId: target?.id ?? null,
        profile: p.profile ?? "",
        phases: phases as unknown as Prisma.InputJsonValue,
        targetSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        requestedBy: p.requestedBy ?? null,
      },
    });
  }

  /** Atualiza o progresso de uma fase (linguagem simples na tela da execução). */
  async setPhase(scanId: string, key: PhaseKey, status: ScanPhase["status"], note?: string) {
    const scan = await this.db.securityScan.findUnique({ where: { id: scanId }, select: { phases: true } });
    if (!scan) return;
    const list = phasesOf(scan);
    let ph = list.find((x) => x.key === key);
    if (!ph) {
      ph = { key, label: PHASE_LABEL[key], status: "pending" };
      list.push(ph);
    }
    const now = new Date().toISOString();
    ph.status = status;
    if (note !== undefined) ph.note = note.slice(0, 400);
    if (status === "running") ph.startedAt = now;
    else ph.finishedAt = now;
    await this.db.securityScan.update({ where: { id: scanId }, data: { phases: list as unknown as Prisma.InputJsonValue, phase: status === "running" ? key : undefined } });
  }

  /** Marca as fases que ainda não rodaram (parada, erro). */
  async closePendingPhases(scanId: string, status: "stopped" | "skipped" | "error", note: string) {
    const scan = await this.db.securityScan.findUnique({ where: { id: scanId }, select: { phases: true } });
    if (!scan) return;
    const list = phasesOf(scan).map((p) => (p.status === "pending" || p.status === "running" ? { ...p, status, note, finishedAt: new Date().toISOString() } : p));
    await this.db.securityScan.update({ where: { id: scanId }, data: { phases: list as unknown as Prisma.InputJsonValue, phase: null } });
  }

  async requestStop(scanId: string, by: string) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    if (scan.status !== "RUNNING") throw new Error("Esta execução já terminou.");
    await this.db.securityScan.update({ where: { id: scanId }, data: { stopRequested: true, stoppedBy: by } });
    if (scan.targetId) await this.db.securityTargetAudit.create({ data: { targetId: scan.targetId, action: "scan_stopped", by, detail: { scanId } } });
    await this.db.event.create({ data: { missionId: scan.missionId, type: "SECURITY_SCAN_STOP", summary: `${by} pediu para parar o teste de segurança.` } });
  }

  async isStopRequested(scanId: string) {
    const s = await this.db.securityScan.findUnique({ where: { id: scanId }, select: { stopRequested: true } });
    return !!s?.stopRequested;
  }

  /**
   * Roda as fases automáticas da execução: teste dinâmico DIRECIONADO ao alvo
   * (se houver alvo, autorização válida e fase planejada) e varredura de código.
   */
  async runAutomated(
    scanId: string,
    hooks?: ScanHooks,
  ): Promise<{ patch: string; files: string[]; targets: string[]; projectName: string; stopped: string | null }> {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId }, include: { repository: true, workspace: true, target: true } });
    const planned = phasesOf(scan).map((p) => p.key);
    const shouldStop = hooks?.shouldStop ?? (() => this.isStopRequested(scanId));
    const workDir = path.join(workspaceRoot(), "security", scan.id);
    await fs.mkdir(workDir, { recursive: true });
    const tools: ToolRun[] = [];
    const log: string[] = [];
    const findings: RawFinding[] = [];
    const scopeParts: string[] = [];
    let dast: DastResult | null = null;
    let stopped: string | null = null;
    try {
      // ---------------------------------------------- dinâmico (alvo)
      const dyn = planned.filter((p) => DYNAMIC_PHASES.includes(p));
      const t = scan.target;
      if (t && dyn.length) {
        const auth = authorizationState(t);
        const dm = dynamicMode({ simulate: scan.isSimulated, host: t.host, targetIsDemo: t.isDemo, repoIsDemo: !!scan.repository?.isDemo });
        const why = t.archivedAt || !t.enabled ? "alvo desativado" : !auth.valid ? auth.label : t.environment === "INTERNAL" && !t.internalConfirmedBy ? "alvo interno sem confirmação de administrador" : dm.mode === "blocked" ? dm.reason : null;
        if (why) {
          for (const p of dyn) await this.setPhase(scan.id, p, "skipped", `não testado: ${why}`);
          tools.push({ name: "agenthub-dast", kind: "dast direcionado", status: "skipped", findings: 0, durationMs: 0, note: `${t.value || t.url}: não testado (${why})`, external: false });
          log.push(`Testes dinâmicos não rodaram em ${t.url}: ${why}.`);
        } else {
          const dh: DastHooks = { phase: (k, s, n) => this.setPhase(scan.id, k, s, n), shouldStop, signal: hooks?.signal };
          dast = await runTargetedDast(targetToDast(t), dyn, dh, { simulate: dm.mode === "simulate" });
          tools.push(...dast.tools);
          findings.push(...dast.findings);
          log.push(...dast.log);
          stopped = dast.stopped;
          if (dast.ips.length && dm.mode === "real") await this.targets.recordResolution(t, dast.ips, "execução");
          const snap = (scan.targetSnapshot ?? {}) as Record<string, unknown>;
          await this.db.securityScan.update({ where: { id: scan.id }, data: { targetSnapshot: { ...snap, ips: dast.ips, pinnedIp: dast.pinnedIp, requests: dast.requests, blocked: dast.blocked, stopped: dast.stopped } as Prisma.InputJsonValue } });
        }
        scopeParts.push(
          `Alvo: ${t.value || t.url} (${t.url})${dast?.ips.length ? ` · IPs ${dast.ips.join(", ")}` : ""} · ${dast ? `${dast.completed.map((p) => PHASE_LABEL[p].toLowerCase()).join(", ") || "nenhuma fase dinâmica concluída"}${dast.blocked ? ` (${dast.blocked})` : ""}` : "não testado"}.`,
        );
      } else if (planned.includes("code")) {
        scopeParts.push(scan.profile === "code" || !t ? "Checagem só de código/repositório: nenhum teste dinâmico (nenhum alvo testado)." : "");
      }

      // ---------------------------------------------- código
      let patch = "";
      let files: { path: string; content: string }[] = [];
      let projectName = scan.repository?.name ?? "projeto";
      let sbom: unknown = undefined;
      if (planned.includes("code") && !stopped) {
        if (await shouldStop()) {
          stopped = "execução interrompida pelo usuário";
        } else {
          await this.setPhase(scan.id, "code", "running");
          const started = Date.now();
          const external = !scan.isSimulated && (await Promise.all(EXTERNAL_TOOLS.map((x) => hasTool(x.name)))).some(Boolean);
          let dir: string | null = null;
          let codeScope = "";
          if (scan.missionId && scan.workspaceId) {
            const src = await this.code.securitySources(scan.missionId, external);
            ({ files, dir, scope: codeScope, patch } = src);
          } else if (scan.repositoryId) {
            const src = await this.code.repositorySources(scan.repositoryId, workDir);
            ({ files, dir, scope: codeScope } = src);
            projectName = src.name;
          }
          const codeDepth = scan.kind === "DAILY" || scan.profile === "quick" ? "daily" : "full";
          const out = await collectFindings({ kind: scan.kind, projectName, files, dir, workDir, simulate: scan.isSimulated, codeDepth });
          tools.push(...out.tools);
          findings.push(...out.findings);
          log.push(...out.log);
          sbom = out.sbom;
          scopeParts.push(`Código: ${codeScope || out.scope}.`);
          await this.setPhase(scan.id, "code", "done", `${files.length} arquivo(s) · ${out.findings.length} ocorrência(s) · ${Math.round((Date.now() - started) / 100) / 10} s`);
        }
      }

      const ran = new Set(tools.filter((x) => x.status === "ran" || x.status === "simulated").map((x) => x.name));
      const seen = await this.upsertFindings(scan, findings);
      await this.closeUnseen(scan, seen, ran, dast, !!stopped);
      await this.db.securityScan.update({
        where: { id: scan.id },
        data: {
          scope: scopeParts.filter(Boolean).join(" ").slice(0, 4000),
          tools: tools as unknown as Prisma.InputJsonValue,
          log: log.join("\n").slice(0, 100_000),
          sbom: (sbom ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      const targets = t && dast?.completed.length ? [t.url] : [];
      return { patch, files: files.map((f) => f.path), targets, projectName, stopped };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Cria ou atualiza achados pela impressão digital. Devolve as impressões vistas nesta varredura. */
  private async upsertFindings(scan: SecurityScan, raws: RawFinding[]): Promise<Set<string>> {
    const scope = scopeOf(scan);
    const existing = await this.db.securityFinding.findMany({ where: { ...scope, status: { not: "DUPLICATE" } }, orderBy: { createdAt: "asc" } });
    const byFp = new Map(existing.map((f) => [f.fingerprint, f]));
    const now = new Date();
    // Supressões (falso positivo justificado) do projeto, por impressão digital.
    const sups = scan.repositoryId ? await this.db.securitySuppression.findMany({ where: { repositoryId: scan.repositoryId } }) : [];
    const supByFp = new Map(sups.map((s) => [s.fingerprint, s]));
    const activeSup = (fp: string) => {
      const s = supByFp.get(fp);
      return s && !s.revokedAt && s.validUntil > now ? s : null;
    };
    const seen = new Set<string>();
    for (const raw of raws) {
      const fp = findingFingerprint(raw);
      if (seen.has(fp)) continue;
      seen.add(fp);
      const ex = byFp.get(fp);
      const sup = activeSup(fp);
      const fpNote = sup
        ? `Suprimido como falso positivo por ${sup.decidedBy} até ${sup.validUntil.toISOString().slice(0, 10)}: ${sup.reason}`
        : raw.contextFalsePositive ?? null;
      if (!ex) {
        const created = await this.db.securityFinding.create({
          data: {
            ...scope,
            repositoryId: scan.repositoryId,
            missionId: scan.missionId,
            scanId: scan.id,
            lastSeenScanId: scan.id,
            fingerprint: fp,
            tool: raw.tool,
            ruleId: raw.ruleId.slice(0, 200),
            title: raw.title.slice(0, 200),
            description: raw.description.slice(0, 4000),
            category: raw.category.slice(0, 80),
            cwe: raw.cwe ?? null,
            cvss: raw.cvss ?? null,
            severity: raw.severity,
            location: raw.location.slice(0, 300),
            evidence: maskEvidence(raw.evidence),
            impact: (raw.impact ?? "").slice(0, 2000),
            recommendation: (raw.recommendation ?? "").slice(0, 2000),
            isSimulated: scan.isSimulated,
            targetId: raw.target?.id ?? null,
            targetHost: raw.target?.host ?? null,
            targetIp: raw.target?.ip ?? null,
            targetPort: raw.target?.port ?? null,
            targetPath: raw.target?.path ?? null,
            phase: raw.phase ?? null,
            lastSeenAt: now,
            ...(fpNote ? { status: "FALSE_POSITIVE" as const, triaged: true, triageNote: fpNote.slice(0, 2000), suppressionId: sup?.id ?? null } : {}),
            history: [
              { at: now.toISOString(), by: raw.tool, to: "OPEN", note: `Encontrado (${scan.kind === "GATE" ? `portão, rodada ${scan.round}` : scan.trigger}).` },
              ...(fpNote ? [{ at: now.toISOString(), by: sup ? sup.decidedBy : "Bia", from: "OPEN", to: "FALSE_POSITIVE", note: fpNote }] : []),
            ] as unknown as Prisma.InputJsonValue,
          },
        });
        byFp.set(fp, created);
        continue;
      }
      const st = effectiveStatus(ex);
      const data: Prisma.SecurityFindingUpdateInput = { lastSeenScanId: scan.id, lastSeenAt: now, seenCount: { increment: 1 } };
      if (raw.target) Object.assign(data, { targetId: raw.target.id, targetHost: raw.target.host, targetIp: raw.target.ip, targetPort: raw.target.port, targetPath: raw.target.path });
      if (raw.phase && !ex.phase) data.phase = raw.phase;
      if (fpNote && st !== "FALSE_POSITIVE" && st !== "FIXED" && st !== "RISK_ACCEPTED") {
        // Supressão criada depois (em outra entrega/execução) ou regra de contexto: vale aqui também.
        Object.assign(data, { status: "FALSE_POSITIVE", triaged: true, triageNote: fpNote.slice(0, 2000), suppressionId: sup?.id ?? null, history: addHist(ex, sup ? sup.decidedBy : "Bia", fpNote, "FALSE_POSITIVE") });
      } else if (st === "FALSE_POSITIVE" && ex.suppressionId && !sup) {
        // A supressão venceu ou foi revogada e a falha continua aparecendo: volta a contar.
        Object.assign(data, { status: "OPEN", triaged: false, suppressionId: null, retestCount: ex.retestCount + 1, history: addHist(ex, "AgentHub", "Supressão vencida ou revogada: a ocorrência voltou a contar.", "OPEN") });
      } else if (st === "FIXED") {
        Object.assign(data, { status: "OPEN", triaged: false, fixedAt: null, retestCount: ex.retestCount + 1, history: addHist(ex, raw.tool, "Reapareceu depois de corrigido.", "OPEN") });
      } else if (st === "AWAITING_RETEST") {
        Object.assign(data, { status: "OPEN", retestCount: ex.retestCount + 1, history: addHist(ex, raw.tool, "Reteste: a ferramenta ainda encontra a falha.", "OPEN") });
      } else if (st === "OPEN" && ex.status === "RISK_ACCEPTED") {
        Object.assign(data, { status: "OPEN", history: addHist(ex, "AgentHub", "Aceite de risco vencido: a pendência voltou.", "OPEN") });
      }
      await this.db.securityFinding.update({ where: { id: ex.id }, data });
    }
    return seen;
  }

  /** Achado de ferramenta que rodou e não o encontrou mais = corrigido (reteste aprovado). */
  private async closeUnseen(scan: SecurityScan, seen: Set<string>, ran: Set<string>, dast: DastResult | null = null, partial = false) {
    const scope = scopeOf(scan);
    const active = await this.db.securityFinding.findMany({ where: { ...scope, status: { in: ["OPEN", "IN_FIX", "AWAITING_RETEST"] }, tool: { not: "rex" } } });
    const dynamicTools = ["agenthub-dast", "agenthub-portas"];
    for (const f of active) {
      if (seen.has(f.fingerprint)) continue;
      if (dynamicTools.includes(f.tool)) {
        // Achado dinâmico só fecha se ESTE alvo foi testado de novo, na mesma fase, até o fim.
        if (!dast || dast.stopped || !f.targetId || f.targetId !== scan.targetId || !dast.completed.includes((f.phase ?? "tls_headers") as PhaseKey)) continue;
      } else if (!ran.has(f.tool) || partial) continue;
      await this.db.securityFinding.update({
        where: { id: f.id },
        data: {
          status: "FIXED",
          fixedAt: new Date(),
          retestCount: f.retestCount + 1,
          history: addHist(f, f.tool, `Reteste aprovado: ${f.tool} rodou de novo e não encontrou mais a falha.`, "FIXED"),
        },
      });
    }
  }

  /**
   * Execução manual/release/mensal: tudo que o Rex provou e ainda está ativo
   * (aberto, em correção ou com aceite de risco vencido) entra no reteste dele.
   * Aceite de risco vigente fica como está.
   */
  async queueRexRetest(scanId: string) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    const now = new Date();
    const list = await this.db.securityFinding.findMany({ where: { ...scopeOf(scan), tool: "rex", status: { in: ["OPEN", "IN_FIX", "RISK_ACCEPTED"] } } });
    const due = list.filter((f) => effectiveStatus(f, now) !== "RISK_ACCEPTED");
    for (const f of due) {
      await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "AWAITING_RETEST", history: addHist(f, "Rex", "Vai refazer a exploração nesta execução.", "AWAITING_RETEST") } });
    }
    return due.length;
  }

  async recordRedTeam(p: { scanId: string; result: RedTeamResult | null; note?: string; rexId: string | null }) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: p.scanId } });
    const scope = scopeOf(scan);
    const tools = toolsOf(scan);
    if (!p.result) {
      const pending = await this.db.securityFinding.findMany({ where: { ...scope, tool: "rex", status: "AWAITING_RETEST" } });
      for (const f of pending) await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "OPEN", history: addHist(f, "Rex", "Reteste não concluído; continua aberto.", "OPEN") } });
      const next = putTool(tools, { name: "Rex (red team)", kind: "red team (IA)", status: "error", findings: 0, durationMs: 0, note: p.note ?? "não concluiu", external: false });
      const a = readAnalysis(scan.aiAnalysis);
      a.rex = { status: "pending", note: p.note ?? "não concluiu" };
      await this.db.securityScan.update({ where: { id: scan.id }, data: { tools: next as unknown as Prisma.InputJsonValue, aiAnalysis: a as unknown as Prisma.InputJsonValue, log: `${scan.log}\n[Rex] ${p.note ?? "não concluiu"}`.trim() } });
      return;
    }
    const raws: RawFinding[] = p.result.findings.map((f) => ({
      tool: "rex",
      ruleId: "rex",
      title: f.title,
      description: [f.impact, f.poc ? `Prova de conceito (segura): ${f.poc}` : ""].filter(Boolean).join("\n\n"),
      category: f.category.toLowerCase(),
      severity: f.severity,
      cwe: f.cwe ?? null,
      location: f.location,
      evidence: [f.evidence, f.poc ? `PoC: ${f.poc}` : ""].filter(Boolean).join("\n"),
      impact: f.impact,
      recommendation: f.recommendation,
      fpKey: f.title,
    }));
    await this.upsertFindings(scan, raws);
    const rexFindings = await this.db.securityFinding.findMany({ where: { ...scope, tool: "rex", status: "AWAITING_RETEST" } });
    for (const f of rexFindings) {
      const r = p.result.retest.find((x) => x.id === f.id);
      if (!r) {
        await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "OPEN", history: addHist(f, "Rex", "Não foi retestado nesta rodada; continua aberto.", "OPEN") } });
      } else if (r.reproduced) {
        await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "OPEN", retestCount: f.retestCount + 1, history: addHist(f, "Rex", `Reteste: ainda reproduz. ${r.note}`.trim(), "OPEN") } });
      } else {
        await this.db.securityFinding.update({
          where: { id: f.id },
          data: { status: "FIXED", fixedAt: new Date(), retestCount: f.retestCount + 1, history: addHist(f, "Rex", `Reteste aprovado: a mesma exploração não funciona mais. ${r.note}`.trim(), "FIXED") },
        });
      }
    }
    const next = putTool(tools, {
      name: "Rex (red team)",
      kind: "red team (IA)",
      status: scan.isSimulated ? "simulated" : "ran",
      findings: p.result.findings.length,
      durationMs: 0,
      note: `${p.result.findings.length} achado(s) novo(s), ${p.result.retest.length} retestado(s)`,
      external: false,
    });
    const a = readAnalysis(scan.aiAnalysis);
    a.rex = { status: "done", note: `${p.result.findings.length} achado(s) novo(s), ${p.result.retest.length} retestado(s)` };
    await this.db.securityScan.update({ where: { id: scan.id }, data: { tools: next as unknown as Prisma.InputJsonValue, aiAnalysis: a as unknown as Prisma.InputJsonValue, log: `${scan.log}\n[Rex] ${p.result.summary}`.trim() } });
  }

  async untriaged(scanId: string): Promise<GateItem[]> {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    const list = await this.db.securityFinding.findMany({ where: { ...scopeOf(scan), triaged: false, status: "OPEN" }, orderBy: { createdAt: "asc" } });
    return list.map(gateItem);
  }

  async applyTriage(p: { scanId: string; result: TriageResult | null; note?: string; biaId: string | null; owners: Record<"kai" | "otto", string | null> }) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: p.scanId } });
    const tools = toolsOf(scan);
    if (!p.result) {
      // Sem IA: triagem mínima determinística (severidade da regra, recomendação,
      // dono e prazo padrão, agrupamento). Não confirma nem descarta: o achado
      // continua "sem triagem" até a Bia rodar.
      const list = await this.db.securityFinding.findMany({ where: { ...scopeOf(scan), triaged: false, status: "OPEN" } });
      const det = deterministicTriage(list.map((f) => ({ ...gateItem(f), recommendation: f.recommendation })));
      for (const d of det.decisions) {
        const f = list.find((x) => x.id === d.id)!;
        await this.db.securityFinding.update({
          where: { id: f.id },
          data: {
            recommendation: (f.recommendation || d.recommendation).slice(0, 2000),
            retestCriteria: (f.retestCriteria || d.retest).slice(0, 1000),
            assigneeAgentId: f.assigneeAgentId ?? p.owners[d.owner] ?? null,
            dueAt: f.dueAt ?? new Date(Date.now() + d.dueDays * 86_400_000),
            history: addHist(f, "AgentHub", "Triagem determinística (sem IA): severidade da regra mantida, dono e prazo padrão. Aguarda a triagem da Bia."),
          },
        });
      }
      const next = putTool(tools, { name: "Bia (triagem)", kind: "triagem (IA)", status: "error", findings: 0, durationMs: 0, note: p.note ?? "não concluiu", external: false });
      const a = readAnalysis(scan.aiAnalysis);
      a.bia = { status: "pending", note: p.note ?? "não concluiu" };
      a.plan = det.plan;
      await this.db.securityScan.update({
        where: { id: scan.id },
        data: {
          tools: next as unknown as Prisma.InputJsonValue,
          aiAnalysis: a as unknown as Prisma.InputJsonValue,
          verdict: `Triagem da Bia não concluída: ${p.note ?? "erro"}. Aplicada a triagem determinística (sem IA) em ${det.plan.items} achado(s); nada foi confirmado nem descartado sem a Bia.`,
        },
      });
      return;
    }
    const scope = scopeOf(scan);
    let fp = 0;
    for (const d of p.result.decisions) {
      const f = await this.db.securityFinding.findFirst({ where: { id: d.id, ...scope } });
      if (!f) continue;
      if (d.verdict === "false_positive") {
        fp++;
        const sup = await this.suppress(f, { by: "Bia", reason: d.justification, source: "bia" });
        await this.db.securityFinding.update({
          where: { id: f.id },
          data: { status: "FALSE_POSITIVE", triaged: true, triageNote: d.justification.slice(0, 2000), suppressionId: sup?.id ?? null, history: addHist(f, "Bia", `Falso positivo: ${d.justification}`, "FALSE_POSITIVE") },
        });
        continue;
      }
      await this.db.securityFinding.update({
        where: { id: f.id },
        data: {
          severity: d.severity,
          cwe: d.cwe ?? f.cwe,
          triaged: true,
          triageNote: d.justification.slice(0, 2000),
          recommendation: (d.recommendation || f.recommendation).slice(0, 2000),
          retestCriteria: (d.retest || f.retestCriteria || "").slice(0, 1000) || null,
          assigneeAgentId: p.owners[d.owner] ?? null,
          dueAt: new Date(Date.now() + d.dueDays * 86_400_000),
          history: addHist(f, "Bia", `Confirmado como ${SEVERITY_LABEL[d.severity]}${d.severity !== f.severity ? ` (era ${SEVERITY_LABEL[f.severity]})` : ""}. ${d.justification}`),
        },
      });
    }
    const next = putTool(tools, { name: "Bia (triagem)", kind: "triagem (IA)", status: scan.isSimulated ? "simulated" : "ran", findings: p.result.decisions.length, durationMs: 0, note: `${p.result.decisions.length - fp} confirmado(s), ${fp} falso(s) positivo(s)`, external: false });
    const a = readAnalysis(scan.aiAnalysis);
    a.bia = { status: "done", note: `${p.result.decisions.length - fp} confirmado(s), ${fp} falso(s) positivo(s)` };
    await this.db.securityScan.update({ where: { id: scan.id }, data: { tools: next as unknown as Prisma.InputJsonValue, aiAnalysis: a as unknown as Prisma.InputJsonValue, verdict: p.result.summary.slice(0, 4000) } });
  }

  /** Falha do Rex/Bia: guarda a causa (cota, erro, formato) e quando o provedor disse que volta. */
  async noteAiFailure(scanId: string, err: unknown) {
    const scan = await this.db.securityScan.findUnique({ where: { id: scanId }, select: { aiAnalysis: true } });
    if (!scan) return;
    const a = readAnalysis(scan.aiAnalysis);
    const c = classifyAiFailure(err);
    a.cause = c.cause;
    a.lastError = c.message;
    a.reason = c.message;
    a.providerRetryAt = c.retryAt ? c.retryAt.toISOString() : null;
    await this.db.securityScan.update({ where: { id: scanId }, data: { aiAnalysis: a as unknown as Prisma.InputJsonValue } });
  }

  /** Guarda os arquivos analisados (a reanálise do Rex usa a mesma lista, sem clonar de novo). */
  async rememberFiles(scanId: string, files: string[]) {
    const scan = await this.db.securityScan.findUnique({ where: { id: scanId }, select: { aiAnalysis: true } });
    if (!scan) return;
    const a = readAnalysis(scan.aiAnalysis);
    a.files = files.slice(0, 300);
    await this.db.securityScan.update({ where: { id: scanId }, data: { aiAnalysis: a as unknown as Prisma.InputJsonValue } });
  }

  /**
   * Estado da análise de IA ao fechar: Rex planejado e não concluído, ou achado
   * ainda sem triagem da Bia → "pending" (nunca "aprovado"). Agenda a próxima
   * tentativa (backoff, respeitando o reset do provedor).
   */
  private aiOutcome(scan: SecurityScan, all: SecurityFinding[], opts: { stopped?: string | null; aiInterrupted?: string | null }, now = new Date()): { status: AiStatus; analysis: AiAnalysis; nextAt: Date | null } {
    const a = readAnalysis(scan.aiAnalysis);
    const rexPhase = phasesOf(scan).find((p) => p.key === "red_team");
    const rexTool = toolsOf(scan).find((t) => t.name === "Rex (red team)");
    if (a.rex.status !== "done") {
      if (rexTool && rexTool.status !== "error") a.rex = { status: "done", note: rexTool.note };
      else if (rexTool) a.rex = { status: "pending", note: a.rex.note ?? rexTool.note };
      else if (rexPhase && rexPhase.status !== "stopped" && rexPhase.status !== "done") a.rex = { status: "pending", note: rexPhase.note ?? "o Rex não rodou" };
      else if (opts.aiInterrupted && scan.kind === "GATE") a.rex = { status: "pending", note: opts.aiInterrupted };
    }
    const untriaged = all.filter((f) => f.status === "OPEN" && !f.triaged).length;
    if (untriaged) a.bia = { status: "pending", note: a.bia.status === "pending" && a.bia.note ? a.bia.note : `${untriaged} achado(s) sem triagem da Bia` };
    else if (a.bia.status === "pending") a.bia = { status: "done", note: "todos os achados triados" };
    const pending = a.rex.status === "pending" || a.bia.status === "pending";
    if (opts.stopped) return { status: (scan.aiStatus as AiStatus) || "", analysis: a, nextAt: null };
    if (!pending) {
      a.cause = null;
      a.reason = null;
      a.nextRetryAt = null;
      a.retrySource = null;
      return { status: "done", analysis: a, nextAt: null };
    }
    if (opts.aiInterrupted && !a.cause) {
      const c = classifyAiFailure(new Error(opts.aiInterrupted));
      a.cause = c.cause === "provider_error" ? "interrupted" : c.cause;
      a.reason = opts.aiInterrupted.slice(0, 400);
    }
    if (!a.cause) {
      const c = classifyAiFailure(new Error(a.rex.note ?? a.bia.note ?? "análise de IA não concluída"));
      a.cause = c.cause;
      a.reason = (a.rex.status === "pending" ? a.rex.note : a.bia.note) ?? null;
    }
    if (a.decision?.kind === "deterministic") return { status: "deterministic", analysis: { ...a, nextRetryAt: null, retrySource: null }, nextAt: null };
    const nx = nextRetry(a.attempts, a.providerRetryAt ? new Date(a.providerRetryAt) : null, now.getTime());
    a.nextRetryAt = nx ? nx.at.toISOString() : null;
    a.retrySource = nx ? nx.source : null;
    return { status: "pending", analysis: a, nextAt: nx?.at ?? null };
  }

  /** Fecha a varredura: status, contagens, resumo e alertas. */
  async finishScan(scanId: string, opts: { stopped?: string | null; aiInterrupted?: string | null; reanalysis?: boolean } = {}): Promise<GateVerdict> {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    const v = await this.verdictFor(scopeOf(scan), scan);
    const all = await this.db.securityFinding.findMany({ where: scopeOf(scan) });
    const active = all.filter((f) => isActive(f));
    const finishedAt = opts.reanalysis && scan.finishedAt ? scan.finishedAt : new Date();
    const stopped = opts.stopped ?? null;
    const ai = this.aiOutcome(scan, all, opts);
    const notice = aiNotice(ai.analysis, ai.status, formatSP);
    const summary = [
      stopped ? `⏹ Execução interrompida (${stopped}${scan.stoppedBy ? `, por ${scan.stoppedBy}` : ""}). O que rodou até a parada está registrado; nada foi dado como corrigido com base nela.` : "",
      notice ? `⚠ ${notice}` : "",
      ai.status === "pending" || ai.status === "deterministic" ? v.summary.replace("✅ Nenhum achado crítico/alto aberto: o portão de segurança liberou a entrega.", "Nenhum achado crítico/alto aberto nas ferramentas automáticas (sem a análise de IA isto não é aprovação).") : v.summary,
    ]
      .filter(Boolean)
      .join("\n");
    await this.db.securityScan.update({
      where: { id: scan.id },
      data: {
        status: stopped ? "STOPPED" : v.blocking.length ? "BLOCKED" : "PASSED",
        finishedAt,
        durationMs: finishedAt.getTime() - scan.startedAt.getTime(),
        counts: countBySeverity(active) as unknown as Prisma.InputJsonValue,
        summary: summary.slice(0, 8000),
        phase: null,
        aiStatus: ai.status,
        aiAnalysis: ai.analysis as unknown as Prisma.InputJsonValue,
        aiNextRetryAt: ai.nextAt,
      },
    });
    if (ai.status === "pending") {
      await this.alert({
        dedupeKey: `ai-pending:${scan.id}`,
        kind: "AI_PENDING",
        severity: null,
        title: `Análise de IA pendente (${KIND_PT[scan.kind] ?? scan.kind.toLowerCase()})`,
        body: (notice ?? "Rex/Bia não concluíram.").slice(0, 600),
        repositoryId: scan.repositoryId,
        scanId: scan.id,
        missionId: scan.missionId,
      });
    }
    // Alertas: crítico/alto confirmado (ou sem triagem) aberto, uma vez por achado+severidade+status.
    for (const f of all.filter((x) => isBlocking(x))) {
      await this.alert({
        // Um aviso por falha (projeto + impressão digital), não por execução: reaparecer só soma "visto de novo".
        dedupeKey: `finding:${f.repositoryId}:${f.fingerprint}:${f.severity}:${f.retestCount}`,
        kind: "NEW_FINDING",
        severity: f.severity,
        title: `${SEVERITY_LABEL[f.severity]}: ${f.title}`,
        body: `${f.location} — ${f.recommendation || f.description}`.slice(0, 600),
        repositoryId: f.repositoryId,
        findingId: f.id,
        scanId: scan.id,
        missionId: f.missionId,
      });
    }
    if (scan.kind !== "GATE" && scan.kind !== "MANUAL" && v.blocking.length) {
      await this.alert({
        dedupeKey: `scan-blocked:${scan.repositoryId}:${scan.kind}:${v.blocking.map((b) => b.id).sort().join(",")}`,
        kind: "SCAN_BLOCKED",
        severity: v.blocking[0].severity,
        title: `Teste regular (${KIND_PT[scan.kind] ?? scan.kind.toLowerCase()}) com ${v.blocking.length} achado(s) crítico/alto`,
        body: v.blocking.map((b) => `• ${b.title}`).join("\n").slice(0, 600),
        repositoryId: scan.repositoryId,
        scanId: scan.id,
      });
    }
    return { ...v, summary: summary, scanId: scan.id, aiPending: ai.status === "pending" ? (notice ?? "análise de IA pendente") : null };
  }

  /**
   * Decisão do usuário quando a IA gratuita não está disponível:
   * - wait: aguardar o reset (a fila tenta sozinha);
   * - deterministic: seguir só com a análise determinística (fica registrado; não vira "aprovado");
   * - paid_requested: registra o pedido; o pago continua desligado até o
   *   administrador ligar ALLOW_PAID_MODELS e definir orçamento. Nada é gasto aqui.
   */
  async decideAi(scanId: string, kind: AiDecision["kind"], by: string, note?: string | null) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    if (scan.status === "RUNNING") throw new Error("A execução ainda está rodando.");
    if (scan.aiStatus !== "pending" && !(kind === "wait" && scan.aiStatus === "deterministic")) throw new Error("Não há análise de IA pendente nesta execução.");
    const a = readAnalysis(scan.aiAnalysis);
    const at = new Date();
    const clean = note?.trim().slice(0, 500) || null;
    a.decision = { kind, by, at: at.toISOString(), note: clean };
    const what = { wait: "aguardar o reset da cota gratuita", deterministic: "seguir só com a análise determinística (sem IA)", paid_requested: "pedir o uso de modelo pago" }[kind];
    a.history = [...a.history, { at: at.toISOString(), by, action: `decision:${kind}`, note: clean ?? what }].slice(-30);
    let status: AiStatus = scan.aiStatus as AiStatus;
    let nextAt = scan.aiNextRetryAt;
    if (kind === "deterministic") {
      status = "deterministic";
      nextAt = null;
      a.nextRetryAt = null;
    } else if (kind === "wait") {
      status = "pending";
      const nx = nextRetry(Math.min(a.attempts, MAX_AI_ATTEMPTS - 1), a.providerRetryAt ? new Date(a.providerRetryAt) : null, at.getTime());
      nextAt = nx?.at ?? null;
      a.nextRetryAt = nextAt?.toISOString() ?? null;
      a.retrySource = nx?.source ?? null;
    }
    await this.db.securityScan.update({ where: { id: scanId }, data: { aiStatus: status, aiAnalysis: a as unknown as Prisma.InputJsonValue, aiNextRetryAt: nextAt } });
    await this.db.event.create({
      data: {
        missionId: scan.missionId,
        type: "SECURITY_AI_DECISION",
        summary:
          kind === "paid_requested"
            ? `${by} pediu modelo pago para a análise de IA da execução de segurança. Pago continua desligado (ALLOW_PAID_MODELS=false, orçamento zero): nada foi gasto; o pedido ficou registrado para o administrador.`
            : `${by} decidiu ${what} na execução de segurança${clean ? `: ${clean}` : ""}.`,
      },
    });
    if (kind === "deterministic") await this.finishScan(scanId, { reanalysis: true });
    return { status, nextRetryAt: nextAt };
  }

  async failScan(scanId: string, error: string) {
    const scan = await this.db.securityScan.findUniqueOrThrow({ where: { id: scanId } });
    const finishedAt = new Date();
    await this.db.securityScan.update({
      where: { id: scanId },
      data: { status: "ERROR", finishedAt, durationMs: finishedAt.getTime() - scan.startedAt.getTime(), summary: `A execução falhou: ${maskEvidence(error)}`, log: `${scan.log}\n[erro] ${maskEvidence(error)}`.trim() },
    });
    await this.alert({
      dedupeKey: `scan-failed:${scan.repositoryId ?? scan.workspaceId}:${scan.kind}:${new Date().toISOString().slice(0, 10)}`,
      kind: "SCAN_FAILED",
      severity: null,
      title: `Teste de segurança falhou (${KIND_PT[scan.kind] ?? scan.kind.toLowerCase()})`,
      body: maskEvidence(error).slice(0, 600),
      repositoryId: scan.repositoryId,
      scanId,
      missionId: scan.missionId,
    });
  }

  private async verdictFor(scope: Scope, scan?: SecurityScan | null): Promise<Omit<GateVerdict, "scanId">> {
    const all = await this.db.securityFinding.findMany({ where: scope, orderBy: [{ severity: "asc" }, { createdAt: "asc" }] });
    const now = new Date();
    const sortSev = (a: SecurityFinding, b: SecurityFinding) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    const blocking = all.filter((f) => isBlocking(f, now)).sort(sortSev);
    const scheduled = all.filter((f) => isActive(f, now) && !isBlockingSeverity(f.severity)).sort(sortSev);
    const fixed = all.filter((f) => f.status === "FIXED").length;
    const fps = all.filter((f) => f.status === "FALSE_POSITIVE").length;
    const accepted = all.filter((f) => effectiveStatus(f, now) === "RISK_ACCEPTED").length;
    const tools = scan ? toolsOf(scan) : [];
    const ranTools = tools.filter((t) => t.status === "ran" || t.status === "simulated").map((t) => `${t.name}${t.status === "simulated" ? "" : ""}`);
    const missing = tools.filter((t) => t.status === "unavailable").map((t) => t.name);
    const lines = [
      blocking.length
        ? `⛔ ${blocking.length} achado(s) crítico/alto aberto(s): merge, entrega e deploy BLOQUEADOS até correção + reteste ou aceite de risco registrado.`
        : "✅ Nenhum achado crítico/alto aberto: o portão de segurança liberou a entrega.",
      ...blocking.map((f) => `- [${SEVERITY_LABEL[f.severity]}] ${f.title} — ${f.location}${f.status === "IN_FIX" ? " (em correção)" : ""}`),
      scheduled.length ? `Agendados (médio/baixo, seguem com tarefa e prazo): ${scheduled.length}` : "",
      ...scheduled.slice(0, 8).map((f) => `- [${SEVERITY_LABEL[f.severity]}] ${f.title}${f.dueAt ? ` — prazo ${f.dueAt.toISOString().slice(0, 10)}` : ""}`),
      `Corrigidos com reteste: ${fixed} · Falsos positivos (justificados pela Bia): ${fps} · Riscos aceitos vigentes: ${accepted}`,
      ranTools.length ? `Ferramentas que rodaram: ${ranTools.join(", ")}` : "",
      missing.length ? `Indisponíveis neste servidor (não testado por elas): ${missing.join(", ")}` : "",
      scan?.verdict ? `Parecer da Bia: ${scan.verdict}` : "",
      scan?.isSimulated ? "_Resultado em modo simulação._" : "",
    ];
    return { blocking: blocking.map(gateItem), scheduled: scheduled.map(gateItem), fixed, falsePositives: fps, accepted, summary: lines.filter(Boolean).join("\n") };
  }

  // ==================================================================
  // Portão da entrega (porta do orquestrador)
  // ==================================================================

  async startGate(p: { missionId: string; simulate: boolean; rexId: string | null }): Promise<GateStart | null> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId: p.missionId } });
    if (!ws) return null;
    const round = ws.securityRounds + 1;
    await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { securityRounds: round } });
    // As tarefas de correção terminaram: o que estava em correção vai para reteste.
    const inFix = await this.db.securityFinding.findMany({ where: { workspaceId: ws.id, status: "IN_FIX" } });
    for (const f of inFix) {
      await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "AWAITING_RETEST", history: addHist(f, "AgentHub", "Correção entregue; aguardando reteste.", "AWAITING_RETEST") } });
    }
    // Teste dinâmico do portão: só no alvo autorizado do projeto (se houver).
    const target = await this.targets.defaultTarget(ws.repositoryId);
    const phases = phasePlan("GATE", "quick", target).filter((k) => k !== "triage" && k !== "report" && k !== "red_team");
    const scan = await this.createScan({
      kind: "GATE",
      trigger: round > 1 ? "reteste" : "entrega",
      round,
      repositoryId: ws.repositoryId,
      workspaceId: ws.id,
      missionId: p.missionId,
      isSimulated: p.simulate || ws.isSimulated,
      targetId: target?.id ?? null,
      profile: "quick",
      phases,
      requestedBy: "portão da entrega",
    });
    let material: Awaited<ReturnType<PrismaSecurity["runAutomated"]>>;
    try {
      material = await this.runAutomated(scan.id);
    } catch (e) {
      await this.failScan(scan.id, (e as Error).message);
      throw e;
    }
    const seenNow = await this.db.securityFinding.findMany({ where: { workspaceId: ws.id, lastSeenScanId: scan.id, tool: { not: "rex" } } });
    const toolReport = seenNow
      .filter((f) => effectiveStatus(f) !== "FALSE_POSITIVE")
      .map((f) => `- [${f.severity}] (${f.tool}) ${f.title} @ ${f.location} — ${f.evidence}`)
      .join("\n");
    const retest = await this.db.securityFinding.findMany({ where: { workspaceId: ws.id, tool: "rex", status: "AWAITING_RETEST" } });
    return {
      scanId: scan.id,
      round,
      autoFix: round <= MAX_SECURITY_ROUNDS,
      toolReport,
      retest: retest.map(gateItem),
      patch: material.patch,
      files: material.files,
      target: material.targets[0] ?? null,
      simulated: scan.isSimulated,
    };
  }

  async finishGate(scanId: string, opts: { aiInterrupted?: string | null } = {}) {
    const v = await this.finishScan(scanId, { aiInterrupted: opts.aiInterrupted ?? null });
    await this.generateReport(scanId, "AgentHub (portão da entrega)").catch((e) => console.error("[seguranca] PDF do portão:", (e as Error).message));
    return v;
  }

  /** Gera (ou regenera) o PDF da execução a partir dos dados salvos e guarda como artefato. */
  async generateReport(scanId: string, by: string) {
    const { storeScanReport } = await import("./report-store");
    return storeScanReport(this.db, scanId, by);
  }

  async markInFix(findingIds: string[], taskId: string) {
    for (const id of findingIds) {
      const f = await this.db.securityFinding.findUnique({ where: { id } });
      if (!f) continue;
      await this.db.securityFinding.update({ where: { id }, data: { status: "IN_FIX", fixTaskId: taskId, history: addHist(f, "Bia", "Tarefa de correção criada.", "IN_FIX") } });
    }
  }

  /**
   * Depois do merge de uma missão de correção: os achados do projeto que ela
   * corrigia passam a aguardar reteste (a checagem de release confirma).
   * Devolve o repositório a retestar, se houver.
   */
  async afterMerge(missionId: string): Promise<string | null> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId } });
    if (!ws) return null;
    const tasks = await this.db.task.findMany({ where: { missionId }, select: { id: true } });
    const linked = await this.db.securityFinding.findMany({
      where: { repositoryId: ws.repositoryId, workspaceId: null, fixTaskId: { in: tasks.map((t) => t.id) }, status: { in: ["OPEN", "IN_FIX"] } },
    });
    for (const f of linked) {
      await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "AWAITING_RETEST", history: addHist(f, "Sistema", "Correção mesclada: aguardando o reteste.", "AWAITING_RETEST") } });
    }
    return ws.repositoryId;
  }

  async gateStatus(missionId: string): Promise<GateVerdict> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId } });
    if (!ws) return { scanId: null, blocking: [], scheduled: [], fixed: 0, falsePositives: 0, accepted: 0, summary: "" };
    const last = await this.db.securityScan.findFirst({ where: { workspaceId: ws.id }, orderBy: { startedAt: "desc" } });
    const aiPending = last?.aiStatus === "pending" ? (aiNotice(readAnalysis(last.aiAnalysis), "pending", formatSP) ?? "análise de IA pendente") : null;
    return { ...(await this.verdictFor({ workspaceId: ws.id }, last)), scanId: last?.id ?? null, aiPending };
  }

  // ==================================================================
  // Decisões do usuário
  // ==================================================================

  /** Aceite de risco explícito: justificativa + data de expiração (máx. 90 dias). */
  async acceptRisk(findingId: string, p: { by: string; justification: string; until: Date }) {
    const f = await this.db.securityFinding.findUniqueOrThrow({ where: { id: findingId } });
    const justification = p.justification.trim();
    if (justification.length < 10) throw new Error("Escreva a justificativa do aceite de risco (mínimo 10 caracteres).");
    const now = Date.now();
    if (!(p.until instanceof Date) || Number.isNaN(p.until.getTime()) || p.until.getTime() <= now) throw new Error("A data de expiração precisa ser no futuro.");
    if (p.until.getTime() > now + MAX_RISK_DAYS * 86_400_000) throw new Error(`O aceite de risco vale no máximo ${MAX_RISK_DAYS} dias.`);
    if (["FIXED", "FALSE_POSITIVE"].includes(f.status)) throw new Error(`Este achado já está ${STATUS_LABEL[f.status as FindingStatus].toLowerCase()}.`);
    const updated = await this.db.securityFinding.update({
      where: { id: f.id },
      data: {
        status: "RISK_ACCEPTED",
        riskAcceptedBy: p.by,
        riskAcceptedAt: new Date(),
        riskAcceptedUntil: p.until,
        riskJustification: justification.slice(0, 2000),
        history: addHist(f, p.by, `Risco aceito até ${p.until.toISOString().slice(0, 10)}: ${justification}`, "RISK_ACCEPTED"),
      },
    });
    await this.db.event.create({
      data: {
        missionId: f.missionId,
        type: "SECURITY_RISK_ACCEPTED",
        summary: `${p.by} aceitou o risco de "${f.title}" (${SEVERITY_LABEL[f.severity]}) até ${p.until.toISOString().slice(0, 10)}.`,
        data: { findingId: f.id, until: p.until.toISOString(), justification },
      },
    });
    await this.ackAlertsOf(f.id, p.by);
    return updated;
  }

  async markFalsePositive(findingId: string, p: { by: string; justification: string }) {
    const f = await this.db.securityFinding.findUniqueOrThrow({ where: { id: findingId } });
    if (p.justification.trim().length < 10) throw new Error("Explique por que é falso positivo (mínimo 10 caracteres).");
    const sup = await this.suppress(f, { by: p.by, reason: p.justification.trim(), source: "usuario" });
    const updated = await this.db.securityFinding.update({
      where: { id: f.id },
      data: { status: "FALSE_POSITIVE", triaged: true, triageNote: p.justification.trim().slice(0, 2000), suppressionId: sup?.id ?? null, history: addHist(f, p.by, `Falso positivo: ${p.justification.trim()}`, "FALSE_POSITIVE") },
    });
    // A mesma falha em outras entregas do projeto segue a decisão (mesma impressão digital).
    const twins = await this.db.securityFinding.findMany({ where: { repositoryId: f.repositoryId, fingerprint: f.fingerprint, id: { not: f.id }, status: { in: ["OPEN", "IN_FIX", "AWAITING_RETEST"] } } });
    for (const t of twins) {
      await this.db.securityFinding.update({ where: { id: t.id }, data: { status: "FALSE_POSITIVE", triaged: true, triageNote: p.justification.trim().slice(0, 2000), suppressionId: sup?.id ?? null, history: addHist(t, p.by, `Falso positivo (mesma ocorrência): ${p.justification.trim()}`, "FALSE_POSITIVE") } });
      await this.ackAlertsOf(t.id, p.by);
    }
    await this.db.event.create({ data: { missionId: f.missionId, type: "SECURITY_FALSE_POSITIVE", summary: `${p.by} marcou "${f.title}" como falso positivo.` } });
    await this.ackAlertsOf(f.id, p.by);
    return updated;
  }

  async reopen(findingId: string, by: string) {
    const f = await this.db.securityFinding.findUniqueOrThrow({ where: { id: findingId } });
    const r = await this.db.securityFinding.update({
      where: { id: f.id },
      data: { status: "OPEN", riskAcceptedUntil: null, fixedAt: null, suppressionId: null, history: addHist(f, by, "Reaberto manualmente.", "OPEN") },
    });
    if (f.suppressionId) {
      await this.db.securitySuppression.updateMany({ where: { id: f.suppressionId, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: by } });
    }
    return r;
  }

  /**
   * Registra (ou renova) a supressão de falso positivo por impressão digital:
   * motivo, responsável e validade. Vale para as próximas execuções do projeto
   * até vencer ou ser revogada (reabrir o achado revoga).
   */
  async suppress(f: Pick<SecurityFinding, "repositoryId" | "fingerprint" | "title">, p: { by: string; reason: string; source: "usuario" | "bia" | "contexto"; days?: number }) {
    if (!f.repositoryId) return null;
    const validUntil = new Date(Date.now() + (p.days ?? SUPPRESSION_DAYS) * 86_400_000);
    const data = { title: f.title.slice(0, 300), reason: p.reason.slice(0, 2000), decidedBy: p.by.slice(0, 120), source: p.source, validUntil, revokedAt: null, revokedBy: null };
    return this.db.securitySuppression.upsert({
      where: { repositoryId_fingerprint: { repositoryId: f.repositoryId, fingerprint: f.fingerprint } },
      create: { repositoryId: f.repositoryId, fingerprint: f.fingerprint, ...data },
      update: data,
    });
  }

  /** Aceites vencidos voltam a ser pendência (e bloqueio, se crítico/alto). */
  async expireRiskAcceptances(now = new Date()) {
    const due = await this.db.securityFinding.findMany({ where: { status: "RISK_ACCEPTED", riskAcceptedUntil: { lte: now } } });
    for (const f of due) {
      await this.db.securityFinding.update({ where: { id: f.id }, data: { status: "OPEN", history: addHist(f, "AgentHub", "Aceite de risco vencido: a pendência voltou.", "OPEN") } });
      await this.db.event.create({ data: { missionId: f.missionId, type: "SECURITY_RISK_EXPIRED", summary: `Aceite de risco de "${f.title}" venceu: a pendência voltou${isBlockingSeverity(f.severity) ? " e bloqueia de novo" : ""}.` } });
      await this.alert({
        dedupeKey: `expired:${f.id}:${f.riskAcceptedUntil?.toISOString()}`,
        kind: "RISK_EXPIRED",
        severity: f.severity,
        title: `Aceite de risco venceu: ${f.title}`,
        body: `${SEVERITY_LABEL[f.severity]} — ${f.location}. ${isBlockingSeverity(f.severity) ? "O bloqueio de merge/entrega/deploy voltou." : "A tarefa de correção voltou a aparecer."}`,
        repositoryId: f.repositoryId,
        findingId: f.id,
        missionId: f.missionId,
      });
    }
    return due.length;
  }

  // ==================================================================
  // Alertas
  // ==================================================================

  async alert(a: { dedupeKey: string; kind: string; severity: Severity | null; title: string; body: string; repositoryId?: string | null; findingId?: string | null; scanId?: string | null; missionId?: string | null }) {
    await this.db.securityAlert.upsert({
      where: { dedupeKey: a.dedupeKey },
      create: { ...a, severity: a.severity ?? undefined, lastSeenAt: new Date() },
      update: { seenCount: { increment: 1 }, lastSeenAt: new Date() },
    });
  }

  private async ackAlertsOf(findingId: string, by: string) {
    await this.db.securityAlert.updateMany({ where: { findingId, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), acknowledgedBy: by } });
  }

  async ackAlert(id: string | "all", by: string) {
    // Avisos agrupados chegam como "id1,id2,...". Marcar como visto não muda achado nenhum:
    // crítico/alto aberto continua na lista de pendências da tela de Aprovações.
    const ids = id === "all" ? null : id.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
    await this.db.securityAlert.updateMany({ where: { ...(ids ? { id: { in: ids } } : {}), acknowledgedAt: null }, data: { acknowledgedAt: new Date(), acknowledgedBy: by } });
  }

  // ==================================================================
  // Agendas e alvos
  // ==================================================================

  async ensureSchedules(repositoryId: string) {
    const have = await this.db.securitySchedule.findMany({ where: { repositoryId } });
    if (have.length >= DEFAULT_SCHEDULES.length) return;
    const target = await this.targets.defaultTarget(repositoryId, false);
    for (const s of DEFAULT_SCHEDULES) {
      if (have.some((h) => h.frequency === s.frequency)) continue;
      await this.db.securitySchedule.create({
        data: { repositoryId, frequency: s.frequency, hour: s.hour, minute: s.minute, weekday: s.weekday ?? null, monthDay: s.monthDay ?? null, nextRunAt: nextRunAt(s), targetId: target?.id ?? null },
      });
    }
  }

  /** Pausa a rotina (sem testar) e avisa: ex. autorização do alvo vencida. Tenta de novo na próxima data. */
  async pauseSchedule(id: string, reason: string) {
    const s = await this.db.securitySchedule.findUniqueOrThrow({ where: { id }, include: { target: true, repository: true } });
    await this.db.securitySchedule.update({
      where: { id },
      data: { pausedReason: reason, lockedUntil: null, nextRunAt: nextRunAt({ frequency: s.frequency, hour: s.hour, minute: s.minute, weekday: s.weekday, monthDay: s.monthDay }) },
    });
    await this.alert({
      dedupeKey: `schedule-paused:${id}:${reason}`,
      kind: "SCHEDULE_PAUSED",
      severity: null,
      title: `Teste regular pausado em ${s.repository.name}`,
      body: `${reason}. Nada foi testado. Ajuste em Segurança → Alvos${s.target ? ` (${s.target.value || s.target.url})` : ""}.`,
      repositoryId: s.repositoryId,
    });
  }

  async updateSchedule(id: string, patch: { enabled?: boolean; hour?: number; minute?: number; weekday?: number | null; monthDay?: number | null; targetId?: string | null }) {
    const s = await this.db.securitySchedule.findUniqueOrThrow({ where: { id } });
    if (patch.targetId) {
      const t = await this.db.securityTarget.findUnique({ where: { id: patch.targetId } });
      if (!t || t.repositoryId !== s.repositoryId || t.archivedAt) throw new Error("Escolha um alvo ativo deste mesmo projeto.");
    }
    const spec: ScheduleSpec = {
      frequency: s.frequency,
      hour: patch.hour ?? s.hour,
      minute: patch.minute ?? s.minute,
      weekday: patch.weekday !== undefined ? patch.weekday : s.weekday,
      monthDay: patch.monthDay !== undefined ? patch.monthDay : s.monthDay,
    };
    if (spec.hour < 0 || spec.hour > 23 || spec.minute < 0 || spec.minute > 59) throw new Error("Horário inválido.");
    if (spec.weekday != null && (spec.weekday < 0 || spec.weekday > 6)) throw new Error("Dia da semana inválido.");
    if (spec.monthDay != null && (spec.monthDay < 1 || spec.monthDay > 28)) throw new Error("Dia do mês: de 1 a 28.");
    return this.db.securitySchedule.update({
      where: { id },
      data: {
        enabled: patch.enabled ?? s.enabled,
        hour: spec.hour,
        minute: spec.minute,
        weekday: spec.weekday ?? null,
        monthDay: spec.monthDay ?? null,
        nextRunAt: nextRunAt(spec),
        ...(patch.targetId !== undefined ? { targetId: patch.targetId, pausedReason: null } : {}),
      },
    });
  }

  /** Reserva (com trava) as agendas vencidas: cada uma roda numa única réplica. */
  async claimDue(now = new Date()) {
    const due = await this.db.securitySchedule.findMany({ where: { enabled: true, nextRunAt: { lte: now } }, orderBy: { nextRunAt: "asc" }, take: 5 });
    const claimed = [];
    for (const s of due) {
      const r = await this.db.securitySchedule.updateMany({
        where: { id: s.id, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
        data: { lockedUntil: new Date(now.getTime() + 30 * 60_000) },
      });
      if (r.count === 1) claimed.push(s);
    }
    return claimed;
  }

  async scheduleDone(id: string, scanId: string | null, status: "PASSED" | "BLOCKED" | "ERROR" | "STOPPED") {
    const s = await this.db.securitySchedule.findUniqueOrThrow({ where: { id } });
    await this.db.securitySchedule.update({
      where: { id },
      data: { lastRunAt: new Date(), lastScanId: scanId, lastStatus: status, lockedUntil: null, nextRunAt: nextRunAt(s, new Date()) },
    });
  }
}
