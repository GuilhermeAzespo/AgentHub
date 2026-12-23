// Regras de contexto da Bia (puras, testáveis): distinguem uma falha real de
// uma ocorrência que só PARECE falha por causa de onde está.
//  - definição de regra do próprio scanner (o regex que procura SQL concatenado
//    "contém" SQL concatenado);
//  - fixture/código de teste (não roda em produção) — nunca para segredos;
//  - valor de exemplo em arquivo modelo (.env.example) — só se o valor for
//    claramente um placeholder (localhost, changeme, usuário = senha...).
// O resultado nunca descarta a ocorrência: ela fica registrada como falso
// positivo, com a justificativa, no painel e no relatório.
import type { RawFinding } from "./types";

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|fixtures?|__fixtures__|__mocks__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
const SCANNER_PATH = /(^|\/)(scanners?|rules|detectors?|semgrep|linters?)\//i;
const EXAMPLE_FILE = /(^|\/)(\.env\.(example|sample|template|dist)|[^/]+\.(example|sample|template|dist))$/i;

/** Linha que é a definição de um padrão (regex literal, new RegExp, ou texto de regra). */
function isRuleDefinitionLine(line: string, path: string): boolean {
  const l = line.trim();
  if (/^(re|regex|regexp|pattern|rx|match)\s*:\s*\/.+\/[dgimsuy]*,?$/i.test(l)) return true;
  if (/\bnew RegExp\s*\(/.test(l)) return true;
  // Em arquivo de regras: uma linha que é só uma string literal (lista de padrões).
  if (SCANNER_PATH.test(path) && /^["'`].*["'`],?$/.test(l)) return true;
  return false;
}

const PLACEHOLDER_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|db|postgres|postgresql|mysql|redis|host\.docker\.internal|[\w-]+\.(example|test|invalid|local)|example\.(com|org|net))$/i;
const PLACEHOLDER_SECRET = /^(changeme|change-me|change_me|password|senha|secret|segredo|example|exemplo|test|teste|dummy|placeholder|xxx+|\*+|<[^>]+>|\$\{[^}]+\}|your[-_]?\w*|sua[-_]?\w*)$/i;

/** Valor de exemplo numa linha de arquivo modelo (sem nunca expor o valor). */
function isPlaceholderLine(line: string): boolean {
  const l = line.trim();
  const value = l.replace(/^[A-Za-z_][\w.]*\s*[:=]\s*/, "").replace(/^["']|["']$/g, "");
  if (!value) return true;
  // A URL pode estar no valor ou num comentário ("# Local: postgresql://u:p@localhost/db").
  const url = l.match(/[a-z][a-z0-9+.-]*:\/\/([^:/@\s]+):([^@/\s]*)@([^:/?#\s]+)/i);
  if (url) {
    const [, user, pass, host] = url;
    return PLACEHOLDER_HOST.test(host) || PLACEHOLDER_SECRET.test(pass) || user === pass;
  }
  return PLACEHOLDER_SECRET.test(value);
}

/** Justificativa de falso positivo por contexto, ou null (= tratar como falha real). */
export function contextVerdict(raw: Pick<RawFinding, "category" | "tool">, path: string, line: string | null): string | null {
  const p = path.replace(/\\/g, "/");
  const secret = /segredo|secret|credencial/i.test(raw.category);
  // Segredo numa string literal continua sendo segredo: só regex/RegExp contam como definição.
  if (line !== null && isRuleDefinitionLine(line, secret ? "" : p)) return "Bia (regra de contexto): a linha é a definição de um padrão do próprio scanner, não código que executa a operação.";
  if (EXAMPLE_FILE.test(p) && line !== null && isPlaceholderLine(line)) return "Bia (regra de contexto): valor de exemplo em arquivo modelo (.env.example), não uma credencial real.";
  if (!secret && TEST_PATH.test(p)) return "Bia (regra de contexto): código de teste/fixture, não roda em produção.";
  return null;
}

/** Aplica as regras de contexto aos achados de código, lendo a linha citada no arquivo. */
export function applyContext(findings: RawFinding[], files: { path: string; content: string }[]): number {
  const byPath = new Map(files.map((f) => [f.path.replace(/\\/g, "/"), f.content]));
  let n = 0;
  for (const f of findings) {
    if (f.contextFalsePositive || f.tool === "rex") continue;
    const m = f.location.replace(/\\/g, "/").match(/^(.*?):(\d+)(?:-\d+)?$/);
    const path = m ? m[1] : f.location.replace(/\\/g, "/");
    const content = byPath.get(path);
    const line = m && content !== undefined ? (content.split("\n")[Number(m[2]) - 1] ?? null) : null;
    const why = contextVerdict(f, path, line);
    if (why) {
      f.contextFalsePositive = why;
      n++;
    }
  }
  return n;
}
