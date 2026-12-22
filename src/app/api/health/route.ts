import { NextResponse } from "next/server";
import { prisma } from "@/persistence/db";
import { providerStatus } from "@/providers";

export const dynamic = "force-dynamic";

/**
 * Health check para o Easypanel. Responde 200 sempre que o processo está de pé
 * (para o container não ser reiniciado por uma oscilação do banco) e informa o
 * estado do banco no corpo. Use ?strict=1 para receber 503 quando o banco cair.
 */
export async function GET(req: Request) {
  const strict = new URL(req.url).searchParams.get("strict") === "1";
  let db: "ok" | "error" = "ok";
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000)),
    ]);
  } catch {
    db = "error";
  }
  const body = {
    status: "ok",
    service: "agenthub",
    db,
    provider: providerStatus().profile,
    time: new Date().toISOString(),
  };
  return NextResponse.json(body, { status: strict && db !== "ok" ? 503 : 200 });
}
