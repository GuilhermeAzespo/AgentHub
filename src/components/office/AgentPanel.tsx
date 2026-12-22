"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import type { OfficeSnapshot } from "@/lib/office-data";
import { VISUAL_LABEL, VISUAL_TONE } from "./visual-labels";
import { CharacterCanvas } from "./CharacterCanvas";

const money = (n: number) => `US$ ${n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.01 ? 5 : 2 })}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const AUTONOMY: Record<string, string> = { LOW: "Baixa", MEDIUM: "Média", HIGH: "Alta" };

/** Painel lateral com os detalhes do agente selecionado no escritório. */
export function AgentPanel({
  agent,
  visual,
  isMock,
  onClose,
}: {
  agent: OfficeSnapshot["agents"][number];
  visual: OfficeSnapshot["visuals"][string] | undefined;
  isMock: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [agent.id, onClose]);

  const v = visual?.visual ?? "idle";
  const tone = VISUAL_TONE[v];

  return (
    <aside
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-labelledby="agent-panel-title"
      className="fixed inset-y-0 right-0 z-[900] flex w-full max-w-md flex-col border-l border-white/10 bg-navy-900/95 shadow-[-20px_0_60px_-20px_rgba(0,0,0,0.8)] backdrop-blur-md outline-none"
    >
      <div className="flex items-start gap-4 border-b border-white/[0.06] p-5">
        <div className="rounded-xl border border-white/10 bg-navy-950 p-1">
          <CharacterCanvas slug={agent.slug} color={agent.color} visual={v} scale={3} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 id="agent-panel-title" className="font-display text-xl font-bold text-white">{agent.name}</h2>
          <div className="text-sm text-cyan-200/90">{agent.role}</div>
          <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
            <span className={`h-2 w-2 rounded-full ${tone.dot}`} aria-hidden />
            {VISUAL_LABEL[v]}
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Fechar painel" className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-white">
          ✕
        </button>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto p-5 text-sm">
        {visual && (
          <section className={`rounded-xl border bg-white/[0.02] p-3 ${tone.bubble}`}>
            <div className="label mb-1">Agora</div>
            <div className={tone.text}>{visual.bubble}</div>
            {visual.progress !== null && (
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className={`h-full rounded-full bg-gradient-to-r ${tone.bar}`} style={{ width: `${Math.round(visual.progress * 100)}%` }} />
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-3 text-xs">
              {visual.missionId && (
                <Link href={`/missoes/${visual.missionId}`} className="text-cyan-300 hover:underline">
                  Ver missão{visual.missionTitle ? `: ${visual.missionTitle}` : ""}
                </Link>
              )}
              {visual.visual === "awaiting_approval" && (
                <Link href="/aprovacoes" className="font-semibold text-amber-300 hover:underline">
                  Ir para aprovações →
                </Link>
              )}
            </div>
          </section>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
          <Info label="Departamento" value={agent.department.name} />
          <Info label="Especialidade" value={agent.specialty} />
          <Info label="Modelo" value={`${agent.model}${isMock ? " (simulado)" : ""}`} />
          <Info label="Autonomia" value={AUTONOMY[agent.autonomy] ?? agent.autonomy} />
          <Info label={`Custo acumulado${isMock ? " (simulado)" : ""}`} value={money(agent.costUsd)} />
          <Info label="Execuções" value={String(agent.runs)} />
        </dl>

        <p className="text-slate-400">{agent.description}</p>

        <section>
          <div className="label mb-2">Ferramentas permitidas</div>
          <div className="flex flex-wrap gap-1.5">
            {agent.tools.map((t) => (
              <span
                key={t.slug}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${t.sensitive ? "border-amber-400/40 text-amber-300" : "border-white/10 text-slate-400"}`}
              >
                {t.sensitive && "⚠ "}
                {t.name}
              </span>
            ))}
          </div>
        </section>

        <section>
          <div className="label mb-2">Últimas atividades</div>
          {agent.recent.length === 0 ? (
            <p className="text-slate-500">Sem atividade ainda.</p>
          ) : (
            <ol className="grid gap-2">
              {agent.recent.map((e) => (
                <li key={e.id} className="flex gap-3 text-xs">
                  <span className="w-14 shrink-0 tabular-nums text-slate-500">{time(e.at)}</span>
                  <span className="text-slate-300">{e.summary}</span>
                </li>
              ))}
            </ol>
          )}
        </section>

        {agent.messages.length > 0 && (
          <section>
            <div className="label mb-2">Últimas mensagens</div>
            <ul className="grid gap-2">
              {agent.messages.map((m) => (
                <li key={m.id} className="rounded-lg bg-white/[0.03] px-3 py-2 text-xs">
                  <div className="mb-1 text-slate-500">
                    {time(m.at)}
                    {m.to && ` · para ${m.to}`}
                  </div>
                  <div className="line-clamp-4 whitespace-pre-wrap text-slate-300">{m.content}</div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wider text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-slate-200">{value}</dd>
    </div>
  );
}
