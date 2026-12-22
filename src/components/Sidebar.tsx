"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "./Logo";

const NAV = [
  { href: "/", label: "Dashboard", icon: "◆" },
  { href: "/equipe", label: "Organograma", icon: "◎" },
  { href: "/missoes", label: "Missões", icon: "➤" },
  { href: "/tarefas", label: "Quadro de tarefas", icon: "▦" },
  { href: "/aprovacoes", label: "Aprovações", icon: "✓" },
  { href: "/atividade", label: "Atividade", icon: "≡" },
];

export function Sidebar({ pendingApprovals }: { pendingApprovals: number }) {
  const path = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-white/[0.06] bg-navy-950/80 px-4 py-6 lg:flex">
      <div className="px-2">
        <Logo />
      </div>
      <Link href="/missoes/nova" className="btn-primary mx-2 mt-8">
        + Nova missão
      </Link>
      <nav className="mt-6 flex flex-col gap-1">
        {NAV.map((item) => {
          const active = item.href === "/" ? path === "/" : path.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                active
                  ? "bg-gradient-to-r from-cyan-400/15 to-violet-400/10 text-white shadow-glow"
                  : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
              }`}
            >
              <span className={`w-4 text-center ${active ? "text-cyan-300" : "text-slate-500"}`}>{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.href === "/aprovacoes" && pendingApprovals > 0 && (
                <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                  {pendingApprovals}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto px-2 text-[11px] text-slate-600">v0.1 · MVP</div>
    </aside>
  );
}

export function MobileNav() {
  return (
    <nav className="flex gap-2 overflow-x-auto border-b border-white/[0.06] px-4 py-3 lg:hidden">
      {NAV.map((i) => (
        <Link key={i.href} href={i.href} className="whitespace-nowrap rounded-lg bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300">
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
