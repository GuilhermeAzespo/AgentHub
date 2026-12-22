// Validação de caminhos dentro do workspace da missão. Tudo que um agente
// escreve passa por aqui: nada de caminho absoluto, "..", barra invertida,
// pasta .git ou arquivos sensíveis (segredos, chaves, credenciais).

export type PathCheck = { ok: true; path: string } | { ok: false; path: string; reason: string };

const MAX_PATH = 200;
const MAX_DEPTH = 12;

/** Arquivos que nunca entram em commit, diff ou artefato. */
const SENSITIVE: { test: (name: string, full: string) => boolean; why: string }[] = [
  { test: (n) => /^\.env($|\.)/i.test(n) && n.toLowerCase() !== ".env.example", why: "arquivo .env (variáveis de ambiente)" },
  { test: (n) => n === "Github" || n.toLowerCase() === "@github", why: "arquivo de credenciais do GitHub" },
  { test: (n) => /\.(pem|key|p12|pfx|jks|keystore|ppk|asc|gpg)$/i.test(n), why: "chave ou certificado privado" },
  { test: (n) => /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i.test(n), why: "chave SSH" },
  { test: (n) => /^(\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.htpasswd)$/i.test(n), why: "arquivo de credenciais" },
  { test: (n) => /^(credentials?|secrets?|service[-_]?account)([-_.].*)?\.(json|ya?ml|toml|txt|ini)$/i.test(n), why: "arquivo de credenciais" },
  { test: (_n, f) => /(^|\/)\.(ssh|aws|gnupg|docker)\//i.test(f), why: "pasta de credenciais" },
];

export function sensitiveReason(path: string): string | null {
  const name = path.split("/").pop() ?? path;
  for (const s of SENSITIVE) if (s.test(name, path)) return s.why;
  return null;
}

/** Normaliza e valida um caminho relativo vindo de um agente ou do usuário. */
export function checkPath(raw: string): PathCheck {
  const path = (raw ?? "").trim();
  const fail = (reason: string): PathCheck => ({ ok: false, path, reason });
  if (!path) return fail("caminho vazio");
  if (path.length > MAX_PATH) return fail("caminho longo demais");
  if (path.includes("\0")) return fail("caractere inválido");
  if (path.includes("\\")) return fail("use / como separador");
  if (path.startsWith("/") || /^[a-zA-Z]:/.test(path) || path.startsWith("~")) return fail("caminho absoluto não é permitido");
  const parts = path.split("/");
  if (parts.length > MAX_DEPTH) return fail("pastas demais");
  for (const p of parts) {
    if (p === "" || p === ".") return fail("caminho malformado");
    if (p === "..") return fail("não é permitido sair do workspace (..)");
    if (p === ".git") return fail("a pasta .git é gerenciada pelo AgentHub");
    if (p === "node_modules") return fail("node_modules não entra na entrega");
    if (/[<>:"|?*\x00-\x1f]/.test(p)) return fail("caractere inválido no nome");
  }
  const sensitive = sensitiveReason(path);
  if (sensitive) return fail(`arquivo sensível bloqueado: ${sensitive}`);
  return { ok: true, path };
}

/** Linguagem para o realce de sintaxe, pela extensão. */
export function languageOf(path: string): string {
  const name = path.toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const map: Record<string, string> = {
    ts: "ts", tsx: "ts", js: "js", jsx: "js", mjs: "js", cjs: "js",
    json: "json", css: "css", scss: "css", html: "html", htm: "html", svg: "html", xml: "html",
    md: "md", markdown: "md", py: "py", sh: "sh", yml: "yaml", yaml: "yaml", sql: "sql", prisma: "ts",
  };
  if (name.endsWith("dockerfile")) return "sh";
  return map[ext] ?? "text";
}

export function isProbablyBinary(content: string): boolean {
  return content.includes("\0");
}
