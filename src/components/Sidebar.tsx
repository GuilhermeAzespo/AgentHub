"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Logo, LogoIcon } from "./Logo";
import { DropdownMenu } from "./form/DropdownMenu";

const NAV = [
  { href: "/escritorio", label: "Escritório", icon: "▣" },
  { href: "/", label: "Dashboard", icon: "◆" },
  { href: "/equipe", label: "Organograma", icon: "◎" },
  { href: "/missoes", label: "Missões", icon: "➤" },
  { href: "/tarefas", label: "Quadro de tarefas", icon: "▦" },
  { href: "/entregas", label: "Entregas", icon: "⧉" },
  { href: "/repositorios", label: "Repositórios", icon: "⌥" },
  { href: "/seguranca", label: "Segurança", icon: "⛨" },
  { href: "/aprovacoes", label: "Aprovações", icon: "✓" },
  { href: "/performance", label: "Performance", icon: "◔" },
  { href: "/atividade", label: "Atividade", icon: "≡" },
  { href: "/configuracoes/ia", label: "Provedores de IA", icon: "⚙" },
  { href: "/configuracoes/mcp", label: "Acesso MCP", icon: "⇄" },
  { href: "/configuracoes/workers", label: "Workers e fila", icon: "⧉" },
];

type UserInfo = { name: string; email: string };

function useLogout() {
  const router = useRouter();
  return async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    router.replace("/login");
    router.refresh();
  };
}

function UserMenu({ user, compact = false }: { user: UserInfo; compact?: boolean }) {
  const logout = useLogout();
  const initials = user.name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
  return (
    <DropdownMenu
      label={`Conta de ${user.name}`}
      className={`flex items-center gap-2.5 rounded-xl text-left transition hover:bg-white/[0.05] ${compact ? "p-1" : "w-full px-2 py-2"}`}
      header={
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-white">{user.name}</div>
          <div className="truncate text-xs text-slate-500">{user.email}</div>
        </div>
      }
      items={[{ label: "Sair", onSelect: logout, danger: true, icon: <span aria-hidden>⎋</span> }]}
      trigger={
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400 to-violet-400 text-xs font-bold text-navy-950">
            {initials}
          </span>
          {!compact && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-200">{user.name}</span>
              <span className="block truncate text-[11px] text-slate-500">{user.email}</span>
            </span>
          )}
        </>
      }
    />
  );
}

export function Sidebar({
  pendingApprovals,
  deliveries = 0,
  securityAlerts = 0,
  user,
}: {
  pendingApprovals: number;
  deliveries?: number;
  securityAlerts?: number;
  user: UserInfo;
}) {
  const path = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r border-white/[0.06] bg-navy-950/80 px-4 py-6 lg:flex">
      <div className="px-1">
        <Logo />
      </div>
      <Link href="/missoes/nova" className="btn-primary mx-2 mt-8">
        + Nova missão
      </Link>
      <nav className="mt-6 flex flex-col gap-1" aria-label="Navegação principal">
        {NAV.map((item) => {
          const active = item.href === "/" ? path === "/" : path.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                active
                  ? "bg-gradient-to-r from-cyan-400/15 to-violet-400/10 text-white shadow-glow"
                  : "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
              }`}
            >
              <span className={`w-4 text-center ${active ? "text-cyan-300" : "text-slate-500"}`} aria-hidden>{item.icon}</span>
              <span className="flex-1">{item.label}</span>
              {item.href === "/aprovacoes" && pendingApprovals > 0 && (
                <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                  {pendingApprovals}
                </span>
              )}
              {item.href === "/seguranca" && securityAlerts > 0 && (
                <span className="rounded-full bg-rose-400/20 px-2 py-0.5 text-[11px] font-bold text-rose-200" title="Avisos de segurança não vistos">
                  {securityAlerts}
                </span>
              )}
              {item.href === "/entregas" && deliveries > 0 && (
                <span
                  className="rounded-full bg-violet-400/20 px-2 py-0.5 text-[11px] font-bold text-violet-200"
                  title="Entregas aguardando revisão ou sua aprovação"
                >
                  {deliveries}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <div className="mt-auto border-t border-white/[0.06] pt-3">
        <UserMenu user={user} />
        <div className="mt-2 px-2 text-[11px] text-slate-600">v0.2 · MVP</div>
      </div>
    </aside>
  );
}

export function MobileNav({ user }: { user: UserInfo }) {
  return (
    <div className="border-b border-white/[0.06] lg:hidden">
      <div className="flex items-center justify-between px-4 pt-3">
        <Link href="/escritorio" className="flex items-center gap-2 font-display font-bold text-white">
          <LogoIcon size={30} />
          <span>
            Agent<span className="text-gradient">Hub</span>
          </span>
        </Link>
        <UserMenu user={user} compact />
      </div>
      <nav className="flex gap-2 overflow-x-auto px-4 py-3" aria-label="Navegação principal">
        {NAV.map((i) => (
          <Link key={i.href} href={i.href} className="whitespace-nowrap rounded-lg bg-white/[0.04] px-3 py-1.5 text-xs text-slate-300">
            {i.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
