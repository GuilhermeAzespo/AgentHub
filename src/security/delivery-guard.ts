// Regra do portão aplicada às rotas da entrega (download, PR, merge): crítico/alto
// aberto, ou aceite de risco vencido, bloqueia. SOMENTE NO SERVIDOR.
import { prisma } from "@/persistence/db";
import { getCodeDelivery, getSecurityService } from "@/lib/runtime";

/** Motivo do bloqueio da entrega (id = workspace), ou null se liberada. */
export async function deliverySecurityBlock(workspaceId: string): Promise<string | null> {
  const ws = await prisma.missionWorkspace.findUnique({ where: { id: workspaceId } });
  if (!ws) return null;
  const gate = await getSecurityService().gateStatus(ws.missionId);
  if (!gate.blocking.length) return null;
  return `Entrega bloqueada pelo portão de segurança: ${gate.blocking.length} achado(s) crítico/alto aberto(s). Corrija e passe no reteste, ou registre o aceite de risco na aba Segurança.`;
}

/**
 * Antes de decidir uma aprovação: a correção de segurança proposta pela Bia
 * (teste regular) precisa do workspace da missão para começar.
 */
export async function prepareSecurityFix(approvalId: string, decision: "APPROVED" | "REJECTED"): Promise<void> {
  if (decision !== "APPROVED") return;
  const approval = await prisma.approval.findUnique({ where: { id: approvalId }, include: { mission: { include: { workspace: true } } } });
  if (!approval || approval.kind !== "SECURITY_FIX" || approval.status !== "PENDING" || approval.mission.workspace) return;
  const payload = (approval.payload ?? {}) as { repositoryId?: string };
  if (!payload.repositoryId) throw new Error("Correção sem projeto associado.");
  const repo = await prisma.repository.findUniqueOrThrow({ where: { id: payload.repositoryId } });
  await getCodeDelivery().createWorkspace({
    missionId: approval.missionId,
    title: approval.mission.title,
    repositoryId: repo.id,
    isSimulated: repo.isDemo || approval.mission.provider === "mock",
  });
}

/** Checagem final de release: depois do merge, roda o teste de segurança do projeto (e retesta o que a missão corrigiu). */
export async function releaseCheckAfterMerge(missionId: string): Promise<void> {
  const ws = await prisma.missionWorkspace.findUnique({ where: { missionId } });
  if (!ws || ws.status !== "MERGED") return;
  const { runSecurityScan, isScanRunning } = await import("./runner");
  if (isScanRunning(`repo:${ws.repositoryId}`)) return;
  void runSecurityScan({ kind: "RELEASE", trigger: "release (após o merge)", repositoryId: ws.repositoryId }).catch((e) =>
    console.error("[seguranca] checagem de release:", (e as Error).message),
  );
}

/**
 * Depois de uma decisão que pode liberar o portão (aceite de risco, falso
 * positivo, reteste): se a entrega espera aprovação e ficou liberada, gera os
 * artefatos que estavam retidos.
 */
export async function refreshDeliveryAfterGate(workspaceId: string | null): Promise<void> {
  if (!workspaceId) return;
  const ws = await prisma.missionWorkspace.findUnique({ where: { id: workspaceId }, include: { mission: true, artifacts: true } });
  if (!ws || ws.status !== "AWAITING_APPROVAL" || ws.artifacts.length) return;
  if (await deliverySecurityBlock(workspaceId)) return;
  await getCodeDelivery()
    .generateArtifacts(ws.missionId, ws.mission.title)
    .catch((e) => console.error("[seguranca] artefatos:", (e as Error).message));
}
