import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { performanceCsv, performanceData, performanceMarkdown, type Period } from "@/lib/performance";

export const dynamic = "force-dynamic";

/** Exporta o painel Performance em CSV ou Markdown (mesmos filtros da tela). */
export async function GET(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const u = new URL(req.url);
  const format = u.searchParams.get("format") === "csv" ? "csv" : "md";
  const p = u.searchParams.get("periodo");
  const period: Period = p === "24h" || p === "30d" ? p : "7d";
  const missionId = u.searchParams.get("missao")?.slice(0, 40) || null;
  const agentSlug = u.searchParams.get("agente")?.slice(0, 40) || null;
  const f = { period, missionId, agentSlug };
  const d = await performanceData(f);
  const stamp = new Date().toISOString().slice(0, 10);
  const body = format === "csv" ? performanceCsv(d) : performanceMarkdown(d, f);
  return new NextResponse(format === "csv" ? "\uFEFF" + body : body, {
    headers: {
      "content-type": format === "csv" ? "text/csv; charset=utf-8" : "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="performance-${period}-${stamp}.${format}"`,
      "cache-control": "no-store",
    },
  });
}
