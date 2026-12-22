"use client";
// Cena isométrica do escritório: canvas pixel art (escala inteira) + camada
// HTML com plaquinhas e balões (texto legível e acessível por teclado).
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { lightAt } from "@/office/daycycle";
import { assignRooms, SCENE_H, SCENE_W, unproject, insideRect } from "@/office/geometry";
import { bubbleSize, layoutLabels, plaqueSize, showsBubble, type Rect } from "@/office/labels";
import { OfficeLife, type ActorView } from "@/office/life";
import { OfficeRenderer, type SceneAgent } from "@/office/render";
import { appearanceFor } from "@/office/sprites";
import type { Visual } from "@/office/state";
import { subscribeFrame, usePrefersReducedMotion } from "./ticker";
import { VISUAL_LABEL, VISUAL_TONE } from "./visual-labels";

export function OfficeScene({
  snapshot,
  scale,
  onSelect,
  selectedId,
  minutes,
}: {
  snapshot: OfficeSnapshot;
  scale: number;
  onSelect: (agentId: string, trigger: HTMLElement | null) => void;
  selectedId: string | null;
  /** hora local do usuário (minutos desde 00:00) para o ciclo do dia */
  minutes: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();

  // Layout das salas e aparência só mudam se a equipe mudar.
  const teamKey = snapshot.agents.map((a) => `${a.id}:${a.slug}:${a.department.slug}:${a.color}:${a.isOrchestrator}`).join("|");
  const layout = useMemo(
    () => assignRooms(snapshot.agents.map((a) => ({ id: a.id, slug: a.slug, isOrchestrator: a.isOrchestrator, departmentSlug: a.department.slug }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teamKey],
  );
  const appearances = useMemo(
    () => new Map(snapshot.agents.map((a) => [a.id, appearanceFor(a.slug, a.color)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [teamKey],
  );

  // Dados da cena: sempre derivados do snapshot (fonte da verdade = banco).
  const dataRef = useRef<{ agents: Map<string, SceneAgent>; flows: OfficeSnapshot["flows"]; orchestratorId: string | null }>({
    agents: new Map(),
    flows: [],
    orchestratorId: null,
  });
  dataRef.current = {
    agents: new Map(
      snapshot.agents.map((a) => [
        a.id,
        {
          id: a.id,
          color: a.color,
          appearance: appearances.get(a.id)!,
          visual: snapshot.visuals[a.id]?.visual ?? "idle",
          involved: snapshot.visuals[a.id]?.involved ?? false,
        },
      ]),
    ),
    flows: snapshot.flows,
    orchestratorId: snapshot.agents.find((a) => a.isOrchestrator)?.id ?? null,
  };

  const rendererRef = useRef<OfficeRenderer | null>(null);
  const tickRef = useRef(0);
  const light = useMemo(() => lightAt(minutes), [minutes]);
  const lightRef = useRef(light);
  lightRef.current = light;

  // Circulação dos personagens: só visual, derivada do status (nada é salvo nem
  // altera tarefas). Recriada só quando a equipe/planta muda.
  const life = useMemo(
    () =>
      new OfficeLife({
        rooms: layout.rooms,
        freeCells: layout.freeCells,
        agents: snapshot.agents.map((a) => ({
          id: a.id,
          slug: a.slug,
          departmentSlug: a.department.slug,
          isOrchestrator: a.isOrchestrator,
          isReviewer: a.isReviewer,
        })),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout],
  );
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const actorsNow = (): Map<string, ActorView> | null => (reducedRef.current ? null : new Map(life.views().map((v) => [v.id, v])));

  // Plaquinhas seguem quem está andando (transform direto no DOM, sem re-render do React).
  const plaqueEls = useRef(new Map<string, HTMLDivElement>());
  const plaqueOffset = useRef(new Map<string, { x: number; y: number }>());
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const followPlaques = (snapInstant = false) => {
    const r = rendererRef.current;
    if (!r) return;
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const s = scaleRef.current;
    const moved: { id: string; el: HTMLDivElement; tx: number; ty: number }[] = [];
    for (const room of layout.rooms) {
      const el = plaqueEls.current.get(room.agentId);
      if (!el) continue;
      const a = r.anchors.get(room.agentId);
      // Em pé/andando: a plaquinha vai logo acima da cabeça (acima do ícone da pausa).
      const tx = a && !a.seated ? Math.round(a.x * s - el.offsetWidth / 2 - el.offsetLeft) : 0;
      const ty = a && !a.seated ? Math.round((a.y - 11) * s - el.offsetHeight - el.offsetTop) : 0;
      if (tx === 0 && ty === 0) {
        placed.push({ x0: el.offsetLeft, y0: el.offsetTop, x1: el.offsetLeft + el.offsetWidth, y1: el.offsetTop + el.offsetHeight });
      }
      moved.push({ id: room.agentId, el, tx, ty });
    }
    for (const m of moved) {
      let { tx, ty } = m;
      if (tx !== 0 || ty !== 0) {
        // Empilha se encostar em outra plaquinha (até 3 degraus para cima).
        const w = m.el.offsetWidth;
        const h = m.el.offsetHeight;
        for (let k = 0; k < 3; k++) {
          const box = { x0: m.el.offsetLeft + tx, y0: m.el.offsetTop + ty, x1: m.el.offsetLeft + tx + w, y1: m.el.offsetTop + ty + h };
          if (!placed.some((p) => p.x0 < box.x1 && box.x0 < p.x1 && p.y0 < box.y1 && box.y0 < p.y1)) break;
          ty -= h + 2;
        }
        placed.push({ x0: m.el.offsetLeft + tx, y0: m.el.offsetTop + ty, x1: m.el.offsetLeft + tx + w, y1: m.el.offsetTop + ty + h });
      }
      const cur = plaqueOffset.current.get(m.id) ?? { x: 0, y: 0 };
      const k = snapInstant ? 1 : 0.35;
      const next = { x: cur.x + (tx - cur.x) * k, y: cur.y + (ty - cur.y) * k };
      if (Math.abs(next.x - tx) < 0.5) next.x = tx;
      if (Math.abs(next.y - ty) < 0.5) next.y = ty;
      plaqueOffset.current.set(m.id, next);
      const px = Math.round(next.x);
      const py = Math.round(next.y);
      m.el.style.transform = px || py ? `translate(${px}px, ${py}px)` : "";
      m.el.style.zIndex = px || py ? "20" : "";
    }
  };

  const draw = () => {
    rendererRef.current?.render(tickRef.current, dataRef.current, actorsNow());
    followPlaques(true);
  };

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    rendererRef.current = new OfficeRenderer(
      ctx,
      layout.rooms,
      layout.freeCells,
      snapshot.agents.map((a) => ({ id: a.id, appearance: appearances.get(a.id)! })),
    );
    rendererRef.current.setLight(lightRef.current);
    // ?grade=1: mostra a grade de caminhada (ajuste da planta em scene-config.ts).
    if (new URLSearchParams(window.location.search).get("grade") === "1") rendererRef.current.setGrid(life.map);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, appearances, life]);

  // Redesenha quando chegam dados novos, a hora muda ou o movimento reduzido liga/desliga.
  useEffect(() => {
    rendererRef.current?.setLight(light);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, light, reduced, scale]);

  // Animação: só roda com a cena visível na tela e sem prefers-reduced-motion
  // (aí todos ficam sentados, só com os indicadores de status).
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (reduced || !visible) return;
    let lastTick = -1;
    let lastDraw = 0;
    return subscribeFrame((tick, ms) => {
      const visuals: Record<string, Visual | undefined> = {};
      for (const [id, a] of dataRef.current.agents) visuals[id] = a.visual;
      // Relógio próprio da simulação: após pausa (aba oculta/fora da tela) retoma sem saltos.
      life.update(ms / 1000, visuals, lightRef.current.phase);
      // ~12 quadros/s parado; ~30 enquanto alguém anda (movimento suave).
      if (tick === lastTick && !(life.anyMoving() && ms - lastDraw >= 33)) return;
      lastTick = tick;
      lastDraw = ms;
      tickRef.current = tick;
      rendererRef.current?.render(tick, dataRef.current, new Map(life.views().map((v) => [v.id, v])));
      followPlaques();
    });
  }, [reduced, visible, life]);

  const byId = new Map(snapshot.agents.map((a) => [a.id, a]));
  // Entrega de código pendente: selo pequeno na plaquinha de quem consolida (Atlas) e de quem revisa (Vera).
  const deliveries = snapshot.deliveries ?? { inReview: 0, awaitingApproval: 0 };
  const deliveryMark = (a?: OfficeSnapshot["agents"][number]): string | null => {
    if (!a) return null;
    if (a.isReviewer && deliveries.inReview > 0) return `${deliveries.inReview} entrega(s) de código em revisão`;
    if (a.isOrchestrator && deliveries.awaitingApproval > 0) return `${deliveries.awaitingApproval} entrega(s) de código aguardando sua aprovação`;
    if ((a.isReviewer || a.isOrchestrator) && deliveries.inReview + deliveries.awaitingApproval > 0)
      return `${deliveries.inReview + deliveries.awaitingApproval} entrega(s) de código pendente(s)`;
    return null;
  };

  // Etiquetas sem sobreposição (balões e plaquinhas), recalculadas com os dados.
  const labels = layoutLabels(
    layout.rooms.map((room) => {
      const v = snapshot.visuals[room.agentId];
      const name = byId.get(room.agentId)?.name ?? "";
      const plaque = plaqueSize(scale, name);
      if (deliveryMark(byId.get(room.agentId))) plaque.w += scale < 3 ? 6 : 14;
      return {
        room,
        plaque,
        bubble: showsBubble(v?.visual) ? bubbleSize(scale, v?.progress != null, v?.visual === "awaiting_approval") : null,
      };
    }),
    scale,
  );

  const onCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = (e.clientX - rect.left) / scale;
    const sy = (e.clientY - rect.top) / scale;
    // Primeiro o personagem (pode estar fora da sala, no café ou no jardim).
    const hit = rendererRef.current?.actorAt(sx, sy);
    if (hit) {
      onSelect(hit, null);
      return;
    }
    // Depois a sala: tenta no chão e um pouco acima (personagem/móveis ficam "em pé").
    for (const lift of [0, 10, 20]) {
      const p = unproject(sx, sy + lift);
      const room = layout.rooms.find((r) => insideRect(p, r.rect, 0.2));
      if (room) {
        onSelect(room.agentId, null);
        return;
      }
    }
  };

  return (
    <div ref={wrapRef} className="relative mx-auto select-none" style={{ width: SCENE_W * scale, height: SCENE_H * scale }}>
      <canvas
        ref={canvasRef}
        width={SCENE_W}
        height={SCENE_H}
        onClick={onCanvasClick}
        className="pixelated absolute inset-0 cursor-pointer rounded-2xl"
        style={{ width: SCENE_W * scale, height: SCENE_H * scale }}
        aria-hidden
      />
      {layout.rooms.map((room) => {
        const a = byId.get(room.agentId);
        const v = snapshot.visuals[room.agentId];
        const pos = labels.get(room.agentId);
        if (!a || !v || !pos) return null;
        return (
          <RoomOverlay
            key={room.agentId}
            small={scale < 3}
            bubbleRect={pos.bubble}
            plaqueRect={pos.plaque}
            agent={a}
            visual={v}
            deliveryNote={deliveryMark(a)}
            selected={selectedId === a.id}
            onSelect={(el) => onSelect(a.id, el)}
            plaqueRef={(el) => {
              if (el) plaqueEls.current.set(a.id, el);
              else plaqueEls.current.delete(a.id);
            }}
          />
        );
      })}
    </div>
  );
}

function RoomOverlay({
  small,
  bubbleRect,
  plaqueRect,
  agent,
  visual: v,
  deliveryNote,
  selected,
  onSelect,
  plaqueRef,
}: {
  plaqueRef: (el: HTMLDivElement | null) => void;
  small: boolean;
  bubbleRect: Rect | null;
  plaqueRect: Rect;
  agent: OfficeSnapshot["agents"][number];
  visual: OfficeSnapshot["visuals"][string];
  deliveryNote: string | null;
  selected: boolean;
  onSelect: (el: HTMLElement) => void;
}) {
  const tone = VISUAL_TONE[v.visual];
  const label = `${agent.name}, ${agent.role}. ${VISUAL_LABEL[v.visual]}${v.taskTitle ? `: ${v.taskTitle}` : ""}.${deliveryNote ? ` ${deliveryNote}.` : ""}`;
  // Em 2× só o ponto de status; o nome aparece ao passar o mouse, focar ou selecionar.
  const dotOnly = small;

  return (
    <>
      {bubbleRect && (
        // Balão de 1 linha, só quando há trabalho, alerta ou conclusão recente.
        <div
          className={`pointer-events-none absolute rounded-md border bg-navy-950/90 px-2 py-1 shadow-lg shadow-black/30 ${tone.bubble}`}
          style={{ left: bubbleRect.x, top: bubbleRect.y, width: bubbleRect.w, height: bubbleRect.h }}
          title={v.bubble}
        >
          <div className="flex items-center gap-1.5">
            <span className={`min-w-0 flex-1 truncate leading-tight ${small ? "text-[10px]" : "text-[11px]"} ${tone.text}`}>{v.visual === "working" || v.visual === "reviewing" ? (v.taskTitle ?? v.bubble) : v.bubble}</span>
            {v.visual === "awaiting_approval" && (
              <Link
                href="/aprovacoes"
                className="pointer-events-auto shrink-0 rounded bg-amber-400/15 px-1 text-[10px] font-bold leading-4 text-amber-300 hover:bg-amber-400/25"
                aria-label={`Decidir a aprovação pendente de ${agent.name}`}
              >
                {small ? "⚠" : "⚠ decidir"}
              </Link>
            )}
          </div>
          {v.progress !== null && (
            <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-white/10" role="presentation">
              <div className={`h-full rounded-full bg-gradient-to-r ${tone.bar}`} style={{ width: `${Math.round(v.progress * 100)}%` }} />
            </div>
          )}
        </div>
      )}
      <div ref={plaqueRef} className="group absolute will-change-transform" style={{ left: plaqueRect.x, top: plaqueRect.y, width: plaqueRect.w, height: plaqueRect.h }}>
        <button
          type="button"
          onClick={(e) => onSelect(e.currentTarget)}
          aria-label={`Abrir detalhes: ${label}`}
          aria-pressed={selected}
          className={`flex h-full w-full items-center justify-center gap-1.5 rounded-full border bg-navy-950/85 px-2 shadow-md shadow-black/30 transition hover:border-cyan-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
            selected ? "border-cyan-400 shadow-glow" : "border-white/10"
          } ${dotOnly ? "px-0" : ""}`}
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
          {!dotOnly && <span className="truncate font-display text-[12px] font-bold leading-none text-white">{agent.name}</span>}
          {deliveryNote &&
            (dotOnly ? (
              <span className="-ml-1 h-1.5 w-1.5 shrink-0 rounded-[2px] bg-violet-300" aria-hidden />
            ) : (
              <span className="shrink-0 rounded-[3px] bg-violet-400/25 px-[3px] text-[9px] font-bold leading-[12px] text-violet-200" aria-hidden>
                ⧉
              </span>
            ))}
        </button>
        {/* Dica ao passar o mouse / focar (ou nome fixo quando selecionado em 2×). */}
        <div
          role="tooltip"
          className={`pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 w-max max-w-[220px] -translate-x-1/2 rounded-lg border border-white/10 bg-navy-950/95 px-2.5 py-1.5 text-left shadow-xl shadow-black/40 ${
            dotOnly && selected ? "block" : "hidden group-hover:block group-focus-within:block"
          }`}
        >
          <div className="font-display text-[12px] font-bold text-white">{agent.name}</div>
          <div className="text-[10px] text-slate-400">{agent.role}</div>
          <div className={`mt-1 text-[10.5px] ${tone.text}`}>
            {VISUAL_LABEL[v.visual]}
            {v.taskTitle ? `: ${v.taskTitle}` : ""}
          </div>
          {v.progress !== null && (
            <div className="mt-1 h-1 w-36 overflow-hidden rounded-full bg-white/10" role="presentation">
              <div className={`h-full rounded-full bg-gradient-to-r ${tone.bar}`} style={{ width: `${Math.round(v.progress * 100)}%` }} />
            </div>
          )}
          {deliveryNote && <div className="mt-1 text-[10.5px] text-violet-200">⧉ {deliveryNote}</div>}
        </div>
      </div>
    </>
  );
}
