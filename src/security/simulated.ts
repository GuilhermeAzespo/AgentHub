// Achados de EXEMPLO das ferramentas externas no modo simulação (MockProvider).
// As verificações embutidas do AgentHub continuam rodando de verdade sobre os
// arquivos simulados; aqui só entram os resultados de ferramentas que não estão
// instaladas, sempre marcados como "(simulado)".
import type { RawFinding, ScanKind, ToolRun } from "./types";

const t = (name: string, kind: string, findings: number, note: string): ToolRun => ({ name, kind, status: "simulated", findings, durationMs: 400 + name.length * 37, note, external: true });

export function simulatedTools(kind: ScanKind, files: string[]): { tools: ToolRun[]; findings: RawFinding[] } {
  const findings: RawFinding[] = [];
  const tools: ToolRun[] = [];
  const doc = files.find((f) => f === "docs/plano-tecnico.md") ?? files.find((f) => f.endsWith(".md")) ?? "README.md";

  // Segredos: um valor de exemplo na documentação (a Bia descarta como falso positivo).
  findings.push({
    tool: "gitleaks (simulado)",
    ruleId: "stripe-access-token",
    title: "Segredo vazado: token de API com formato Stripe",
    description: `Gitleaks (simulado) apontou um token de exemplo em ${doc}.`,
    category: "segredo",
    severity: "HIGH",
    cwe: "CWE-798",
    location: `${doc}:14`,
    evidence: 'STRIPE_KEY="sk_test_exemplo****" (valor de exemplo na documentação)',
    impact: "Se fosse real, daria acesso à conta de pagamentos.",
    recommendation: "Confirmar se é real; se for, revogar e mover para variável de ambiente.",
    fpKey: "sk_test_exemplo",
  });
  tools.push(t("gitleaks (simulado)", "segredos", 1, "resultado de exemplo (modo simulação)"));

  if (kind !== "DAILY") tools.push(t("semgrep (simulado)", "sast", 0, "resultado de exemplo (modo simulação)"));
  tools.push(t("osv-scanner (simulado)", "dependências", 0, "projeto sem dependências de terceiros"));
  if (kind !== "DAILY") tools.push(t("trivy (simulado)", "container / IaC", 0, "sem Dockerfile/IaC no projeto"));

  if (kind !== "DAILY") {
    findings.push({
      tool: "OWASP ZAP (simulado)",
      ruleId: "10038",
      title: "Preview sem Content-Security-Policy",
      description: "O preview da entrega é servido sem o header Content-Security-Policy.",
      category: "headers",
      severity: "MEDIUM",
      cwe: "CWE-693",
      location: "GET /preview/index.html",
      evidence: "content-security-policy ausente na resposta",
      impact: "Sem CSP, qualquer XSS consegue carregar e executar scripts externos.",
      recommendation: "Servir a página com CSP restritiva (default-src 'self').",
      fpKey: "zap-csp-preview",
    });
    tools.push(t("OWASP ZAP (simulado)", "dast", 1, "varredura passiva de exemplo no preview"));
  }
  return { tools, findings };
}
