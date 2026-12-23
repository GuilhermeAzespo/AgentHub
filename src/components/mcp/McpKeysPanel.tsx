"use client";
// Configurações → Acesso MCP: criar, listar, girar e revogar chaves.
// A chave completa aparece UMA vez (no diálogo logo após criar/girar) e nunca
// é guardada no navegador: fechar o diálogo descarta o valor.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/Dialog";

export interface KeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  state: "active" | "revoked" | "expired";
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}

export interface AuditView {
  id: string;
  at: string;
  key: string | null;
  keyPrefix: string | null;
  method: string;
  target: string | null;
  result: string;
  error: string | null;
  durationMs: number;
  ip: string | null;
}

const SCOPES = [
  {
    value: "agenthub:read",
    label: "Leitura (agenthub:read)",
    hint: "Consultar missões, entregas, segurança, provedores e desempenho.",
  },
  {
    value: "agenthub:write",
    label: "Leitura e ações seguras (agenthub:write)",
    hint: "Também cria/pausa/retoma/cancela missões, roda checagem em alvo autorizado e pede aprovação.",
  },
  {
    value: "agenthub:admin",
    label: "Administração (agenthub:admin)",
    hint: "Igual a escrita e permite criar missão com autonomia supervisionada.",
  },
] as const;

const STATE: Record<KeyView["state"], { label: string; cls: string }> = {
  active: { label: "ativa", cls: "border-emerald-400/40 text-emerald-300" },
  revoked: { label: "revogada", cls: "border-rose-400/40 text-rose-300" },
  expired: { label: "expirada", cls: "border-slate-500/40 text-slate-400" },
};

const RESULT_CLS: Record<string, string> = {
  ok: "text-emerald-300",
  denied: "text-amber-300",
  error: "text-rose-300",
};

const fmt = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        dateStyle: "short",
        timeStyle: "short",
      })
    : "—";

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Erro ${res.status}`);
  return data;
}

export function McpKeysPanel({
  keys,
  audit,
  endpoint,
}: {
  keys: KeyView[];
  audit: AuditView[];
  endpoint: string;
}) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("Muse leitura");
  const [scope, setScope] =
    useState<(typeof SCOPES)[number]["value"]>("agenthub:read");
  const [days, setDays] = useState<string>("90");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<{
    key: string;
    name: string;
    prefix: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await call("/api/mcp-keys", "POST", {
        name,
        scope,
        expiresInDays: days ? Number(days) : null,
      });
      setCreating(false);
      setShown({ key: r.key, name: r.name, prefix: r.prefix });
      setCopied(false);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rotate(k: KeyView) {
    if (
      !confirm(
        `Girar a chave "${k.name}"? A atual para de funcionar na hora e uma nova é mostrada uma única vez.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const r = await call(`/api/mcp-keys/${k.id}/rotate`, "POST");
      setShown({ key: r.key, name: r.name, prefix: r.prefix });
      setCopied(false);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(k: KeyView) {
    if (
      !confirm(
        `Revogar a chave "${k.name}"? Clientes que a usam perdem o acesso na próxima requisição.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await call(`/api/mcp-keys/${k.id}`, "DELETE");
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="card card-pad space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Chaves de acesso
            </h2>
            <p className="text-sm text-slate-400">
              Endpoint:{" "}
              <code className="rounded bg-white/5 px-1.5 py-0.5 text-cyan-200">
                {endpoint}
              </code>{" "}
              · autenticação{" "}
              <code className="text-slate-300">Authorization: Bearer</code> · só
              HTTPS
            </p>
          </div>
          <button
            className="btn-primary"
            disabled={busy}
            onClick={() => setCreating(true)}
          >
            Nova chave
          </button>
        </div>
        {error && <p className="text-sm text-rose-300">{error}</p>}
        {keys.length === 0 ? (
          <p className="text-sm text-slate-400">
            Nenhuma chave criada. Crie uma chave de leitura para conectar o
            Muse.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Nome</th>
                  <th className="py-2 pr-3">Prefixo</th>
                  <th className="py-2 pr-3">Escopo</th>
                  <th className="py-2 pr-3">Estado</th>
                  <th className="py-2 pr-3">Último uso</th>
                  <th className="py-2 pr-3">Expira</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {keys.map((k) => (
                  <tr key={k.id} className="align-top">
                    <td className="py-2 pr-3 text-slate-200">
                      {k.name}
                      <div className="text-xs text-slate-500">
                        por {k.createdBy} em {fmt(k.createdAt)}
                      </div>
                    </td>
                    <td className="py-2 pr-3 font-mono text-xs text-slate-300">
                      {k.prefix}
                    </td>
                    <td className="py-2 pr-3 text-slate-300">
                      {k.scopes.join(", ")}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs ${STATE[k.state].cls}`}
                      >
                        {STATE[k.state].label}
                      </span>
                      {k.revokedAt && (
                        <div className="mt-1 text-xs text-slate-500">
                          por {k.revokedBy} em {fmt(k.revokedAt)}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-400">
                      {fmt(k.lastUsedAt)}
                      {k.lastUsedIp && (
                        <div className="text-xs text-slate-500">
                          IP {k.lastUsedIp}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-400">
                      {k.expiresAt ? fmt(k.expiresAt) : "sem validade"}
                    </td>
                    <td className="py-2 text-right">
                      {k.state === "active" && (
                        <div className="flex justify-end gap-1.5">
                          <button
                            className="btn-ghost px-2.5 py-1 text-xs"
                            disabled={busy}
                            onClick={() => rotate(k)}
                          >
                            Girar
                          </button>
                          <button
                            className="btn-danger px-2.5 py-1 text-xs"
                            disabled={busy}
                            onClick={() => revoke(k)}
                          >
                            Revogar
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card card-pad space-y-2">
        <h2 className="font-display text-lg font-semibold text-white">
          Auditoria recente
        </h2>
        <p className="text-sm text-slate-400">
          Cada chamada MCP fica registrada: chave, ferramenta, resultado,
          duração e IP (parâmetros resumidos, sem segredos).
        </p>
        {audit.length === 0 ? (
          <p className="text-sm text-slate-500">Nenhuma chamada ainda.</p>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#0b1020] uppercase text-slate-500">
                <tr>
                  <th className="py-1.5 pr-3">Quando</th>
                  <th className="py-1.5 pr-3">Chave</th>
                  <th className="py-1.5 pr-3">Chamada</th>
                  <th className="py-1.5 pr-3">Resultado</th>
                  <th className="py-1.5 pr-3">Duração</th>
                  <th className="py-1.5">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {audit.map((a) => (
                  <tr key={a.id}>
                    <td className="py-1.5 pr-3 text-slate-400">{fmt(a.at)}</td>
                    <td className="py-1.5 pr-3 text-slate-300">
                      {a.key ?? a.keyPrefix ?? "sem chave"}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-200">
                      {a.method}
                      {a.target ? ` · ${a.target}` : ""}
                    </td>
                    <td
                      className={`py-1.5 pr-3 ${RESULT_CLS[a.result] ?? "text-slate-300"}`}
                    >
                      {a.result}
                      {a.error ? (
                        <span className="text-slate-500"> — {a.error}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-400">
                      {a.durationMs} ms
                    </td>
                    <td className="py-1.5 text-slate-500">{a.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <Dialog
        open={creating}
        onClose={() => setCreating(false)}
        dismissible={!busy}
        title="Nova chave MCP"
        footer={
          <div className="flex justify-end gap-2">
            <button
              className="btn-ghost"
              disabled={busy}
              onClick={() => setCreating(false)}
            >
              Cancelar
            </button>
            <button
              className="btn-primary"
              disabled={busy || name.trim().length < 2}
              onClick={create}
            >
              Criar chave
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <label className="block">
            <span className="label">Nome</span>
            <input
              className="input"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <fieldset className="space-y-2">
            <legend className="label">Escopo</legend>
            {SCOPES.map((s) => (
              <label
                key={s.value}
                className="flex cursor-pointer gap-2 rounded-lg border border-white/10 p-2.5 text-sm"
              >
                <input
                  type="radio"
                  name="scope"
                  checked={scope === s.value}
                  onChange={() => setScope(s.value)}
                />
                <span>
                  <span className="text-slate-200">{s.label}</span>
                  <span className="block text-xs text-slate-400">{s.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="block">
            <span className="label">Validade</span>
            <select
              className="input"
              value={days}
              onChange={(e) => setDays(e.target.value)}
            >
              <option value="30">30 dias</option>
              <option value="90">90 dias</option>
              <option value="180">180 dias</option>
              <option value="365">1 ano</option>
              <option value="">Sem validade</option>
            </select>
          </label>
          <p className="text-xs text-slate-400">
            Nenhuma chave aprova merge, deploy, aceite de risco, exclusão ou
            mudança de permissão: isso fica só com você, na tela.
          </p>
          {error && <p className="text-sm text-rose-300">{error}</p>}
        </div>
      </Dialog>

      <Dialog
        open={!!shown}
        onClose={() => setShown(null)}
        title="Copie a chave agora"
        footer={
          <div className="flex justify-end">
            <button className="btn-primary" onClick={() => setShown(null)}>
              Já guardei, fechar
            </button>
          </div>
        }
      >
        {shown && (
          <div className="space-y-3">
            <p className="text-sm text-amber-200">
              Esta é a única vez que a chave <b>{shown.name}</b> aparece. O
              AgentHub guarda só o hash; se perder, gire ou crie outra.
            </p>
            <code className="block select-all break-all rounded-lg bg-black/40 p-3 font-mono text-xs text-cyan-200">
              {shown.key}
            </code>
            <div className="flex items-center gap-2">
              <button className="btn-ghost" onClick={copy}>
                Copiar
              </button>
              {copied && (
                <span className="text-xs text-emerald-300">Copiada.</span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Cole direto na configuração do cliente MCP (campo de
              token/Bearer). Não cole em chat, e-mail, commit ou arquivo do
              repositório.
            </p>
          </div>
        )}
      </Dialog>
    </div>
  );
}
