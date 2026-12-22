"use client";
// Cena isométrica do escritório: canvas pixel art (escala inteira) + camada
// HTML com plaquinhas e balões (texto legível e acessível por teclado).
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { assignRooms, roomAnchors, SCENE_H, SCENE_W, unproject, insideRect, type RoomSlot } from "@/office/geometry";
import { OfficeRenderer, type SceneAgent } from "@/office/render";
import { appearanceFor } from "@/office/sprites";
import { subscribeTicker, usePrefersReducedMotion } from "./ticker";
import { VISUAL_LABEL, VISUAL_TONE } from "./visual-labels";

export function OfficeScene({
  snapshot,
  scale,
  onSelect,
  selectedId,
}: {
  snapshot: OfficeSnapshot;
  scale: number;
  onSelect: (agentId: string, trigger: HTMLElement | null) => void;
  selectedId: string | null;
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

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    rendererRef.current = new OfficeRenderer(
      ctx,
      layout.rooms,
      layout.freeCells,
      snapshot.agents.map((a) => ({ id: a.id, appearance: appearances.get(a.id)! })),
    );
    rendererRef.current.render(tickRef.current, dataRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, appearances]);

  // Redesenha quando chegam dados novos (importante com movimento reduzido).
  useEffect(() => {
    rendererRef.current?.render(tickRef.current, dataRef.current);
  }, [snapshot]);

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
        if (!a || !v) return null;
        return (
          <RoomOverlay
            key={room.agentId}
            room={room}
            scale={scale}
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
  room,
  scale,
  agent,
  visual: v,
  selected,
  onSelect,
}: {
  room: RoomSlot;
  scale: number;
  agent: OfficeSnapshot["agents"][number];
  visual: OfficeSnapshot["visuals"][string];
  selected: boolean;
  onSelect: (el: HTMLElement) => void;
}) {
  const anchors = roomAnchors(room.rect);
  const tone = VISUAL_TONE[v.visual];
  const small = scale < 3;
  const bubbleW = small ? 124 : 172;
  const center = room.cell.cx === 1 && room.cell.cy === 1;
  // Balão acima do canto do fundo da sala; plaquinha no canto esquerdo do piso.
  const bubble = { left: anchors.top.x * scale - bubbleW / 2, top: anchors.top.y * scale - (small ? 34 : 46) + (center ? 4 * scale : 0) };
  const plaque = { left: anchors.left.x * scale + 6 * scale, top: anchors.left.y * scale - 9 * scale };
  const label = `${agent.name}, ${agent.role}. ${VISUAL_LABEL[v.visual]}${v.taskTitle ? `: ${v.taskTitle}` : ""}.`;

  return (
    <>
      <div
        className={`pointer-events-none absolute rounded-lg border bg-navy-950/85 px-2 py-1.5 shadow-lg backdrop-blur-sm ${tone.bubble}`}
        style={{ ...bubble, width: bubbleW }}
      >
        <div className={`line-clamp-2 leading-tight ${small ? "text-[9.5px]" : "text-[11px]"} ${tone.text}`}>{v.bubble}</div>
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
        className={`absolute flex items-center gap-1.5 rounded-md border bg-navy-950/90 px-2 py-1 text-left shadow-md transition hover:border-cyan-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
          selected ? "border-cyan-400 shadow-glow" : "border-white/15"
        }`}
        style={plaque}
      >
        <span className={`h-2 w-2 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
        <span className="leading-none">
          <span className={`block font-display font-bold text-white ${small ? "text-[11px]" : "text-[13px]"}`}>{agent.name}</span>
          {!small && <span className="block text-[9.5px] text-slate-400">{agent.role}</span>}
        </span>
      </button>
    </>
  );
}
