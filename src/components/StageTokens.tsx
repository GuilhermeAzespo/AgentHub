import type { StageTokens } from "@/lib/performance";

/** Tokens por agente e etapa, com a etapa mais cara em destaque. */
export function StageTokensTable({ stages, limit = 12 }: { stages: StageTokens[]; limit?: number }) {
  if (stages.length === 0) return <p className="text-sm text-slate-500">Nenhuma chamada registrada ainda.</p>;
  const top = stages[0];
  return (
    <>
      {top.top && (
        <p className="mb-3 rounded-lg border border-amber-400/30 bg-amber-400/[0.05] px-3 py-2 text-xs text-amber-200">
          Etapa mais cara: <span className="font-semibold">{top.label}</span> de {top.agent} — {top.tokens.toLocaleString("pt-BR")} tokens ({top.share}% do total,{" "}
          {top.calls} chamada(s)).
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="text-slate-500">
            <tr>
              <th className="pb-2 font-medium">Agente</th>
              <th className="pb-2 font-medium">Etapa</th>
              <th className="pb-2 text-right font-medium">Chamadas</th>
              <th className="pb-2 text-right font-medium">Entrada</th>
              <th className="pb-2 text-right font-medium">Saída</th>
              <th className="pb-2 text-right font-medium">% do total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04] tabular-nums">
            {stages.slice(0, limit).map((s) => (
              <tr key={`${s.agent}-${s.stage}`} className={s.top ? "text-amber-200" : "text-slate-300"}>
                <td className="py-1.5">{s.agent}</td>
                <td className="py-1.5">{s.label}</td>
                <td className="py-1.5 text-right">{s.calls}</td>
                <td className="py-1.5 text-right">{s.inputTokens.toLocaleString("pt-BR")}</td>
                <td className="py-1.5 text-right">{s.outputTokens.toLocaleString("pt-BR")}</td>
                <td className="py-1.5 text-right">{s.share}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
