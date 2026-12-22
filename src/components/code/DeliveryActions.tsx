"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Checkbox } from "@/components/form/Choice";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
  return data;
}

/** Aprovar e mesclar | Pedir ajustes | Rejeitar entrega. */
export function DeliveryDecision({
  workspaceId,
  testsPassing,
  blocked,
  mergeLabel,
}: {
  workspaceId: string;
  testsPassing: boolean;
  blocked: string | null;
  mergeLabel: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "changes" | "reject">("idle");
  const [note, setNote] = useState("");
  const [acceptRisk, setAcceptRisk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(action: "merge" | "changes" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/deliveries/${workspaceId}/decision`, { action, note: note || undefined, acceptRisk });
      setMode("idle");
      setNote("");
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const canMerge = !blocked && (testsPassing || acceptRisk);

  return (
    <div className="grid gap-3">
      {blocked && <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">{blocked}</div>}
      {!blocked && !testsPassing && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-3">
          <Checkbox
            checked={acceptRisk}
            onChange={(e) => setAcceptRisk(e.target.checked)}
            label={
              <span className="text-amber-100">
                Os testes não passaram (ou não rodaram). <strong>Aceito o risco</strong> e quero mesclar mesmo assim.
              </span>
            }
            description="O aceite fica registrado na aprovação, com seu e-mail e a data."
          />
        </div>
      )}
      {mode !== "idle" && (
        <div className="grid gap-2">
          <label className="label" htmlFor="delivery-note">
            {mode === "changes" ? "O que precisa mudar? (vira uma tarefa para o Kai)" : "Motivo da rejeição (opcional)"}
          </label>
          <textarea
            id="delivery-note"
            className="input"
            rows={3}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={mode === "changes" ? "Ex.: trocar o texto do botão e adicionar teste para e-mail com espaços." : ""}
            autoFocus
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {mode === "idle" ? (
          <>
            <button className="btn-primary" disabled={busy || !canMerge} onClick={() => decide("merge")} title={canMerge ? undefined : "Marque o aceite do risco para mesclar"}>
              {busy ? "Mesclando…" : mergeLabel}
            </button>
            <button className="btn-ghost" disabled={busy} onClick={() => setMode("changes")}>
              Pedir ajustes
            </button>
            <button className="btn-danger" disabled={busy} onClick={() => setMode("reject")}>
              Rejeitar entrega
            </button>
          </>
        ) : (
          <>
            <button
              className={mode === "changes" ? "btn-primary" : "btn-danger"}
              disabled={busy || (mode === "changes" && note.trim().length < 3)}
              onClick={() => decide(mode)}
            >
              {mode === "changes" ? "Enviar ajustes ao Kai" : "Confirmar rejeição"}
            </button>
            <button className="btn-ghost" disabled={busy} onClick={() => setMode("idle")}>
              Voltar
            </button>
          </>
        )}
      </div>
      {error && <p className="text-xs text-rose-300">{error}</p>}
    </div>
  );
}

export function PullRequestActions({ workspaceId, canOpen, opened }: { workspaceId: string; canOpen: boolean; opened: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function act(action: "open" | "refresh") {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/deliveries/${workspaceId}/pull-request`, { action });
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!opened && canOpen && (
        <button className="btn-primary" disabled={busy} onClick={() => act("open")}>
          {busy ? "Abrindo…" : "Abrir pull request no GitHub"}
        </button>
      )}
      {opened && (
        <button className="btn-ghost" disabled={busy} onClick={() => act("refresh")}>
          {busy ? "Atualizando…" : "Atualizar status e checks"}
        </button>
      )}
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}

export function DemoDeliveryButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        className="btn-primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const d = await post("/api/deliveries/demo");
            router.push(`/missoes/${d.id}?aba=entrega`);
          } catch (e) {
            setError((e as Error).message);
            setBusy(false);
          }
        }}
      >
        {busy ? "Criando…" : "Gerar entrega de exemplo (simulação)"}
      </button>
      {error && <span className="text-xs text-rose-300">{error}</span>}
    </div>
  );
}
