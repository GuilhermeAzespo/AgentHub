"use client";
// Tela do escritório virtual: resumo da empresa, cena (desktop) ou cards
// (telas menores) e painel lateral do agente. Os dados vêm de /api/office.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { SCENE_W } from "@/office/geometry";
import { AgentPanel } from "./AgentPanel";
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
  const [selected, setSelected] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  // Escala inteira que cabe na largura disponível; < 2 vira grade de cards.
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale(Math.min(4, Math.floor(e.contentRect.width / SCENE_W))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-white">Escritório virtual</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-400">
            Cada agente na sua sala, no seu computador. O que você vê aqui vem do estado real de agentes, tarefas e execuções.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {snap.isMock && (
            <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-300">
              SIMULAÇÃO · MockProvider
            </span>
          )}
          {stale && <span className="text-xs text-rose-300">sem conexão — tentando de novo…</span>}
          <Link href="/missoes/nova" className="btn-primary">+ Nova missão</Link>
        </div>
      </div>

      <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Trabalhando agora" value={`${s.working}/${snap.agents.length}`} accent="from-cyan-400" live={s.working > 0} />
        <Kpi label="Missões ativas" value={String(s.activeMissions)} accent="from-violet-400" href="/missoes" />
        <Kpi label="Aprovações pendentes" value={String(s.pendingApprovals)} accent="from-amber-400" href="/aprovacoes" warn={s.pendingApprovals > 0} />
        <Kpi label={`Custo do dia${snap.isMock ? " (simulado)" : ""}`} value={money(s.costTodayUsd)} accent="from-emerald-400" />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
        {mission ? (
          <Link href={`/missoes/${mission.id}`} className="flex items-center gap-2 text-slate-300 hover:text-white">
            <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-400" />
            Missão em andamento: <strong className="text-white">{mission.title}</strong> · {Math.round(mission.progress * 100)}%
          </Link>
        ) : (
          <span>Nenhuma missão em andamento — a equipe está aguardando.</span>
        )}
        <span className="ml-auto flex flex-wrap gap-3" aria-label="Legenda das linhas da rede">
          {FLOW_LEGEND.map((l) => (
            <span key={l.kind} className="flex items-center gap-1.5">
              <span className={`h-1.5 w-3 rounded-full ${l.color}`} /> {l.label}
            </span>
          ))}
        </span>
      </div>

      <div ref={boxRef} className="card overflow-hidden p-2 sm:p-3">
        {scale >= 2 ? (
          <OfficeScene snapshot={snap} scale={scale} onSelect={select} selectedId={selected} />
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

function Kpi({ label, value, accent, href, live, warn }: { label: string; value: string; accent: string; href?: string; live?: boolean; warn?: boolean }) {
  const body = (
    <div className={`card relative overflow-hidden px-4 py-3.5 ${warn ? "border-amber-400/30" : ""}`}>
      <div className={`absolute inset-x-0 top-0 h-px bg-gradient-to-r ${accent} to-transparent`} />
      <div className="label flex items-center gap-2">
        {label}
        {live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />}
      </div>
      <div className="mt-1.5 font-display text-2xl font-bold text-white">{value}</div>
    </div>
  );
  return href ? (
    <Link href={href} className="block transition hover:opacity-90">
      {body}
    </Link>
  ) : (
    body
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
