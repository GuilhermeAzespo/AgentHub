// Ferramentas abertas e gratuitas (Gitleaks, Semgrep, OSV-Scanner, Trivy,
// Hadolint, Checkov). Rodam SE estiverem instaladas no servidor/worker; se não
// estiverem, o relatório diz "indisponível" — nunca fingimos que testamos.
// Execução: sem shell próprio, ambiente LIMPO (nenhuma variável do AgentHub),
// pasta isolada da varredura, timeout e limite de saída.
import { promises as fs } from "node:fs";
import path from "node:path";
import { cleanEnv, runCommand } from "@/code/commands";
import { maskEvidence, type RawFinding, type Severity, type ToolRun } from "../types";

const TIMEOUT = () => Math.min(900_000, Number(process.env.SECURITY_TOOL_TIMEOUT_MS) || 180_000);

interface Adapter {
  name: string;
  kind: string;
  bin: string;
  /** argumentos; out = arquivo JSON de saída dentro da pasta de trabalho */
  args: (dir: string, out: string) => string[];
  /** se precisa de um arquivo específico no projeto */
  applies?: (files: string[]) => boolean;
  /** lê a saída (arquivo ou stdout) e devolve achados */
  parse: (json: unknown, dir: string) => RawFinding[];
  /** a saída vai para stdout em vez de arquivo */
  stdout?: boolean;
}

const sev = (s: unknown): Severity => {
  const v = String(s ?? "").toUpperCase();
  if (v.startsWith("CRIT")) return "CRITICAL";
  if (v === "HIGH" || v === "ERROR") return "HIGH";
  if (v.startsWith("MED") || v === "MODERATE" || v === "WARNING") return "MEDIUM";
  if (v === "LOW" || v === "STYLE") return "LOW";
  return "INFO";
};
const rel = (dir: string, p: unknown) => String(p ?? "").replace(/\\/g, "/").replace(dir.replace(/\\/g, "/") + "/", "").replace(/^\.\//, "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

const ADAPTERS: Adapter[] = [
  {
    name: "gitleaks",
    kind: "segredos",
    bin: "gitleaks",
    // --redact: o relatório nunca contém o segredo
    args: (dir, out) => ["detect", "--no-git", "--redact", "--no-banner", "--exit-code", "0", "--source", dir, "--report-format", "json", "--report-path", out],
    parse: (json, dir) =>
      arr(json).map((x) => {
        const o = obj(x);
        const file = rel(dir, o.File);
        return {
          tool: "gitleaks",
          ruleId: String(o.RuleID ?? "secret"),
          title: `Segredo vazado: ${String(o.Description ?? o.RuleID ?? "credencial")}`,
          description: `Gitleaks encontrou ${String(o.RuleID ?? "um segredo")} em ${file}.`,
          category: "segredo",
          severity: /(^|\/)(tests?|fixtures?)\//.test(file) ? "MEDIUM" : "CRITICAL",
          cwe: "CWE-798",
          location: `${file}:${o.StartLine ?? 0}`,
          evidence: maskEvidence(String(o.Match ?? "REDACTED")),
          impact: "Credencial exposta no código.",
          recommendation: "Revogar e trocar a credencial, remover do código e do histórico.",
          fpKey: `${o.RuleID}:${file}:${maskEvidence(String(o.Match ?? ""))}`,
        };
      }),
  },
  {
    name: "semgrep",
    kind: "sast",
    bin: "semgrep",
    stdout: true,
    // Regras locais: SEMGREP_RULES aponta para um arquivo/pasta de regras no worker
    // (sem acesso à internet o registro p/default não baixa).
    args: (dir) => ["scan", "--json", "--quiet", "--disable-version-check", "--metrics=off", "--config", process.env.SEMGREP_RULES || "p/default", dir],
    parse: (json, dir) =>
      arr(obj(json).results).map((x) => {
        const o = obj(x);
        const extra = obj(o.extra);
        const meta = obj(extra.metadata);
        const cwe = arr(meta.cwe)[0];
        const file = rel(dir, o.path);
        const line = obj(o.start).line ?? 0;
        return {
          tool: "semgrep",
          ruleId: String(o.check_id ?? "semgrep"),
          title: String(extra.message ?? o.check_id ?? "Achado do Semgrep").split("\n")[0].slice(0, 160),
          description: String(extra.message ?? ""),
          category: String(meta.vulnerability_class ? arr(meta.vulnerability_class)[0] : meta.category ?? "sast").toLowerCase(),
          severity: sev(meta.impact ?? extra.severity),
          cwe: cwe ? String(cwe).split(":")[0] : null,
          location: `${file}:${line}`,
          evidence: maskEvidence(String(extra.lines ?? "")),
          impact: String(meta.impact ?? ""),
          recommendation: String(extra.fix ?? meta.references ?? "Ver a regra do Semgrep."),
          fpKey: `${o.check_id}:${String(extra.lines ?? "").trim()}`,
        };
      }),
  },
  {
    name: "osv-scanner",
    kind: "dependências",
    bin: "osv-scanner",
    stdout: true,
    args: (dir) => ["--format", "json", "-r", dir],
    parse: (json, dir) => {
      const out: RawFinding[] = [];
      for (const r of arr(obj(json).results)) {
        const src = rel(dir, obj(obj(r).source).path);
        for (const p of arr(obj(r).packages)) {
          const pkg = obj(obj(p).package);
          const groups = arr(obj(p).groups);
          for (const v of arr(obj(p).vulnerabilities)) {
            const vo = obj(v);
            const id = String(vo.id);
            const g = groups.map(obj).find((gg) => arr(gg.ids).includes(id));
            const score = Number(g?.max_severity);
            const s: Severity = Number.isFinite(score) ? (score >= 9 ? "CRITICAL" : score >= 7 ? "HIGH" : score >= 4 ? "MEDIUM" : "LOW") : sev(obj(vo.database_specific).severity);
            out.push({
              tool: "osv-scanner",
              ruleId: id,
              title: `${pkg.name}@${pkg.version}: ${String(vo.summary ?? id)}`.slice(0, 180),
              description: String(vo.details ?? vo.summary ?? "").slice(0, 2000),
              category: "dependência",
              severity: s,
              cvss: Number.isFinite(score) ? score : null,
              cwe: arr(obj(vo.database_specific).cwe_ids)[0] ? String(arr(obj(vo.database_specific).cwe_ids)[0]) : null,
              location: src,
              evidence: `${pkg.name}@${pkg.version} (${pkg.ecosystem}) — ${id}`,
              impact: "Versão com vulnerabilidade conhecida publicada.",
              recommendation: "Atualizar para uma versão corrigida (ver o aviso).",
              fpKey: `${id}:${pkg.name}`,
            });
          }
        }
      }
      return out;
    },
  },
  {
    name: "trivy",
    kind: "container / dependências / IaC",
    bin: "trivy",
    args: (dir, out) => ["fs", "--quiet", "--format", "json", "--scanners", "vuln,misconfig", "--output", out, dir],
    parse: (json) => {
      const out: RawFinding[] = [];
      for (const r of arr(obj(json).Results)) {
        const ro = obj(r);
        const target = String(ro.Target ?? "");
        for (const v of arr(ro.Vulnerabilities)) {
          const vo = obj(v);
          out.push({
            tool: "trivy",
            ruleId: String(vo.VulnerabilityID),
            title: `${vo.PkgName}@${vo.InstalledVersion}: ${String(vo.Title ?? vo.VulnerabilityID)}`.slice(0, 180),
            description: String(vo.Description ?? "").slice(0, 2000),
            category: "dependência",
            severity: sev(vo.Severity),
            cwe: arr(vo.CweIDs)[0] ? String(arr(vo.CweIDs)[0]) : null,
            location: target,
            evidence: `${vo.PkgName}@${vo.InstalledVersion}${vo.FixedVersion ? ` → corrigido em ${vo.FixedVersion}` : ""}`,
            impact: "Vulnerabilidade conhecida em pacote instalado.",
            recommendation: vo.FixedVersion ? `Atualizar ${vo.PkgName} para ${vo.FixedVersion}.` : "Acompanhar a correção do fornecedor.",
            fpKey: `${vo.VulnerabilityID}:${vo.PkgName}`,
          });
        }
        for (const m of arr(ro.Misconfigurations)) {
          const mo = obj(m);
          out.push({
            tool: "trivy",
            ruleId: String(mo.ID ?? mo.AVDID),
            title: String(mo.Title ?? mo.ID),
            description: String(mo.Description ?? mo.Message ?? ""),
            category: "configuração",
            severity: sev(mo.Severity),
            location: `${target}:${obj(mo.CauseMetadata).StartLine ?? 0}`,
            evidence: maskEvidence(String(mo.Message ?? "")),
            impact: String(mo.Description ?? ""),
            recommendation: String(mo.Resolution ?? ""),
            fpKey: `${mo.ID}:${target}`,
          });
        }
      }
      return out;
    },
  },
  {
    name: "hadolint",
    kind: "container",
    bin: "hadolint",
    stdout: true,
    applies: (files) => files.some((f) => /(^|\/)Dockerfile$/i.test(f)),
    args: (dir) => ["-f", "json", "--no-fail", path.join(dir, "Dockerfile")],
    parse: (json, dir) =>
      arr(json).map((x) => {
        const o = obj(x);
        return {
          tool: "hadolint",
          ruleId: String(o.code),
          title: `Dockerfile: ${String(o.message ?? o.code)}`.slice(0, 180),
          description: String(o.message ?? ""),
          category: "container",
          severity: o.level === "error" ? "MEDIUM" : o.level === "warning" ? "LOW" : "INFO",
          location: `${rel(dir, o.file)}:${o.line ?? 0}`,
          evidence: String(o.code),
          impact: "Boas práticas de imagem de container.",
          recommendation: `Ver https://github.com/hadolint/hadolint/wiki/${o.code}`,
          fpKey: `${o.code}:${o.line}`,
        };
      }),
  },
  {
    name: "checkov",
    kind: "IaC",
    bin: "checkov",
    stdout: true,
    applies: (files) => files.some((f) => /\.(tf|ya?ml|json)$/i.test(f) && /(terraform|k8s|kubernetes|helm|cloudformation|\.tf$|docker-compose)/i.test(f)),
    args: (dir) => ["-d", dir, "-o", "json", "--quiet", "--compact"],
    parse: (json, dir) => {
      const reports = Array.isArray(json) ? json : [json];
      return reports.flatMap((r) =>
        arr(obj(obj(r).results).failed_checks).map((x) => {
          const o = obj(x);
          return {
            tool: "checkov",
            ruleId: String(o.check_id),
            title: String(o.check_name ?? o.check_id).slice(0, 180),
            description: String(o.check_name ?? ""),
            category: "iac",
            severity: o.severity ? sev(o.severity) : "MEDIUM",
            location: `${rel(dir, o.file_path)}:${arr(o.file_line_range)[0] ?? 0}`,
            evidence: String(o.resource ?? ""),
            impact: "Configuração de infraestrutura insegura.",
            recommendation: String(o.guideline ?? "Ver a regra do Checkov."),
            fpKey: `${o.check_id}:${o.resource}`,
          };
        }),
      );
    },
  },
];

const available = new Map<string, Promise<boolean>>();

/** Testa (uma vez por processo) se o binário existe e responde. */
export function hasTool(bin: string): Promise<boolean> {
  if (process.env.SECURITY_EXTERNAL_TOOLS === "false") return Promise.resolve(false);
  let p = available.get(bin);
  if (!p) {
    p = runCommand([bin, "--version"], process.cwd(), { timeoutMs: 15_000, env: cleanEnv() })
      .then((r) => r.status === "PASSED")
      .catch(() => false);
    available.set(bin, p);
  }
  return p;
}

export const EXTERNAL_TOOLS = ADAPTERS.map((a) => ({ name: a.name, kind: a.kind }));

/** Roda as ferramentas externas disponíveis numa pasta materializada da varredura. */
export async function runExternalTools(dir: string | null, files: string[], work: string): Promise<{ tools: ToolRun[]; findings: RawFinding[]; log: string[] }> {
  const tools: ToolRun[] = [];
  const findings: RawFinding[] = [];
  const log: string[] = [];
  for (const a of ADAPTERS) {
    if (a.applies && !a.applies(files)) {
      tools.push({ name: a.name, kind: a.kind, status: "skipped", findings: 0, durationMs: 0, note: "nada a analisar neste projeto", external: true });
      continue;
    }
    if (!(await hasTool(a.bin))) {
      tools.push({ name: a.name, kind: a.kind, status: "unavailable", findings: 0, durationMs: 0, note: `não instalado neste servidor (${a.bin})`, external: true });
      continue;
    }
    if (!dir) {
      tools.push({ name: a.name, kind: a.kind, status: "skipped", findings: 0, durationMs: 0, note: "sem cópia local do código para analisar", external: true });
      continue;
    }
    const out = path.join(work, `${a.name}.json`);
    const home = path.join(work, "home");
    await fs.mkdir(home, { recursive: true });
    const r = await runCommand([a.bin, ...a.args(dir, out)], work, { timeoutMs: TIMEOUT(), env: cleanEnv(process.env, home) });
    try {
      const text = a.stdout ? r.output.slice(r.output.indexOf(r.output.trimStart().startsWith("[") ? "[" : "{")) : await fs.readFile(out, "utf8");
      const parsed = a.parse(JSON.parse(text || "[]"), dir);
      findings.push(...parsed);
      tools.push({ name: a.name, kind: a.kind, status: r.status === "TIMEOUT" ? "error" : "ran", findings: parsed.length, durationMs: r.durationMs, note: r.status === "TIMEOUT" ? "estourou o tempo" : `${parsed.length} achado(s)`, external: true });
      log.push(`[${a.name}] ${parsed.length} achado(s) em ${r.durationMs} ms`);
    } catch (e) {
      tools.push({ name: a.name, kind: a.kind, status: "error", findings: 0, durationMs: r.durationMs, note: `saída ilegível: ${(e as Error).message.slice(0, 120)}`, external: true });
      log.push(`[${a.name}] falhou: ${maskEvidence(r.output.slice(-600))}`);
    }
  }
  return { tools, findings, log };
}
