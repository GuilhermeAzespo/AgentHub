"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
  return data;
}

function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  async function run(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      if (ok) setDone(ok);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, done, run };
}

/** "Rodar testes de segurança agora" — por projeto ou por entrega. */
export function RunSecurityNow({ repositoryId, workspaceId, release = false, compact = false }: { repositoryId?: string; workspaceId?: string; release?: boolean; compact?: boolean }) {
  const a = useAction();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className={compact ? "btn-ghost" : "btn-primary"}
        disabled={a.busy}
        onClick={() =>
          a.run(
            () => send("/api/security/scans", "POST", { repositoryId, workspaceId, kind: release ? "RELEASE" : "MANUAL" }),
            "Rex e Bia começaram. O resultado aparece no histórico em instantes.",
          )
        }
      >
        {a.busy ? "Iniciando…" : release ? "Checagem de release" : "Rodar testes de segurança agora"}
      </button>
      {a.done && <span className="text-xs text-emerald-300">{a.done}</span>}
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

function isoDay(offsetDays: number) {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** Decisões sobre um achado: aceite de risco com expiração, falso positivo, reabrir. */
export function FindingDecision({ findingId, status, blocking }: { findingId: string; status: string; blocking: boolean }) {
  const a = useAction();
  const [mode, setMode] = useState<"idle" | "risk" | "fp">("idle");
  const [justification, setJustification] = useState("");
  const [until, setUntil] = useState(isoDay(30));
  const closed = ["FIXED", "FALSE_POSITIVE", "RISK_ACCEPTED"].includes(status);

  if (closed) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-ghost" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/findings/${findingId}`, "POST", { action: "reopen" }))}>
          {a.busy ? "Reabrindo…" : "Reabrir achado"}
        </button>
        {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      {mode === "idle" && (
        <div className="flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => setMode("risk")}>
            Aceitar o risco (com validade)
          </button>
          <button className="btn-ghost" onClick={() => setMode("fp")}>
            Marcar como falso positivo
          </button>
        </div>
      )}
      {mode !== "idle" && (
        <div className="grid gap-3 rounded-xl border border-amber-400/30 bg-amber-400/[0.05] p-4">
          {mode === "risk" && (
            <p className="text-xs text-amber-100">
              {blocking
                ? "Este achado bloqueia merge, entrega e deploy. O aceite libera até a data escolhida (máx. 90 dias); depois disso o bloqueio volta sozinho."
                : "O aceite fica registrado com seu e-mail, a justificativa e a validade."}
            </p>
          )}
          <label className="label" htmlFor="sec-just">
            {mode === "risk" ? "Justificativa do aceite" : "Por que é falso positivo?"}
          </label>
          <textarea
            id="sec-just"
            className="input"
            rows={3}
            maxLength={2000}
            value={justification}
            onChange={(e) => setJustification(e.target.value)}
            placeholder={mode === "risk" ? "Ex.: endpoint só acessível na rede interna; correção planejada para a próxima sprint." : "Ex.: chave de exemplo da documentação, sem valor real."}
            autoFocus
          />
          {mode === "risk" && (
            <label className="grid max-w-xs gap-1 text-xs text-slate-300">
              Válido até (fim do dia, horário de Brasília)
              <input type="date" className="input" min={isoDay(1)} max={isoDay(90)} value={until} onChange={(e) => setUntil(e.target.value)} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              className="btn-primary"
              disabled={a.busy || justification.trim().length < 10}
              onClick={() =>
                a.run(() =>
                  send(`/api/security/findings/${findingId}`, "POST", mode === "risk" ? { action: "accept_risk", justification, until } : { action: "false_positive", justification }),
                ).then(() => setMode("idle"))
              }
            >
              {a.busy ? "Registrando…" : mode === "risk" ? "Registrar aceite de risco" : "Confirmar falso positivo"}
            </button>
            <button className="btn-ghost" disabled={a.busy} onClick={() => setMode("idle")}>
              Voltar
            </button>
          </div>
        </div>
      )}
      {a.error && <p className="text-xs text-rose-300">{a.error}</p>}
    </div>
  );
}

const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** Edição de um teste regular (frequência fixa; horário, dia e liga/desliga). */
export function ScheduleEditor({
  s,
}: {
  s: { id: string; frequency: "DAILY" | "WEEKLY" | "MONTHLY"; enabled: boolean; hour: number; minute: number; weekday: number | null; monthDay: number | null };
}) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [hour, setHour] = useState(s.hour);
  const [minute, setMinute] = useState(s.minute);
  const [weekday, setWeekday] = useState(s.weekday ?? 0);
  const [monthDay, setMonthDay] = useState(s.monthDay ?? 1);
  const save = (patch: Record<string, unknown>) => a.run(() => send(`/api/security/schedules/${s.id}`, "PATCH", patch));
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn-ghost !px-2 !py-1 text-xs" disabled={a.busy} onClick={() => save({ enabled: !s.enabled })}>
        {s.enabled ? "Desligar" : "Ligar"}
      </button>
      <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen((v) => !v)}>
        {open ? "Fechar" : "Alterar horário"}
      </button>
      {open && (
        <span className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          {s.frequency === "WEEKLY" && (
            <select className="input !w-auto !py-1" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} aria-label="Dia da semana">
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          )}
          {s.frequency === "MONTHLY" && (
            <label className="flex items-center gap-1">
              dia
              <input type="number" className="input !w-16 !py-1" min={1} max={28} value={monthDay} onChange={(e) => setMonthDay(Number(e.target.value))} />
            </label>
          )}
          <input type="number" className="input !w-16 !py-1" min={0} max={23} value={hour} onChange={(e) => setHour(Number(e.target.value))} aria-label="Hora" />:
          <input type="number" className="input !w-16 !py-1" min={0} max={59} value={minute} onChange={(e) => setMinute(Number(e.target.value))} aria-label="Minuto" />
          <button
            className="btn-primary !px-3 !py-1 text-xs"
            disabled={a.busy}
            onClick={() =>
              save({ hour, minute, ...(s.frequency === "WEEKLY" ? { weekday } : {}), ...(s.frequency === "MONTHLY" ? { monthDay } : {}) }).then(() => setOpen(false))
            }
          >
            Salvar
          </button>
        </span>
      )}
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

/** Alvos autorizados para o DAST (allow-list). */
export function TargetForm({ repositoryId }: { repositoryId: string }) {
  const a = useAction();
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run(() => send("/api/security/targets", "POST", { repositoryId, url, label }), "Alvo autorizado.").then(() => {
          setUrl("");
          setLabel("");
        });
      }}
    >
      <input className="input !w-64 !py-1.5 text-xs" type="url" placeholder="https://preview.seu-projeto.com" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="URL do alvo" required />
      <input className="input !w-40 !py-1.5 text-xs" placeholder="Rótulo (opcional)" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Rótulo" />
      <button className="btn-ghost !py-1.5 text-xs" disabled={a.busy || url.length < 8}>
        Autorizar alvo
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </form>
  );
}

export function RemoveTarget({ id }: { id: string }) {
  const a = useAction();
  return (
    <button className="text-xs text-rose-300 hover:underline" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/targets/${id}`, "DELETE"))}>
      remover
    </button>
  );
}

export function AckAlert({ id, label = "Marcar como visto" }: { id: string; label?: string }) {
  const a = useAction();
  return (
    <button className="btn-ghost !px-2 !py-1 text-xs" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/alerts/${id}`, "POST"))}>
      {label}
    </button>
  );
}

export function PrintButton() {
  return (
    <button className="btn-primary print:hidden" onClick={() => window.print()}>
      Imprimir / salvar em PDF
    </button>
  );
}
