import Link from "next/link";
import { MobileNav, Sidebar } from "@/components/Sidebar";
import { deliveriesNeedingAttention, pendingApprovalsCount } from "@/lib/queries";
import { providerInfo } from "@/lib/runtime";
import { ensureLlmSettings } from "@/lib/llm-server";
import { requireUser } from "@/auth/guard";
import { openSecurityAlertsCount } from "@/security/queries";

export const dynamic = "force-dynamic";

/** Área interna: exige sessão válida (senão redireciona para /login). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [pending, deliveries, securityAlerts] = await Promise.all([
    pendingApprovalsCount().catch(() => 0),
    deliveriesNeedingAttention(),
    openSecurityAlertsCount(),
    ensureLlmSettings(),
  ]);
  const provider = providerInfo();

  return (
    <div className="flex min-h-screen">
      <Sidebar pendingApprovals={pending} deliveries={deliveries} securityAlerts={securityAlerts} user={{ name: user.name, email: user.email }} />
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileNav user={{ name: user.name, email: user.email }} />
        {provider.isMock && (
          <div className="border-b border-amber-400/20 bg-amber-400/[0.07] px-6 py-2 text-xs text-amber-200">
            <strong className="font-semibold">Modo simulação (MockProvider):</strong> respostas dos agentes, ferramentas e
            custos são simulados. Nenhuma IA real é chamada e nenhuma ação externa é executada.{" "}
            {provider.note ?? "Perfil de simulação escolhido."}{" "}
            <Link href="/configuracoes/ia" className="font-semibold underline">
              Configurar provedores de IA
            </Link>
          </div>
        )}
        {!provider.isMock && provider.note && (
          <div className="border-b border-amber-400/20 bg-amber-400/[0.07] px-6 py-2 text-xs text-amber-200">{provider.note}</div>
        )}
        {provider.error && (
          <div className="border-b border-rose-400/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-200">
            <strong>Provedor de IA mal configurado:</strong> {provider.error}
          </div>
        )}
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-5 py-8 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
