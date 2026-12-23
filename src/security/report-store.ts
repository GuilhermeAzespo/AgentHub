// Gera o PDF de uma execução a partir dos dados salvos e guarda como artefato
// (bytes, SHA-256, tamanho, data, quem gerou). Regenerar cria uma nova versão;
// as anteriores ficam no histórico. SOMENTE NO SERVIDOR.
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { renderSecurityPdf } from "./pdf";
import { buildReportData } from "./report-data";

export async function storeScanReport(db: PrismaClient, scanId: string, by: string) {
  const last = await db.securityReport.findFirst({ where: { scanId }, orderBy: [{ version: "desc" }, { generatedAt: "desc" }], select: { version: true } });
  const version = (last?.version ?? 0) + 1;
  const data = await buildReportData(db, scanId, { version });
  const bytes = await renderSecurityPdf(data);
  const buf = Buffer.from(bytes);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  return db.securityReport.create({
    data: { scanId, fileName: data.fileName, sha256, sizeBytes: buf.length, content: buf, isSimulated: data.simulated, generatedBy: by.slice(0, 160), version, aiStatus: data.aiStatus },
    select: { id: true, fileName: true, sha256: true, sizeBytes: true, generatedAt: true, generatedBy: true, isSimulated: true, version: true, aiStatus: true },
  });
}

export async function latestScanReport(db: PrismaClient, scanId: string) {
  return db.securityReport.findFirst({ where: { scanId }, orderBy: [{ version: "desc" }, { generatedAt: "desc" }] });
}
