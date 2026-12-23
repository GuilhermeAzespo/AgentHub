import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { stopSecurityScan } from "@/security/runner";

export const dynamic = "force-dynamic";

/** Botão "Parar execução": interrompe as requisições ao alvo e encerra a execução como interrompida. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  try {
    await stopSecurityScan(id, user.email);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message.includes("terminou") ? (e as Error).message : "Execução não encontrada." }, { status: 400 });
  }
}
