"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function NewMissionForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const f = new FormData(e.currentTarget);
    const body = {
      title: f.get("title"),
      objective: f.get("objective"),
      context: f.get("context"),
      deadline: f.get("deadline") || null,
      costLimitUsd: Number(f.get("costLimitUsd")),
      maxIterations: Number(f.get("maxIterations")),
      autonomy: f.get("autonomy"),
      start: true,
    };
    try {
      const res = await fetch("/api/missions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao criar a missão");
      router.push(`/missoes/${data.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card card-pad grid gap-5">
      <div className="grid gap-2">
        <label className="label" htmlFor="title">Título da missão</label>
        <input id="title" name="title" required maxLength={120} className="input" placeholder="Ex.: Lançar landing page do produto X" />
      </div>
      <div className="grid gap-2">
        <label className="label" htmlFor="objective">Objetivo</label>
        <textarea id="objective" name="objective" required rows={3} maxLength={4000} className="input"
          placeholder="O que a corporação precisa entregar? Seja específico sobre o resultado esperado." />
      </div>
      <div className="grid gap-2">
        <label className="label" htmlFor="context">Contexto</label>
        <textarea id="context" name="context" rows={3} maxLength={8000} className="input"
          placeholder="Restrições, público, links, decisões já tomadas..." />
      </div>
      <div className="grid gap-5 sm:grid-cols-3">
        <div className="grid gap-2">
          <label className="label" htmlFor="deadline">Prazo</label>
          <input id="deadline" name="deadline" type="date" className="input" />
        </div>
        <div className="grid gap-2">
          <label className="label" htmlFor="costLimitUsd">Limite de custo (US$)</label>
          <input id="costLimitUsd" name="costLimitUsd" type="number" min="0.01" step="0.01" defaultValue="1.00" required className="input" />
        </div>
        <div className="grid gap-2">
          <label className="label" htmlFor="maxIterations">Máx. de iterações</label>
          <input id="maxIterations" name="maxIterations" type="number" min="1" max="200" defaultValue="20" required className="input" />
        </div>
      </div>
      <fieldset className="grid gap-2">
        <legend className="label mb-2">Nível de autonomia</legend>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 p-3 hover:border-cyan-400/40">
          <input type="radio" name="autonomy" value="SUPERVISED" defaultChecked className="mt-1 accent-cyan-400" />
          <span>
            <span className="block text-sm font-semibold text-white">Supervisionada</span>
            <span className="text-xs text-slate-400">O plano roda direto. Ações sensíveis (enviar, gastar, apagar, publicar) pedem sua aprovação.</span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 p-3 hover:border-cyan-400/40">
          <input type="radio" name="autonomy" value="RESTRICTED" className="mt-1 accent-cyan-400" />
          <span>
            <span className="block text-sm font-semibold text-white">Restrita</span>
            <span className="text-xs text-slate-400">Você aprova o plano antes de qualquer execução, além das ações sensíveis.</span>
          </span>
        </label>
      </fieldset>
      {error && <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
      <div className="flex justify-end">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? "Enviando para o Atlas..." : "Entregar missão ao Atlas"}
        </button>
      </div>
    </form>
  );
}
