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

export function ApprovalActions({ approvalId }: { approvalId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "APPROVED" | "REJECTED") {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/approvals/${approvalId}`, { decision, note });
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 grid gap-2">
      <input
        className="input"
        placeholder="Observação (opcional)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={1000}
      />
      <div className="flex gap-2">
        <button className="btn-primary flex-1" disabled={busy} onClick={() => decide("APPROVED")}>
          Aprovar
        </button>
        <button className="btn-danger flex-1" disabled={busy} onClick={() => decide("REJECTED")}>
          Recusar
        </button>
      </div>
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}
