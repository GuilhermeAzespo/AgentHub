// Cadastro de alvos de segurança (DNS/FQDN, IP ou URL) sobre Prisma: validação,
// autorização com validade, confirmação de alvo interno por administrador,
// "Testar conexão", histórico de DNS com alerta de mudança, pré-checagem da
// execução e auditoria de tudo. SOMENTE NO SERVIDOR.
import { Prisma, type PrismaClient, type SecurityTarget } from "@prisma/client";
import { pinnedRequest, resolveHost } from "./net";
import type { DastTarget } from "./scanners/targeted";
import {
  addressPolicy,
  authorizationState,
  classifyIp,
  ADDRESS_CLASS_LABEL,
  describePlan,
  dnsChangedALot,
  dynamicMode,
  isReservedHost,
  pickCurrentTarget,
  ENVIRONMENT_LABEL,
  inWindow,
  isInternalHostname,
  isMetadataHostname,
  LIMITS,
  normalizeTarget,
  parsePathList,
  parsePortList,
  phasePlan,
  PROFILE_LABEL,
  TARGET_KIND_LABEL,
  TargetError,
  TEST_TYPES,
  validCredentialRef,
  validWindow,
  type ScanProfile,
  type TargetEnvironment,
  type TargetKind,
  type TestType,
} from "./target";

export interface TargetForm {
  repositoryId: string;
  companyName?: string | null;
  kind: TargetKind;
  value: string;
  protocol?: "https" | "http" | null;
  port?: number | null;
  basePath?: string | null;
  environment: TargetEnvironment;
  owner?: string | null;
  label?: string | null;
  allowedTests?: string[];
  includePaths?: string | string[] | null;
  excludePaths?: string | string[] | null;
  allowSubdomains?: boolean;
  allowedPorts?: string | number[] | null;
  maxRps?: number | null;
  maxConcurrency?: number | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  maxDurationMin?: number | null;
  credentialRef?: string | null;
  authorization?: AuthorizationForm | null;
  /** administrador confirmando, no mesmo passo, um alvo interno/privado */
  confirmInternal?: boolean;
}

export interface AuthorizationForm {
  authorizedBy: string;
  authorizedAt: string | Date;
  expiresAt: string | Date;
  note?: string | null;
}

export interface Actor {
  email: string;
  isAdmin: boolean;
}

export interface ConnectionCheck {
  at: string;
  ok: boolean;
  simulated: boolean;
  url: string;
  ips: { ip: string; cls: string }[];
  pinnedIp: string | null;
  blocked: string[];
  status: number | null;
  ms: number | null;
  tls: { protocol: string | null; authorized: boolean; daysLeft: number | null; issuer: string | null } | null;
  redirect: string | null;
  dnsChanged: boolean;
  error: string | null;
  note: string;
}

export interface TargetSnapshot {
  targetId: string;
  company: string | null;
  project: string | null;
  label: string;
  kind: TargetKind;
  kindLabel: string;
  value: string;
  url: string;
  host: string;
  port: number;
  protocol: string;
  basePath: string;
  environment: TargetEnvironment;
  environmentLabel: string;
  owner: string;
  authorization: { by: string | null; at: string | null; expiresAt: string | null; note: string | null; state: string; label: string };
  internalConfirmedBy: string | null;
  allowedTests: string[];
  includePaths: string[];
  excludePaths: string[];
  allowSubdomains: boolean;
  allowedPorts: number[];
  limits: { maxRps: number; maxConcurrency: number; windowStart: string | null; windowEnd: string | null; maxDurationMin: number };
  credential: string | null;
  ips: string[];
  /** quando esses IPs foram resolvidos (ISO) e por quem (teste de conexão, confirmação, execução) */
  ipsAt: string | null;
  ipsSource: string | null;
  /** o projeto não tem empresa: o relatório sai como "Empresa não informada" */
  companyMissing: boolean;
  repositoryId: string | null;
  isDemo: boolean;
}

const clamp = (n: number | null | undefined, lo: number, hi: number, d: number) => (n == null || Number.isNaN(Number(n)) ? d : Math.min(hi, Math.max(lo, Number(n))));
const toDate = (v: string | Date) => (v instanceof Date ? v : new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T12:00:00-03:00` : v));

export function targetToDast(t: SecurityTarget): DastTarget {
  return {
    id: t.id,
    kind: t.kind,
    value: t.value || t.url,
    url: t.url,
    host: t.host,
    port: t.port,
    protocol: t.protocol,
    basePath: t.basePath,
    includePaths: t.includePaths,
    excludePaths: t.excludePaths,
    allowSubdomains: t.allowSubdomains,
    environment: t.environment,
    internalConfirmedBy: t.internalConfirmedBy,
    allowedTests: t.allowedTests,
    allowedPorts: t.allowedPorts,
    credentialRef: t.credentialRef,
    maxRps: t.maxRps,
    maxConcurrency: t.maxConcurrency,
    maxDurationMin: t.maxDurationMin,
    windowStart: t.windowStart,
    windowEnd: t.windowEnd,
    isDemo: t.isDemo,
  };
}

/**
 * Visão única de um alvo: card do painel, lista de alvos, confirmação da checagem
 * e relatório leem daqui (mesma URL, IPs, horário da resolução, autorização e empresa).
 */
export function targetSnapshot(t: SecurityTarget, ctx: { company: string | null; project: string | null; ips?: string[]; ipsAt?: Date | null; ipsSource?: string | null }): TargetSnapshot {
  const a = authorizationState(t);
  return {
    targetId: t.id,
    company: ctx.company,
    project: ctx.project,
    label: t.label,
    kind: t.kind,
    kindLabel: TARGET_KIND_LABEL[t.kind],
    value: t.value || t.url,
    url: t.url,
    host: t.host,
    port: t.port,
    protocol: t.protocol,
    basePath: t.basePath,
    environment: t.environment,
    environmentLabel: ENVIRONMENT_LABEL[t.environment],
    owner: t.owner,
    authorization: {
      by: t.authorizedBy,
      at: t.authorizedAt?.toISOString() ?? null,
      expiresAt: t.authorizationExpiresAt?.toISOString() ?? null,
      note: t.authorizationNote,
      state: a.state,
      label: a.label,
    },
    internalConfirmedBy: t.internalConfirmedBy,
    allowedTests: t.allowedTests,
    includePaths: t.includePaths,
    excludePaths: t.excludePaths,
    allowSubdomains: t.allowSubdomains,
    allowedPorts: t.allowedPorts,
    limits: { maxRps: t.maxRps, maxConcurrency: t.maxConcurrency, windowStart: t.windowStart, windowEnd: t.windowEnd, maxDurationMin: t.maxDurationMin },
    credential: t.credentialRef ? `referência ${t.credentialRef} (valor nunca exibido)` : null,
    ips: ctx.ips ?? t.lastResolvedIps,
    ipsAt: (ctx.ipsAt ?? t.lastResolvedAt)?.toISOString() ?? null,
    ipsSource: ctx.ipsSource ?? t.lastResolvedSource ?? null,
    companyMissing: !ctx.company,
    repositoryId: t.repositoryId,
    isDemo: t.isDemo,
  };
}

const DEMO_REAL_TARGET = "O projeto de exemplo (simulação) só aceita alvos de exemplo (domínio .test, .example ou .invalid). Cadastre este alvo no projeto do sistema dele (ou crie um projeto novo).";

export class SecurityTargets {
  constructor(private readonly db: PrismaClient) {}

  // ------------------------------------------------------------ leitura

  async list() {
    return this.db.securityTarget.findMany({
      where: { archivedAt: null },
      orderBy: [{ repositoryId: "asc" }, { createdAt: "asc" }],
      include: { repository: { select: { id: true, name: true, isDemo: true, company: { select: { id: true, name: true } } } }, schedules: true },
    });
  }

  async detail(id: string) {
    return this.db.securityTarget.findUnique({
      where: { id },
      include: {
        repository: { select: { id: true, name: true, isDemo: true, company: { select: { id: true, name: true } } } },
        resolutions: { orderBy: { at: "desc" }, take: 30 },
        audits: { orderBy: { at: "desc" }, take: 60 },
        schedules: true,
        scans: { orderBy: { startedAt: "desc" }, take: 10, select: { id: true, kind: true, profile: true, status: true, aiStatus: true, startedAt: true, isSimulated: true } },
      },
    });
  }

  /** Primeiro alvo ativo e autorizado do projeto (portão da entrega e agendas novas). */
  async defaultTarget(repositoryId: string, requireAuth = true) {
    const list = await this.db.securityTarget.findMany({ where: { repositoryId, archivedAt: null }, orderBy: { createdAt: "asc" } });
    return pickCurrentTarget(list, { requireAuth });
  }

  // ------------------------------------------------------------ escrita

  private async audit(targetId: string, action: string, by: string, detail: Record<string, unknown> = {}) {
    await this.db.securityTargetAudit.create({ data: { targetId, action, by, detail: detail as Prisma.InputJsonValue } });
  }

  private validateAuthorization(a: AuthorizationForm, environment: TargetEnvironment) {
    const by = a.authorizedBy?.trim() ?? "";
    if (by.length < 3) throw new TargetError("Autorização: informe quem autorizou (nome e/ou e-mail).");
    const at = toDate(a.authorizedAt);
    const exp = toDate(a.expiresAt);
    if (Number.isNaN(at.getTime()) || Number.isNaN(exp.getTime())) throw new TargetError("Autorização: datas inválidas.");
    if (at.getTime() > Date.now() + 86_400_000) throw new TargetError("Autorização: a data da autorização não pode estar no futuro.");
    if (exp.getTime() <= Date.now()) throw new TargetError("Autorização: a validade precisa terminar no futuro.");
    if (exp.getTime() - at.getTime() > LIMITS.maxAuthDays * 86_400_000) throw new TargetError(`Autorização: validade máxima de ${LIMITS.maxAuthDays} dias.`);
    const note = (a.note ?? "").trim();
    if (environment === "INTERNAL" && note.length < 15) throw new TargetError("Alvo interno exige autorização reforçada: descreva o documento/pedido que autoriza o teste (mín. 15 caracteres).");
    return { authorizedBy: by.slice(0, 160), authorizedAt: at > new Date() ? new Date() : at, authorizationExpiresAt: exp, authorizationNote: note.slice(0, 1000) || null };
  }

  /** Validação comum de criação/edição. Devolve os campos do banco. */
  private parse(f: TargetForm) {
    const n = normalizeTarget({ kind: f.kind, value: f.value, protocol: f.protocol ?? null, port: f.port ?? null, basePath: f.basePath ?? null });
    if (isMetadataHostname(n.host)) throw new TargetError("Endereço de metadados de nuvem: sempre bloqueado.");
    if (n.ipVersion) {
      const cls = classifyIp(n.host);
      if (["metadata", "loopback", "unspecified", "multicast"].includes(cls)) throw new TargetError(`Este IP é ${ADDRESS_CLASS_LABEL[cls]}: sempre bloqueado.`);
      if (["private", "cgnat", "link_local"].includes(cls) && f.environment !== "INTERNAL")
        throw new TargetError(`Este IP é de ${ADDRESS_CLASS_LABEL[cls]}: marque o ambiente como "Interno" (exige autorização reforçada e confirmação de um administrador).`);
    } else if (isInternalHostname(n.host) && f.environment !== "INTERNAL") {
      throw new TargetError('Este nome só existe em rede interna: marque o ambiente como "Interno".');
    }
    const allowed = (f.allowedTests ?? ["passive", "dast_safe"]).filter((x): x is TestType => (TEST_TYPES as string[]).includes(x));
    if (!allowed.length) throw new TargetError("Escolha pelo menos um tipo de teste liberado para o alvo.");
    const credentialRef = validCredentialRef(f.credentialRef);
    if (allowed.includes("authenticated") && !credentialRef) throw new TargetError("Teste autenticado precisa da referência da credencial de teste (SECURITY_CRED_NOME).");
    const allowedPorts = parsePortList(f.allowedPorts ?? []);
    if (allowed.includes("ports") && !allowedPorts.length) throw new TargetError("Checagem de portas: informe as portas autorizadas.");
    const w = validWindow(f.windowStart, f.windowEnd);
    return {
      n,
      data: {
        kind: n.kind,
        value: n.value,
        url: n.url,
        host: n.host,
        protocol: n.protocol,
        port: n.port,
        basePath: n.basePath,
        environment: f.environment,
        owner: (f.owner ?? "").trim().slice(0, 160),
        label: (f.label ?? "").trim().slice(0, 80),
        allowedTests: allowed,
        includePaths: parsePathList(f.includePaths ?? []),
        excludePaths: parsePathList(f.excludePaths ?? []),
        allowSubdomains: !!f.allowSubdomains,
        allowedPorts,
        maxRps: clamp(f.maxRps, 0.2, LIMITS.maxRps, 2),
        maxConcurrency: Math.round(clamp(f.maxConcurrency, 1, LIMITS.maxConcurrency, 2)),
        windowStart: w.start,
        windowEnd: w.end,
        maxDurationMin: Math.round(clamp(f.maxDurationMin, 1, LIMITS.maxDurationMin, 15)),
        credentialRef,
      },
    };
  }

  private async setCompany(repositoryId: string, companyName: string | null | undefined) {
    const name = (companyName ?? "").trim().slice(0, 120);
    if (!name) return;
    const company = await this.db.company.upsert({ where: { name }, create: { name }, update: {} });
    await this.db.repository.update({ where: { id: repositoryId }, data: { companyId: company.id } });
  }

  async create(f: TargetForm, actor: Actor) {
    const repo = await this.db.repository.findUnique({ where: { id: f.repositoryId } });
    if (!repo) throw new TargetError("Projeto não encontrado.");
    const { n, data } = this.parse(f);
    if (repo.isDemo && !isReservedHost(n.host)) throw new TargetError(DEMO_REAL_TARGET);
    const auth = f.authorization ? this.validateAuthorization(f.authorization, f.environment) : null;
    if (f.confirmInternal && !actor.isAdmin) throw new TargetError("Só um administrador confirma alvo interno.");
    const internal = f.environment === "INTERNAL" && f.confirmInternal && actor.isAdmin ? { internalConfirmedBy: actor.email, internalConfirmedAt: new Date() } : {};
    const existing = await this.db.securityTarget.findUnique({ where: { repositoryId_url: { repositoryId: repo.id, url: n.url } } });
    if (existing && !existing.archivedAt) throw new TargetError("Este alvo já está cadastrado neste projeto.");
    await this.setCompany(repo.id, f.companyName);
    const t = existing
      ? await this.db.securityTarget.update({ where: { id: existing.id }, data: { ...data, ...(auth ?? {}), ...internal, archivedAt: null, enabled: true } })
      : await this.db.securityTarget.create({ data: { repositoryId: repo.id, ...data, ...(auth ?? {}), ...internal, createdBy: actor.email, isDemo: repo.isDemo && isReservedHost(n.host) } });
    await this.audit(t.id, existing ? "restored" : "created", actor.email, { url: t.url, kind: t.kind, environment: t.environment, notes: n.notes });
    if (auth) await this.audit(t.id, "authorized", actor.email, { authorizedBy: auth.authorizedBy, authorizedAt: auth.authorizedAt, expiresAt: auth.authorizationExpiresAt });
    if (internal.internalConfirmedBy) await this.audit(t.id, "internal_confirmed", actor.email);
    await this.db.event.create({ data: { type: "SECURITY_TARGET_CREATED", summary: `${actor.email} cadastrou o alvo ${t.value || t.url} (${TARGET_KIND_LABEL[t.kind]}) em ${repo.name}.` } });
    // Agendas do projeto sem alvo passam a apontar para este.
    await this.db.securitySchedule.updateMany({ where: { repositoryId: repo.id, targetId: null }, data: { targetId: t.id } });
    return t;
  }

  async update(id: string, f: Partial<TargetForm>, actor: Actor) {
    const cur = await this.db.securityTarget.findUniqueOrThrow({ where: { id } });
    const merged: TargetForm = {
      repositoryId: cur.repositoryId ?? "",
      kind: f.kind ?? cur.kind,
      value: f.value ?? (cur.kind === "URL" ? cur.url : cur.value || cur.host),
      protocol: f.protocol ?? (cur.protocol as "https" | "http"),
      port: f.port !== undefined ? f.port : cur.port,
      basePath: f.basePath ?? cur.basePath,
      environment: f.environment ?? cur.environment,
      owner: f.owner ?? cur.owner,
      label: f.label ?? cur.label,
      allowedTests: f.allowedTests ?? cur.allowedTests,
      includePaths: f.includePaths ?? cur.includePaths,
      excludePaths: f.excludePaths ?? cur.excludePaths,
      allowSubdomains: f.allowSubdomains ?? cur.allowSubdomains,
      allowedPorts: f.allowedPorts ?? cur.allowedPorts,
      maxRps: f.maxRps ?? cur.maxRps,
      maxConcurrency: f.maxConcurrency ?? cur.maxConcurrency,
      windowStart: f.windowStart !== undefined ? f.windowStart : cur.windowStart,
      windowEnd: f.windowEnd !== undefined ? f.windowEnd : cur.windowEnd,
      maxDurationMin: f.maxDurationMin ?? cur.maxDurationMin,
      credentialRef: f.credentialRef !== undefined ? f.credentialRef : cur.credentialRef,
    };
    const { data } = this.parse(merged);
    if (cur.repositoryId && !isReservedHost(data.host)) {
      const repo = await this.db.repository.findUnique({ where: { id: cur.repositoryId }, select: { isDemo: true } });
      if (repo?.isDemo || cur.isDemo) throw new TargetError(DEMO_REAL_TARGET);
    }
    const hostChanged = data.host !== cur.host || data.port !== cur.port || data.protocol !== cur.protocol;
    const envChanged = data.environment !== cur.environment;
    const reset: Prisma.SecurityTargetUpdateInput = {};
    if (hostChanged) Object.assign(reset, { authorizedBy: null, authorizedAt: null, authorizationExpiresAt: null, authorizationNote: null, expectedIps: [], lastResolvedIps: [], lastCheck: Prisma.DbNull, lastCheckedAt: null });
    if (hostChanged || envChanged) Object.assign(reset, { internalConfirmedBy: null, internalConfirmedAt: null });
    if (cur.repositoryId) await this.setCompany(cur.repositoryId, f.companyName);
    const t = await this.db.securityTarget.update({ where: { id }, data: { ...data, ...reset } });
    const changed = Object.keys(data).filter((k) => JSON.stringify((data as Record<string, unknown>)[k]) !== JSON.stringify((cur as Record<string, unknown>)[k]));
    await this.audit(id, "updated", actor.email, { changed, authorizationReset: hostChanged });
    if (hostChanged) await this.pauseSchedulesOf(id, "o alvo mudou de host/porta: a autorização precisa ser registrada de novo");
    return t;
  }

  async authorize(id: string, a: AuthorizationForm, actor: Actor) {
    const cur = await this.db.securityTarget.findUniqueOrThrow({ where: { id } });
    const auth = this.validateAuthorization(a, cur.environment);
    const t = await this.db.securityTarget.update({ where: { id }, data: auth });
    await this.audit(id, "authorized", actor.email, { authorizedBy: auth.authorizedBy, authorizedAt: auth.authorizedAt, expiresAt: auth.authorizationExpiresAt, note: auth.authorizationNote });
    await this.db.securitySchedule.updateMany({ where: { targetId: id, pausedReason: { not: null } }, data: { pausedReason: null } });
    await this.db.event.create({ data: { type: "SECURITY_TARGET_AUTHORIZED", summary: `${actor.email} registrou a autorização de ${auth.authorizedBy} para testar ${t.value || t.url} até ${auth.authorizationExpiresAt.toISOString().slice(0, 10)}.` } });
    return t;
  }

  async confirmInternal(id: string, actor: Actor) {
    if (!actor.isAdmin) throw new TargetError("Só um administrador confirma alvo interno.");
    const cur = await this.db.securityTarget.findUniqueOrThrow({ where: { id } });
    if (cur.environment !== "INTERNAL") throw new TargetError('Marque o ambiente do alvo como "Interno" antes de confirmar.');
    const t = await this.db.securityTarget.update({ where: { id }, data: { internalConfirmedBy: actor.email, internalConfirmedAt: new Date() } });
    await this.audit(id, "internal_confirmed", actor.email);
    return t;
  }

  async setEnabled(id: string, enabled: boolean, actor: Actor) {
    const t = await this.db.securityTarget.update({ where: { id }, data: { enabled } });
    await this.audit(id, enabled ? "enabled" : "disabled", actor.email);
    if (!enabled) await this.pauseSchedulesOf(id, "alvo desativado");
    return t;
  }

  /** Arquiva (nunca apaga): o histórico de execuções, achados e auditoria continua. */
  async archive(id: string, actor: Actor) {
    const t = await this.db.securityTarget.update({ where: { id }, data: { archivedAt: new Date(), enabled: false } });
    await this.audit(id, "archived", actor.email);
    await this.db.securitySchedule.updateMany({ where: { targetId: id }, data: { targetId: null } });
    return t;
  }

  async pauseSchedulesOf(targetId: string, reason: string) {
    await this.db.securitySchedule.updateMany({ where: { targetId }, data: { pausedReason: reason } });
  }

  // ------------------------------------------------------------ DNS e conexão

  /** Registra a resolução e avisa se os IPs mudaram muito em relação aos esperados/anteriores. */
  async recordResolution(t: SecurityTarget, ips: string[], source: string): Promise<boolean> {
    const baseline = t.expectedIps.length ? t.expectedIps : t.lastResolvedIps;
    const changed = dnsChangedALot(baseline, ips);
    const note = changed ? `IPs mudaram: antes ${baseline.join(", ")}; agora ${ips.join(", ")}` : "";
    await this.db.securityTargetResolution.create({ data: { targetId: t.id, ips, changed, note, source } });
    await this.db.securityTarget.update({
      where: { id: t.id },
      data: { lastResolvedIps: ips, lastResolvedAt: new Date(), lastResolvedSource: source.slice(0, 60), ...(t.expectedIps.length || !ips.length ? {} : { expectedIps: ips }) },
    });
    if (changed) {
      await this.db.securityAlert.upsert({
        where: { dedupeKey: `dns:${t.id}:${[...ips].sort().join(",")}` },
        create: {
          dedupeKey: `dns:${t.id}:${[...ips].sort().join(",")}`,
          kind: "DNS_CHANGED",
          severity: "MEDIUM",
          title: `DNS de ${t.host} passou a apontar para outro endereço`,
          body: `${note}. Confirme se a mudança é esperada antes do próximo teste (Segurança → Alvos).`,
          repositoryId: t.repositoryId,
        },
        update: {},
      });
    }
    return changed;
  }

  /** "Testar conexão": DNS, IPs, TLS e UMA requisição leve e identificável. Não é o teste de segurança. */
  async check(id: string, actor: Actor, opts: { simulate: boolean }): Promise<ConnectionCheck> {
    const t = await this.db.securityTarget.findUniqueOrThrow({ where: { id }, include: { repository: { select: { isDemo: true } } } });
    // "Testar conexão" não é simulação: em alvo real é sempre uma requisição real (ou nada).
    const dm = dynamicMode({ simulate: false, host: t.host, targetIsDemo: t.isDemo, repoIsDemo: !!t.repository?.isDemo });
    void opts;
    const base: ConnectionCheck = { at: new Date().toISOString(), ok: false, simulated: false, url: t.url, ips: [], pinnedIp: null, blocked: [], status: null, ms: null, tls: null, redirect: null, dnsChanged: false, error: null, note: "" };
    let r: ConnectionCheck;
    if (dm.mode === "blocked") {
      r = { ...base, error: `Nada enviado: ${dm.reason}.` };
    } else if (dm.mode === "simulate") {
      r = { ...base, ok: true, simulated: true, ips: [{ ip: "192.0.2.10", cls: "simulação" }], pinnedIp: "192.0.2.10", status: 200, ms: 42, tls: t.protocol === "https" ? { protocol: "TLSv1.3", authorized: true, daysLeft: 60, issuer: "Exemplo" } : null, note: "Simulação: nenhuma requisição real foi feita (alvo de exemplo)." };
    } else {
      const res = await resolveHost(t.host);
      const ips = res.ips;
      r = { ...base, ips: ips.map((ip) => ({ ip, cls: ADDRESS_CLASS_LABEL[classifyIp(ip)] })) };
      if (!ips.length) {
        r.error = `DNS: ${res.error ?? "sem resposta"}`;
      } else {
        r.dnsChanged = await this.recordResolution(t, ips, "teste de conexão");
        const pol = addressPolicy(ips, t);
        if (!pol.ok) {
          r.blocked = pol.blocked.map((b) => `${b.ip}: ${b.reason}`);
          r.error = "Destino bloqueado pela proteção de rede (nenhuma requisição enviada).";
        } else {
          r.pinnedIp = ips.find((x) => !x.includes(":")) ?? ips[0];
          try {
            const resp = await pinnedRequest({ url: new URL(t.url), ip: r.pinnedIp, method: "GET", timeoutMs: 10_000, maxBytes: 4096 });
            r.status = resp.status;
            r.ms = resp.ms;
            r.tls = resp.tls ? { protocol: resp.tls.protocol, authorized: resp.tls.authorized, daysLeft: resp.tls.daysLeft, issuer: resp.tls.issuer } : null;
            if (resp.location) {
              try {
                const loc = new URL(resp.location, t.url);
                r.redirect = `${loc.protocol}//${loc.host}${loc.pathname}`;
              } catch {
                r.redirect = "inválido";
              }
            }
            r.ok = true;
            r.note = "1 requisição GET identificada (User-Agent AgentHub-Security), sem seguir redirecionamento.";
          } catch (e) {
            r.error = `Sem resposta: ${(e as Error).message}`;
          }
        }
      }
    }
    await this.db.securityTarget.update({ where: { id }, data: { lastCheck: r as unknown as Prisma.InputJsonValue, lastCheckedAt: new Date() } });
    await this.audit(id, "checked", actor.email, { ok: r.ok, ips: r.ips.map((x) => x.ip), status: r.status, simulated: r.simulated });
    return r;
  }

  /** Dados da tela de confirmação: alvo, IPs agora, autorização, janela, o que roda e o que bloqueia. */
  async preflight(id: string, opts: { simulate: boolean }) {
    let t = await this.db.securityTarget.findUniqueOrThrow({ where: { id }, include: { repository: { include: { company: true } } } });
    const auth = authorizationState(t);
    const dm = dynamicMode({ simulate: opts.simulate, host: t.host, targetIsDemo: t.isDemo, repoIsDemo: !!t.repository?.isDemo });
    const blockers: string[] = [];
    const warnings: string[] = [];
    if (t.archivedAt || !t.enabled) blockers.push("Alvo desativado.");
    if (!auth.valid) blockers.push(`Teste dinâmico bloqueado: ${auth.label}. Registre a autorização (quem autorizou, data e validade).`);
    if (t.environment === "INTERNAL" && !t.internalConfirmedBy) blockers.push("Alvo interno ainda não confirmado por um administrador.");
    let ips: string[] = [];
    let ipsAt: Date | null = null;
    if (dm.mode === "simulate") {
      ips = ["192.0.2.10"];
      warnings.push("Simulação: o alvo de exemplo não recebe tráfego real.");
    } else {
      // Só consulta DNS (nenhum tráfego ao alvo) e registra no histórico e no card: IPs + horário.
      const r = await resolveHost(t.host);
      ips = r.ips;
      if (!ips.length) blockers.push(`DNS não resolveu: ${r.error ?? "sem resposta"}.`);
      else {
        const pol = addressPolicy(ips, t);
        if (!pol.ok) blockers.push(`Destino bloqueado: ${pol.blocked.map((b) => `${b.ip} (${b.reason})`).join("; ")}.`);
        if (dnsChangedALot(t.expectedIps.length ? t.expectedIps : t.lastResolvedIps, ips)) warnings.push(`O DNS mudou em relação ao esperado (${(t.expectedIps.length ? t.expectedIps : t.lastResolvedIps).join(", ")} → ${ips.join(", ")}). Confirme antes de rodar.`);
        await this.recordResolution(t, ips, "confirmação da checagem");
        ipsAt = new Date();
        t = { ...t, lastResolvedIps: ips, lastResolvedAt: ipsAt, lastResolvedSource: "confirmação da checagem" };
      }
      if (dm.mode === "blocked") blockers.push(`Teste dinâmico bloqueado: ${dm.reason}.`);
    }
    if (!t.repository?.company) warnings.push("O projeto não tem empresa cadastrada: o relatório sairá como “Empresa não informada”. Informe a empresa no cadastro do alvo.");
    if (!inWindow(t.windowStart, t.windowEnd)) warnings.push(`Fora da janela permitida (${t.windowStart}–${t.windowEnd}, horário de Brasília): as fases dinâmicas serão puladas; só o código roda.`);
    const profiles = (["quick", "full", "release", "code"] as ScanProfile[]).map((p) => {
      const kind = p === "release" ? "RELEASE" : "MANUAL";
      return { profile: p, label: PROFILE_LABEL[p], phases: phasePlan(kind, p, t), steps: describePlan(kind, p, t) };
    });
    return {
      target: targetSnapshot(t, { company: t.repository?.company?.name ?? null, project: t.repository?.name ?? null, ips, ipsAt: dm.mode === "simulate" ? null : ipsAt }),
      repositoryId: t.repositoryId,
      authorization: auth,
      blockers,
      warnings,
      profiles,
    };
  }

  /** Modo simulação: alvo de exemplo claramente marcado (domínio reservado .test), nunca um alvo real. */
  async ensureDemoTarget(actor: Actor) {
    const repo =
      (await this.db.repository.findFirst({ where: { isDemo: true } })) ??
      (await this.db.repository.create({
        data: { kind: "NEW_PROJECT", name: "Projeto de exemplo (simulação)", description: "Criado pelo modo simulação para demonstrar os testes de segurança.", commands: [], isDemo: true },
      }));
    const url = "https://app.exemplo.test/";
    const existing = await this.db.securityTarget.findUnique({ where: { repositoryId_url: { repositoryId: repo.id, url } } });
    if (existing) return existing;
    const company = await this.db.company.upsert({ where: { name: "Empresa de exemplo (simulação)" }, create: { name: "Empresa de exemplo (simulação)" }, update: {} });
    await this.db.repository.update({ where: { id: repo.id }, data: { companyId: repo.companyId ?? company.id } });
    const now = new Date();
    const t = await this.db.securityTarget.create({
      data: {
        repositoryId: repo.id,
        url,
        label: "Alvo de exemplo (simulação)",
        kind: "FQDN",
        value: "app.exemplo.test",
        host: "app.exemplo.test",
        protocol: "https",
        port: 443,
        basePath: "/",
        environment: "STAGING",
        owner: "Exemplo (simulação)",
        createdBy: actor.email,
        isDemo: true,
        authorizedBy: "Exemplo (simulação)",
        authorizedAt: now,
        authorizationExpiresAt: new Date(now.getTime() + 30 * 86_400_000),
        authorizationNote: "Autorização de exemplo do modo simulação. Nenhuma requisição real é feita a este alvo.",
      },
    });
    await this.audit(t.id, "created", actor.email, { demo: true });
    await this.db.securitySchedule.updateMany({ where: { repositoryId: repo.id, targetId: null }, data: { targetId: t.id } });
    return t;
  }
}
