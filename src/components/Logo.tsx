// Logo oficial do AgentHub (arquivos em public/brand, recortados da logo original).
// O PNG tem fundo escuro sólido; a classe brand-img (mix-blend-mode: screen) o
// funde com o fundo azul-marinho do tema.
/* eslint-disable @next/next/no-img-element */

export function LogoIcon({ size = 36, className = "" }: { size?: number; className?: string }) {
  return (
    <img src="/brand/agenthub-icon.png" alt="" width={size} height={size} className={`brand-img shrink-0 ${className}`} />
  );
}

export function LogoFull({ size = 320, className = "" }: { size?: number; className?: string }) {
  return (
    <img
      src="/brand/agenthub-logo.png"
      alt="AgentHub — Multi-agent orchestration"
      width={size}
      height={size}
      className={`brand-img ${className}`}
    />
  );
}

/** Ícone + nome, usado no topo das telas internas. */
export function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <LogoIcon size={40} />
      <div className="leading-tight">
        <div className="font-display text-lg font-bold tracking-tight text-white">
          Agent<span className="text-gradient">Hub</span>
        </div>
        <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Corporação de agentes</div>
      </div>
    </div>
  );
}
