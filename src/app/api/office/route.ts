import { NextResponse } from "next/server";
import { getOfficeSnapshot } from "@/lib/office-data";
import { isResponse, requireApiUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

/** Estado atual do escritório virtual (consultado periodicamente pela cena). */
export async function GET() {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  const snapshot = await getOfficeSnapshot();
  return NextResponse.json(snapshot, { headers: { "Cache-Control": "no-store" } });
}
