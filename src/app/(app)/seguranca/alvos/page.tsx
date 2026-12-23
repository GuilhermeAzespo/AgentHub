import Link from "next/link";
import { requireUser } from "@/auth/guard";
import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { AuthBadge, SecurityTabs, SimBadge } from "@/components/security/bits";
import { CheckConnection, CompanyMissing, DemoTargetButton, NewTarget, RunTargetedScan, TargetIps } from "@/components/security/TargetActions";
import { getSecurityService } from "@/lib/runtime";
import { prisma } from "@/persistence/db";
import { formatSP } from "@/security/schedule";
import { simulationMode } from "@/security/runner";
import { authorizationState, ENVIRONMENT_LABEL, TARGET_KIND_LABEL } from "@/security/target";
import { targetSnapshot } from "@/security/targets";

export const dynamic = "force-dynamic";

export default async function TargetsPage({ searchParams }: { searchParams: Promise<{ projeto?: string }> }) {
  const user = await requireUser();
  const q = await searchParams;
  const sec = getSecurityService();
  const [targets, repos, simulate] = await Promise.all([
    sec.targets.list(),
    prisma.repository.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, isDemo: true, company: { select: { name: true } } } }),
    simulationMode(),
  ]);
  const projects = repos.map((r) => ({ id: r.id, name: r.name, company: r.company?.name ?? null }));
  const hasDemoTarget = targets.some((t) => t.isDemo);

  // Agrupa por empresa → projeto.
  const groups = new Map<string, { company: string; companyMissing: boolean; isDemo: boolean; project: string; repoId: string; items: typeof targets }>();
  for (const t of targets) {
    const key = t.repositoryId ?? "-";
    const g = groups.get(key) ?? { company: t.repository?.company?.name ?? "Empresa não informada", companyMissing: !t.repository?.company, isDemo: !!t.repository?.isDemo, project: t.repository?.name ?? "—", repoId: key, items: [] };
    g.items.push(t);
    groups.set(key, g);
  }

  return (
    <>
      <PageHeader
        title="Segurança"
        subtitle="Alvos: o que pode ser testado (DNS/FQDN, IP ou URL), por quem foi autorizado, até quando, com qual escopo e limites. Sem autorização válida, nenhum teste dinâmico roda."
        actions={simulate && !hasDemoTarget ? <DemoTargetButton /> : undefined}
      />
      <SecurityTabs active="alvos" />

      <div className="mb-6">
        <NewTarget projects={projects} isAdmin={user.role === "ADMIN"} defaultRepo={q.projeto} />
        {!projects.length && <p className="mt-2 text-xs text-slate-500">Conecte um repositório ou crie um projeto antes de cadastrar alvos.</p>}
      </div>

      {groups.size === 0 ? (
        <Empty>Nenhum alvo cadastrado. Cadastre o DNS, IP ou URL do sistema que pode ser testado, com a autorização do responsável.</Empty>
      ) : (
        <div className="grid gap-6">
          {[...groups.values()].map((g) => (
            <section key={g.repoId}>
              <h2 className="mb-2 text-sm text-slate-400">
                <span className="font-semibold text-slate-200">{g.company}</span> · {g.project}
              </h2>
              {g.companyMissing && !g.isDemo && g.repoId !== "-" && <CompanyMissing repoId={g.repoId} />}
              <div className="grid gap-3 xl:grid-cols-2">
                {g.items.map((t) => {
                  const auth = authorizationState(t);
                  const internalPending = t.environment === "INTERNAL" && !t.internalConfirmedBy;
                  const scheds = t.schedules.length;
                  return (
                    <Card key={t.id} className={!auth.valid || internalPending ? "border-rose-400/20" : ""}>
                      <div className="flex flex-wrap items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <Link href={`/seguranca/alvos/${t.id}`} className="block break-all font-mono text-sm text-cyan-200 hover:underline">
                            {t.url}
                          </Link>
                          <div className="mt-1 text-xs text-slate-500">
                            {t.label || t.value} · {TARGET_KIND_LABEL[t.kind]} · {ENVIRONMENT_LABEL[t.environment]}
                            {t.owner ? ` · responsável ${t.owner}` : ""}
                          </div>
                        </div>
                        {t.isDemo && <SimBadge />}
                        {!t.enabled && <Badge>desativado</Badge>}
                      </div>
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                        <AuthBadge state={auth.state} label={auth.label} />
                        {t.authorizationExpiresAt && <span className="text-slate-500">até {formatSP(t.authorizationExpiresAt)}</span>}
                        {internalPending && <Badge tone="border-amber-400/40 text-amber-200">interno: falta confirmação do admin</Badge>}
                      </div>
                      <div className="mt-2 text-xs text-slate-400">
                        <TargetIps view={targetSnapshot(t, { company: t.repository?.company?.name ?? null, project: t.repository?.name ?? null })} />
                        {t.lastCheckedAt && <span className="text-slate-500">última conexão {formatSP(t.lastCheckedAt)} · </span>}
                        <span className="text-slate-500">{scheds} agenda(s)</span>
                      </div>
                      <div className="mt-3 flex flex-wrap items-start gap-2 border-t border-white/[0.06] pt-3">
                        <CheckConnection id={t.id} />
                        {t.repositoryId && <RunTargetedScan targetId={t.id} repositoryId={t.repositoryId} label="Rodar checagem" compact />}
                        <Link href={`/seguranca/alvos/${t.id}`} className="btn-ghost !py-1.5 text-xs">
                          Detalhes, autorização e histórico
                        </Link>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
