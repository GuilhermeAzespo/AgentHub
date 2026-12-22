import { NextResponse } from "next/server";
import { isResponse, requireApiAdmin, requireApiUser } from "@/auth/guard";
import { prisma } from "@/persistence/db";
import { startBenchmark } from "@/lib/benchmark";

export const dynamic = "force-dynamic";

/** Roda o benchmark (3 missões de exemplo x provedores disponíveis). Consome cota. */
export async function POST() {
  const user = await requireApiAdmin();
  if (isResponse(user)) return user;
  try {
    const id = await startBenchmark(user.email);
    return NextResponse.json({ id }, { status: 202 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
}

/** Relatório de um benchmark em Markdown (?id=...). */
export async function GET(req: Request) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const run = await prisma.benchmarkRun.findUnique({ where: { id } });
  if (!run?.report) return NextResponse.json({ error: "Relatório não encontrado" }, { status: 404 });
  return new NextResponse(run.report, {
    headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="benchmark-${run.startedAt.toISOString().slice(0, 10)}.md"` },
  });
}
