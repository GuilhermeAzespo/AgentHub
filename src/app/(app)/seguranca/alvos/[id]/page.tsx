import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/auth/guard";
import { Badge, Card, PageHeader, SectionTitle } from "@/components/ui";
import { AuthBadge, ScanStatusBadge, SecurityTabs, SimBadge, scanKindLabel } from "@/components/security/bits";
import {
  ArchiveTarget,
  AuthorizeTarget,
  CheckConnection,
  CheckResultView,
  ConfirmInternal,
  EditTarget,
  RunTargetedScan,
  TargetToggle,
  type TargetEditorValue,
} from "@/components/security/TargetActions";
import { getSecurityService } from "@/lib/runtime";
import { describeSchedule, formatSP, FREQUENCY_LABEL, type Frequency } from "@/security/schedule";
import { authorizationState, ENVIRONMENT_LABEL, PROFILE_LABEL, TARGET_KIND_LABEL, TEST_TYPE_LABEL, type ScanProfile, type TestType } from "@/security/target";
import type { ConnectionCheck } from "@/security/targets";

export const dynamic = "force-dynamic";

const AUDIT_LABEL: Record<string, string> = {
  created: "cadastrou o alvo",
  restored: "reativou o alvo arquivado",
  migrated: "alvo migrado do cadastro anterior",
  updated: "editou o alvo",
  authorized: "registrou a autorização",
  internal_confirmed: "confirmou o alvo interno (admin)",
  enabled: "reativou",
  disabled: "desativou",
  archived: "arquivou",
  checked: "testou a conexão",
  scan_started: "iniciou uma checagem",
  scan_stopped: "interrompeu uma checagem",
};

function auditDetail(action: string, d: Record<string, unknown>): string {
  if (action === "authorized") return `por ${String(d.authorizedBy ?? "?")} até ${d.expiresAt ? formatSP(new Date(String(d.expiresAt))) : "?"}`;
  if (action === "updated") return [Array.isArray(d.changed) && d.changed.length ? `campos: ${(d.changed as string[]).join(", ")}` : "", d.authorizationReset ? "autorização zerada" : ""].filter(Boolean).join(" · ");
  if (action === "checked") return `${d.ok ? "ok" : "falhou"}${Array.isArray(d.ips) && d.ips.length ? ` · ${(d.ips as string[]).join(", ")}` : ""}${d.status ? ` · HTTP ${d.status}` : ""}${d.simulated ? " · simulação" : ""}`;
  if (action === "scan_started") return `perfil ${PROFILE_LABEL[d.profile as ScanProfile] ?? String(d.profile ?? "")}`;
  if (action === "migrated") return "autorização pendente de confirmação";
  return "";
}

export default async function TargetPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const t = await getSecurityService().targets.detail(id);
  if (!t) notFound();
  const isAdmin = user.role === "ADMIN";
  const auth = authorizationState(t);
  const internal = t.environment === "INTERNAL";
  const lastCheck = (t.lastCheck ?? null) as ConnectionCheck | null;

  const editValue: TargetEditorValue = {
    id: t.id,
    repositoryId: t.repositoryId ?? "",
    companyName: t.repository?.company?.name ?? "",
    kind: t.kind,
    value: t.kind === "URL" ? t.url : t.value || t.host,
    protocol: t.protocol === "http" ? "http" : "https",
    port: (t.protocol === "https" && t.port === 443) || (t.protocol === "http" && t.port === 80) ? "" : String(t.port),
    basePath: t.basePath,
    environment: t.environment,
    owner: t.owner,
    label: t.label,
    allowedTests: t.allowedTests as TestType[],
    includePaths: t.includePaths.join("\n"),
    excludePaths: t.excludePaths.join("\n"),
    allowSubdomains: t.allowSubdomains,
    allowedPorts: t.allowedPorts.join(", "),
    maxRps: String(t.maxRps),
    maxConcurrency: String(t.maxConcurrency),
    windowStart: t.windowStart ?? "",
    windowEnd: t.windowEnd ?? "",
    maxDurationMin: String(t.maxDurationMin),
    credentialRef: t.credentialRef ?? "",
  };

  return (
    <>
      <div className="mb-3 text-xs text-slate-500">
        <Link href="/seguranca" className="text-cyan-300 hover:underline">
          Segurança
        </Link>{" "}
        /{" "}
        <Link href="/seguranca/alvos" className="text-cyan-300 hover:underline">
          Alvos
        </Link>{" "}
        / alvo
      </div>
      <PageHeader
        title={t.label || t.value || t.host}
        subtitle={`${t.repository?.company?.name ?? "Empresa não informada"} · ${t.repository?.name ?? "—"} · ${TARGET_KIND_LABEL[t.kind]} · ${ENVIRONMENT_LABEL[t.environment]}`}
        actions={t.repositoryId && !t.archivedAt ? <RunTargetedScan targetId={t.id} repositoryId={t.repositoryId} /> : undefined}
      />
      <SecurityTabs active="alvos" />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <code className="break-all rounded-lg bg-navy-950/60 px-2 py-1 text-sm text-cyan-200">{t.url}</code>
        <AuthBadge state={auth.state} label={auth.label} />
        {internal && (t.internalConfirmedBy ? <Badge tone="border-emerald-400/40 text-emerald-300">interno confirmado por {t.internalConfirmedBy}</Badge> : <Badge tone="border-amber-400/40 text-amber-200">interno: falta confirmação do admin</Badge>)}
        {t.isDemo && <SimBadge />}
        {t.archivedAt && <Badge tone="border-rose-400/40 text-rose-200">arquivado em {formatSP(t.archivedAt)}</Badge>}
        {!t.enabled && !t.archivedAt && <Badge>desativado</Badge>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <SectionTitle>Autorização</SectionTitle>
          {t.authorizedBy ? (
            <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">Quem autorizou</dt>
              <dd className="text-slate-200">{t.authorizedBy}</dd>
              <dt className="text-slate-500">Data</dt>
              <dd className="text-slate-300">{t.authorizedAt ? formatSP(t.authorizedAt) : "—"}</dd>
              <dt className="text-slate-500">Validade</dt>
              <dd className="text-slate-300">{t.authorizationExpiresAt ? formatSP(t.authorizationExpiresAt) : "—"}</dd>
              {t.authorizationNote && (
                <>
                  <dt className="text-slate-500">Observação</dt>
                  <dd className="whitespace-pre-wrap text-slate-300">{t.authorizationNote}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="text-sm text-rose-200">
              Sem autorização registrada: nenhum teste dinâmico roda neste alvo. {t.authorizationNote && <span className="block pt-1 text-xs text-slate-400">{t.authorizationNote}</span>}
            </p>
          )}
          {!t.archivedAt && (
            <div className="mt-3 flex flex-wrap gap-2">
              <AuthorizeTarget id={t.id} internal={internal} renew={!!t.authorizedBy} />
              {internal && !t.internalConfirmedBy && isAdmin && <ConfirmInternal id={t.id} />}
            </div>
          )}
          {internal && !t.internalConfirmedBy && !isAdmin && <p className="mt-2 text-xs text-amber-200">Um administrador precisa confirmar este alvo interno.</p>}
        </Card>

        <Card>
          <SectionTitle>Conexão e DNS</SectionTitle>
          <div className="text-sm text-slate-300">
            IPs esperados: <span className="font-mono text-xs">{t.expectedIps.join(", ") || "—"}</span>
            <br />
            Últimos IPs: <span className="font-mono text-xs">{t.lastResolvedIps.join(", ") || "—"}</span>
            {t.lastResolvedAt && <span className="text-xs text-slate-500"> · resolvido em {formatSP(t.lastResolvedAt)}{t.lastResolvedSource ? ` (${t.lastResolvedSource})` : ""}</span>}
          </div>
          {lastCheck && (
            <div className="mt-2 text-xs text-slate-500">
              Último teste de conexão: {t.lastCheckedAt ? formatSP(t.lastCheckedAt) : "—"}
              <CheckResultView r={lastCheck} />
            </div>
          )}
          {!t.archivedAt && (
            <div className="mt-3">
              <CheckConnection id={t.id} />
            </div>
          )}
          <div className="label mb-1 mt-4">Histórico de DNS</div>
          {t.resolutions.length === 0 ? (
            <p className="text-xs text-slate-500">Nenhuma resolução registrada ainda.</p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {t.resolutions.map((r) => (
                <li key={r.id} className={`flex flex-wrap gap-x-3 ${r.changed ? "text-amber-200" : "text-slate-400"}`}>
                  <span className="tabular-nums text-slate-500">{formatSP(r.at)}</span>
                  <span className="font-mono">{r.ips.join(", ") || "sem resposta"}</span>
                  <span className="text-slate-500">{r.source}</span>
                  {r.changed && <span>mudança grande: {r.note}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <SectionTitle>Escopo e limites</SectionTitle>
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Testes liberados</dt>
            <dd className="text-slate-300">{t.allowedTests.map((x) => TEST_TYPE_LABEL[x as TestType] ?? x).join(" · ")}</dd>
            <dt className="text-slate-500">Caminhos incluídos</dt>
            <dd className="font-mono text-xs text-slate-300">{t.includePaths.join(", ") || `todo o caminho base (${t.basePath})`}</dd>
            <dt className="text-slate-500">Caminhos excluídos</dt>
            <dd className="font-mono text-xs text-slate-300">{t.excludePaths.join(", ") || "—"}</dd>
            <dt className="text-slate-500">Subdomínios</dt>
            <dd className="text-slate-300">{t.allowSubdomains ? "fazem parte do escopo" : "fora do escopo"}</dd>
            {t.allowedPorts.length > 0 && (
              <>
                <dt className="text-slate-500">Portas</dt>
                <dd className="font-mono text-xs text-slate-300">{t.allowedPorts.join(", ")}</dd>
              </>
            )}
            <dt className="text-slate-500">Limites</dt>
            <dd className="text-slate-300">
              {t.maxRps} req/s · {t.maxConcurrency} em paralelo · até {t.maxDurationMin} min · {t.windowStart ? `janela ${t.windowStart}–${t.windowEnd} (Brasília)` : "qualquer horário"}
            </dd>
            <dt className="text-slate-500">Credencial de teste</dt>
            <dd className="text-slate-300">{t.credentialRef ? <code className="text-xs">{t.credentialRef}</code> : "nenhuma"}{t.credentialRef && <span className="text-xs text-slate-500"> (referência; o valor fica só no servidor)</span>}</dd>
            <dt className="text-slate-500">Responsável</dt>
            <dd className="text-slate-300">{t.owner || "—"}</dd>
            <dt className="text-slate-500">Cadastrado por</dt>
            <dd className="text-slate-300">
              {t.createdBy} em {formatSP(t.createdAt)}
            </dd>
          </dl>
          {!t.archivedAt && (
            <div className="mt-3 flex flex-wrap gap-2">
              <EditTarget initial={editValue} isAdmin={isAdmin} />
              <TargetToggle id={t.id} enabled={t.enabled} />
              <ArchiveTarget id={t.id} />
            </div>
          )}
        </Card>

        <Card>
          <SectionTitle>Agendas e execuções</SectionTitle>
          {t.schedules.length === 0 ? (
            <p className="text-xs text-slate-500">Nenhuma agenda aponta para este alvo. Escolha o alvo de cada teste regular na Visão geral.</p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {t.schedules.map((s) => (
                <li key={s.id} className="flex flex-wrap gap-x-3">
                  <span className="text-slate-200">{FREQUENCY_LABEL[s.frequency as Frequency]}</span>
                  <span className="text-slate-500">{s.enabled ? `${describeSchedule({ ...s, frequency: s.frequency as Frequency })} · próxima ${formatSP(s.nextRunAt)}` : "desligada"}</span>
                  {s.pausedReason && <span className="text-amber-200">pausada: {s.pausedReason}</span>}
                </li>
              ))}
            </ul>
          )}
          <div className="label mb-1 mt-4">Últimas execuções</div>
          {t.scans.length === 0 ? (
            <p className="text-xs text-slate-500">Nenhuma execução neste alvo ainda.</p>
          ) : (
            <ul className="divide-y divide-white/[0.05] text-sm">
              {t.scans.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                  <ScanStatusBadge s={s.status} ai={s.aiStatus} />
                  <Link className="text-cyan-300 hover:underline" href={`/seguranca/varreduras/${s.id}`}>
                    {scanKindLabel(s.kind)} · {PROFILE_LABEL[s.profile as ScanProfile] ?? s.profile}
                  </Link>
                  {s.isSimulated && <SimBadge />}
                  <span className="text-xs text-slate-500">{formatSP(s.startedAt)}</span>
                  {s.status !== "RUNNING" && (
                    <a className="ml-auto text-xs text-cyan-300 hover:underline" href={`/api/security/scans/${s.id}/report.pdf`}>
                      PDF
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-4">
        <SectionTitle>Auditoria</SectionTitle>
        <ul className="grid gap-1 text-xs">
          {t.audits.map((a) => (
            <li key={a.id} className="flex flex-wrap gap-x-3">
              <span className="tabular-nums text-slate-500">{formatSP(a.at)}</span>
              <span className="text-slate-300">{a.by}</span>
              <span className="text-slate-200">{AUDIT_LABEL[a.action] ?? a.action}</span>
              <span className="text-slate-500">{auditDetail(a.action, (a.detail ?? {}) as Record<string, unknown>)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
