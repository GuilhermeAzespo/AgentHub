// Logo do AgentHub: núcleo central conectado a nós de agentes.
export function LogoMark({ size = 36 }: { size?: number }) {
  const nodes = Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    return { x: 24 + Math.cos(a) * 17, y: 24 + Math.sin(a) * 17 };
  });
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <defs>
        <linearGradient id="ah-core" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#a78bfa" />
        </linearGradient>
      </defs>
      {nodes.map((n, i) => (
        <line key={`l${i}`} x1="24" y1="24" x2={n.x} y2={n.y} stroke="url(#ah-core)" strokeOpacity="0.55" strokeWidth="1.5" />
      ))}
      {nodes.map((n, i) => (
        <circle key={`n${i}`} cx={n.x} cy={n.y} r="3.4" fill={i % 2 ? "#a78bfa" : "#22d3ee"} />
      ))}
      <circle cx="24" cy="24" r="8" fill="url(#ah-core)" />
      <circle cx="24" cy="24" r="3.2" fill="#050a18" />
    </svg>
  );
}

export function Logo() {
  return (
    <div className="flex items-center gap-3">
      <LogoMark />
      <div className="leading-tight">
        <div className="font-display text-lg font-bold tracking-tight text-white">
          Agent<span className="text-gradient">Hub</span>
        </div>
        <div className="text-[10px] uppercase tracking-[0.2em] text-slate-500">Corporação de agentes</div>
      </div>
    </div>
  );
}
