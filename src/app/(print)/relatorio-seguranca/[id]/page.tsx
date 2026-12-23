import { redirect } from "next/navigation";
import { requireUser } from "@/auth/guard";

export const dynamic = "force-dynamic";

/** Link antigo da "versão para imprimir": agora o relatório é o PDF gerado no servidor. */
export default async function OldPrintReport({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  redirect(`/api/security/scans/${encodeURIComponent(id)}/report.pdf?ver=1`);
}
