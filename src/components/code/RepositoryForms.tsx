"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RadioCard } from "@/components/form/Choice";

const DEFAULT_COMMANDS = "npm run lint\nnpm test\nnpm run build";

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
  return data;
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

export function NewRepositoryForm({ githubReady }: { githubReady: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<"GITHUB" | "NEW_PROJECT">(githubReady ? "GITHUB" : "NEW_PROJECT");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const f = new FormData(e.currentTarget);
    const commands = lines(String(f.get("commands") ?? ""));
    const body =
      kind === "GITHUB"
        ? { kind, owner: f.get("owner"), repo: f.get("repo"), defaultBranch: String(f.get("defaultBranch") || "") || undefined, commands }
        : { kind, name: f.get("name"), description: f.get("description"), commands };
    try {
      const d = await send("/api/repositories", "POST", body);
      setMsg(d.warning ? { tone: "warn", text: d.warning } : { tone: "ok", text: "Repositório conectado." });
      (e.target as HTMLFormElement).reset();
      router.refresh();
    } catch (err) {
      setMsg({ tone: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card card-pad grid gap-5">
      <fieldset className="grid gap-2">
        <legend className="label mb-2">Tipo</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <RadioCard
            name="kind"
            value="GITHUB"
            checked={kind === "GITHUB"}
            onChange={() => setKind("GITHUB")}
            label="Repositório no GitHub"
            description={githubReady ? "Branch, commits e pull request no repositório." : "Precisa de GITHUB_TOKEN no servidor para branch, commits e PR."}
          />
          <RadioCard
            name="kind"
            value="NEW_PROJECT"
            checked={kind === "NEW_PROJECT"}
            onChange={() => setKind("NEW_PROJECT")}
            label="Projeto novo"
            description="Criado do zero no AgentHub. Entrega por .zip e .patch."
          />
        </div>
      </fieldset>
      {kind === "GITHUB" ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="grid gap-2">
            <label className="label" htmlFor="owner">Dono (owner)</label>
            <input id="owner" name="owner" required maxLength={39} className="input" placeholder="minha-empresa" />
          </div>
          <div className="grid gap-2">
            <label className="label" htmlFor="repo">Repositório</label>
            <input id="repo" name="repo" required maxLength={100} className="input" placeholder="site" />
          </div>
          <div className="grid gap-2">
            <label className="label" htmlFor="defaultBranch">Branch base</label>
            <input id="defaultBranch" name="defaultBranch" maxLength={200} className="input" placeholder="padrão do repositório" />
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <label className="label" htmlFor="name">Nome do projeto</label>
            <input id="name" name="name" required minLength={2} maxLength={80} className="input" placeholder="Landing do produto X" />
          </div>
          <div className="grid gap-2">
            <label className="label" htmlFor="description">Descrição</label>
            <input id="description" name="description" maxLength={500} className="input" />
          </div>
        </div>
      )}
      <div className="grid gap-2">
        <label className="label" htmlFor="commands">Comandos permitidos (teste, lint, build) — um por linha</label>
        <textarea id="commands" name="commands" rows={3} className="input font-mono text-xs" defaultValue={DEFAULT_COMMANDS} />
        <p className="text-xs text-slate-500">
          Só estes comandos rodam, exatamente como escritos, sem shell, com tempo limite e sem as variáveis de ambiente do AgentHub. Nada vem do texto da missão.
        </p>
      </div>
      {msg && (
        <div
          className={`rounded-xl border p-3 text-sm ${
            msg.tone === "ok" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" : msg.tone === "warn" ? "border-amber-400/30 bg-amber-400/10 text-amber-200" : "border-rose-400/30 bg-rose-500/10 text-rose-200"
          }`}
        >
          {msg.text}
        </div>
      )}
      <div className="flex justify-end">
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Conectando…" : kind === "GITHUB" ? "Conectar repositório" : "Criar projeto"}
        </button>
      </div>
    </form>
  );
}

export function RepositoryCommands({ id, commands, canDelete }: { id: string; commands: string[]; canDelete: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(commands.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await send(`/api/repositories/${id}`, "PATCH", { commands: lines(value) });
      setEditing(false);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!confirm("Remover este repositório do AgentHub? (nada é apagado no GitHub)")) return;
    setBusy(true);
    try {
      await send(`/api/repositories/${id}`, "DELETE");
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      {editing ? (
        <div className="grid gap-2">
          <textarea className="input font-mono text-xs" rows={3} value={value} onChange={(e) => setValue(e.target.value)} aria-label="Comandos permitidos" />
          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy} onClick={save}>
              Salvar
            </button>
            <button className="btn-ghost" disabled={busy} onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {commands.length ? (
            commands.map((c) => (
              <code key={c} className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-slate-300">
                {c}
              </code>
            ))
          ) : (
            <span className="text-xs text-slate-500">Nenhum comando de teste/build.</span>
          )}
          <button className="ml-auto text-xs text-cyan-300 hover:underline" onClick={() => setEditing(true)}>
            Editar comandos
          </button>
          {canDelete && (
            <button className="text-xs text-rose-300 hover:underline" disabled={busy} onClick={remove}>
              Remover
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-1 text-xs text-rose-300">{error}</p>}
    </div>
  );
}
