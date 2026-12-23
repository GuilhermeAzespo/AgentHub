// Relatório PDF: renderiza a partir de dados de exemplo, confere estrutura,
// marca de simulação, mascaramento e caracteres que a fonte não desenha.
import { writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderSecurityPdf, san } from "@/security/pdf";
import type { ReportData, ReportFinding } from "@/security/report-data";
import type { Severity } from "@/security/types";

function finding(i: number, severity: Severity, extra: Partial<ReportFinding> = {}): ReportFinding {
  return {
    code: `SEC-${String(i).padStart(3, "0")}`,
    title: `Achado de teste ${i}`,
    severity,
    category: "headers",
    where: `financas.exemplo.test/ (IP 192.0.2.10) · Verificando TLS e headers · agenthub-dast`,
    description: "Descrição do achado de teste, com acentuação: ação, atenção, não, é.",
    impact: "Impacto de teste.",
    evidence: "api_key = \"sk-****\" (mascarado)",
    recommendation: `Recomendação própria do achado ${i}.`,
    owner: "Kai + Bia (reteste)",
    retest: "Nova checagem dinâmica no mesmo alvo sem a ocorrência.",
    status: "Aberto",
    due: "23/12/2026 03:00",
    tool: "agenthub-dast",
    phase: "tls_headers",
    triageNote: null,
    earlier: null,
    riskAccepted: null,
    ...extra,
  };
}

export function sampleReport(over: Partial<ReportData> = {}): ReportData {
  const findings = [
    finding(1, "CRITICAL", { title: "Arquivo .env acessível publicamente", category: "exposição" }),
    finding(2, "HIGH", { title: "Pasta .git acessível publicamente", category: "exposição" }),
    finding(3, "HIGH", { title: "Certificado TLS inválido ou não confiável", category: "tls" }),
    ...Array.from({ length: 7 }, (_, k) => finding(4 + k, "MEDIUM", { title: `Header ausente ${k + 1} → teste ✅ ⛔` })),
    ...Array.from({ length: 4 }, (_, k) => finding(11 + k, "LOW", { title: `Baixa ${k + 1}` })),
    finding(15, "INFO", { title: "Servidor expõe versão" }),
  ];
  return {
    version: 1,
    aiStatus: "done",
    aiNotice: null,
    deterministicPlan: null,
    scanId: "scan_teste",
    simulated: true,
    generatedAt: new Date("2026-12-22T21:28:00Z"),
    fileName: "relatorio-seguranca-empresa-de-exemplo-app-exemplo-test-2026-12-22-simulacao.pdf",
    company: "Empresa de exemplo (simulação)",
    companyMissing: false,
    system: "Projeto de exemplo (simulação)",
    target: {
      url: "https://app.exemplo.test/",
      value: "app.exemplo.test",
      kindLabel: "DNS/FQDN",
      environmentLabel: "Homologação",
      host: "app.exemplo.test",
      port: 443,
      basePath: "/",
      ips: ["192.0.2.10"],
      authorization: { by: "Exemplo", at: "2026-12-01T12:00:00Z", expiresAt: "2027-01-01T12:00:00Z", note: null, state: "valid", label: "autorização válida" },
      allowedTests: ["passive", "dast_safe"],
      limits: { maxRps: 2, maxConcurrency: 2, windowStart: null, windowEnd: null, maxDurationMin: 15 },
      credential: null,
    },
    dynamicTested: true,
    codeOnlyReason: null,
    kindLabel: "Manual",
    profileLabel: "Completa",
    startedAt: new Date("2026-12-22T21:28:00Z"),
    finishedAt: new Date("2026-12-22T21:29:10Z"),
    durationS: 70,
    status: "BLOCKED",
    statusTitle: "BLOQUEADO PARA ENTREGA",
    statusText: "3 achado(s) crítico(s)/alto(s) precisam ser corrigidos e retestados antes de qualquer merge, entrega ou deploy.",
    blockingCount: 3,
    score: 0,
    counts: { CRITICAL: 1, HIGH: 2, MEDIUM: 7, LOW: 4, INFO: 1 },
    total: findings.length,
    findings,
    fixed: [{ title: "XSS corrigido", severity: "HIGH", note: "corrigido com reteste" }],
    falsePositives: [{ title: "Chave de exemplo", justification: "Valor de documentação.", origin: "triagem da Bia, válida até 01/06/2027" }],
    reconciliation: ["Cada falha aparece uma vez.", "2 registro(s) antigos duplicados foram mesclados ao achado original e não entram na contagem."],
    recommendations: [
      { when: "Hoje", text: "Arquivo .env acessível publicamente (SEC-001): conter e corrigir." },
      { when: "Em até 7 dias", text: "corrigir e retestar os 2 achado(s) alto(s) (SEC-002 e SEC-003)." },
      { when: "Sempre", text: "nenhum achado crítico/alto é fechado sem reteste da Bia registrado neste relatório." },
    ],
    plan: [
      { when: "Imediato / 24h", actions: "SEC-001 Arquivo .env acessível publicamente", owners: "Otto", retest: "Bia retesta" },
      { when: "Até 7 dias", actions: "Corrigir SEC-002 e SEC-003", owners: "Kai, Otto", retest: "Rex repete" },
      { when: "Até 30 dias", actions: "Médias e baixas", owners: "Kai", retest: "Varredura completa" },
      { when: "Contínuo", actions: "Rotina", owners: "Rex + Bia", retest: "Relatório novo" },
    ],
    summary: ["Parágrafo 1 com **negrito**.", "O resultado é **15 vulnerabilidade(s)**.", "**Execução de simulação:** exemplo."],
    scopeChecked: ["Alvo DNS/FQDN app.exemplo.test → https://app.exemplo.test/", "Verificando TLS e headers"],
    scopeRules: ["Autorização de Exemplo.", "Evidências sempre mascaradas."],
    limitations: ["Área autenticada não testada."],
    verdict: "Bloqueado. O sistema só volta a entregar depois que os 3 achados críticos/altos forem corrigidos e retestados.\n\n[SIMULADO] Bia triou 15 achados.",
    schedules: [{ frequency: "Diário", when: "todo dia às 03:00", what: "segredos", next: "23/12/2026 03:00", target: "app.exemplo.test", state: "ativo" }],
    phases: [{ key: "dns", label: "Resolvendo DNS", status: "done", note: "192.0.2.10", startedAt: "2026-12-22T21:28:01Z" }],
    tools: [{ name: "agenthub-dast", kind: "dast", status: "simulated", findings: 5, durationMs: 0, note: "simulação", external: false }],
    requestedBy: "admin@exemplo.test",
    ...over,
  };
}

describe("relatório PDF", () => {
  it("gera um PDF válido com capa, seções e numeração", async () => {
    const bytes = await renderSecurityPdf(sampleReport());
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(7);
    expect(doc.getTitle()).toContain("SIMULAÇÃO");
    if (process.env.REPORT_OUT) writeFileSync(process.env.REPORT_OUT, bytes);
  });

  it("relatório real não leva a marca de simulação", async () => {
    const bytes = await renderSecurityPdf(sampleReport({ simulated: false, status: "PASSED", statusTitle: "LIBERADO", statusText: "ok", findings: [], total: 0, counts: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 } }));
    const doc = await PDFDocument.load(bytes);
    expect(doc.getTitle()).not.toContain("SIMULAÇÃO");
    expect(doc.getKeywords()).toContain("confidencial");
    if (process.env.REPORT_OUT) writeFileSync(process.env.REPORT_OUT.replace(/\.pdf$/, "-real.pdf"), bytes);
  });

  it("gera o PDF mesmo com quebras de linha em qualquer texto (evidência, nome, título…)", async () => {
    // Bug real: "WinAnsi cannot encode \n (0x000a)" quando um texto de uma linha
    // só (rótulo, selo, rodapé, largura da caixa de evidência) trazia quebra de linha.
    const poison = (v: unknown): unknown => {
      if (typeof v === "string") return `${v}\nlinha 2\r\nlinha 3\r\tfim\n`;
      if (Array.isArray(v)) return v.map(poison);
      if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ["severity", "status", "aiStatus", "kind", "at", "expiresAt", "startedAt"].includes(k) ? x : poison(x)]));
      return v;
    };
    const base = sampleReport({ aiStatus: "pending", aiNotice: "Análise pendente." });
    const data = poison(base) as ReportData;
    const bytes = await renderSecurityPdf(data);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(7);
  });

  it("troca caracteres que a fonte padrão não desenha", () => {
    expect(san("a → b ✅ ⛔ ≤ c")).toBe("a -> b   <= c");
    expect(san("Ação, ç, ã, é — “ok” • …")).toBe("Ação, ç, ã, é — “ok” • …");
    expect(san("emoji 🚀 fim")).toBe("emoji  fim");
    expect(san("Ω")).toBe("?");
  });
});
