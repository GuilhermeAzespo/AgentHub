import { requireUser } from "@/auth/guard";
import { PageHeader } from "@/components/ui";
import { LlmSettingsPanel, type PanelData } from "@/components/llm/LlmSettingsPanel";
import { prisma } from "@/persistence/db";
import { ALL_PROVIDERS, PROVIDERS, ROUTE_GROUP_LABEL } from "@/providers/catalog";
import { currentLlmConfig, resolveProfile } from "@/providers/settings";
import { providerStatus } from "@/providers";
import { providerDiagnostic } from "@/providers/diagnosis-view";
import { ensureLlmSettings, keySources } from "@/lib/llm-server";
import { quotaUsageToday } from "@/lib/llm-jobs";

export const dynamic = "force-dynamic";

export default async function ProvidersPage() {
  const user = await requireUser();
  await ensureLlmSettings(true);
  const cfg = currentLlmConfig();
  const r = resolveProfile(cfg);
  const status = providerStatus();
  const since = new Date(Date.now() - 24 * 3600_000);
  const [sources, health, agents, recent, today] = await Promise.all([
    keySources(),
    prisma.providerHealth.findMany(),
    prisma.agent.findMany({ orderBy: { order: "asc" }, select: { slug: true, name: true, role: true } }),
    prisma.llmCall.groupBy({ by: ["provider", "status", "errorKind", "errorCause"], where: { createdAt: { gte: since }, purpose: { not: "benchmark" } }, _count: { _all: true }, _sum: { inputTokens: true, outputTokens: true } }),
    quotaUsageToday(),
  ]);

  const data: PanelData = {
    isAdmin: user.role === "ADMIN",
    requested: cfg.requestedProfile,
    effective: r.profile,
    note: r.note,
    label: status.label,
    allowPaid: cfg.allowPaid,
    paidBlockers: r.paidBlockers,
    paidApproval: cfg.paidApproval,
    paidBudget: cfg.paidBudgetUsdPerMission,
    providers: ALL_PROVIDERS.map((id) => {
      const def = PROVIDERS[id];
      const h = health.find((x) => x.provider === id);
      const rows = recent.filter((x) => x.provider === id);
      const sum = (f: (x: (typeof rows)[number]) => boolean) => rows.filter(f).reduce((a, x) => a + x._count._all, 0);
      return {
        id,
        name: def.name,
        kind: def.kind,
        keyUrl: def.keyUrl,
        keyEnv: def.keyEnv,
        dataUseOnFree: def.dataUseOnFree,
        keySource: sources[id],
        health: h
          ? {
              status: h.status,
              lastCheckAt: h.lastCheckAt?.toISOString() ?? null,
              lastOkAt: h.lastOkAt?.toISOString() ?? null,
              lastError: h.lastError,
              cooldownUntil: h.cooldownUntil?.toISOString() ?? null,
              models: (h.models as Record<string, boolean> | null) ?? null,
            }
          : null,
        models: cfg.models[id],
        defaults: def.defaults,
        rate: cfg.rates[id],
        budget:
          def.kind === "free" && cfg.dailyCalls[id] > 0
            ? {
                limit: cfg.dailyCalls[id],
                reservePct: cfg.reservePct,
                generalCap: Math.floor(cfg.dailyCalls[id] * (1 - cfg.reservePct / 100)),
                byClass: today[id] ?? { security: 0, approval: 0, general: 0 },
              }
            : null,
        diagnostic: providerDiagnostic(
          h ?? null,
          rows.map((x) => ({ status: x.status, errorCause: x.errorCause, errorKind: x.errorKind, count: x._count._all, inputTokens: x._sum.inputTokens ?? 0, outputTokens: x._sum.outputTokens ?? 0 })),
          !!sources[id],
        ),
        recent: {
          calls: sum((x) => x.status === "SUCCESS" || x.status === "ERROR"),
          ok: sum((x) => x.status === "SUCCESS"),
          quota: sum((x) => x.errorKind === "quota"),
          errors: sum((x) => x.status === "ERROR"),
        },
      };
    }),
    agents: agents.map((a) => ({
      slug: a.slug,
      name: a.name,
      role: a.role,
      group: ROUTE_GROUP_LABEL[a.slug] ?? "geral",
      chain: (cfg.routing[a.slug] ?? cfg.routing.default ?? []).map((e) => [e.provider, e.tier] as [string, "main" | "fast"]),
      paid: cfg.paidRouting[a.slug] ?? null,
    })),
    ceilings: cfg.ceilings,
    maxInputChars: cfg.maxInputChars,
    callTimeoutMs: cfg.callTimeoutMs,
    prices: cfg.prices,
  };

  return (
    <div>
      <PageHeader
        title="Provedores de IA"
        subtitle="Escolha o perfil, cole as chaves e defina o modelo de cada agente. Gratuito por padrão; pago só com decisão explícita. As chaves ficam cifradas no servidor e nunca voltam para o navegador."
      />
      <LlmSettingsPanel data={data} />
    </div>
  );
}
