// Reconciliação idempotente de achados duplicados (servidor).
// Varreduras antigas gravavam o mesmo problema várias vezes (ex.: o Rex reescreve
// o título a cada rodada). Aqui cada grupo escopo + impressão digital vira um
// achado só: o mantido soma as ocorrências; os outros ficam DUPLICATE, apontando
// para ele, com histórico. Avisos repetidos do mesmo problema são encerrados.
import type { PrismaClient, Prisma, SecurityFinding } from "@prisma/client";
import { storedFingerprint } from "./fingerprint";
import { isActive, SEVERITY_RANK } from "./types";

type Row = Pick<SecurityFinding, "id" | "tool" | "ruleId" | "category" | "cwe" | "location" | "fingerprint" | "severity" | "status" | "riskAcceptedUntil" | "createdAt" | "seenCount" | "repositoryId" | "workspaceId">;

export interface DedupePlan {
  keeperId: string;
  fingerprint: string;
  duplicateIds: string[];
  seenCount: number;
}

/** Plano puro (testável): quem fica, quem é mesclado e o total de ocorrências. */
export function planDedupe(rows: Row[], now = new Date()): DedupePlan[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    if (r.status === "DUPLICATE") continue;
    const fp = storedFingerprint(r);
    const key = `${r.repositoryId ?? ""}|${r.workspaceId ?? ""}|${fp}`;
    const g = groups.get(key) ?? [];
    g.push({ ...r, fingerprint: fp });
    groups.set(key, g);
  }
  const plans: DedupePlan[] = [];
  for (const g of groups.values()) {
    const original = rows.find((r) => r.id === g[0].id)!;
    if (g.length === 1 && original.fingerprint === g[0].fingerprint) continue;
    // Mantém o ativo mais grave; sem ativo, o mais antigo (preserva a decisão registrada nele).
    const sorted = [...g].sort((a, b) => {
      const act = Number(isActive(b, now)) - Number(isActive(a, now));
      if (act) return act;
      const sev = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sev && isActive(a, now)) return sev;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
    const [keeper, ...dups] = sorted;
    plans.push({ keeperId: keeper.id, fingerprint: keeper.fingerprint, duplicateIds: dups.map((d) => d.id), seenCount: g.reduce((s, r) => s + (r.seenCount || 1), 0) });
  }
  return plans;
}

const hist = (h: Prisma.JsonValue) => (Array.isArray(h) ? h : []);

export async function dedupeFindings(db: PrismaClient, now = new Date()) {
  const rows = await db.securityFinding.findMany({
    select: { id: true, tool: true, ruleId: true, category: true, cwe: true, location: true, fingerprint: true, severity: true, status: true, riskAcceptedUntil: true, createdAt: true, seenCount: true, repositoryId: true, workspaceId: true },
    orderBy: { createdAt: "asc" },
  });
  const plans = planDedupe(rows, now);
  let merged = 0;
  for (const p of plans) {
    for (const id of p.duplicateIds) {
      const f = await db.securityFinding.findUnique({ where: { id }, select: { history: true, status: true } });
      if (!f) continue;
      await db.securityFinding.update({
        where: { id },
        data: {
          status: "DUPLICATE",
          duplicateOfId: p.keeperId,
          history: [...hist(f.history), { at: now.toISOString(), by: "AgentHub", from: f.status, to: "DUPLICATE", note: "Mesclado: mesma falha (mesma impressão digital) já registrada em outro achado." }] as unknown as Prisma.InputJsonValue,
        },
      });
      merged++;
    }
    await db.securityFinding.update({ where: { id: p.keeperId }, data: { fingerprint: p.fingerprint, seenCount: p.seenCount } });
  }
  // Avisos: os de achados mesclados ou que não estão mais ativos saem da lista.
  const open = await db.securityAlert.findMany({ where: { acknowledgedAt: null, findingId: { not: null } }, orderBy: { createdAt: "desc" } });
  const ids = [...new Set(open.map((a) => a.findingId!))];
  const fs = await db.securityFinding.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, riskAcceptedUntil: true, severity: true, fingerprint: true, repositoryId: true, duplicateOfId: true } });
  const byId = new Map(fs.map((f) => [f.id, f]));
  const keepKey = new Set<string>();
  const close: string[] = [];
  for (const a of open) {
    const f = byId.get(a.findingId!);
    if (!f || f.status === "DUPLICATE" || !isActive(f, now)) {
      close.push(a.id);
      continue;
    }
    const k = `${a.kind}|${f.repositoryId}|${f.fingerprint}`;
    if (keepKey.has(k)) close.push(a.id);
    else keepKey.add(k);
  }
  if (close.length) await db.securityAlert.updateMany({ where: { id: { in: close } }, data: { acknowledgedAt: now, acknowledgedBy: "AgentHub (aviso duplicado ou resolvido)" } });
  return { merged, alertsClosed: close.length };
}
