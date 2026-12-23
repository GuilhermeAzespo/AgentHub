"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DatePicker } from "./form/DatePicker";
import { RadioCard } from "./form/Choice";
import { Select } from "./form/Select";

export interface RepoOption {
  id: string;
  name: string;
  kind: "GITHUB" | "NEW_PROJECT";
  defaultBranch: string;
}

export interface MissionLimitDefaults {
  maxIterations: number;
  maxCalls: number;
  maxCallsPerAgent: number;
  iterationMeaning: string;
}

export function NewMissionForm({
  repositories = [],
  defaultRepositoryId = "",
  limits = { maxIterations: 12, maxCalls: 40, maxCallsPerAgent: 15, iterationMeaning: "" },
}: {
  repositories?: RepoOption[];
  defaultRepositoryId?: string;
  limits?: MissionLimitDefaults;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repoId, setRepoId] = useState(defaultRepositoryId);
  const repo = repositories.find((r) => r.id === repoId) ?? null;
  const [baseBranch, setBaseBranch] = useState(repo?.defaultBranch ?? "");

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
      maxCalls: Number(f.get("maxCalls")),
      autonomy: f.get("autonomy"),
      start: true,
      sensitive: f.get("sensitive") === "on",
      repositoryId: repoId || null,
      baseBranch: repoId && repo?.kind === "GITHUB" ? baseBranch.trim() || null : null,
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
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="grid gap-2">
          <label className="label" id="repo-label">Repositório (missão de código)</label>
          <Select
            aria-labelledby="repo-label"
            value={repoId}
            onChange={(v) => {
              setRepoId(v);
              setBaseBranch(repositories.find((r) => r.id === v)?.defaultBranch ?? "");
            }}
            options={[
              { value: "", label: "Sem repositório", description: "Missão comum: o resultado é um texto." },
              ...repositories.map((r) => ({
                value: r.id,
                label: r.name,
                description: r.kind === "GITHUB" ? `GitHub · base ${r.defaultBranch}` : "Projeto novo no AgentHub",
              })),
            ]}
          />
          {repositories.length === 0 && (
            <p className="text-xs text-slate-500">
              Nenhum repositório conectado. <a href="/repositorios" className="text-cyan-300 hover:underline">Conectar</a>
            </p>
          )}
        </div>
        <div className="grid gap-2">
          <label className="label" htmlFor="baseBranch">Branch base</label>
          <input
            id="baseBranch"
            className="input"
            value={repo?.kind === "GITHUB" ? baseBranch : repo ? "main (projeto no AgentHub)" : ""}
            onChange={(e) => setBaseBranch(e.target.value)}
            disabled={!repo || repo.kind !== "GITHUB"}
            maxLength={200}
            placeholder={repo ? "" : "Escolha um repositório"}
          />
          {repo && (
            <p className="text-xs text-slate-500">
              Os agentes trabalham numa branch própria da missão (<code>agenthub/missao-…</code>), nunca direto na base. Só você aprova o merge.
            </p>
          )}
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="grid gap-2">
          <label className="label" htmlFor="deadline">Prazo</label>
          <DatePicker id="deadline" name="deadline" min="today" />
        </div>
        <div className="grid gap-2">
          <label className="label" htmlFor="costLimitUsd">Limite de custo (US$)</label>
          <input id="costLimitUsd" name="costLimitUsd" type="number" min="0.01" step="0.01" defaultValue="1.00" required className="input" />
        </div>
      </div>
      <fieldset className="grid gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
        <legend className="label px-1">Limites da missão (sempre fechados)</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="grid gap-2">
            <label className="label" htmlFor="maxIterations">Máx. de iterações</label>
            <input id="maxIterations" name="maxIterations" type="number" min="1" max="50" defaultValue={limits.maxIterations} required className="input" aria-describedby="limits-help" />
          </div>
          <div className="grid gap-2">
            <label className="label" htmlFor="maxCalls">Máx. de chamadas aos modelos</label>
            <input id="maxCalls" name="maxCalls" type="number" min="5" max="200" defaultValue={limits.maxCalls} required className="input" aria-describedby="limits-help" />
          </div>
        </div>
        <p id="limits-help" className="text-xs text-slate-500">
          {limits.iterationMeaning} Teto por agente: {limits.maxCallsPerAgent} chamadas. Se a missão parar de avançar ou chegar no limite, ela pausa e
          pergunta quanto liberar, com o trabalho feito até ali.
        </p>
      </fieldset>
      <fieldset className="grid gap-2">
        <legend className="label mb-2">Nível de autonomia</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <RadioCard
            name="autonomy"
            value="SUPERVISED"
            defaultChecked
            label="Supervisionada"
            description="O plano roda direto. Ações sensíveis (enviar, gastar, apagar, publicar) pedem sua aprovação."
          />
          <RadioCard
            name="autonomy"
            value="RESTRICTED"
            label="Restrita"
            description="Você aprova o plano antes de qualquer execução, além das ações sensíveis."
          />
        </div>
      </fieldset>
      <label className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3 text-sm">
        <input type="checkbox" name="sensitive" className="mt-1" />
        <span>
          <span className="font-medium text-white">Missão sensível</span>
          <span className="block text-xs text-slate-400">
            Contém dados confidenciais (clientes, contratos, credenciais, código fechado). Provedores gratuitos que podem usar o conteúdo para
            melhorar seus modelos (Gemini no plano gratuito) ficam bloqueados; se não houver alternativa, a missão pausa e pede sua decisão.
          </span>
        </span>
      </label>
      {error &&<div className="rounded-xl border border-rose-400/30 bg-rose-500/10 p-3 text-sm text-rose-200">{error}</div>}
      <div className="flex justify-end">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? "Enviando para o Atlas..." : "Entregar missão ao Atlas"}
        </button>
      </div>
    </form>
  );
}
