"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
  return data;
}

export function MissionActions({ missionId, canRun, canCancel, runLabel }: { missionId: string; canRun: boolean; canCancel: boolean; runLabel: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(path: string) {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/missions/${missionId}/${path}`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canRun && (
        <button className="btn-primary" disabled={busy} onClick={() => act("run")}>
          {runLabel}
        </button>
      )}
      {canCancel && (
        <button
          className="btn-danger"
          disabled={busy}
          onClick={() => confirm("Cancelar esta missão?") && act("cancel")}
        >
          Cancelar
        </button>
      )}
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}

const LIFE_ACTION: Record<"resume" | "cancel" | "requeue", { label: string; path: string; cls: string; confirm?: string }> = {
  resume: { label: "Retomar", path: "run", cls: "btn-primary" },
  requeue: { label: "Reenfileirar", path: "requeue", cls: "btn-ghost", confirm: "Devolver as tarefas que falharam para a fila e retomar a missão?" },
  cancel: { label: "Cancelar", path: "cancel", cls: "btn-danger", confirm: "Cancelar esta missão? O que já foi feito continua disponível para revisão." },
};

/** Ações derivadas do estado real da missão (domain/lifecycle → actions). */
export function LifeActions({ missionId, actions, compact }: { missionId: string; actions: ("resume" | "cancel" | "requeue")[]; compact?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (actions.length === 0) return null;

  async function act(a: "resume" | "cancel" | "requeue") {
    const def = LIFE_ACTION[a];
    if (def.confirm && !confirm(def.confirm)) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/api/missions/${missionId}/${def.path}`);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {actions.map((a) => (
        <button key={a} className={`${LIFE_ACTION[a].cls} ${compact ? "px-2.5 py-1 text-xs" : ""}`} disabled={busy} onClick={() => act(a)}>
          {LIFE_ACTION[a].label}
        </button>
      ))}
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}

interface LimitChoice {
  key: "small" | "large";
  label: string;
}

/** Lê as opções fechadas e o trabalho parcial do payload de uma aprovação de limite. */
function limitChoices(payload: unknown): { options: LimitChoice[]; partial: { doneTasks?: number; totalTasks?: number; changes?: number | null; commits?: number | null } | null } {
  const p = (payload ?? {}) as { options?: unknown; partial?: unknown };
  const options = Array.isArray(p.options)
    ? (p.options as LimitChoice[]).filter((o) => (o.key === "small" || o.key === "large") && typeof o.label === "string")
    : [];
  return { options, partial: p.partial && typeof p.partial === "object" ? (p.partial as never) : null };
}

export function ApprovalActions({ approvalId, kind, payload }: { approvalId: string; kind?: string; payload?: unknown }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { options, partial } = limitChoices(payload);
  const isLimit = options.length > 0;
  const keepsPartial = isLimit || kind === "BLOCKED";

  async function decide(decision: "APPROVED" | "REJECTED", option?: LimitChoice["key"]) {
    if (decision === "REJECTED" && keepsPartial && !confirm("Encerrar a missão? O que já foi feito continua disponível para revisão.")) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/api/approvals/${approvalId}`, { decision, note, option });
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 grid gap-2">
      {partial && (
        <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs text-slate-300">
          <span className="text-slate-500">Feito até aqui:</span> {partial.doneTasks ?? 0} de {partial.totalTasks ?? 0} tarefa(s) concluída(s)
          {partial.changes != null && (
            <>
              {" "}· {partial.changes} arquivo(s) · {partial.commits ?? 0} commit(s)
            </>
          )}
        </div>
      )}
      <input
        className="input"
        placeholder={kind === "NO_PROGRESS" ? "Orientação para a equipe (vai junto com a próxima tentativa)" : "Observação (opcional)"}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={1000}
        aria-label="Observação"
      />
      {isLimit ? (
        <div className="grid gap-2">
          {options.map((o) => (
            <button key={o.key} className={o.key === "small" ? "btn-primary" : "btn-ghost"} disabled={busy} onClick={() => decide("APPROVED", o.key)}>
              Liberar {o.label.charAt(0).toLowerCase() + o.label.slice(1)}
            </button>
          ))}
          <button className="btn-danger" disabled={busy} onClick={() => decide("REJECTED")}>
            Encerrar e manter o trabalho parcial
          </button>
          <p className="text-[11px] text-slate-500">Cada opção libera um valor fechado; nunca é ilimitado. Modelos pagos continuam desligados.</p>
        </div>
      ) : (
        <div className="flex gap-2">
          <button className="btn-primary flex-1" disabled={busy} onClick={() => decide("APPROVED")}>
            Aprovar
          </button>
          <button className="btn-danger flex-1" disabled={busy} onClick={() => decide("REJECTED")}>
            {keepsPartial ? "Encerrar e manter o parcial" : "Recusar"}
          </button>
        </div>
      )}
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}