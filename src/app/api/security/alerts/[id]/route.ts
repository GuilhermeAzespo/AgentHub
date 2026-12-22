import { NextResponse } from "next/server";
import { isResponse, requireApiUser } from "@/auth/guard";
import { getSecurityService } from "@/lib/runtime";

export const dynamic = "force-dynamic";

/** Marca um aviso de segurança como visto (id = "all" marca todos). */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const { id } = await params;
  await getSecurityService().ackAlert(id, user.email);
  return NextResponse.json({ ok: true });
}
