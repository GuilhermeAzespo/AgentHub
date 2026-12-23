import Link from "next/link";
import { Avatar, Badge } from "@/components/ui";
import { SEVERITY_LABEL, STATUS_LABEL, isBlockingSeverity, type FindingStatus, type Severity, type ToolRun } from "@/security/types";
import { formatSP } from "@/security/schedule";
import { scanResultLabel } from "@/security/ai-status";
import { SCAN_KIND_LABEL, TOOL_STATUS_LABEL } from "@/security/report-labels";

export const SEVERITY_TONE: Record<Severity, string> = {
  CRITICAL: "border-rose-500/60 bg-rose-500/15 text-rose-200",
  HIGH: "border-orange-400/50 bg-orange-400/10 text-orange-200",
  MEDIUM: "border-amber-400/40 text-amber-200",
  LOW: "border-sky-400/40 text-sky-200",
  INFO: "border-slate-500/40 text-slate-300",
};

export const STATUS_TONE: Record<FindingStatus, string> = {
  OPEN: "border-rose-400/40 text-rose-200",
  IN_FIX: "border-violet-400/40 text-violet-200",
  AWAITING_RETEST: "border-cyan-400/40 text-cyan-200",
  FIXED: "border-emerald-400/40 text-emerald-300",
  FALSE_POSITIVE: "border-slate-500/40 text-slate-400",
  RISK_ACCEPTED: "border-amber-400/40 text-amber-200",
  DUPLICATE: "border-slate-600/40 text-slate-500",
};

export const SCAN_STATUS: Record<string, { label: string; tone: string }> = {
  RUNNING: { label: "rodando", tone: "border-cyan-400/40 text-cyan-200" },
  PASSED: { label: "aprovado", tone: "border-emerald-400/40 text-emerald-300" },
  BLOCKED: { label: "bloqueado", tone: "border-rose-400/50 text-rose-200" },
  ERROR: { label: "erro", tone: "border-amber-400/40 text-amber-200" },
  STOPPED: { label: "interrompido", tone: "border-slate-400/40 text-slate-300" },
};

export function SeverityBadge({ s }: { s: Severity }) {
  return <Badge tone={SEVERITY_TONE[s]}>{SEVERITY_LABEL[s]}</Badge>;
}

export function StatusBadge({ s }: { s: FindingStatus }) {
  return <Badge tone={STATUS_TONE[s]}>{STATUS_LABEL[s]}</Badge>;
}

const RESULT_TONE = {
  green: "border-emerald-400/40 text-emerald-300",
  amber: "border-amber-400/50 bg-amber-400/10 text-amber-200",
  rose: "border-rose-400/50 text-rose-200",
  slate: "border-slate-400/40 text-slate-300",
  cyan: "border-cyan-400/40 text-cyan-200",
} as const;

/**
 * Resultado da execução. Com a análise de IA pendente nunca mostra "aprovado":
 * vira "concluído com ressalvas" ou "bloqueado — análise de IA pendente".
 * `ai` ausente (lista antiga sem o campo) = status cru da execução.
 */
export function ScanStatusBadge({ s, ai }: { s: string; ai?: string | null }) {
  if (ai === undefined) {
    const v = SCAN_STATUS[s] ?? SCAN_STATUS.RUNNING;
    return <Badge tone={v.tone}>{v.label}</Badge>;
  }
  const r = scanResultLabel(s, ai);
  return <Badge tone={RESULT_TONE[r.tone]}>{s === "RUNNING" ? "rodando" : r.label}</Badge>;
}

export function SimBadge() {
  return <Badge tone="border-amber-400/40 bg-amber-400/10 text-amber-300">SIMULAÇÃO</Badge>;
}

export function scoreTone(score: number) {
  return score >= 90 ? "text-emerald-300" : score >= 70 ? "text-amber-300" : "text-rose-300";
}

/** Linha de achado (listas do painel e da entrega). */
export function FindingRow({
  f,
}: {
  f: {
    id: string;
    title: string;
    severity: Severity;
    effective: FindingStatus;
    location: string;
    tool: string;
    dueAt: Date | null;
    isSimulated: boolean;
    assigneeAgent?: { name: string; avatarColor: string } | null;
    repository?: { name: string } | null;
  };
}) {
  const late = f.dueAt && f.dueAt.getTime() < Date.now() && ["OPEN", "IN_FIX", "AWAITING_RETEST"].includes(f.effective);
  const blocking = isBlockingSeverity(f.severity) && ["OPEN", "IN_FIX", "AWAITING_RETEST"].includes(f.effective);
  return (
    <li>
      <Link
        href={`/seguranca/achados/${f.id}`}
        className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3 py-2.5 text-sm transition hover:bg-white/[0.03] ${
          blocking ? "border-rose-400/30 bg-rose-500/[0.04]" : "border-white/[0.06]"
        }`}
      >
        <SeverityBadge s={f.severity} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-slate-100">{f.title}</span>
          <span className="block truncate font-mono text-[11px] text-slate-500">
            {f.repository ? `${f.repository.name} · ` : ""}
            {f.location || "—"} · {f.tool}
          </span>
        </span>
        {blocking && <Badge tone="border-rose-400/50 text-rose-200">bloqueia</Badge>}
        {f.isSimulated && <SimBadge />}
        <StatusBadge s={f.effective} />
        {f.assigneeAgent && (
          <span className="flex items-center gap-1 text-xs text-slate-400">
            <Avatar name={f.assigneeAgent.name} color={f.assigneeAgent.avatarColor} size={16} />
            {f.assigneeAgent.name}
          </span>
        )}
        {f.dueAt && ["OPEN", "IN_FIX", "AWAITING_RETEST"].includes(f.effective) && (
          <span className={`text-xs tabular-nums ${late ? "text-rose-300" : "text-slate-500"}`}>prazo {formatSP(f.dueAt)}</span>
        )}
      </Link>
    </li>
  );
}

/** Ferramentas da execução: quais rodaram, quais faltam (o relatório sempre diz). */
export function ToolTable({ tools }: { tools: ToolRun[] }) {
  if (!tools.length) return <p className="text-sm text-slate-500">Nenhuma ferramenta registrada.</p>;
  const tone: Record<string, string> = {
    ran: "text-emerald-300",
    simulated: "text-amber-300",
    unavailable: "text-slate-500",
    skipped: "text-slate-500",
    error: "text-rose-300",
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-[11px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="py-2 pr-3 font-medium">Ferramenta</th>
            <th className="py-2 pr-3 font-medium">Tipo</th>
            <th className="py-2 pr-3 font-medium">Situação</th>
            <th className="py-2 pr-3 font-medium">Achados</th>
            <th className="py-2 pr-3 font-medium">Duração</th>
            <th className="py-2 font-medium">Observação</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.05]">
          {tools.map((t, i) => (
            <tr key={`${t.name}-${i}`}>
              <td className="py-2 pr-3 font-mono text-slate-200">{t.name}</td>
              <td className="py-2 pr-3 text-slate-400">{t.kind}</td>
              <td className={`py-2 pr-3 ${tone[t.status] ?? "text-slate-400"}`}>{TOOL_STATUS_LABEL[t.status] ?? t.status}</td>
              <td className="py-2 pr-3 tabular-nums text-slate-300">{t.findings}</td>
              <td className="py-2 pr-3 tabular-nums text-slate-500">{Math.round(t.durationMs)} ms</td>
              <td className="py-2 text-slate-500">{t.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function scanKindLabel(k: string) {
  return SCAN_KIND_LABEL[k] ?? k;
}

/** Mini gráfico de tendência (achados abertos ao fim de cada execução). */
export function Trend({ points }: { points: { total: number; blocking: number }[] }) {
  if (points.length < 2) return <span className="text-xs text-slate-600">sem histórico suficiente</span>;
  const w = 120;
  const h = 28;
  const max = Math.max(1, ...points.map((p) => p.total));
  const x = (i: number) => (i / (points.length - 1)) * (w - 4) + 2;
  const y = (v: number) => h - 2 - (v / max) * (h - 4);
  const line = (k: "total" | "blocking") => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  const first = points[0];
  return (
    <span className="inline-flex items-center gap-2">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Tendência: de ${first.total} para ${last.total} achados abertos`}>
        <path d={line("total")} fill="none" stroke="#94a3b8" strokeWidth="1.5" />
        <path d={line("blocking")} fill="none" stroke="#fb7185" strokeWidth="1.5" strokeDasharray="3 2" />
      </svg>
      <span className={`text-xs ${last.total < first.total ? "text-emerald-300" : last.total > first.total ? "text-rose-300" : "text-slate-400"}`}>
        {last.total < first.total ? "↓ melhorando" : last.total > first.total ? "↑ piorando" : "→ estável"}
      </span>
    </span>
  );
}

const PHASE_TONE: Record<string, { dot: string; text: string; label: string }> = {
  pending: { dot: "bg-slate-600", text: "text-slate-500", label: "na fila" },
  running: { dot: "bg-cyan-400 animate-pulse", text: "text-cyan-200", label: "rodando" },
  done: { dot: "bg-emerald-400", text: "text-emerald-300", label: "concluída" },
  skipped: { dot: "bg-slate-500", text: "text-slate-400", label: "pulada" },
  error: { dot: "bg-amber-400", text: "text-amber-200", label: "com erro" },
  stopped: { dot: "bg-slate-400", text: "text-slate-300", label: "interrompida" },
};

/** Progresso por fase, em linguagem simples ("Resolvendo DNS", "Triagem da Bia"...). */
export function PhaseList({ phases }: { phases: { key: string; label: string; status: string; note?: string }[] }) {
  if (!phases.length) return <p className="text-sm text-slate-500">Execução anterior ao acompanhamento por fase.</p>;
  return (
    <ol className="grid gap-1.5" aria-label="Fases da checagem">
      {phases.map((p) => {
        const t = PHASE_TONE[p.status] ?? PHASE_TONE.pending;
        return (
          <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg border border-white/[0.05] px-3 py-1.5 text-sm">
            <span className={`h-2 w-2 shrink-0 rounded-full ${t.dot}`} aria-hidden />
            <span className="text-slate-200">{p.label}</span>
            <span className={`text-xs ${t.text}`}>{t.label}</span>
            {p.note && <span className="w-full pl-5 text-xs text-slate-500 sm:ml-auto sm:w-auto sm:pl-0">{p.note}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** Abas da área de Segurança. */
export function SecurityTabs({ active }: { active: "geral" | "alvos" }) {
  const tab = (href: string, key: "geral" | "alvos", label: string) => (
    <Link
      href={href}
      aria-current={active === key ? "page" : undefined}
      className={`rounded-lg px-3 py-1.5 text-sm transition ${active === key ? "bg-white/[0.08] text-white" : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"}`}
    >
      {label}
    </Link>
  );
  return (
    <nav className="mb-6 flex gap-1 border-b border-white/[0.06] pb-2" aria-label="Seções de segurança">
      {tab("/seguranca", "geral", "Visão geral")}
      {tab("/seguranca/alvos", "alvos", "Alvos")}
    </nav>
  );
}

const AUTH_TONE: Record<string, string> = {
  valid: "border-emerald-400/40 text-emerald-300",
  expiring: "border-amber-400/40 text-amber-200",
  expired: "border-rose-400/50 text-rose-200",
  missing: "border-rose-400/50 text-rose-200",
};

export function AuthBadge({ state, label }: { state: string; label: string }) {
  return <Badge tone={AUTH_TONE[state] ?? AUTH_TONE.missing}>{label}</Badge>;
}