// Consulta de vulnerabilidades conhecidas (OSV) por nome e versão dos pacotes.
// O teste dinâmico do alvo fica em ./targeted.ts (direcionado, com escopo e limites).
import type { RawFinding, ToolRun } from "../types";

/** Consulta o OSV (base aberta de vulnerabilidades) só com nome e versão dos pacotes. Desligado por padrão. */
export async function osvLookup(deps: { name: string; ecosystem: "npm" | "PyPI"; resolved: string | null; manifest: string }[]): Promise<{ tool: ToolRun; findings: RawFinding[] }> {
  const started = Date.now();
  const enabled = (process.env.SECURITY_OSV_API ?? "").toLowerCase() === "true";
  const exact = deps.filter((d) => d.resolved).slice(0, 500);
  if (!enabled) {
    return { tool: { name: "osv.dev", kind: "dependências", status: "skipped", findings: 0, durationMs: 0, note: "desligado (SECURITY_OSV_API=true para consultar a base OSV)", external: true }, findings: [] };
  }
  if (!exact.length) {
    return { tool: { name: "osv.dev", kind: "dependências", status: "skipped", findings: 0, durationMs: 0, note: "nenhuma dependência com versão exata (falta lockfile)", external: true }, findings: [] };
  }
  try {
    const res = await fetch("https://api.osv.dev/v1/querybatch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries: exact.map((d) => ({ package: { name: d.name, ecosystem: d.ecosystem }, version: d.resolved })) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { results?: { vulns?: { id: string }[] }[] };
    const findings: RawFinding[] = [];
    const details = new Map<string, { summary?: string; database_specific?: { severity?: string; cwe_ids?: string[] } }>();
    const ids = [...new Set((data.results ?? []).flatMap((r) => (r.vulns ?? []).map((v) => v.id)))].slice(0, 40);
    await Promise.all(
      ids.map(async (id) => {
        const r = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
        if (r?.ok) details.set(id, await r.json());
      }),
    );
    (data.results ?? []).forEach((r, i) => {
      const d = exact[i];
      for (const v of r.vulns ?? []) {
        const det = details.get(v.id);
        const s = String(det?.database_specific?.severity ?? "").toUpperCase();
        findings.push({
          tool: "osv.dev",
          ruleId: v.id,
          title: `${d.name}@${d.resolved}: ${det?.summary ?? v.id}`.slice(0, 180),
          description: det?.summary ?? v.id,
          category: "dependência",
          severity: s.startsWith("CRIT") ? "CRITICAL" : s === "HIGH" ? "HIGH" : s === "MODERATE" || s === "MEDIUM" ? "MEDIUM" : s === "LOW" ? "LOW" : "MEDIUM",
          cwe: det?.database_specific?.cwe_ids?.[0] ?? null,
          location: d.manifest,
          evidence: `${d.name}@${d.resolved} (${d.ecosystem}) — ${v.id}`,
          impact: "Versão com vulnerabilidade conhecida publicada.",
          recommendation: `Atualizar ${d.name} para uma versão corrigida (https://osv.dev/vulnerability/${v.id}).`,
          fpKey: `${v.id}:${d.name}`,
        });
      }
    });
    return { tool: { name: "osv.dev", kind: "dependências", status: "ran", findings: findings.length, durationMs: Date.now() - started, note: `${exact.length} pacote(s) consultado(s)`, external: true }, findings };
  } catch (e) {
    return { tool: { name: "osv.dev", kind: "dependências", status: "error", findings: 0, durationMs: Date.now() - started, note: `consulta falhou: ${(e as Error).message}`, external: true }, findings: [] };
  }
}
