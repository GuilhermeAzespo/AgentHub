"use client";
import type { ProviderDiagnostic } from "@/providers/diagnosis-view";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";

type Profile = "mock" | "free" | "paid";
type Tier = "main" | "fast";

export interface PanelData {
  isAdmin: boolean;
  requested: Profile | null;
  effective: Profile;
  note: string | null;
  label: string;
  allowPaid: boolean;
  paidBlockers: string[];
  paidApproval: { by: string; at: string } | null;
  paidBudget: number;
  providers: {
    id: string;
    name: string;
    kind: "free" | "paid";
    keyUrl: string;
    keyEnv: string;
    dataUseOnFree: boolean;
    keySource: "painel" | "ambiente" | null;
    health: { status: string; lastCheckAt: string | null; lastOkAt: string | null; lastError: string | null; cooldownUntil: string | null; models: Record<string, boolean> | null } | null;
    models: { main: string; fast: string };
    defaults: { main: string; fast: string };
    rate: { rpm: number; concurrency: number };
    recent: { calls: number; ok: number; quota: number; errors: number };
    diagnostic: ProviderDiagnostic;
    budget: { limit: number; reservePct: number; generalCap: number; byClass: { security: number; approval: number; general: number } } | null;
  }[];
  agents: { slug: string; name: string; role: string; group: string; chain: [string, Tier][]; paid: { provider: string; model: string } | null }[];
  ceilings: { maxCalls: number; maxCallsPerAgent: number; maxInputTokens: number; maxOutputTokens: number; maxMinutes: number };
  maxInputChars: number;
  callTimeoutMs: number;
  prices: Record<string, { inputPerMTok: number; outputPerMTok: number }>;
}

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
  async function run(fn: () => Promise<unknown>, ok?: string | ((r: unknown) => string)) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await fn();
      if (ok) setDone(typeof ok === "function" ? ok(r) : ok);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, done, run };
}

function Feedback({ a }: { a: ReturnType<typeof useAction> }) {
  return (
    <>
      {a.done && <span className="text-xs text-emerald-300">{a.done}</span>}
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </>
  );
}

function Section({ title, hint, children, action }: { title: string; hint?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card card-pad">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-white">{title}</h2>
          {hint && <p className="mt-1 max-w-3xl text-xs text-slate-400">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const HEALTH: Record<string, [string, string]> = {
  ok: ["saudável", "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"],
  misconfigured: ["mal configurado", "border-rose-400/40 bg-rose-400/10 text-rose-300"],
  quota: ["sem cota agora", "border-amber-400/40 bg-amber-400/10 text-amber-300"],
  down: ["indisponível", "border-orange-400/40 bg-orange-400/10 text-orange-300"],
  unknown: ["não testado", "border-slate-500/40 text-slate-400"],
};

function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${tone}`}>{children}</span>;
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

export function LlmSettingsPanel({ data }: { data: PanelData }) {
  const ro = !data.isAdmin;
  return (
    <div className="space-y-6">
      {ro && <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm text-amber-200">Somente administradores alteram os provedores de IA. Você está vendo em modo leitura.</div>}
      <ProfileSection data={data} ro={ro} />
      <DiagnosticsSection data={data} />
      <DataUseWarning />
      <KeysSection data={data} ro={ro} />
      <RoutingSection data={data} ro={ro} />
      <ModelsSection data={data} ro={ro} />
      <LimitsSection data={data} ro={ro} />
      <PaidSection data={data} ro={ro} />
    </div>
  );
}

// ------------------------------------------------------------------ perfil
function ProfileSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const a = useAction();
  const options: { id: Profile | null; title: string; text: string; disabled?: string }[] = [
    { id: null, title: "Automático", text: "Gratuito quando houver chave; senão, simulação." },
    { id: "free", title: "Gratuito", text: "Gemini, Groq e OpenRouter (tier gratuito). Custo US$ 0,00." },
    { id: "mock", title: "Simulação", text: "MockProvider: nenhuma IA é chamada. Bom para demonstrar." },
    { id: "paid", title: "Pago", text: "Só com ALLOW_PAID_MODELS=true, orçamento e sua aprovação.", disabled: data.allowPaid ? undefined : "ALLOW_PAID_MODELS=false" },
  ];
  const effectiveTone = data.effective === "mock" ? "border-amber-400/40 bg-amber-400/10 text-amber-300" : data.effective === "free" ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300" : "border-violet-400/40 bg-violet-400/10 text-violet-200";
  return (
    <Section title="Perfil de execução" hint="Nunca cai para modelo pago por fallback, erro ou falta de cota. Se os gratuitos acabarem, a missão pausa (aguardando cota) ou pede sua decisão." action={<Pill tone={effectiveTone}>Em uso: {data.label}</Pill>}>
      <div className="grid gap-3 md:grid-cols-4">
        {options.map((o) => {
          const selected = (data.requested ?? null) === o.id;
          return (
            <button
              key={String(o.id)}
              type="button"
              disabled={ro || a.busy || !!o.disabled}
              onClick={() => a.run(() => send("/api/llm/settings", "POST", { profile: o.id }), "Perfil salvo.")}
              className={`rounded-xl border p-4 text-left transition ${selected ? "border-cyan-400/60 bg-cyan-400/10" : "border-white/10 hover:border-white/25"} disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-semibold text-white">{o.title}</span>
                {selected && <span className="text-[11px] font-semibold text-cyan-300">selecionado</span>}
              </div>
              <p className="mt-1 text-xs text-slate-400">{o.text}</p>
              {o.disabled && <p className="mt-2 text-[11px] text-rose-300">Bloqueado: {o.disabled}</p>}
            </button>
          );
        })}
      </div>
      {data.note && <p className="mt-3 text-sm text-amber-200">{data.note}</p>}
      <div className="mt-2 flex gap-3">
        <Feedback a={a} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ diagnóstico
const DIAG_TONE: Record<ProviderDiagnostic["state"], string> = {
  ok: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  quota: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  down: "border-orange-400/40 bg-orange-400/10 text-orange-300",
  misconfigured: "border-rose-400/40 bg-rose-400/10 text-rose-300",
  no_key: "border-slate-500/40 text-slate-400",
  unknown: "border-slate-500/40 text-slate-400",
};

const nf = (n: number) => n.toLocaleString("pt-BR");

function DiagnosticsSection({ data }: { data: PanelData }) {
  const free = data.providers.filter((p) => p.kind === "free");
  return (
    <Section title="Diagnóstico e uso (últimas 24 h)" hint="Último erro classificado, estado do circuit breaker e previsão de retorno de cada provedor gratuito. Horários de Brasília. Erro de configuração não é falta de cota: esperar não resolve.">
      <div className="grid gap-4 lg:grid-cols-3">
        {free.map((p) => {
          const d = p.diagnostic;
          return (
            <div key={p.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-sm font-semibold text-white">{p.name}</span>
                <Pill tone={DIAG_TONE[d.state]}>{d.stateLabel}</Pill>
              </div>
              {d.lastError ? (
                <div className={`mt-3 rounded-lg border px-3 py-2 ${d.isConfig ? "border-rose-400/30 bg-rose-500/[0.06]" : "border-white/[0.06] bg-white/[0.02]"}`}>
                  <div className="font-semibold text-slate-100">
                    {d.lastError.label}
                    {d.lastError.httpStatus ? <span className="font-normal text-slate-400"> · HTTP {d.lastError.httpStatus}</span> : null}
                  </div>
                  <div className="text-slate-400">
                    {d.lastError.at ? fmt(d.lastError.at) : "—"}
                    {d.lastError.model ? <> · modelo <code className="text-slate-300">{d.lastError.model}</code></> : null}
                  </div>
                  {d.lastError.action && <div className="mt-1 text-slate-300">{d.lastError.action}</div>}
                  {d.lastError.message && <div className="mt-1 break-words text-[11px] text-slate-500">{d.lastError.message}</div>}
                </div>
              ) : (
                <p className="mt-3 text-slate-500">Nenhum erro registrado.</p>
              )}
              <dl className="mt-3 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-slate-400">
                <dt>Circuit breaker</dt>
                <dd className={d.breaker.open ? "text-amber-200" : "text-slate-300"}>{d.breaker.label}</dd>
                <dt>Próxima tentativa</dt>
                <dd className="text-slate-300">{d.nextAttemptAt ? (new Date(d.nextAttemptAt) <= new Date() ? "liberada agora" : fmt(d.nextAttemptAt)) : "só depois de corrigir"}</dd>
                <dt>Previsão da cota</dt>
                <dd className={d.forecast?.source === "estimate" ? "text-slate-400 italic" : "text-slate-300"}>{d.forecast?.label ?? "—"}</dd>
                <dt>Chamadas</dt>
                <dd className="text-slate-300">
                  {nf(d.usage.calls)} ({nf(d.usage.ok)} ok, {nf(d.usage.errors)} erro{d.usage.errors === 1 ? "" : "s"}){d.usage.skipped ? `, ${nf(d.usage.skipped)} pulada(s)` : ""}
                </dd>
                <dt>Tokens</dt>
                <dd className="text-slate-300">
                  {nf(d.usage.inputTokens)} entrada · {nf(d.usage.outputTokens)} saída
                </dd>
              </dl>
              {p.budget && <BudgetBlock b={p.budget} />}
              {d.usage.byCause.length > 0 && (
                <ul className="mt-2 grid gap-0.5 text-[11px] text-slate-400">
                  {d.usage.byCause.map((c) => (
                    <li key={c.cause} className="flex justify-between gap-2">
                      <span>{c.label}</span>
                      <span className="tabular-nums text-slate-300">{nf(c.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function BudgetBlock({ b }: { b: NonNullable<PanelData["providers"][number]["budget"]> }) {
  const used = b.byClass.security + b.byClass.approval + b.byClass.general;
  const pct = (n: number) => `${Math.min(100, (n / b.limit) * 100)}%`;
  const reserved = used >= b.generalCap;
  return (
    <div className="mt-3 rounded-lg border border-white/[0.06] px-3 py-2">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span>Cota de hoje (estimada): {nf(used)} de {nf(b.limit)}</span>
        <span>{b.reservePct}% reservado</span>
      </div>
      <div className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
        <div className="absolute inset-y-0 left-0 bg-cyan-400/70" style={{ width: pct(b.byClass.general) }} />
        <div className="absolute inset-y-0 bg-violet-400/80" style={{ left: pct(b.byClass.general), width: pct(b.byClass.approval) }} />
        <div className="absolute inset-y-0 bg-rose-400/80" style={{ left: pct(b.byClass.general + b.byClass.approval), width: pct(b.byClass.security) }} />
        <div className="absolute inset-y-0 w-px bg-amber-300" style={{ left: pct(b.generalCap) }} />
      </div>
      <ul className="mt-1.5 grid gap-0.5 text-[11px] text-slate-400">
        <li>Trabalho comum: {nf(b.byClass.general)} (vai até {nf(b.generalCap)})</li>
        <li>Aprovações (plano e revisão): {nf(b.byClass.approval)}</li>
        <li>Segurança (Rex/Bia): {nf(b.byClass.security)}</li>
      </ul>
      {reserved && <p className="mt-1 text-[11px] text-amber-200">O resto do dia fica para segurança e aprovações; o trabalho comum espera o reset.</p>}
    </div>
  );
}

function DataUseWarning() {
  return (
    <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm text-amber-100">
      <strong className="font-semibold">Aviso sobre o tier gratuito do Gemini:</strong> o conteúdo enviado pode ser usado pelo Google para melhorar os produtos dele. Missões marcadas como <strong>sensíveis</strong> não vão para provedor gratuito com esse termo: o AgentHub bloqueia e pede sua decisão em vez de enviar.
    </div>
  );
}

// ------------------------------------------------------------------ chaves
function KeysSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const free = data.providers.filter((p) => p.kind === "free");
  const paid = data.providers.filter((p) => p.kind === "paid");
  return (
    <Section title="Chaves de API" hint="Cole a chave e salve: ela é cifrada no servidor e esta tela só mostra se está configurada. Uma chave salva aqui tem prioridade sobre a variável de ambiente.">
      <div className="grid gap-4 lg:grid-cols-3">
        {free.map((p) => (
          <KeyCard key={p.id} p={p} ro={ro} />
        ))}
      </div>
      <details className="mt-5">
        <summary className="cursor-pointer text-sm font-semibold text-slate-300">Provedores pagos (preparados, desligados)</summary>
        <p className="mt-2 text-xs text-slate-400">Só são usados no perfil pago. Com ALLOW_PAID_MODELS=false, qualquer tentativa é bloqueada e registrada.</p>
        <div className="mt-3 grid gap-4 lg:grid-cols-3">
          {paid.map((p) => (
            <KeyCard key={p.id} p={p} ro={ro} />
          ))}
        </div>
      </details>
    </Section>
  );
}

function KeyCard({ p, ro }: { p: PanelData["providers"][number]; ro: boolean }) {
  const save = useAction();
  const test = useAction();
  const [key, setKey] = useState("");
  const h = p.health;
  const [hl, htone] = HEALTH[h?.status ?? "unknown"] ?? HEALTH.unknown;
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-display text-sm font-semibold text-white">{p.name}</div>
          <a href={p.keyUrl} target="_blank" rel="noreferrer" className="text-[11px] text-cyan-300 hover:underline">
            Criar chave ↗
          </a>
        </div>
        <div className="flex flex-col items-end gap-1">
          {p.keySource ? (
            <Pill tone="border-emerald-400/40 bg-emerald-400/10 text-emerald-300">configurada · {p.keySource}</Pill>
          ) : (
            <Pill tone="border-slate-500/40 text-slate-400">não configurada</Pill>
          )}
          {p.keySource && <Pill tone={htone}>{hl}</Pill>}
        </div>
      </div>
      {p.dataUseOnFree && <p className="mt-2 text-[11px] text-amber-200">Tier gratuito: conteúdo pode ser usado pelo provedor. Bloqueado em missões sensíveis.</p>}
      <div className="mt-3 space-y-1 text-[11px] text-slate-400">
        <div>
          Último teste: {fmt(h?.lastCheckAt ?? null)} {h?.lastOkAt ? `· último ok ${fmt(h.lastOkAt)}` : ""}
        </div>
        <div>
          24 h: {p.recent.calls} chamada(s), {p.recent.ok} ok, {p.recent.quota} sem cota, {p.recent.errors} erro(s)
        </div>
        {h?.cooldownUntil && new Date(h.cooldownUntil) > new Date() && <div className="text-amber-200">Pausado até {fmt(h.cooldownUntil)}</div>}
        {h?.lastError && <div className="break-words text-rose-300">{h.lastError}</div>}
      </div>
      {!ro && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.run(
              async () => {
                await send("/api/llm/keys", "POST", { provider: p.id, key });
                setKey("");
              },
              "Chave salva e cifrada.",
            );
          }}
        >
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="input min-w-0 flex-1"
            placeholder={p.keySource ? "Substituir chave…" : "Cole a chave aqui"}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-label={`Chave de ${p.name}`}
          />
          <button className="btn-primary" disabled={save.busy || key.trim().length < 10}>
            {save.busy ? "Salvando…" : "Salvar"}
          </button>
        </form>
      )}
      {!ro && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            className="btn-ghost"
            disabled={test.busy || !p.keySource}
            onClick={() => {
              if (!confirm(`Testar conexão com ${p.name}? Faz uma chamada mínima e consome um pouco da cota.`)) return;
              test.run(() => send("/api/llm/test", "POST", { provider: p.id }), (r) => (r as { message: string }).message);
            }}
          >
            {test.busy ? "Testando…" : "Testar conexão"}
          </button>
          {p.keySource === "painel" && (
            <button
              className="btn-ghost"
              disabled={save.busy}
              onClick={() => {
                if (!confirm(`Remover a chave de ${p.name} salva no painel?`)) return;
                save.run(() => send("/api/llm/keys", "DELETE", { provider: p.id }), "Chave removida.");
              }}
            >
              Remover
            </button>
          )}
          {p.keySource === "ambiente" && <span className="text-[11px] text-slate-500">vinda de {p.keyEnv}</span>}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Feedback a={save} />
        <Feedback a={test} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ roteamento
function RoutingSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const a = useAction();
  const free = data.providers.filter((p) => p.kind === "free");
  const options = useMemo(
    () =>
      free.flatMap((p) =>
        (["main", "fast"] as Tier[])
          .filter((t) => !(p.id === "openrouter" && t === "fast"))
          .map((t) => ({ value: `${p.id}:${t}`, label: `${p.name.replace("Google ", "")} · ${t === "main" ? "principal" : "rápido"} (${p.models[t]})`, ready: !!p.keySource })),
      ),
    [free],
  );
  const [rows, setRows] = useState(() => Object.fromEntries(data.agents.map((ag) => [ag.slug, [0, 1, 2].map((i) => (ag.chain[i] ? `${ag.chain[i][0]}:${ag.chain[i][1]}` : ""))])));
  const set = (slug: string, i: number, v: string) => setRows((r) => ({ ...r, [slug]: r[slug].map((x, j) => (j === i ? v : x)) }));
  const save = () => {
    const routing = Object.fromEntries(
      Object.entries(rows).map(([slug, list]) => [
        slug,
        [...new Set(list.filter(Boolean))].map((v) => v.split(":") as [string, Tier]),
      ]),
    );
    const empty = Object.entries(routing).find(([, l]) => l.length === 0);
    if (empty) throw new Error(`Escolha ao menos um provedor para ${empty[0]}.`);
    return send("/api/llm/settings", "POST", { routing });
  };
  return (
    <Section
      title="Modelo de cada agente"
      hint="Primeiro provedor e fallbacks (só gratuitos). O fallback só acontece em falta de cota (429), indisponibilidade (5xx), tempo esgotado ou saída inválida após um reparo. Chave recusada (401/403) não troca de provedor em silêncio: avisa você."
      action={
        !ro && (
          <button className="btn-primary" disabled={a.busy} onClick={() => a.run(save, "Roteamento salvo.")}>
            {a.busy ? "Salvando…" : "Salvar roteamento"}
          </button>
        )
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500">
              <th className="py-2 pr-3">Agente</th>
              <th className="py-2 pr-3">1º (principal)</th>
              <th className="py-2 pr-3">2º (fallback)</th>
              <th className="py-2 pr-3">3º (fallback)</th>
            </tr>
          </thead>
          <tbody>
            {data.agents.map((ag) => (
              <tr key={ag.slug} className="border-t border-white/5">
                <td className="py-2 pr-3">
                  <div className="font-semibold text-white">{ag.name}</div>
                  <div className="text-[11px] text-slate-500">{ag.group}</div>
                </td>
                {[0, 1, 2].map((i) => (
                  <td key={i} className="py-2 pr-3">
                    <select className="input w-full text-xs" disabled={ro} value={rows[ag.slug]?.[i] ?? ""} onChange={(e) => set(ag.slug, i, e.target.value)} aria-label={`${ag.name}: opção ${i + 1}`}>
                      {i > 0 && <option value="">— nenhum —</option>}
                      {options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                          {o.ready ? "" : " · sem chave"}
                        </option>
                      ))}
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex gap-3">
        <Feedback a={a} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ modelos
function ModelsSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const a = useAction();
  const [models, setModels] = useState(() => Object.fromEntries(data.providers.map((p) => [p.id, { ...p.models }])));
  return (
    <Section
      title="Modelos por provedor"
      hint="Nomes conferidos na lista de modelos do provedor ao salvar a chave e ao iniciar o servidor (✓ encontrado, ✗ não encontrado). Troque aqui sem novo deploy."
      action={
        !ro && (
          <button className="btn-primary" disabled={a.busy} onClick={() => a.run(() => send("/api/llm/settings", "POST", { models }), "Modelos salvos.")}>
            {a.busy ? "Salvando…" : "Salvar modelos"}
          </button>
        )
      }
    >
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {data.providers.map((p) => (
          <div key={p.id} className="rounded-xl border border-white/10 p-4">
            <div className="mb-2 font-display text-sm font-semibold text-white">{p.name}</div>
            {(["main", "fast"] as Tier[]).map((t) => {
              const v = models[p.id][t];
              const checked = p.health?.models?.[v];
              return (
                <label key={t} className="mb-2 block text-xs text-slate-400">
                  {t === "main" ? "Principal" : "Rápido"}
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      className="input w-full text-xs"
                      disabled={ro}
                      value={v}
                      placeholder={p.defaults[t]}
                      onChange={(e) => setModels((m) => ({ ...m, [p.id]: { ...m[p.id], [t]: e.target.value } }))}
                    />
                    {checked === true && <span className="text-emerald-300" title="Encontrado na conta">✓</span>}
                    {checked === false && <span className="text-rose-300" title="Não encontrado na lista do provedor">✗</span>}
                  </div>
                </label>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-3">
        <Feedback a={a} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ limites
function LimitsSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const a = useAction();
  const [c, setC] = useState(data.ceilings);
  const [rates, setRates] = useState(() => Object.fromEntries(data.providers.map((p) => [p.id, { ...p.rate }])));
  const [maxInputChars, setMaxInputChars] = useState(data.maxInputChars);
  const [timeoutS, setTimeoutS] = useState(Math.round(data.callTimeoutMs / 1000));
  const numInput = (value: number, on: (n: number) => void, label: string) => (
    <label className="block text-xs text-slate-400">
      {label}
      <input type="number" min={1} className="input mt-1 w-full text-xs" disabled={ro} value={value} onChange={(e) => on(Number(e.target.value))} />
    </label>
  );
  return (
    <Section
      title="Tetos e ritmo"
      hint="Tetos por missão (valores para missões novas): ao bater, a missão pausa e pede sua decisão mostrando o consumo. Ritmo por provedor: a fila espera a vez para não estourar a cota."
      action={
        !ro && (
          <button
            className="btn-primary"
            disabled={a.busy}
            onClick={() => a.run(() => send("/api/llm/settings", "POST", { ceilings: c, rates, maxInputChars, callTimeoutMs: timeoutS * 1000 }), "Limites salvos.")}
          >
            {a.busy ? "Salvando…" : "Salvar limites"}
          </button>
        )
      }
    >
      <div className="grid gap-3 md:grid-cols-5">
        {numInput(c.maxCalls, (n) => setC({ ...c, maxCalls: n }), "Chamadas por missão")}
        {numInput(c.maxCallsPerAgent, (n) => setC({ ...c, maxCallsPerAgent: n }), "Chamadas por agente")}
        {numInput(c.maxInputTokens, (n) => setC({ ...c, maxInputTokens: n }), "Tokens de entrada")}
        {numInput(c.maxOutputTokens, (n) => setC({ ...c, maxOutputTokens: n }), "Tokens de saída")}
        {numInput(c.maxMinutes, (n) => setC({ ...c, maxMinutes: n }), "Minutos de modelo")}
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-2">
        {numInput(maxInputChars, setMaxInputChars, "Máximo de caracteres por chamada (o excesso é resumido/cortado)")}
        {numInput(timeoutS, setTimeoutS, "Tempo máximo por chamada ao provedor (s)")}
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-3 xl:grid-cols-5">
        {data.providers.map((p) => (
          <div key={p.id} className="rounded-xl border border-white/10 p-3">
            <div className="mb-2 text-xs font-semibold text-white">{p.name}</div>
            <div className="grid grid-cols-2 gap-2">
              {numInput(rates[p.id].rpm, (n) => setRates((r) => ({ ...r, [p.id]: { ...r[p.id], rpm: n } })), "req/min")}
              {numInput(rates[p.id].concurrency, (n) => setRates((r) => ({ ...r, [p.id]: { ...r[p.id], concurrency: n } })), "simultâneas")}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-3">
        <Feedback a={a} />
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ pago
function PaidSection({ data, ro }: { data: PanelData; ro: boolean }) {
  const a = useAction();
  const paidProviders = data.providers.filter((p) => p.kind === "paid");
  const [budget, setBudget] = useState(data.paidBudget);
  const [paid, setPaid] = useState(() => Object.fromEntries(data.agents.map((ag) => [ag.slug, ag.paid ?? { provider: "", model: "" }])));
  const [prices, setPrices] = useState(data.prices);
  const [confirmText, setConfirmText] = useState("");
  const usedModels = [...new Set(Object.values(paid).filter((p) => p.provider && p.model).map((p) => p.model))];
  const save = () =>
    send("/api/llm/settings", "POST", {
      paidBudgetUsdPerMission: budget,
      paidRouting: Object.fromEntries(Object.entries(paid).map(([slug, p]) => [slug, p.provider && p.model.trim() ? { provider: p.provider, model: p.model.trim() } : null])),
      prices: Object.fromEntries(usedModels.map((m) => [m, prices[m] ?? { inputPerMTok: 0, outputPerMTok: 0 }])),
    });
  return (
    <Section title="Modelo pago (preparado, desligado)" hint="Para trocar um agente específico para pago no futuro: defina aqui o provedor/modelo dele e o preço por milhão de tokens. Ele só é usado no perfil pago, com ALLOW_PAID_MODELS=true no servidor, orçamento por missão > 0 e a sua aprovação. O resto da corporação continua nos gratuitos.">
      <div className="mb-4 flex flex-wrap gap-2 text-xs">
        <Pill tone={data.allowPaid ? "border-emerald-400/40 text-emerald-300" : "border-rose-400/40 text-rose-300"}>ALLOW_PAID_MODELS={String(data.allowPaid)}</Pill>
        <Pill tone={data.paidApproval ? "border-emerald-400/40 text-emerald-300" : "border-slate-500/40 text-slate-400"}>
          {data.paidApproval ? `aprovado por ${data.paidApproval.by} em ${fmt(data.paidApproval.at)}` : "1ª ativação não aprovada"}
        </Pill>
      </div>
      {data.paidBlockers.length > 0 && (
        <ul className="mb-4 list-inside list-disc text-xs text-slate-400">
          {data.paidBlockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <label className="block text-xs text-slate-400">
            Orçamento por missão (US$)
            <input type="number" min={0} step="0.01" className="input mt-1 w-40 text-xs" disabled={ro} value={budget} onChange={(e) => setBudget(Number(e.target.value))} />
          </label>
          <table className="mt-4 w-full text-xs">
            <tbody>
              {data.agents.map((ag) => (
                <tr key={ag.slug} className="border-t border-white/5">
                  <td className="py-1.5 pr-2 font-semibold text-white">{ag.name}</td>
                  <td className="py-1.5 pr-2">
                    <select className="input w-full text-xs" disabled={ro} value={paid[ag.slug].provider} onChange={(e) => setPaid((p) => ({ ...p, [ag.slug]: { ...p[ag.slug], provider: e.target.value } }))}>
                      <option value="">só gratuitos</option>
                      {paidProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-1.5">
                    <input
                      className="input w-full text-xs"
                      disabled={ro || !paid[ag.slug].provider}
                      placeholder={paidProviders.find((p) => p.id === paid[ag.slug].provider)?.models.main ?? "modelo"}
                      value={paid[ag.slug].model}
                      onChange={(e) => setPaid((p) => ({ ...p, [ag.slug]: { ...p[ag.slug], model: e.target.value } }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <div className="text-xs text-slate-400">Preço por milhão de tokens (entrada / saída, US$)</div>
          {usedModels.length === 0 && <p className="mt-2 text-xs text-slate-500">Nenhum agente com modelo pago definido.</p>}
          {usedModels.map((m) => (
            <div key={m} className="mt-2 flex items-center gap-2 text-xs">
              <span className="w-48 truncate font-mono text-slate-300">{m}</span>
              <input type="number" min={0} step="0.01" className="input w-24 text-xs" disabled={ro} value={prices[m]?.inputPerMTok ?? 0} onChange={(e) => setPrices((p) => ({ ...p, [m]: { inputPerMTok: Number(e.target.value), outputPerMTok: p[m]?.outputPerMTok ?? 0 } }))} />
              <input type="number" min={0} step="0.01" className="input w-24 text-xs" disabled={ro} value={prices[m]?.outputPerMTok ?? 0} onChange={(e) => setPrices((p) => ({ ...p, [m]: { inputPerMTok: p[m]?.inputPerMTok ?? 0, outputPerMTok: Number(e.target.value) } }))} />
            </div>
          ))}
          {!ro && (
            <div className="mt-6 rounded-xl border border-white/10 p-3">
              <div className="text-xs text-slate-300">Primeira ativação do perfil pago</div>
              {data.paidApproval ? (
                <button className="btn-ghost mt-2" disabled={a.busy} onClick={() => a.run(() => send("/api/llm/paid", "POST", { action: "revoke" }), "Perfil pago desligado.")}>
                  Desligar pago e voltar ao gratuito
                </button>
              ) : (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input className="input w-40 text-xs" placeholder='Digite "ATIVAR PAGO"' value={confirmText} onChange={(e) => setConfirmText(e.target.value)} disabled={!data.allowPaid} />
                  <button className="btn-danger" disabled={a.busy || !data.allowPaid || confirmText !== "ATIVAR PAGO"} onClick={() => a.run(() => send("/api/llm/paid", "POST", { action: "approve", confirm: confirmText }), "Ativação aprovada.")}>
                    Aprovar ativação
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {!ro && (
        <div className="mt-4 flex items-center gap-3">
          <button className="btn-primary" disabled={a.busy} onClick={() => a.run(save, "Configuração paga salva (continua desligada até a ativação).")}>
            Salvar configuração paga
          </button>
          <Feedback a={a} />
        </div>
      )}
    </Section>
  );
}
