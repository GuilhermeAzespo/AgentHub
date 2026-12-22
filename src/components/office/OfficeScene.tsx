"use client";
// Cena isométrica do escritório: canvas pixel art (escala inteira) + camada
// HTML com plaquinhas e balões (texto legível e acessível por teclado).
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { lightAt } from "@/office/daycycle";
import { assignRooms, SCENE_H, SCENE_W, unproject, insideRect } from "@/office/geometry";
import { labelSizes, layoutLabels, type Rect } from "@/office/labels";
import { OfficeRenderer, type SceneAgent } from "@/office/render";
import { appearanceFor } from "@/office/sprites";
import { subscribeTicker, usePrefersReducedMotion } from "./ticker";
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
    () => assignRooms(snapshot.agents.map((a) => ({ id: a.id, isOrchestrator: a.isOrchestrator, departmentSlug: a.department.slug }))),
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
    rendererRef.current.render(tickRef.current, dataRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, appearances]);

  // Redesenha quando chegam dados novos ou a hora muda (importante com movimento reduzido).
  useEffect(() => {
    rendererRef.current?.setLight(light);
    rendererRef.current?.render(tickRef.current, dataRef.current);
  }, [snapshot, light]);

  // Animação: só roda com a cena visível na tela e sem prefers-reduced-motion.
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
    return subscribeTicker((tick) => {
      tickRef.current = tick;
      rendererRef.current?.render(tick, dataRef.current);
    });
  }, [reduced, visible]);

  const byId = new Map(snapshot.agents.map((a) => [a.id, a]));

  // Etiquetas sem sobreposição (balões e plaquinhas), recalculadas com os dados.
  const labels = layoutLabels(
    layout.rooms.map((room) => {
      const v = snapshot.visuals[room.agentId];
      return { room, ...labelSizes(scale, v?.progress != null, v?.visual === "awaiting_approval") };
    }),
    scale,
  );
  // De dia a cena fica clara: etiquetas mais opacas para manter o contraste.
  const bright = light.tintA > 0.12;

  const onCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = (e.clientX - rect.left) / scale;
    const sy = (e.clientY - rect.top) / scale;
    // Tenta no chão e um pouco acima (personagem/móveis ficam "em pé").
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
            bright={bright}
            bubbleRect={pos.bubble}
            plaqueRect={pos.plaque}
            agent={a}
            visual={v}
            selected={selectedId === a.id}
            onSelect={(el) => onSelect(a.id, el)}
          />
        );
      })}
    </div>
  );
}

function RoomOverlay({
  small,
  bright,
  bubbleRect,
  plaqueRect,
  agent,
  visual: v,
  selected,
  onSelect,
}: {
  small: boolean;
  bright: boolean;
  bubbleRect: Rect;
  plaqueRect: Rect;
  agent: OfficeSnapshot["agents"][number];
  visual: OfficeSnapshot["visuals"][string];
  selected: boolean;
  onSelect: (el: HTMLElement) => void;
}) {
  const tone = VISUAL_TONE[v.visual];
  const label = `${agent.name}, ${agent.role}. ${VISUAL_LABEL[v.visual]}${v.taskTitle ? `: ${v.taskTitle}` : ""}.`;
  const bg = bright ? "bg-navy-950/95 shadow-xl shadow-black/40" : "bg-navy-950/85 shadow-lg";

  return (
    <>
      {/* Balão: a base fica presa ao fim do retângulo reservado (cresce para cima). */}
      <div
        className={`pointer-events-none absolute rounded-lg border px-2 py-1 backdrop-blur-sm ${bg} ${tone.bubble}`}
        style={{ left: bubbleRect.x, top: bubbleRect.y + bubbleRect.h, width: bubbleRect.w, transform: "translateY(-100%)" }}
        title={v.bubble}
      >
        <div className={`truncate leading-snug ${small ? "text-[10px]" : "text-[11.5px]"} ${tone.text}`}>{v.bubble}</div>
        {v.progress !== null && (
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/10" role="presentation">
            <div className={`h-full rounded-full bg-gradient-to-r ${tone.bar}`} style={{ width: `${Math.round(v.progress * 100)}%` }} />
          </div>
        )}
        {v.visual === "awaiting_approval" && (
          <Link
            href="/aprovacoes"
            className="pointer-events-auto mt-1 inline-flex items-center gap-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 hover:bg-amber-400/25"
          >
            ⚠ decidir agora
          </Link>
        )}
      </div>
      <button
        type="button"
        onClick={(e) => onSelect(e.currentTarget)}
        aria-label={`Abrir detalhes: ${label}`}
        aria-pressed={selected}
        className={`absolute flex items-center gap-1.5 overflow-hidden rounded-md border px-2 text-left transition hover:border-cyan-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
          bright ? "bg-navy-950/95 shadow-lg shadow-black/40" : "bg-navy-950/90 shadow-md"
        } ${selected ? "border-cyan-400 shadow-glow" : "border-white/15"}`}
        style={{ left: plaqueRect.x, top: plaqueRect.y, width: plaqueRect.w, height: plaqueRect.h }}
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
        <span className="min-w-0 leading-none">
          <span className={`block truncate font-display font-bold text-white ${small ? "text-[11px]" : "text-[13px]"}`}>{agent.name}</span>
          {!small && <span className="mt-0.5 block truncate text-[9.5px] text-slate-400">{agent.role}</span>}
        </span>
      </button>
    </>
  );
}
