import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/auth/session";
import { safeNextPath } from "@/auth/redirect";
import { LogoFull, LogoIcon } from "@/components/Logo";
import { LoginForm } from "@/components/LoginForm";

export const metadata: Metadata = { title: "Entrar" };
export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const user = await getSessionUser().catch(() => null);
  if (user) redirect(safeNextPath(next));

  return (
    <div className="relative min-h-screen overflow-hidden">
      {/* Rede hexagonal da marca como fundo, com brilho ciano/violeta */}
      <div aria-hidden className="pointer-events-none absolute -left-40 top-1/2 h-[900px] w-[900px] -translate-y-1/2 opacity-[0.07] blur-[1px]">
        <LogoIcon size={900} />
      </div>
      <div aria-hidden className="pointer-events-none absolute left-[18%] top-[30%] h-72 w-72 rounded-full bg-cyan-400/20 blur-[120px]" />
      <div aria-hidden className="pointer-events-none absolute bottom-[15%] left-[35%] h-72 w-72 rounded-full bg-violet-500/20 blur-[120px]" />

      <div className="relative mx-auto grid min-h-screen max-w-6xl items-center gap-10 px-6 py-10 lg:grid-cols-2 lg:gap-16">
        <section className="flex flex-col items-center text-center lg:items-start lg:text-left">
          <LogoFull size={300} className="-my-6 w-56 sm:w-72 lg:-ml-10 lg:w-80" />
          <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Sua corporação de <span className="text-gradient">agentes de IA</span>
          </h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-slate-400">
            Entregue uma missão ao Atlas. Ele monta o plano com a equipe, delega para pesquisa, engenharia, dados e
            operações, a Vera revisa cada entrega e você aprova tudo o que for sensível.
          </p>
          <ul className="mt-6 hidden gap-3 text-sm text-slate-300 sm:grid">
            {[
              ["9 agentes especializados", "cada um com cargo, sala e ferramentas próprias"],
              ["Aprovação humana", "nada sensível acontece sem você"],
              ["Tudo registrado", "quem fez o quê, quando e quanto custou"],
            ].map(([t, d]) => (
              <li key={t} className="flex items-start gap-3">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-gradient-to-br from-cyan-400 to-violet-400" />
                <span>
                  <strong className="font-semibold text-white">{t}</strong> <span className="text-slate-500">— {d}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="w-full">
          <div className="card mx-auto w-full max-w-md p-7 shadow-[0_30px_80px_-30px_rgba(34,211,238,0.25)] sm:p-9">
            <h2 className="font-display text-2xl font-bold text-white">Entrar</h2>
            <p className="mt-1 text-sm text-slate-400">Acesse o painel da sua corporação.</p>
            <LoginForm next={next} />
          </div>
          <p className="mt-6 text-center text-xs text-slate-600">AgentHub · acesso restrito</p>
        </section>
      </div>
    </div>
  );
}
