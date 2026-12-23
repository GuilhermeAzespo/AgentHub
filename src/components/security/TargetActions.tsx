"use client";
// Segurança → Alvos: cadastro/edição com prévia da URL final, autorização,
// "Testar conexão", confirmação de alvo interno e a tela de confirmação da
// checagem direcionada. Nenhum segredo passa por aqui: a credencial de teste é
// só o NOME de uma variável do servidor (SECURITY_CRED_*).
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Dialog } from "@/components/Dialog";
import {
  ENVIRONMENT_LABEL,
  normalizeTarget,
  PROFILE_HELP,
  PROFILE_LABEL,
  TARGET_KIND_LABEL,
  TEST_TYPE_LABEL,
  TEST_TYPES,
  type ScanProfile,
  type TargetEnvironment,
  type TargetKind,
  type TestType,
} from "@/security/target";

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
  async function run<T>(fn: () => Promise<T>, refresh = true): Promise<T | undefined> {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (refresh) router.refresh();
      return r;
    } catch (e) {
      setError((e as Error).message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, router };
}

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

// ------------------------------------------------------------------ cadastro / edição

export interface TargetEditorValue {
  id?: string;
  repositoryId: string;
  companyName: string;
  kind: TargetKind;
  value: string;
  protocol: "https" | "http";
  port: string;
  basePath: string;
  environment: TargetEnvironment;
  owner: string;
  label: string;
  allowedTests: TestType[];
  includePaths: string;
  excludePaths: string;
  allowSubdomains: boolean;
  allowedPorts: string;
  maxRps: string;
  maxConcurrency: string;
  windowStart: string;
  windowEnd: string;
  maxDurationMin: string;
  credentialRef: string;
}

export function emptyTarget(repositoryId: string, companyName = ""): TargetEditorValue {
  return {
    repositoryId,
    companyName,
    kind: "FQDN",
    value: "",
    protocol: "https",
    port: "",
    basePath: "/",
    environment: "PRODUCTION",
    owner: "",
    label: "",
    allowedTests: ["passive", "dast_safe"],
    includePaths: "",
    excludePaths: "",
    allowSubdomains: false,
    allowedPorts: "",
    maxRps: "2",
    maxConcurrency: "2",
    windowStart: "",
    windowEnd: "",
    maxDurationMin: "15",
    credentialRef: "",
  };
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1 text-xs text-slate-300">
      <span className="label !mb-0">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

/** Formulário de alvo: mostra a URL final (normalizada) antes de salvar. */
export function TargetEditor({
  initial,
  projects,
  isAdmin,
  onDone,
}: {
  initial: TargetEditorValue;
  projects: { id: string; name: string; company: string | null }[];
  isAdmin: boolean;
  onDone?: (id: string) => void;
}) {
  const a = useAction();
  const editing = !!initial.id;
  const [v, setV] = useState<TargetEditorValue>(initial);
  const [withAuth, setWithAuth] = useState(!editing);
  const [auth, setAuth] = useState({ authorizedBy: "", authorizedAt: isoDay(0), expiresAt: isoDay(90), note: "" });
  const [confirmInternal, setConfirmInternal] = useState(false);
  const set = <K extends keyof TargetEditorValue>(k: K, val: TargetEditorValue[K]) => setV((x) => ({ ...x, [k]: val }));

  const preview = useMemo(() => {
    if (!v.value.trim()) return null;
    try {
      return { ok: true as const, n: normalizeTarget({ kind: v.kind, value: v.value, protocol: v.kind === "URL" ? null : v.protocol, port: v.kind === "URL" || !v.port ? null : Number(v.port), basePath: v.kind === "URL" ? null : v.basePath }) };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  }, [v.kind, v.value, v.protocol, v.port, v.basePath]);

  const toggleTest = (t: TestType) => set("allowedTests", v.allowedTests.includes(t) ? v.allowedTests.filter((x) => x !== t) : [...v.allowedTests, t]);

  async function save() {
    const body = {
      companyName: v.companyName || null,
      kind: v.kind,
      value: v.value,
      protocol: v.kind === "URL" ? null : v.protocol,
      port: v.kind === "URL" || !v.port ? null : Number(v.port),
      basePath: v.kind === "URL" ? null : v.basePath,
      environment: v.environment,
      owner: v.owner,
      label: v.label,
      allowedTests: v.allowedTests,
      includePaths: v.includePaths,
      excludePaths: v.excludePaths,
      allowSubdomains: v.allowSubdomains,
      allowedPorts: v.allowedPorts,
      maxRps: v.maxRps,
      maxConcurrency: v.maxConcurrency,
      windowStart: v.windowStart || null,
      windowEnd: v.windowEnd || null,
      maxDurationMin: v.maxDurationMin,
      credentialRef: v.credentialRef || null,
    };
    const r = await a.run(
      () =>
        editing
          ? send(`/api/security/targets/${initial.id}`, "PATCH", body)
          : send("/api/security/targets", "POST", { ...body, repositoryId: v.repositoryId, authorization: withAuth ? auth : null, confirmInternal: v.environment === "INTERNAL" && confirmInternal }),
      true,
    );
    if (r && (r as { id: string }).id) onDone?.((r as { id: string }).id);
  }

  const internal = v.environment === "INTERNAL";
  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <section className="grid gap-3 md:grid-cols-2">
        {!editing && (
          <Field label="Projeto/sistema">
            <select
              className="input"
              value={v.repositoryId}
              onChange={(e) => {
                const p = projects.find((x) => x.id === e.target.value);
                setV((x) => ({ ...x, repositoryId: e.target.value, companyName: x.companyName || p?.company || "" }));
              }}
              required
            >
              <option value="">escolha…</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.company ? ` · ${p.company}` : ""}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Empresa" hint="Aparece no relatório. Vale para o projeto inteiro.">
          <input className="input" value={v.companyName} onChange={(e) => set("companyName", e.target.value)} maxLength={120} placeholder="Ex.: Azespo" />
        </Field>
        <Field label="Nome do alvo (opcional)">
          <input className="input" value={v.label} onChange={(e) => set("label", e.target.value)} maxLength={80} placeholder="Ex.: Finanças — produção" />
        </Field>
        <Field label="Responsável pelo alvo">
          <input className="input" value={v.owner} onChange={(e) => set("owner", e.target.value)} maxLength={160} placeholder="Nome ou e-mail de quem cuida do sistema" />
        </Field>
      </section>

      <section className="grid gap-3 rounded-xl border border-white/[0.06] p-4">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tipo do alvo">
          {(Object.keys(TARGET_KIND_LABEL) as TargetKind[]).map((k) => (
            <button type="button" key={k} role="radio" aria-checked={v.kind === k} className={v.kind === k ? "btn-primary !py-1.5 text-xs" : "btn-ghost !py-1.5 text-xs"} onClick={() => set("kind", k)}>
              {TARGET_KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <Field
          label={v.kind === "FQDN" ? "DNS / FQDN" : v.kind === "IP" ? "Endereço IP (IPv4 ou IPv6)" : "URL completa"}
          hint={
            v.kind === "FQDN"
              ? "Ex.: financas.empresa.com.br (pode colar com https://; o caminho é ignorado). Sem curingas."
              : v.kind === "IP"
                ? "Um IP por cadastro. Faixas (CIDR /24) e intervalos não são aceitos."
                : "Ex.: https://app.empresa.com.br:8443/painel/"
          }
        >
          <input className="input font-mono" value={v.value} onChange={(e) => set("value", e.target.value)} maxLength={500} required autoComplete="off" spellCheck={false} />
        </Field>
        {v.kind !== "URL" && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Protocolo">
              <select className="input" value={v.protocol} onChange={(e) => set("protocol", e.target.value as "https" | "http")}>
                <option value="https">https</option>
                <option value="http">http</option>
              </select>
            </Field>
            <Field label="Porta" hint="Vazio = padrão do protocolo">
              <input className="input" inputMode="numeric" value={v.port} onChange={(e) => set("port", e.target.value.replace(/\D/g, "").slice(0, 5))} placeholder={v.protocol === "https" ? "443" : "80"} />
            </Field>
            <Field label="Caminho base">
              <input className="input font-mono" value={v.basePath} onChange={(e) => set("basePath", e.target.value)} maxLength={300} />
            </Field>
          </div>
        )}
        <div className={`rounded-lg border px-3 py-2 text-xs ${preview?.ok ? "border-cyan-400/30 bg-cyan-400/[0.05]" : preview ? "border-rose-400/40 bg-rose-500/[0.06]" : "border-white/[0.06]"}`} aria-live="polite">
          {!preview && <span className="text-slate-500">A URL final aparece aqui antes de salvar.</span>}
          {preview?.ok && (
            <>
              <span className="text-slate-400">URL final testada: </span>
              <code className="break-all text-cyan-200">{preview.n.url}</code>
              <span className="text-slate-500"> · host {preview.n.host}{preview.n.ipVersion ? ` (IPv${preview.n.ipVersion})` : ""}</span>
              {preview.n.notes.length > 0 && <div className="mt-1 text-slate-500">Ajustes: {preview.n.notes.join("; ")}.</div>}
            </>
          )}
          {preview && !preview.ok && <span className="text-rose-200">{preview.error}</span>}
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        <Field label="Ambiente">
          <select className="input" value={v.environment} onChange={(e) => set("environment", e.target.value as TargetEnvironment)}>
            {(Object.keys(ENVIRONMENT_LABEL) as TargetEnvironment[]).map((k) => (
              <option key={k} value={k}>
                {ENVIRONMENT_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        {internal && (
          <p className="self-end rounded-lg border border-amber-400/30 bg-amber-400/[0.06] px-3 py-2 text-[11px] text-amber-100">
            Alvo interno/privado: exige autorização reforçada (descreva o documento que autoriza) e confirmação de um administrador antes de qualquer teste.
          </p>
        )}
      </section>

      <section className="grid gap-3">
        <div className="label !mb-0">Escopo permitido</div>
        <div className="grid gap-2 sm:grid-cols-2">
          {TEST_TYPES.map((t) => (
            <label key={t} className="flex items-start gap-2 rounded-lg border border-white/[0.06] px-3 py-2 text-xs text-slate-300">
              <input type="checkbox" checked={v.allowedTests.includes(t)} onChange={() => toggleTest(t)} className="mt-0.5" />
              {TEST_TYPE_LABEL[t]}
            </label>
          ))}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Caminhos incluídos (opcional)" hint="Um por linha. Vazio = todo o caminho base.">
            <textarea className="input font-mono" rows={2} value={v.includePaths} onChange={(e) => set("includePaths", e.target.value)} placeholder="/api/&#10;/painel/" />
          </Field>
          <Field label="Caminhos excluídos" hint="Nunca são acessados.">
            <textarea className="input font-mono" rows={2} value={v.excludePaths} onChange={(e) => set("excludePaths", e.target.value)} placeholder="/admin/pagamentos/" />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" checked={v.allowSubdomains} onChange={(e) => set("allowSubdomains", e.target.checked)} />
          Subdomínios fazem parte do escopo (redirecionamento para um subdomínio pode ser seguido)
        </label>
        {v.allowedTests.includes("ports") && (
          <Field label="Portas autorizadas" hint="Separadas por vírgula, até 20. Ex.: 22, 3306, 5432">
            <input className="input font-mono" value={v.allowedPorts} onChange={(e) => set("allowedPorts", e.target.value)} />
          </Field>
        )}
        {v.allowedTests.includes("authenticated") && (
          <Field label="Credencial de teste (referência)" hint="Só o NOME da variável do servidor, ex.: SECURITY_CRED_FINANCAS. O valor fica no servidor e nunca aparece aqui, em log ou no relatório.">
            <input className="input font-mono" value={v.credentialRef} onChange={(e) => set("credentialRef", e.target.value.toUpperCase())} placeholder="SECURITY_CRED_NOME" autoComplete="off" />
          </Field>
        )}
      </section>

      <section className="grid gap-3">
        <div className="label !mb-0">Limites</div>
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Field label="Requisições/s" hint="máx. 10">
            <input className="input" inputMode="decimal" value={v.maxRps} onChange={(e) => set("maxRps", e.target.value)} />
          </Field>
          <Field label="Concorrência" hint="máx. 5">
            <input className="input" inputMode="numeric" value={v.maxConcurrency} onChange={(e) => set("maxConcurrency", e.target.value)} />
          </Field>
          <Field label="Duração máx. (min)" hint="máx. 120">
            <input className="input" inputMode="numeric" value={v.maxDurationMin} onChange={(e) => set("maxDurationMin", e.target.value)} />
          </Field>
          <Field label="Janela: início" hint="Brasília; vazio = qualquer hora">
            <input className="input" type="time" value={v.windowStart} onChange={(e) => set("windowStart", e.target.value)} />
          </Field>
          <Field label="Janela: fim">
            <input className="input" type="time" value={v.windowEnd} onChange={(e) => set("windowEnd", e.target.value)} />
          </Field>
        </div>
      </section>

      {!editing && (
        <section className="grid gap-3 rounded-xl border border-white/[0.06] p-4">
          <label className="flex items-center gap-2 text-xs text-slate-200">
            <input type="checkbox" checked={withAuth} onChange={(e) => setWithAuth(e.target.checked)} />
            Já tenho a autorização do responsável (sem ela, nenhum teste dinâmico roda)
          </label>
          {withAuth && <AuthorizationFields value={auth} onChange={setAuth} internal={internal} />}
          {internal && isAdmin && (
            <label className="flex items-center gap-2 text-xs text-amber-100">
              <input type="checkbox" checked={confirmInternal} onChange={(e) => setConfirmInternal(e.target.checked)} />
              Sou administrador e confirmo que este alvo interno pode ser testado
            </label>
          )}
        </section>
      )}
      {editing && <p className="text-[11px] text-slate-500">Mudar host, porta ou protocolo zera a autorização e pausa as agendas deste alvo até ela ser registrada de novo.</p>}

      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={a.busy || !preview?.ok || (!editing && !v.repositoryId)}>
          {a.busy ? "Salvando…" : editing ? "Salvar alterações" : "Cadastrar alvo"}
        </button>
        {a.error && <span className="text-xs text-rose-300" role="alert">{a.error}</span>}
      </div>
    </form>
  );
}

function AuthorizationFields({
  value,
  onChange,
  internal,
}: {
  value: { authorizedBy: string; authorizedAt: string; expiresAt: string; note: string };
  onChange: (v: { authorizedBy: string; authorizedAt: string; expiresAt: string; note: string }) => void;
  internal: boolean;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <Field label="Quem autorizou">
        <input className="input" value={value.authorizedBy} onChange={(e) => onChange({ ...value, authorizedBy: e.target.value })} maxLength={160} placeholder="Nome e cargo/e-mail" />
      </Field>
      <Field label="Data da autorização">
        <input className="input" type="date" max={isoDay(0)} value={value.authorizedAt} onChange={(e) => onChange({ ...value, authorizedAt: e.target.value })} />
      </Field>
      <Field label="Válida até" hint="máx. 365 dias">
        <input className="input" type="date" min={isoDay(1)} value={value.expiresAt} onChange={(e) => onChange({ ...value, expiresAt: e.target.value })} />
      </Field>
      <div className="md:col-span-3">
        <Field label={internal ? "Documento/pedido que autoriza (obrigatório para alvo interno)" : "Observação (opcional)"}>
          <textarea className="input" rows={2} maxLength={1000} value={value.note} onChange={(e) => onChange({ ...value, note: e.target.value })} placeholder="Ex.: e-mail de 10/12 do diretor de TI autorizando testes de segurança no ambiente de homologação." />
        </Field>
      </div>
    </div>
  );
}

/** Botão + formulário para cadastrar um alvo novo (lista de alvos). */
export function NewTarget({ projects, isAdmin, defaultRepo }: { projects: { id: string; name: string; company: string | null }[]; isAdmin: boolean; defaultRepo?: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const first = projects.find((p) => p.id === defaultRepo) ?? (projects.length === 1 ? projects[0] : undefined);
  if (!open)
    return (
      <button className="btn-primary" onClick={() => setOpen(true)} disabled={!projects.length}>
        Cadastrar alvo
      </button>
    );
  return (
    <div className="card card-pad w-full">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="font-display text-lg font-semibold text-white">Novo alvo</h2>
        <button className="btn-ghost !py-1 text-xs" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      <TargetEditor initial={emptyTarget(first?.id ?? "", first?.company ?? "")} projects={projects} isAdmin={isAdmin} onDone={(id) => router.push(`/seguranca/alvos/${id}`)} />
    </div>
  );
}

/** Edição na página do alvo. */
export function EditTarget({ initial, isAdmin }: { initial: TargetEditorValue; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button className="btn-ghost" onClick={() => setOpen(true)}>
        Editar alvo
      </button>
    );
  return (
    <div className="card card-pad mt-4 w-full">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="font-display text-lg font-semibold text-white">Editar alvo</h2>
        <button className="btn-ghost !py-1 text-xs" onClick={() => setOpen(false)}>
          Fechar
        </button>
      </div>
      <TargetEditor initial={initial} projects={[]} isAdmin={isAdmin} onDone={() => setOpen(false)} />
    </div>
  );
}

// ------------------------------------------------------------------ autorização e ações

export function AuthorizeTarget({ id, internal, renew }: { id: string; internal: boolean; renew: boolean }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [auth, setAuth] = useState({ authorizedBy: "", authorizedAt: isoDay(0), expiresAt: isoDay(90), note: "" });
  if (!open)
    return (
      <button className={renew ? "btn-ghost !py-1.5 text-xs" : "btn-primary !py-1.5 text-xs"} onClick={() => setOpen(true)}>
        {renew ? "Renovar autorização" : "Registrar autorização"}
      </button>
    );
  return (
    <div className="mt-2 grid w-full gap-3 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.03] p-4">
      <AuthorizationFields value={auth} onChange={setAuth} internal={internal} />
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary !py-1.5 text-xs" disabled={a.busy || auth.authorizedBy.trim().length < 3} onClick={() => a.run(() => send(`/api/security/targets/${id}/authorize`, "POST", auth)).then((r) => r && setOpen(false))}>
          {a.busy ? "Registrando…" : "Registrar"}
        </button>
        <button className="btn-ghost !py-1.5 text-xs" onClick={() => setOpen(false)}>
          Cancelar
        </button>
        {a.error && <span className="text-xs text-rose-300" role="alert">{a.error}</span>}
      </div>
    </div>
  );
}

export function ConfirmInternal({ id }: { id: string }) {
  const a = useAction();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        className="btn-ghost !py-1.5 text-xs !text-amber-200"
        disabled={a.busy}
        onClick={() => {
          if (window.confirm("Confirmar, como administrador, que este alvo interno/privado pode ser testado dentro do escopo cadastrado?")) void a.run(() => send(`/api/security/targets/${id}/authorize`, "POST", { confirmInternal: true }));
        }}
      >
        Confirmar alvo interno (admin)
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

export function TargetToggle({ id, enabled }: { id: string; enabled: boolean }) {
  const a = useAction();
  return (
    <span className="inline-flex items-center gap-2">
      <button className="btn-ghost !py-1.5 text-xs" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/targets/${id}`, "PATCH", { enabled: !enabled }))}>
        {enabled ? "Desativar" : "Reativar"}
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

export function ArchiveTarget({ id }: { id: string }) {
  const a = useAction();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        className="btn-ghost !py-1.5 text-xs !text-rose-300"
        disabled={a.busy}
        onClick={() => {
          if (window.confirm("Arquivar o alvo? Execuções, achados, relatórios e auditoria continuam guardados; as agendas deixam de apontar para ele.")) void a.run(() => send(`/api/security/targets/${id}`, "DELETE")).then(() => a.router.push("/seguranca/alvos"));
        }}
      >
        Arquivar
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

interface CheckResult {
  ok: boolean;
  simulated: boolean;
  url: string;
  ips: { ip: string; cls: string }[];
  pinnedIp: string | null;
  blocked: string[];
  status: number | null;
  ms: number | null;
  tls: { protocol: string | null; authorized: boolean; daysLeft: number | null; issuer: string | null } | null;
  redirect: string | null;
  dnsChanged: boolean;
  error: string | null;
  note: string;
}

export function CheckResultView({ r }: { r: CheckResult }) {
  return (
    <div className={`mt-2 grid gap-1 rounded-lg border px-3 py-2 text-xs ${r.ok ? "border-emerald-400/30 bg-emerald-400/[0.04]" : "border-rose-400/30 bg-rose-500/[0.05]"}`}>
      <div>
        <span className="text-slate-400">IPs resolvidos: </span>
        {r.ips.length ? r.ips.map((x) => `${x.ip} (${x.cls})`).join(", ") : "nenhum"}
        {r.simulated && <span className="ml-2 text-amber-300">SIMULAÇÃO</span>}
      </div>
      {r.status != null && (
        <div>
          <span className="text-slate-400">Resposta: </span>HTTP {r.status} em {r.ms} ms{r.pinnedIp ? ` · via ${r.pinnedIp}` : ""}
        </div>
      )}
      {r.tls && (
        <div>
          <span className="text-slate-400">TLS: </span>
          {r.tls.protocol ?? "?"} · certificado {r.tls.authorized ? "válido" : "NÃO confiável"}
          {r.tls.daysLeft != null ? ` · vence em ${r.tls.daysLeft} dia(s)` : ""}
          {r.tls.issuer ? ` · emissor ${r.tls.issuer}` : ""}
        </div>
      )}
      {r.redirect && (
        <div>
          <span className="text-slate-400">Redireciona para: </span>
          <code>{r.redirect}</code> (não seguido)
        </div>
      )}
      {r.dnsChanged && <div className="text-amber-200">Atenção: o DNS mudou muito em relação aos IPs esperados. Um aviso foi criado.</div>}
      {r.blocked.map((b) => (
        <div key={b} className="text-rose-200">
          Bloqueado: {b}
        </div>
      ))}
      {r.error && <div className="text-rose-200">{r.error}</div>}
      {r.note && <div className="text-slate-500">{r.note}</div>}
    </div>
  );
}

export function CheckConnection({ id }: { id: string }) {
  const a = useAction();
  const [r, setR] = useState<CheckResult | null>(null);
  return (
    <div className="grid gap-1">
      <span>
        <button className="btn-ghost !py-1.5 text-xs" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/targets/${id}/check`, "POST")).then((x) => x && setR(x as CheckResult))}>
          {a.busy ? "Testando…" : "Testar conexão"}
        </button>
        {a.error && <span className="ml-2 text-xs text-rose-300">{a.error}</span>}
      </span>
      {r && <CheckResultView r={r} />}
    </div>
  );
}

/** "Empresa não informada": ação para informar ali mesmo (vale para o card, a confirmação e o relatório). */
export function CompanyMissing({ repoId }: { repoId: string; targetId?: string | null }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-amber-200">Empresa não informada: o relatório sai sem o nome da empresa.</span>
      {open ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void a.run(() => send(`/api/security/projects/${repoId}/company`, "POST", { name }));
          }}
        >
          <input className="input !w-48 !py-1 text-xs" placeholder="Nome da empresa" value={name} onChange={(e) => setName(e.target.value)} aria-label="Nome da empresa" autoFocus />
          <button className="btn-primary !px-3 !py-1 text-xs" disabled={a.busy || name.trim().length < 2}>
            {a.busy ? "Salvando…" : "Salvar"}
          </button>
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen(false)}>
            Cancelar
          </button>
        </form>
      ) : (
        <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setOpen(true)}>
          Informar empresa
        </button>
      )}
      {a.error && <span className="text-rose-300">{a.error}</span>}
    </div>
  );
}

/** IPs do alvo com o horário e a origem da resolução (mesma informação no card e na confirmação). */
export function TargetIps({ view }: { view: { ips: string[]; ipsAt: string | null; ipsSource: string | null; isDemo: boolean } }) {
  return (
    <span className="block w-full text-xs text-slate-400">
      IPs: <span className="font-mono">{view.ips.join(", ") || "ainda não resolvido"}</span>
      {view.ipsAt && (
        <span className="text-slate-500">
          {" "}
          · resolvido em {new Date(view.ipsAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}
          {view.ipsSource ? ` (${view.ipsSource})` : ""}
        </span>
      )}
      {view.isDemo && <span className="text-amber-300"> · simulação (IP de exemplo)</span>}
    </span>
  );
}

export function DemoTargetButton() {
  const a = useAction();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn-ghost" disabled={a.busy} onClick={() => a.run(() => send("/api/security/targets/demo", "POST"))}>
        {a.busy ? "Criando…" : "Criar alvo de exemplo (simulação)"}
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

// ------------------------------------------------------------------ checagem direcionada

interface Preflight {
  target: {
    company: string | null;
    project: string | null;
    label: string;
    kindLabel: string;
    url: string;
    environmentLabel: string;
    ips: string[];
    ipsAt: string | null;
    ipsSource: string | null;
    companyMissing: boolean;
    authorization: { by: string | null; expiresAt: string | null; label: string };
    limits: { maxRps: number; maxConcurrency: number; windowStart: string | null; windowEnd: string | null; maxDurationMin: number };
    excludePaths: string[];
    includePaths: string[];
    isDemo: boolean;
  };
  repositoryId: string;
  blockers: string[];
  warnings: string[];
  profiles: { profile: ScanProfile; label: string; phases: string[]; steps: string[] }[];
}

const fmtDay = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—");

/**
 * "Rodar checagem direcionada": abre a confirmação com empresa, alvo, IPs agora,
 * ambiente, validade da autorização, perfil, o que vai rodar e os limites.
 */
export function RunTargetedScan({ targetId, repositoryId, label = "Rodar checagem neste alvo", compact = false }: { targetId: string | null; repositoryId: string; label?: string; compact?: boolean }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [pf, setPf] = useState<Preflight | null>(null);
  const [profile, setProfile] = useState<ScanProfile>(targetId ? "quick" : "code");

  async function openDialog() {
    setOpen(true);
    setPf(null);
    if (targetId) {
      const r = await a.run(() => fetch(`/api/security/targets/${targetId}/preflight`).then(async (res) => {
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error ?? `Erro ${res.status}`);
        return d as Preflight;
      }), false);
      if (r) setPf(r);
    }
  }

  async function start() {
    const r = await a.run(() => send("/api/security/scans", "POST", { repositoryId, kind: profile === "release" ? "RELEASE" : "MANUAL", profile, targetId: profile === "code" ? null : targetId }), false);
    if (r && (r as { scanId?: string }).scanId) a.router.push(`/seguranca/varreduras/${(r as { scanId: string }).scanId}`);
  }

  const blocked = profile !== "code" && (!targetId || (pf?.blockers.length ?? 0) > 0);
  const chosen = pf?.profiles.find((p) => p.profile === profile);

  return (
    <>
      <button className={compact ? "btn-ghost" : "btn-primary"} onClick={() => void openDialog()}>
        {label}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        dismissible={!a.busy || !pf}
        title="Confirmar checagem de segurança"
        footer={
          <>
            <button className="btn-primary" disabled={a.busy || blocked || (!!targetId && !pf && profile !== "code")} onClick={() => void start()}>
              {a.busy && pf ? "Iniciando…" : "Iniciar checagem"}
            </button>
            <button className="btn-ghost" onClick={() => setOpen(false)}>
              Cancelar
            </button>
            {a.error && <span className="text-xs text-rose-300" role="alert">{a.error}</span>}
          </>
        }
      >
            {targetId && !pf && !a.error && <p className="mt-3 text-sm text-slate-400">Resolvendo DNS e conferindo a autorização…</p>}
            {pf && (
              <dl className="mt-4 grid grid-cols-[auto,1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-slate-500">Empresa / projeto</dt>
                <dd className="text-slate-200">
                  {pf.target.company ?? "Empresa não informada"} · {pf.target.project ?? "—"}
                  {pf.target.companyMissing && !pf.target.isDemo && <CompanyMissing repoId={pf.repositoryId} />}
                </dd>
                <dt className="text-slate-500">Alvo</dt>
                <dd>
                  <code className="break-all text-cyan-200">{pf.target.url}</code> <span className="text-xs text-slate-500">({pf.target.kindLabel})</span>
                  {pf.target.isDemo && <span className="ml-2 text-xs text-amber-300">SIMULAÇÃO</span>}
                </dd>
                <dt className="text-slate-500">IPs agora</dt>
                <dd>
                  <TargetIps view={pf.target} />
                </dd>
                <dt className="text-slate-500">Ambiente</dt>
                <dd className="text-slate-200">{pf.target.environmentLabel}</dd>
                <dt className="text-slate-500">Autorização</dt>
                <dd className="text-slate-200">
                  {pf.target.authorization.label}
                  {pf.target.authorization.by ? ` · por ${pf.target.authorization.by} até ${fmtDay(pf.target.authorization.expiresAt)}` : ""}
                </dd>
                <dt className="text-slate-500">Limites</dt>
                <dd className="text-slate-300">
                  {pf.target.limits.maxRps} req/s · {pf.target.limits.maxConcurrency} em paralelo · até {pf.target.limits.maxDurationMin} min
                  {pf.target.limits.windowStart ? ` · janela ${pf.target.limits.windowStart}–${pf.target.limits.windowEnd}` : " · qualquer horário"}
                  {pf.target.excludePaths.length ? ` · nunca acessa ${pf.target.excludePaths.join(", ")}` : ""}
                </dd>
              </dl>
            )}
            {!targetId && <p className="mt-3 text-sm text-slate-400">Este projeto não tem alvo autorizado: só a checagem de código/repositório pode rodar. Cadastre um alvo em Segurança → Alvos para o teste dinâmico.</p>}

            <fieldset className="mt-5">
              <legend className="label">Perfil</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {(["quick", "full", "release", "code"] as ScanProfile[]).map((p) => (
                  <label key={p} className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-xs ${profile === p ? "border-cyan-400/50 bg-cyan-400/[0.06]" : "border-white/[0.06]"} ${p !== "code" && !targetId ? "opacity-40" : ""}`}>
                    <input type="radio" name="profile" value={p} checked={profile === p} disabled={p !== "code" && !targetId} onChange={() => setProfile(p)} className="mt-0.5" />
                    <span>
                      <span className="block font-semibold text-slate-100">{PROFILE_LABEL[p]}</span>
                      <span className="text-slate-400">{PROFILE_HELP[p]}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {chosen && (
              <div className="mt-4">
                <div className="label">O que vai rodar</div>
                <ol className="list-decimal space-y-0.5 pl-5 text-xs text-slate-300">
                  {chosen.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              </div>
            )}
            {profile === "code" && <p className="mt-4 text-xs text-slate-400">Somente código/repositório: nenhuma requisição é enviada ao alvo. O relatório registra isso.</p>}

            {pf && profile !== "code" && pf.blockers.length > 0 && (
              <ul className="mt-4 grid gap-1 rounded-lg border border-rose-400/40 bg-rose-500/[0.06] px-3 py-2 text-xs text-rose-200">
                {pf.blockers.map((b) => (
                  <li key={b}>Bloqueio: {b}</li>
                ))}
              </ul>
            )}
            {pf && pf.warnings.length > 0 && (
              <ul className="mt-3 grid gap-1 rounded-lg border border-amber-400/30 bg-amber-400/[0.05] px-3 py-2 text-xs text-amber-100">
                {pf.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <p className="mt-4 text-[11px] text-slate-500">Todo o tráfego usa o User-Agent “AgentHub-Security/1.0”, fica dentro do escopo e dos limites, e não segue redirecionamento para outro domínio. Você pode interromper a qualquer momento na tela da execução.</p>
      </Dialog>
    </>
  );
}

// ------------------------------------------------------------------ execução e relatório

export function StopScan({ id }: { id: string }) {
  const a = useAction();
  return (
    <span className="inline-flex items-center gap-2">
      <button
        className="btn-danger"
        disabled={a.busy}
        onClick={() => {
          if (window.confirm("Interromper a checagem agora? O que já foi encontrado fica registrado e o relatório marca a execução como interrompida.")) void a.run(() => send(`/api/security/scans/${id}/stop`, "POST"));
        }}
      >
        {a.busy ? "Interrompendo…" : "Interromper checagem"}
      </button>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

/**
 * Análise de IA pendente: tentar agora, aguardar o reset, seguir só com o
 * determinístico ou registrar o pedido de modelo pago (que NÃO liga o pago).
 */
export function AiAnalysisActions({ id, status, allFreeOut }: { id: string; status: string; allFreeOut: boolean }) {
  const a = useAction();
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "deterministic" | "paid">(null);
  const [note, setNote] = useState("");
  const act = (action: "retry" | "wait" | "deterministic" | "paid") =>
    a.run(() => send(`/api/security/scans/${id}/ai`, "POST", { action, note: note.trim() || undefined })).then((r) => {
      if (r) setMsg((r as { message?: string }).message ?? "Feito.");
      setConfirm(null);
    });
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={a.busy} onClick={() => void act("retry")}>
          {a.busy ? "Tentando…" : "Tentar novamente agora"}
        </button>
        {status === "pending" && (
          <>
            <button className="btn-ghost" disabled={a.busy} onClick={() => void act("wait")}>
              Aguardar o reset da cota
            </button>
            <button className="btn-ghost" disabled={a.busy} onClick={() => setConfirm("deterministic")}>
              Seguir só com o determinístico
            </button>
            {allFreeOut && (
              <button className="btn-ghost" disabled={a.busy} onClick={() => setConfirm("paid")}>
                Quero decidir sobre modelo pago
              </button>
            )}
          </>
        )}
      </div>
      {msg && <p className="text-xs text-emerald-300">{msg}</p>}
      {a.error && <p className="text-xs text-rose-300">{a.error}</p>}
      <Dialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm === "paid" ? "Pedir modelo pago para esta análise?" : "Seguir sem a análise de IA?"}
        footer={
          <>
            <button className="btn-ghost" onClick={() => setConfirm(null)}>
              Cancelar
            </button>
            <button className="btn-primary" disabled={a.busy} onClick={() => confirm && void act(confirm)}>
              {confirm === "paid" ? "Registrar o pedido" : "Registrar a decisão"}
            </button>
          </>
        }
      >
        {confirm === "paid" ? (
          <p className="text-sm text-slate-300">
            O modelo pago continua <strong>desligado</strong> (ALLOW_PAID_MODELS=false, orçamento zero). Registrar o pedido não gasta nada nem liga o pago: só deixa a sua decisão
            gravada. Para usar, o administrador liga ALLOW_PAID_MODELS no servidor, define o orçamento por missão e aprova a primeira ativação em Provedores de IA.
          </p>
        ) : (
          <p className="text-sm text-slate-300">
            A execução fica como <strong>concluída só com a análise determinística</strong> (nunca como aprovada), com a sua decisão registrada no histórico e no PDF. Crítico/alto
            das ferramentas continua bloqueando. Você ainda pode usar “Tentar novamente agora” depois.
          </p>
        )}
        <label className="mt-3 block text-xs text-slate-400">
          Observação (opcional)
          <textarea className="input mt-1" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </Dialog>
    </div>
  );
}

export function RegenerateReport({ id }: { id: string }) {
  const a = useAction();
  const [ok, setOk] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <button className="btn-ghost" disabled={a.busy} onClick={() => a.run(() => send(`/api/security/scans/${id}/report`, "POST")).then((r) => setOk(!!r))}>
        {a.busy ? "Gerando…" : "Gerar o PDF de novo"}
      </button>
      {ok && <span className="text-xs text-emerald-300">Novo PDF gerado.</span>}
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}

export function ScheduleTargetSelect({ scheduleId, targetId, targets }: { scheduleId: string; targetId: string | null; targets: { id: string; label: string }[] }) {
  const a = useAction();
  return (
    <span className="inline-flex items-center gap-1">
      <select
        className="input !w-auto !py-1 text-xs"
        aria-label="Alvo da agenda"
        value={targetId ?? ""}
        disabled={a.busy}
        onChange={(e) => void a.run(() => send(`/api/security/schedules/${scheduleId}`, "PATCH", { targetId: e.target.value || null }))}
      >
        <option value="">sem alvo (só código)</option>
        {targets.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      {a.error && <span className="text-xs text-rose-300">{a.error}</span>}
    </span>
  );
}
