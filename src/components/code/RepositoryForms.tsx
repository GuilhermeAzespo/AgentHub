"use client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { RadioCard } from "@/components/form/Choice";
import { Select, type SelectOption } from "@/components/form/Select";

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

interface GhRepo {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  canPush: boolean;
  description: string;
  connected: boolean;
}

/** Lista com busca dos repositórios que o GITHUB_TOKEN enxerga, mais a escolha da branch base. */
function GitHubRepoPicker({ reloadKey, onManual }: { reloadKey: number; onManual: () => void }) {
  const [repos, setRepos] = useState<GhRepo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<GhRepo | null>(null);
  const [branches, setBranches] = useState<string[] | null>(null);
  const [branch, setBranch] = useState("");

  useEffect(() => {
    let alive = true;
    setRepos(null);
    setError(null);
    setSelected(null);
    fetch("/api/github/repos")
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.error) setError(d.error);
        setRepos(d.repos ?? []);
      })
      .catch(() => alive && (setError("Não foi possível listar os repositórios."), setRepos([])));
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    setBranches(null);
    setBranch(selected.defaultBranch);
    fetch(`/api/github/branches?owner=${encodeURIComponent(selected.owner)}&repo=${encodeURIComponent(selected.name)}`)
      .then((r) => r.json())
      .then((d) => alive && setBranches(d.branches?.length ? d.branches : [selected.defaultBranch]))
      .catch(() => alive && setBranches([selected.defaultBranch]));
    return () => {
      alive = false;
    };
  }, [selected]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (repos ?? []).filter((r) => !q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
    // arquivados por último; o resto mantém a ordem do GitHub (atividade mais recente primeiro)
    return [...list.filter((r) => !r.archived), ...list.filter((r) => r.archived)];
  }, [repos, query]);

  const branchOptions: SelectOption[] = (branches ?? []).map((b) => ({
    value: b,
    label: b,
    description: b === selected?.defaultBranch ? "branch padrão" : undefined,
  }));

  return (
    <div className="grid gap-3">
      <div className="flex items-end justify-between gap-3">
        <label className="label" htmlFor="repo-search">
          Repositório no GitHub
        </label>
        <button type="button" className="text-xs text-cyan-300 hover:underline" onClick={onManual}>
          Digitar manualmente
        </button>
      </div>
      <input
        id="repo-search"
        className="input"
        placeholder="Buscar por nome ou descrição…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
      />
      <div className="max-h-72 overflow-auto rounded-xl border border-white/[0.06] bg-navy-950/40" role="listbox" aria-label="Repositórios do GitHub">
        {repos === null ? (
          <p className="p-4 text-sm text-slate-500">Carregando repositórios do GitHub…</p>
        ) : error && repos.length === 0 ? (
          <p className="p-4 text-sm text-rose-300">{error}</p>
        ) : visible.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">{query ? "Nenhum repositório com esse nome." : "O token não enxerga nenhum repositório."}</p>
        ) : (
          visible.map((r) => {
            const isSel = selected?.fullName === r.fullName;
            return (
              <button
                key={r.fullName}
                type="button"
                role="option"
                aria-selected={isSel}
                disabled={r.connected}
                onClick={() => setSelected(r)}
                className={`flex w-full flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/[0.04] px-3 py-2.5 text-left last:border-b-0 transition ${
                  isSel ? "bg-cyan-400/10" : r.connected ? "cursor-not-allowed opacity-50" : "hover:bg-white/[0.03]"
                }`}
              >
                <span className="font-mono text-[13px]">
                  <span className="text-slate-500">{r.owner}/</span>
                  <span className={isSel ? "text-cyan-200" : "text-white"}>{r.name}</span>
                </span>
                {r.private && <Tag>privado</Tag>}
                {r.archived && <Tag>arquivado</Tag>}
                {!r.canPush && <Tag tone="amber">sem escrita</Tag>}
                {r.connected && <Tag tone="cyan">já conectado</Tag>}
                {r.description && <span className="w-full truncate text-xs text-slate-500">{r.description}</span>}
              </button>
            );
          })
        )}
      </div>
      {repos && repos.length > 0 && (
        <p className="text-xs text-slate-500">
          {repos.length} repositório(s) visíveis para o token{query ? ` · ${visible.length} na busca` : ""}.
        </p>
      )}

      {selected && (
        <div className="grid gap-2 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.04] p-3">
          <div className="text-sm text-slate-300">
            Selecionado: <code className="text-cyan-200">{selected.fullName}</code>
            {!selected.canPush && <span className="ml-2 text-xs text-amber-300">o token não tem permissão de escrita aqui</span>}
          </div>
          <label className="label" id="branch-label">
            Branch base
          </label>
          {branches === null ? (
            <p className="text-xs text-slate-500">Carregando branches…</p>
          ) : (
            <Select options={branchOptions} value={branch} onChange={setBranch} aria-labelledby="branch-label" />
          )}
        </div>
      )}
      <input type="hidden" name="owner" value={selected?.owner ?? ""} />
      <input type="hidden" name="repo" value={selected?.name ?? ""} />
      <input type="hidden" name="defaultBranch" value={selected ? branch : ""} />
    </div>
  );
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: "amber" | "cyan" }) {
  const cls = tone === "amber" ? "border-amber-400/30 text-amber-300" : tone === "cyan" ? "border-cyan-400/30 text-cyan-300" : "border-white/10 text-slate-400";
  return <span className={`rounded-full border px-1.5 py-px text-[10px] ${cls}`}>{children}</span>;
}

export function NewRepositoryForm({ githubReady }: { githubReady: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<"GITHUB" | "NEW_PROJECT">(githubReady ? "GITHUB" : "NEW_PROJECT");
  const [manual, setManual] = useState(!githubReady);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (kind === "GITHUB" && !String(f.get("repo") ?? "")) {
      setMsg({ tone: "err", text: "Escolha um repositório na lista." });
      return;
    }
    setBusy(true);
    setMsg(null);
    const commands = lines(String(f.get("commands") ?? ""));
    const body =
      kind === "GITHUB"
        ? { kind, owner: f.get("owner"), repo: f.get("repo"), defaultBranch: String(f.get("defaultBranch") || "") || undefined, commands }
        : { kind, name: f.get("name"), description: f.get("description"), commands };
    try {
      const d = await send("/api/repositories", "POST", body);
      setMsg(d.warning ? { tone: "warn", text: d.warning } : { tone: "ok", text: "Repositório conectado." });
      (e.target as HTMLFormElement).reset();
      setReloadKey((k) => k + 1); // atualiza a lista (o repositório passa a aparecer como "já conectado")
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
      {kind === "GITHUB" && !manual ? (
        <GitHubRepoPicker reloadKey={reloadKey} onManual={() => setManual(true)} />
      ) : kind === "GITHUB" ? (
        <div className="grid gap-4 sm:grid-cols-3">
          {githubReady && (
            <div className="sm:col-span-3 -mb-2 flex justify-end">
              <button type="button" className="text-xs text-cyan-300 hover:underline" onClick={() => setManual(false)}>
                Escolher da lista do GitHub
              </button>
            </div>
          )}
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
