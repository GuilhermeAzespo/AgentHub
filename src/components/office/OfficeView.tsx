"use client";
// Tela do escritório virtual: resumo da empresa, cena (desktop) ou cards
// (telas menores) e painel lateral do agente. Os dados vêm de /api/office.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { formatHHMM, PHASE_LABEL, phaseAt, type DayPhase } from "@/office/daycycle";
import { SCENE_H, SCENE_W } from "@/office/geometry";
import { AgentPanel } from "./AgentPanel";
import { useDayClock } from "./useDayClock";
import { CharacterCanvas } from "./CharacterCanvas";
import { OfficeScene } from "./OfficeScene";
import { FLOW_LEGEND, VISUAL_LABEL, VISUAL_TONE } from "./visual-labels";

const money = (n: number) => `US$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.01 ? 5 : 2 })}`;

function useOfficeSnapshot(initial: OfficeSnapshot) {
  const [snap, setSnap] = useState(initial);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let ctrl: AbortController | null = null;
    let stopped = false;
    const busy = (s: OfficeSnapshot) => s.missions.length > 0 || s.summary.working > 0;
    let current = initial;

    const poll = async () => {
      if (stopped) return;
      if (document.hidden) {
        timer = setTimeout(poll, 2000);
        return;
      }
      ctrl = new AbortController();
      try {
        const res = await fetch("/api/office", { cache: "no-store", signal: ctrl.signal });
        if (res.status === 401) {
          window.location.href = "/login?next=/escritorio";
          return;
        }
        if (res.ok) {
          current = (await res.json()) as OfficeSnapshot;
          setSnap(current);
          setStale(false);
        } else setStale(true);
      } catch {
        if (!stopped) setStale(true);
      }
      timer = setTimeout(poll, busy(current) ? 1200 : 4000);
    };
    timer = setTimeout(poll, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
      ctrl?.abort();
    };
  }, [initial]);
  return { snap, stale };
}

export function OfficeView({ initial }: { initial: OfficeSnapshot }) {
  const { snap, stale } = useOfficeSnapshot(initial);
  const clock = useDayClock();
  const [selected, setSelected] = useState<string | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);

  // Escala inteira (pixels nítidos). No desktop, a cena ocupa exatamente o resto
  // da tela (largura E altura), sem rolagem; se nem a escala 2 couber, ou em
  // telas pequenas, vira grade de cards com rolagem normal.
  const boxRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<() => void>(() => {});
  const [fit, setFit] = useState<{ scale: number; height: number | null }>({ scale: 0, height: null });
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const byWidth = Math.floor((el.clientWidth - padX) / SCENE_W);
      if (window.innerWidth < 1024) {
        setFit({ scale: Math.min(4, byWidth), height: null });
        return;
      }
      // Altura livre: da posição do quadro (no documento) até o fim da tela,
      // descontando o padding inferior do <main>. Não depende da altura do
      // próprio quadro, então não oscila.
      const main = el.closest("main");
      const mainPadBottom = main ? parseFloat(getComputedStyle(main).paddingBottom) : 0;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const height = Math.floor(window.innerHeight - top - mainPadBottom);
      const scale = Math.min(4, byWidth, Math.floor((height - padY) / SCENE_H));
      setFit(scale >= 2 ? { scale, height } : { scale, height: null });
    };
    measureRef.current = measure;
    measure();
    document.fonts?.ready.then(measure).catch(() => {});
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const { scale } = fit;
  const fixed = fit.height != null;
  // O cabeçalho pode mudar de altura (troca de modo, aviso de conexão): mede de novo.
  useEffect(() => {
    measureRef.current();
  }, [fixed, stale, snap.isMock]);

  const select = useCallback((id: string, trigger: HTMLElement | null) => {
    triggerRef.current = trigger;
    setSelected(id);
  }, []);
  const close = useCallback(() => {
    setSelected(null);
    triggerRef.current?.focus();
  }, []);

  const agent = selected ? snap.agents.find((a) => a.id === selected) : undefined;
  const s = snap.summary;
  const mission = snap.missions[0];

  // Situação da missão: uma linha discreta sob o título (não ocupa a cena).
  const missionLine = mission ? (
    <Link href={`/missoes/${mission.id}`} className="flex min-w-0 items-center gap-1.5 text-slate-300 hover:text-white">
      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-cyan-400" />
      <span className="truncate">
        <strong className="font-semibold text-white">{mission.title}</strong> · {Math.round(mission.progress * 100)}%
      </span>
    </Link>
  ) : (
    <span className="text-slate-500">Nenhuma missão em andamento</span>
  );

  // Legenda: aparece sozinha só quando há linhas ativas na cena; senão fica recolhida.
  const hasFlows = snap.flows.length > 0;
  const showLegend = hasFlows || legendOpen;
  const legend = (
    <span className="flex items-center gap-2">
      {!hasFlows && (
        <button
          type="button"
          onClick={() => setLegendOpen((o) => !o)}
          aria-expanded={legendOpen}
          className="rounded-full border border-white/10 bg-navy-950/80 px-2.5 py-0.5 text-[11px] text-slate-400 hover:text-white"
        >
          Legenda
        </button>
      )}
      {showLegend && (
        <span className="flex flex-wrap gap-3 rounded-full bg-navy-950/80 px-2.5 py-1 text-[11px] text-slate-400" aria-label="Legenda das linhas da rede">
          {FLOW_LEGEND.map((l) => (
            <span key={l.kind} className="flex items-center gap-1.5">
              <span className={`h-1.5 w-3 rounded-full ${l.color}`} /> {l.label}
            </span>
          ))}
        </span>
      )}
    </span>
  );

  // Relógio da fase do dia + selo de simulação, pequenos.
  const status = (
    <span className="flex flex-wrap items-center gap-1.5">
      {clock.ready && <PhaseClock minutes={clock.minutes} forced={clock.forced} />}
      {snap.isMock && (
        <span
          className="whitespace-nowrap rounded-full border border-amber-400/30 bg-navy-950/80 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300"
          title="Respostas, ferramentas e custos simulados pelo MockProvider"
        >
          SIMULAÇÃO
        </span>
      )}
      {!snap.isMock && snap.providerLabel && (
        <span
          className="whitespace-nowrap rounded-full border border-emerald-400/30 bg-navy-950/80 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300"
          title="Agentes usando modelos reais (perfil de Provedores de IA)"
        >
          {snap.providerLabel}
        </span>
      )}
    </span>
  );

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold leading-tight tracking-tight text-white">Escritório virtual</h1>
          <div className="mt-0.5 max-w-[320px] text-xs">{missionLine}</div>
        </div>
        <div className="card flex min-w-[min(100%,520px)] flex-1 flex-wrap divide-x divide-white/[0.06] overflow-hidden">
          <Stat label="Trabalhando agora" value={`${s.working}/${snap.agents.length}`} live={s.working > 0} />
          <Stat label="Missões ativas" value={String(s.activeMissions)} href="/missoes" />
          <Stat label="Aprovações pendentes" value={String(s.pendingApprovals)} href="/aprovacoes" warn={s.pendingApprovals > 0} />
          <Stat label={`Custo do dia${snap.isMock ? " (simulado)" : ""}`} value={money(s.costTodayUsd)} />
        </div>
        <div className="flex items-center gap-3">
          {stale && <span className="text-xs text-rose-300">sem conexão — tentando de novo…</span>}
          <Link href="/missoes/nova" className="btn-primary whitespace-nowrap">+ Nova missão</Link>
        </div>
      </div>

      {!fixed && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs text-slate-400">
          {status}
          {legend}
        </div>
      )}

      <div
        ref={boxRef}
        className={`card relative overflow-hidden p-2 ${fixed ? "flex items-center justify-center" : "sm:p-3"}`}
        style={fixed ? { height: fit.height! } : undefined}
      >
        {fixed && <div className="absolute left-3 top-3 z-20">{legend}</div>}
        {fixed && <div className="absolute right-3 top-3 z-20">{status}</div>}
        {scale >= 2 ? (
          <OfficeScene snapshot={snap} scale={scale} onSelect={select} selectedId={selected} minutes={clock.minutes} />
        ) : scale > 0 ? (
          <OfficeCards snap={snap} onSelect={select} />
        ) : (
          <div className="h-64" />
        )}
      </div>

      {agent && <AgentPanel agent={agent} visual={snap.visuals[agent.id]} isMock={snap.isMock} onClose={close} />}
    </>
  );
}

/** Um segmento da faixa de indicadores (rótulo quebra linha em vez de cortar). */
function Stat({ label, value, href, live, warn }: { label: string; value: string; href?: string; live?: boolean; warn?: boolean }) {
  const body = (
    <div className={`flex h-full min-w-[120px] flex-1 items-center justify-between gap-3 px-3 py-1.5 ${warn ? "bg-amber-400/[0.06]" : ""}`}>
      <span className="label flex items-center gap-1.5 text-[10px] leading-tight tracking-[0.06em]">
        {label}
        {live && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-cyan-400" />}
      </span>
      <span className={`whitespace-nowrap font-display text-base font-bold ${warn ? "text-amber-300" : "text-white"}`}>{value}</span>
    </div>
  );
  return href ? (
    <Link href={href} className="flex min-w-[120px] flex-1 transition hover:bg-white/[0.03]">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Relógio local com o ícone e o nome da fase do dia. */
function PhaseClock({ minutes, forced }: { minutes: number; forced: boolean }) {
  const phase = phaseAt(minutes);
  return (
    <span
      className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-navy-950/80 px-2 py-0.5 text-[11px] text-slate-200"
      title={forced ? "Hora simulada pelo parâmetro ?hora= da URL" : "Hora local do seu computador"}
    >
      <PhaseIcon phase={phase} />
      <span className="font-mono font-semibold tabular-nums text-white">{formatHHMM(minutes)}</span>
      <span className="text-slate-400">{PHASE_LABEL[phase]}</span>
      {forced && <span className="rounded bg-violet-400/15 px-1.5 text-[10px] font-semibold text-violet-300">hora simulada</span>}
    </span>
  );
}

/** Ícones pixel (SVG em grade) para sol, sol baixo e lua. */
function PhaseIcon({ phase }: { phase: DayPhase }) {
  const common = { width: 14, height: 14, viewBox: "0 0 7 7", shapeRendering: "crispEdges" as const, "aria-hidden": true };
  if (phase === "night") {
    return (
      <svg {...common} className="text-indigo-200">
        <path fill="currentColor" d="M2 0h3v1H3v1H2v3h1v1h2v1H2V6H1V5H0V2h1V1h1z" />
      </svg>
    );
  }
  if (phase === "dawn" || phase === "dusk") {
    return (
      <svg {...common} className="text-orange-300">
        <path fill="currentColor" d="M2 2h3v1h1v2H1V3h1zM0 6h7v1H0zM3 0h1v1H3zM0 3h1v1H0zM6 3h1v1H6z" />
      </svg>
    );
  }
  return (
    <svg {...common} className={phase === "afternoon" ? "text-amber-300" : "text-yellow-200"}>
      <path fill="currentColor" d="M2 1h3v1h1v3H5v1H2V5H1V2h1zM3 0h1v1H3zM3 6h1v1H3zM0 3h1v1H0zM6 3h1v1H6z" />
    </svg>
  );
}

/** Versão para telas menores: grade de cards mantendo personagem, status e tarefa. */
function OfficeCards({ snap, onSelect }: { snap: OfficeSnapshot; onSelect: (id: string, el: HTMLElement | null) => void }) {
  return (
    <ul className="grid gap-3 p-1 sm:grid-cols-2">
      {snap.agents.map((a) => {
        const v = snap.visuals[a.id];
        const visual = v?.visual ?? "idle";
        const tone = VISUAL_TONE[visual];
        return (
          <li key={a.id}>
            <button
              type="button"
              onClick={(e) => onSelect(a.id, e.currentTarget)}
              aria-label={`${a.name}, ${a.role}. ${VISUAL_LABEL[visual]}${v?.taskTitle ? `: ${v.taskTitle}` : ""}`}
              className={`flex w-full items-center gap-3 rounded-xl border bg-navy-950/60 p-3 text-left transition hover:border-cyan-400/40 ${tone.bubble}`}
            >
              <span className="rounded-lg border border-white/10 bg-navy-900" style={{ borderColor: `${a.department.color}55` }}>
                <CharacterCanvas slug={a.slug} color={a.color} visual={visual} scale={2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="font-display font-bold text-white">{a.name}</span>
                  <span className={`h-2 w-2 rounded-full ${tone.dot}`} aria-hidden />
                  <span className="text-[11px] text-slate-400">{VISUAL_LABEL[visual]}</span>
                </span>
                <span className="block text-xs text-slate-500">{a.role}</span>
                <span className={`mt-1 line-clamp-2 block text-xs ${tone.text}`}>{v?.bubble}</span>
                {v?.progress != null && (
                  <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-white/10">
                    <span className={`block h-full rounded-full bg-gradient-to-r ${tone.bar}`} style={{ width: `${Math.round(v.progress * 100)}%` }} />
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
