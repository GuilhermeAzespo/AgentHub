import type { ReactNode } from "react";
import Link from "next/link";
import type { AgentStatus } from "@/domain/types";
import { agentStatusColor, agentStatusLabel } from "@/domain/labels";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-tight text-white">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-sm text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`card card-pad ${className}`}>{children}</div>;
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between">
      <h2 className="font-display text-base font-semibold text-white">{children}</h2>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, accent = "cyan" }: { label: string; value: ReactNode; hint?: string; accent?: "cyan" | "violet" | "amber" | "emerald" }) {
  const bar = {
    cyan: "from-cyan-400 to-cyan-400/0",
    violet: "from-violet-400 to-violet-400/0",
    amber: "from-amber-400 to-amber-400/0",
    emerald: "from-emerald-400 to-emerald-400/0",
  }[accent];
  return (
    <div className="card card-pad relative overflow-hidden">
      <div className={`absolute inset-x-0 top-0 h-px bg-gradient-to-r ${bar}`} />
      <div className="label">{label}</div>
      <div className="mt-3 font-display text-3xl font-bold tracking-tight text-white">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function Badge({ children, tone = "border-slate-500/40 text-slate-300" }: { children: ReactNode; tone?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${tone}`}>
      {children}
    </span>
  );
}

export function MockBadge() {
  return <Badge tone="border-amber-400/40 bg-amber-400/10 text-amber-300">SIMULADO</Badge>;
}

export function Avatar({ name, color, size = 40 }: { name: string; color: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-xl font-display font-bold text-navy-950"
      style={{ width: size, height: size, background: `linear-gradient(135deg, ${color}, ${color}99)`, fontSize: size * 0.38 }}
    >
      {initials}
    </div>
  );
}

export function StatusDot({ status, withLabel = false }: { status: AgentStatus; withLabel?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
      <span className={`h-2 w-2 rounded-full ${agentStatusColor[status]}`} />
      {withLabel && agentStatusLabel[status]}
    </span>
  );
}

export function Empty({ children, href, cta }: { children: ReactNode; href?: string; cta?: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-white/10 p-8 text-center text-sm text-slate-500">
      {children}
      {href && cta && (
        <div className="mt-4">
          <Link href={href} className="btn-ghost">
            {cta}
          </Link>
        </div>
      )}
    </div>
  );
}

export function money(n: number) {
  return `US$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: n < 0.01 && n > 0 ? 5 : 2 })}`;
}

// O container roda em UTC; as datas são exibidas no fuso configurado.
const TZ = process.env.APP_TIMEZONE || "America/Sao_Paulo";

export function dateTime(d: Date | string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: TZ });
}

/** Datas "de calendário" (como o prazo), gravadas em UTC: exibe só o dia, sem conversão de fuso. */
export function dateOnly(d: Date | string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("pt-BR", { timeZone: "UTC" });
}

export function timeOnly(d: Date | string) {
  return new Date(d).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TZ });
}
