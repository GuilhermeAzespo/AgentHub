// Tipos e regras do portão de segurança (Red Team / Blue Team).
// Sem Prisma e sem módulos do Node aqui: usado no servidor, no motor, nas telas e nos testes.

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
export type FindingStatus = "OPEN" | "IN_FIX" | "AWAITING_RETEST" | "FIXED" | "FALSE_POSITIVE" | "RISK_ACCEPTED" | "DUPLICATE";
export type ScanKind = "GATE" | "MANUAL" | "DAILY" | "WEEKLY" | "MONTHLY" | "RELEASE";
export type ScanStatus = "RUNNING" | "PASSED" | "BLOCKED" | "ERROR" | "STOPPED";
export type { AiStatus } from "./ai-status";

export const SEVERITIES: Severity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
export const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };
export const SEVERITY_LABEL: Record<Severity, string> = { CRITICAL: "Crítica", HIGH: "Alta", MEDIUM: "Média", LOW: "Baixa", INFO: "Informativa" };
export const STATUS_LABEL: Record<FindingStatus, string> = {
  OPEN: "Aberto",
  IN_FIX: "Em correção",
  AWAITING_RETEST: "Aguardando reteste",
  FIXED: "Corrigido",
  FALSE_POSITIVE: "Falso positivo",
  RISK_ACCEPTED: "Risco aceito",
  DUPLICATE: "Duplicado (mesclado)",
};
/** Prazo padrão de correção (dias) por severidade, quando a Bia não define outro. */
export const DEFAULT_DUE_DAYS: Record<Severity, number> = { CRITICAL: 1, HIGH: 3, MEDIUM: 14, LOW: 30, INFO: 90 };
/** Rodadas automáticas de correção + reteste no portão antes de a entrega ir para você decidir. */
export const MAX_SECURITY_ROUNDS = 3;
/** Aceite de risco: prazo máximo (dias). */
export const MAX_RISK_DAYS = 90;
/** Validade padrão de uma supressão de falso positivo (revisada depois disso). */
export const SUPPRESSION_DAYS = 180;

export const isBlockingSeverity = (s: Severity) => s === "CRITICAL" || s === "HIGH";
const ACTIVE: FindingStatus[] = ["OPEN", "IN_FIX", "AWAITING_RETEST"];

export interface FindingLike {
  severity: Severity;
  status: FindingStatus;
  riskAcceptedUntil?: Date | null;
}

/** Status valendo agora: aceite de risco vencido volta a ser "aberto". */
export function effectiveStatus(f: FindingLike, now = new Date()): FindingStatus {
  if (f.status === "RISK_ACCEPTED" && (!f.riskAcceptedUntil || f.riskAcceptedUntil.getTime() <= now.getTime())) return "OPEN";
  return f.status;
}

export const isActive = (f: FindingLike, now = new Date()) => ACTIVE.includes(effectiveStatus(f, now));

/**
 * Regra do portão: achado crítico ou alto ABERTO (aberto, em correção ou aguardando
 * reteste, inclusive sem triagem) bloqueia merge, entrega e deploy. Só destrava com
 * correção + reteste aprovado, falso positivo justificado pela Bia ou aceite de risco
 * explícito com data de expiração ainda válida.
 */
export function isBlocking(f: FindingLike, now = new Date()): boolean {
  return isBlockingSeverity(f.severity) && isActive(f, now);
}

/** Achado bruto vindo de uma ferramenta, do Rex ou da simulação. */
export interface RawFinding {
  tool: string;
  ruleId: string;
  title: string;
  description: string;
  category: string;
  severity: Severity;
  cwe?: string | null;
  cvss?: number | null;
  /** arquivo:linha ou requisição (sem segredo) */
  location: string;
  /** trecho já mascarado */
  evidence: string;
  impact?: string;
  recommendation?: string;
  /** chaves extras para a impressão digital (ex.: conteúdo normalizado da linha) */
  fpKey?: string;
  /** evidência ligada ao alvo (testes dinâmicos) */
  target?: { id: string; host: string; ip: string | null; port: number | null; path: string | null };
  /** fase que encontrou (dns, tls_headers, surface, auth, ports, code...) */
  phase?: string;
  /**
   * Regra de contexto da Bia: a ocorrência é de definição de regra do próprio
   * scanner, fixture de teste ou valor de exemplo (.env.example). Registrada como
   * falso positivo com esta justificativa, nunca descartada em silêncio.
   */
  contextFalsePositive?: string;
}

export type ToolRunStatus = "ran" | "unavailable" | "error" | "skipped" | "simulated";

export interface ToolRun {
  name: string;
  /** segredos | sast | dependências | sbom | container | iac | dast | red team | triagem */
  kind: string;
  status: ToolRunStatus;
  findings: number;
  durationMs: number;
  note: string;
  /** ferramenta aberta externa (gitleaks, semgrep...) ou verificação embutida do AgentHub */
  external: boolean;
}

export interface ScanOutcome {
  tools: ToolRun[];
  findings: RawFinding[];
  log: string[];
  scope: string;
  sbom?: unknown;
}

/** Mascara qualquer coisa com cara de segredo num trecho de evidência (corta em 400 caracteres). */
export function maskEvidence(s: string): string {
  return maskSecrets(s.slice(0, 400));
}

/** Mesmo mascaramento, sem cortar (diff e relatórios enviados ao modelo). */
export function maskSecrets(s: string): string {
  return s
    .replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{6,}/g, "$1_****")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{6,}/g, "github_pat_****")
    .replace(/\bAKIA[0-9A-Z]{4,}/g, "AKIA****")
    .replace(/\bsk-(ant-|proj-)?[A-Za-z0-9_-]{6,}/g, "sk-****")
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{4,}/g, "xox*-****")
    .replace(/\bAIza[0-9A-Za-z_-]{6,}/g, "AIza****")
    .replace(/\b(sk|rk)_live_[A-Za-z0-9]{4,}/g, "$1_live_****")
    .replace(/(:\/\/[^\s:/@]+:)[^\s@/]+@/g, "$1****@")
    .replace(/((?:password|passwd|senha|secret|api[_-]?key|token|client[_-]?secret)["']?\s*[:=]\s*["'])[^"']{2,}(["'])/gi, "$1****$2")
    .replace(/-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*/g, "-----BEGIN $1PRIVATE KEY----- ****");
}

export function countBySeverity(fs: { severity: Severity }[]): Record<Severity, number> {
  const out = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 } as Record<Severity, number>;
  for (const f of fs) out[f.severity]++;
  return out;
}

/** Nota simples de 0 a 100 a partir dos achados abertos (para a visão geral). */
export function securityScore(open: Record<Severity, number>): number {
  const penalty = open.CRITICAL * 40 + open.HIGH * 20 + open.MEDIUM * 6 + open.LOW * 2;
  return Math.max(0, 100 - penalty);
}

/** Owner padrão de uma correção: infraestrutura vai para o Otto, o resto para o Kai. */
export function ownerFor(category: string): "kai" | "otto" {
  return /container|infra|iac|docker|dependên|depend|configura|tls|header|cabeçalho/i.test(category) ? "otto" : "kai";
}
