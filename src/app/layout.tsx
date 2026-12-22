import type { Metadata } from "next";
import "./globals.css";
import { MobileNav, Sidebar } from "@/components/Sidebar";
import { pendingApprovalsCount } from "@/lib/queries";
import { providerInfo } from "@/lib/runtime";

export const metadata: Metadata = {
  title: "AgentHub — Corporação de agentes de IA",
  description: "Orquestrador de agentes de IA organizado como uma corporação.",
  icons: { icon: "/icon.svg" },
};

export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const pending = await pendingApprovalsCount().catch(() => 0);
  const provider = providerInfo();

  return (
    <html lang="pt-BR">
      <body className="min-h-screen font-sans">
        <div className="flex min-h-screen">
          <Sidebar pendingApprovals={pending} />
          <div className="flex min-w-0 flex-1 flex-col">
            <MobileNav />
            {provider.isMock && (
              <div className="border-b border-amber-400/20 bg-amber-400/[0.07] px-6 py-2 text-xs text-amber-200">
                <strong className="font-semibold">Modo simulação (MockProvider):</strong> respostas dos agentes, ferramentas e
                custos são simulados. Nenhuma IA real é chamada e nenhuma ação externa é executada. Configure{" "}
                <code className="rounded bg-black/30 px-1">LLM_PROVIDER</code> para usar um provedor real.
              </div>
            )}
            {provider.error && (
              <div className="border-b border-rose-400/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-200">
                <strong>Provedor de IA mal configurado:</strong> {provider.error}
              </div>
            )}
            <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-8 lg:px-10">{children}</main>
          </div>
        </div>
      </body>
    </html>
  );
}
