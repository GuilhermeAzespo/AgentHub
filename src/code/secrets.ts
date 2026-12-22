// Varredura de segredos antes de gravar arquivos e antes de gerar a entrega.
// Os achados nunca trazem o valor encontrado: só arquivo, linha e tipo.

export interface SecretFinding {
  path: string;
  line: number;
  kind: string;
}

const RULES: { kind: string; re: RegExp }[] = [
  { kind: "token do GitHub", re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { kind: "token do GitHub", re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { kind: "chave da AWS", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "chave privada", re: /-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/ },
  { kind: "chave da Anthropic", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: "chave da OpenAI", re: /\bsk-(proj-)?[A-Za-z0-9]{32,}\b/ },
  { kind: "token do Slack", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { kind: "chave do Google", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "chave do Stripe", re: /\b(sk|rk)_live_[A-Za-z0-9]{20,}/ },
  { kind: "URL com senha", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{6,}@[^\s]+/i },
  {
    kind: "senha ou segredo atribuído no código",
    re: /\b(password|passwd|senha|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i,
  },
];

/** Valores que claramente são exemplos e não devem disparar o alerta. */
const PLACEHOLDER = /(example|exemplo|placeholder|changeme|your[_-]?|seu[_-]?|xxx+|\*\*\*|<[^>]+>|\$\{|process\.env|dummy|fake|test(e)?[_-]?senha)/i;

export function scanText(path: string, content: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 4000) continue;
    for (const r of RULES) {
      const m = r.re.exec(line);
      if (!m) continue;
      if (r.kind.startsWith("senha") || r.kind === "URL com senha") {
        if (PLACEHOLDER.test(m[0])) continue;
      }
      out.push({ path, line: i + 1, kind: r.kind });
      break;
    }
  }
  return out;
}

export function scanFiles(files: { path: string; content: string }[]): SecretFinding[] {
  return files.flatMap((f) => scanText(f.path, f.content));
}

/** Remove qualquer valor de token conhecido de um texto (logs, erros). */
export function redact(text: string, secrets: (string | undefined | null)[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join("***");
  for (const r of RULES.slice(0, 9)) out = out.replace(new RegExp(r.re.source, "g"), "***");
  return out;
}
