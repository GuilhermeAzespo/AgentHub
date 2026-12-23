// Estado da análise de IA (Rex e Bia) de uma execução de segurança. Puro, sem
// Prisma: usado no serviço, no PDF, nas telas e nos testes.
//
// Regra: só é "aprovado" quando as ferramentas E a análise de IA planejada
// terminaram. Sem Rex/Bia o resultado fica "concluído com ressalvas" (ou
// "bloqueado — análise de IA pendente"), e crítico/alto determinístico
// continua bloqueando com ou sem IA.
import { defaultRetest, type GateItem } from "./ai";
import {
  DEFAULT_DUE_DAYS,
  maskSecrets,
  ownerFor,
  SEVERITY_LABEL,
  SEVERITY_RANK,
  type ScanStatus,
  type Severity,
} from "./types";

/** "" = execução antiga (antes deste controle), tratada como "done". */
export type AiStatus = "" | "done" | "pending" | "deterministic" | "superseded";
export type AiCause =
  "quota" | "provider_error" | "no_provider" | "invalid_output" | "interrupted";

export interface AiAgentState {
  status: "done" | "pending" | "not_planned";
  note?: string | null;
}

export interface AiDecision {
  kind: "wait" | "deterministic" | "paid_requested";
  by: string;
  at: string;
  note?: string | null;
}

export interface DeterministicGroup {
  key: string;
  title: string;
  category: string;
  severity: Severity;
  count: number;
  owner: "kai" | "otto";
  ids: string[];
}

export interface DeterministicPlan {
  at: string;
  items: number;
  groups: DeterministicGroup[];
  plan: string[];
}

export interface AiAnalysis {
  rex: AiAgentState;
  bia: AiAgentState;
  cause: AiCause | null;
  reason: string | null;
  attempts: number;
  /** quando o provedor disse que volta (Retry-After/reset), se disse */
  providerRetryAt: string | null;
  nextRetryAt: string | null;
  retrySource: "provider" | "backoff" | null;
  lastError: string | null;
  decision: AiDecision | null;
  history: { at: string; by: string; action: string; note: string }[];
  plan: DeterministicPlan | null;
  /** arquivos analisados (o Rex refaz a análise sem clonar de novo) */
  files: string[];
}

export const MAX_AI_ATTEMPTS = 6;
const BASE_BACKOFF_MS = 2 * 60_000;
const MAX_BACKOFF_MS = 6 * 3_600_000;

export function emptyAnalysis(): AiAnalysis {
  return {
    rex: { status: "not_planned" },
    bia: { status: "not_planned" },
    cause: null,
    reason: null,
    attempts: 0,
    providerRetryAt: null,
    nextRetryAt: null,
    retrySource: null,
    lastError: null,
    decision: null,
    history: [],
    plan: null,
    files: [],
  };
}

export function readAnalysis(v: unknown): AiAnalysis {
  const base = emptyAnalysis();
  if (!v || typeof v !== "object" || Array.isArray(v)) return base;
  const o = v as Partial<AiAnalysis>;
  return {
    ...base,
    ...o,
    rex: { ...base.rex, ...(o.rex ?? {}) },
    bia: { ...base.bia, ...(o.bia ?? {}) },
    history: Array.isArray(o.history) ? o.history : [],
    files: Array.isArray(o.files) ? o.files : [],
  };
}

/**
 * Próxima tentativa automática: backoff exponencial (2 min, 4, 8… até 6 h) e
 * nunca antes do reset informado pelo provedor. Esgotou as tentativas: null.
 */
export function nextRetry(
  attempts: number,
  providerRetryAt: Date | null,
  now = Date.now(),
): { at: Date; source: "provider" | "backoff" } | null {
  if (attempts >= MAX_AI_ATTEMPTS) return null;
  const backoff = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempts);
  const byBackoff = now + backoff;
  const byProvider = providerRetryAt ? providerRetryAt.getTime() + 30_000 : 0;
  return byProvider > byBackoff
    ? { at: new Date(byProvider), source: "provider" }
    : { at: new Date(byBackoff), source: "backoff" };
}

/** Classifica a falha da IA a partir do erro (sem depender das classes do provedor). */
export function classifyAiFailure(err: unknown): {
  cause: AiCause;
  retryAt: Date | null;
  message: string;
} {
  const e = err as {
    name?: string;
    message?: string;
    retryAt?: Date | null;
    reason?: string;
  };
  const message = maskSecrets(String(e?.message ?? err ?? "erro")).slice(
    0,
    400,
  );
  if (e?.name === "QuotaExhaustedError")
    return {
      cause: "quota",
      retryAt: e.retryAt instanceof Date ? e.retryAt : null,
      message,
    };
  if (e?.name === "ProviderDecisionError" && e.reason === "config")
    return { cause: "no_provider", retryAt: null, message };
  if (/formato inválido|saída inválida|invalid/i.test(message))
    return { cause: "invalid_output", retryAt: null, message };
  if (/sem cota|cota|quota|rate limit|429/i.test(message))
    return { cause: "quota", retryAt: null, message };
  if (/indisponível|nenhum provedor/i.test(message))
    return { cause: "no_provider", retryAt: null, message };
  return { cause: "provider_error", retryAt: null, message };
}

export const AI_CAUSE_LABEL: Record<AiCause, string> = {
  quota: "sem cota gratuita nos provedores",
  provider_error: "erro do provedor de IA",
  no_provider: "nenhum provedor de IA disponível",
  invalid_output: "a IA respondeu fora do formato",
  interrupted: "análise interrompida (a missão pausou)",
};

export interface ResultLabel {
  /** rótulo curto da tela */
  label: string;
  /** título da capa do PDF */
  title: string;
  tone: "green" | "amber" | "rose" | "slate" | "cyan";
  /** só true quando tudo rodou (ferramentas + IA) sem crítico/alto aberto */
  approved: boolean;
  aiPending: boolean;
}

export function scanResultLabel(
  status: ScanStatus | string,
  aiStatus: AiStatus | string | null | undefined,
): ResultLabel {
  const ai = (aiStatus ?? "") as AiStatus;
  const pending = ai === "pending";
  if (status === "RUNNING")
    return {
      label: "em andamento",
      title: "EM ANDAMENTO",
      tone: "cyan",
      approved: false,
      aiPending: false,
    };
  if (status === "STOPPED")
    return {
      label: "interrompida",
      title: "EXECUÇÃO INTERROMPIDA",
      tone: "amber",
      approved: false,
      aiPending: pending,
    };
  if (status === "ERROR")
    return {
      label: "erro",
      title: "EXECUÇÃO COM ERRO",
      tone: "rose",
      approved: false,
      aiPending: pending,
    };
  if (status === "BLOCKED")
    return pending
      ? {
          label: "bloqueado — análise de IA pendente",
          title: "BLOQUEADO — ANÁLISE DE IA PENDENTE",
          tone: "rose",
          approved: false,
          aiPending: true,
        }
      : {
          label: "bloqueado",
          title: "BLOQUEADO PARA ENTREGA",
          tone: "rose",
          approved: false,
          aiPending: false,
        };
  if (pending)
    return {
      label: "concluído com ressalvas — análise de IA pendente",
      title: "CONCLUÍDO COM RESSALVAS — ANÁLISE DE IA PENDENTE",
      tone: "amber",
      approved: false,
      aiPending: true,
    };
  if (ai === "deterministic")
    return {
      label: "concluído sem IA (decisão do usuário)",
      title: "CONCLUÍDO SÓ COM ANÁLISE DETERMINÍSTICA",
      tone: "amber",
      approved: false,
      aiPending: false,
    };
  if (ai === "superseded")
    return {
      label: "substituída por execução mais nova",
      title: "SUBSTITUÍDA POR EXECUÇÃO MAIS NOVA",
      tone: "slate",
      approved: false,
      aiPending: false,
    };
  return {
    label: "aprovado",
    title: "LIBERADO",
    tone: "green",
    approved: true,
    aiPending: false,
  };
}

/** Texto de aviso (capa e resumo do PDF, tela): o que não rodou e o que isso significa. */
export function aiNotice(
  a: AiAnalysis,
  status: AiStatus | string,
  fmt: (d: Date) => string,
): string | null {
  if (status !== "pending" && status !== "deterministic") return null;
  const missing = [
    a.rex.status === "pending" ? "o Rex (Red Team) não rodou" : null,
    a.bia.status === "pending" ? "a Bia (Blue Team) não fez a triagem" : null,
  ]
    .filter(Boolean)
    .join(" e ");
  const why = a.cause ? ` (${AI_CAUSE_LABEL[a.cause]})` : "";
  if (status === "deterministic") {
    return `Análise de IA não feita: ${missing || "Rex/Bia não concluíram"}${why}. ${a.decision ? `${a.decision.by} decidiu seguir só com a análise determinística em ${fmt(new Date(a.decision.at))}.` : ""} Os achados das ferramentas estão aqui com severidade da regra, responsável e prazo padrão; crítico/alto continua bloqueando.`;
  }
  const next = a.nextRetryAt
    ? ` Nova tentativa automática por volta de ${fmt(new Date(a.nextRetryAt))}${a.retrySource === "provider" ? " (depois do reset informado pelo provedor)" : ""}.`
    : a.attempts >= MAX_AI_ATTEMPTS
      ? " As tentativas automáticas acabaram: use “Tentar novamente agora” ou decida na tela da execução."
      : "";
  return `Análise de IA pendente: ${missing || "Rex/Bia não concluíram"}${why}. Este resultado NÃO é uma aprovação: vale só pelas ferramentas automáticas, e crítico/alto encontrado por elas continua bloqueando.${next}`;
}

// ------------------------------------------------------------------ triagem mínima sem IA
const PLAN_WINDOW: Record<Severity, string> = {
  CRITICAL: "Hoje",
  HIGH: "Até 3 dias",
  MEDIUM: "Até 14 dias",
  LOW: "Até 30 dias",
  INFO: "Quando der",
};

/**
 * Triagem determinística (sem IA): mantém a severidade da regra, aplica a
 * recomendação e o critério de reteste padrão, define dono (Kai código, Otto
 * infra) e prazo pela severidade, e agrupa o mesmo problema em vários lugares.
 * Não confirma nem descarta nada: isso continua sendo papel da Bia.
 */
export function deterministicTriage(
  items: (GateItem & { recommendation?: string | null })[],
  now = new Date(),
): {
  decisions: {
    id: string;
    owner: "kai" | "otto";
    dueDays: number;
    recommendation: string;
    retest: string;
  }[];
  plan: DeterministicPlan;
} {
  const decisions = items.map((i) => ({
    id: i.id,
    owner: ownerFor(i.category),
    dueDays: DEFAULT_DUE_DAYS[i.severity],
    recommendation:
      (i.recommendation ?? "").trim() ||
      `Corrigir na causa (${i.category}) e retestar.`,
    retest: defaultRetest(i),
  }));
  const groups = new Map<string, DeterministicGroup>();
  for (const i of items) {
    const key = `${i.tool}:${i.category}:${i.title.toLowerCase().replace(/\s+/g, " ").trim()}`;
    const g = groups.get(key);
    if (g) {
      g.count++;
      g.ids.push(i.id);
      if (SEVERITY_RANK[i.severity] > SEVERITY_RANK[g.severity])
        g.severity = i.severity;
    } else
      groups.set(key, {
        key,
        title: i.title,
        category: i.category,
        severity: i.severity,
        count: 1,
        owner: ownerFor(i.category),
        ids: [i.id],
      });
  }
  const sorted = [...groups.values()].sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      b.count - a.count,
  );
  const plan = sorted
    .slice(0, 20)
    .map(
      (g) =>
        `${PLAN_WINDOW[g.severity]} · [${SEVERITY_LABEL[g.severity]}] ${g.title}${g.count > 1 ? ` (${g.count} lugares)` : ""} → ${g.owner === "otto" ? "Otto" : "Kai"}`,
    );
  if (sorted.length > 20) plan.push(`… e mais ${sorted.length - 20} grupo(s).`);
  return {
    decisions,
    plan: { at: now.toISOString(), items: items.length, groups: sorted, plan },
  };
}
