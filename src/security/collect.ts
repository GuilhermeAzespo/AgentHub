// Executa as ferramentas automáticas de uma varredura, conforme o tipo:
//   GATE / MANUAL / RELEASE: segredos, SAST, dependências + SBOM, container/IaC, externas, DAST em alvo autorizado
//   DAILY:   segredos, dependências novas vulneráveis e licenças
//   WEEKLY:  DAST passivo (headers, TLS, superfície exposta) nos alvos autorizados
//   MONTHLY: tudo + exercício do Rex (IA) — o Rex entra depois, no runner
import { buildSbom, readDependencies, scanConfig, scanDependencies, scanSast, scanSecrets, type SourceFile } from "./scanners/builtin";
import { osvLookup, passiveDast } from "./scanners/dast";
import { runExternalTools } from "./scanners/external";
import { simulatedTools } from "./simulated";
import type { RawFinding, ScanKind, ScanOutcome, ToolRun } from "./types";

function timed<T>(fn: () => T): [T, number] {
  const s = Date.now();
  const r = fn();
  return [r, Date.now() - s];
}

const builtin = (name: string, kind: string, findings: RawFinding[], ms: number, note: string): ToolRun => ({ name, kind, status: "ran", findings: findings.length, durationMs: ms, note, external: false });

export async function collectFindings(p: {
  kind: ScanKind;
  projectName: string;
  files: SourceFile[];
  /** cópia em disco para as ferramentas externas (null = só embutidas) */
  dir: string | null;
  workDir: string;
  /** alvos dinâmicos autorizados */
  targets: string[];
  simulate: boolean;
}): Promise<ScanOutcome> {
  const tools: ToolRun[] = [];
  const findings: RawFinding[] = [];
  const log: string[] = [];
  const k = p.kind;
  const code = k !== "WEEKLY";
  const full = k === "GATE" || k === "MANUAL" || k === "RELEASE" || k === "MONTHLY";
  let sbomOut: unknown = undefined;

  if (code) {
    const [sec, ms1] = timed(() => scanSecrets(p.files));
    findings.push(...sec);
    tools.push(builtin("agenthub-segredos", "segredos", sec, ms1, `${p.files.length} arquivo(s) lido(s)`));

    const deps = readDependencies(p.files);
    const [dep, ms2] = timed(() => scanDependencies(p.files, deps));
    findings.push(...dep);
    tools.push(builtin("agenthub-deps", "dependências + SBOM", dep, ms2, `${deps.length} dependência(s) declarada(s)`));

    // Licença do projeto (as das dependências vêm do Trivy/OSV-Scanner quando instalados).
    const pkg = p.files.find((f) => f.path === "package.json");
    let license: string | null = null;
    try {
      license = pkg ? (JSON.parse(pkg.content).license ?? null) : null;
    } catch {
      license = null;
    }
    const hasLicenseFile = p.files.some((f) => /^(LICENSE|LICENCE|COPYING)(\.\w+)?$/i.test(f.path));
    if (pkg && !license && !hasLicenseFile) {
      findings.push({
        tool: "agenthub-licencas",
        ruleId: "no-license",
        title: "Projeto sem licença declarada",
        description: "package.json sem campo license e nenhum arquivo LICENSE.",
        category: "licença",
        severity: "INFO",
        location: "package.json",
        evidence: "license ausente",
        impact: "Uso e redistribuição do código ficam juridicamente indefinidos.",
        recommendation: "Definir a licença (ou UNLICENSED para código fechado).",
        fpKey: "no-license",
      });
    }
    tools.push({ name: "agenthub-licencas", kind: "licenças", status: "ran", findings: pkg && !license && !hasLicenseFile ? 1 : 0, durationMs: 0, note: license ? `licença do projeto: ${license}` : hasLicenseFile ? "arquivo LICENSE presente" : "licença do projeto não declarada", external: false });

    const osv = await osvLookup(deps);
    findings.push(...osv.findings);
    tools.push(osv.tool);

    sbomOut = buildSbom(p.projectName, deps);
    log.push(`SBOM CycloneDX: ${deps.length} componente(s).`);

    if (k !== "DAILY") {
      const [sast, ms3] = timed(() => scanSast(p.files));
      findings.push(...sast);
      tools.push(builtin("agenthub-sast", "sast + prompt injection", sast, ms3, "regras com CWE (injeção, XSS, SSRF, path traversal, TLS, cripto, prompt injection)"));
      const [cfg, ms4] = timed(() => scanConfig(p.files));
      findings.push(...cfg);
      tools.push(builtin("agenthub-config", "container / IaC / CI", cfg, ms4, "Dockerfile, compose e workflows"));
    }

    if (p.simulate) {
      const sim = simulatedTools(k, p.files.map((f) => f.path));
      tools.push(...sim.tools);
      findings.push(...sim.findings);
      log.push("Modo simulação: ferramentas externas com resultados de exemplo, marcados como (simulado).");
    } else {
      const ext = await runExternalTools(p.dir, p.files.map((f) => f.path), p.workDir);
      // Diário: só segredos e dependências.
      const keep = (name: string) => k !== "DAILY" || ["gitleaks", "osv-scanner", "trivy"].includes(name);
      tools.push(...ext.tools.filter((t) => keep(t.name)));
      findings.push(...ext.findings.filter((f) => keep(f.tool)));
      log.push(...ext.log);
    }

    if (!full && !p.simulate) log.push("Diário: SAST, container e DAST ficam para o portão e para as rotinas semanal/mensal.");
    if (p.files.length === 0) log.push("Nenhum arquivo de texto para analisar.");
  }

  if (k === "WEEKLY" || k === "RELEASE" || k === "MANUAL" || k === "MONTHLY" || k === "GATE") {
    if (!p.targets.length) {
      if (!p.simulate || k === "WEEKLY") {
        tools.push({ name: "agenthub-dast", kind: "dast", status: "skipped", findings: 0, durationMs: 0, note: "nenhum alvo autorizado cadastrado para este projeto (Segurança → Alvos autorizados)", external: false });
      }
    } else {
      for (const url of p.targets.slice(0, 5)) {
        const r = await passiveDast(url);
        tools.push({ ...r.tool, note: `${url}: ${r.tool.note}` });
        findings.push(...r.findings);
        log.push(...r.log);
      }
    }
    if (!p.simulate) tools.push({ name: "OWASP ZAP", kind: "dast", status: "unavailable", findings: 0, durationMs: 0, note: "varredura ativa do ZAP não integrada nesta versão; rodou o DAST passivo do AgentHub", external: true });
  }

  const files = p.files.length;
  const scope = `${files} arquivo(s)${p.targets.length ? `; alvos autorizados: ${p.targets.join(", ")}` : ""}`;
  return { tools, findings, log, scope, sbom: sbomOut };
}
