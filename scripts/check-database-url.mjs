// Valida a DATABASE_URL antes das migrations e explica o problema no log,
// sem nunca imprimir a senha. Sai com código 1 se a URL for inválida.
const raw = process.env.DATABASE_URL ?? "";
const problems = [];

if (!raw) {
  console.error("[db-url] ERRO: DATABASE_URL não está definida.");
  process.exit(1);
}

let url = raw;
if (url !== url.trim()) problems.push("há espaços ou quebras de linha no início/fim do valor");
url = url.trim();
if (/^["'`]|["'`]$/.test(url)) problems.push("o valor está entre aspas: remova as aspas no Easypanel");

// Separa as partes manualmente (sem depender de a URL ser válida) para mascarar a senha.
const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(url.replace(/^["'`]|["'`]$/g, ""));
if (!m) {
  problems.push('não começa com "postgresql://"');
} else {
  const [, scheme, rest] = m;
  if (!/^postgres(ql)?$/i.test(scheme)) problems.push(`protocolo "${scheme}": use postgresql://`);

  const at = rest.lastIndexOf("@");
  const userinfo = at >= 0 ? rest.slice(0, at) : "";
  const hostPart = at >= 0 ? rest.slice(at + 1) : rest;
  const colon = userinfo.indexOf(":");
  const user = colon >= 0 ? userinfo.slice(0, colon) : userinfo;
  const password = colon >= 0 ? userinfo.slice(colon + 1) : "";

  const reserved = [...new Set(password.match(/[/#?@:\s%[\]]/g) ?? [])];
  const isEncoded = /%[0-9a-f]{2}/i.test(password);
  if (reserved.length && !(reserved.length === 1 && reserved[0] === "%" && isEncoded)) {
    problems.push(
      `a senha contém caractere(s) reservado(s) (${reserved.map((c) => JSON.stringify(c)).join(" ")}) ` +
        "que quebram a URL. Use uma senha só com letras e números, ou codifique-os " +
        '(ex.: "/"→%2F, "#"→%23, "?"→%3F, "@"→%40, ":"→%3A, "%"→%25).',
    );
  }
  if (/[\s#]/.test(user) || user.includes("/")) problems.push("o usuário contém caracteres inválidos");

  const hp = /^([^/:?#]*)(?::([^/?#]*))?(\/[^?#]*)?(\?.*)?$/.exec(hostPart);
  if (!hp) problems.push("não foi possível identificar host/porta/banco");
  else {
    const [, host, port, path, query] = hp;
    if (!host) problems.push("falta o host (use o host interno do serviço Postgres, ex.: agenthub_db)");
    if (port !== undefined && !/^\d{1,5}$/.test(port)) problems.push(`porta inválida: "${port}" (deve ser um número, ex.: 5432)`);
    if (!path || path === "/") problems.push("falta o nome do banco depois da porta (ex.: :5432/agenthub)");
    if (query && (query.match(/\?/g) ?? []).length > 1) problems.push('há mais de um "?" nos parâmetros; use "&" para separar (ex.: ?sslmode=disable&schema=public)');
    if (/^(USUARIO|SENHA|NOME_DO_BANCO)$/i.test(user) || /NOME_DO_BANCO/i.test(path ?? "")) {
      problems.push("a URL ainda tem os textos de exemplo da documentação (USUARIO/SENHA/NOME_DO_BANCO)");
    }
    const masked = `${scheme}://${user || "?"}:${password ? `***(${password.length} caracteres)` : "(sem senha)"}@${host}${port !== undefined ? `:${port}` : ""}${path ?? ""}${query ?? ""}`;
    console.log(`[db-url] DATABASE_URL lida como: ${masked}`);
  }
}

if (problems.length) {
  console.error("[db-url] ERRO: DATABASE_URL inválida:");
  for (const p of problems) console.error(`[db-url]   - ${p}`);
  console.error("[db-url] Formato esperado: postgresql://USUARIO:SENHA@HOST_INTERNO:5432/BANCO?schema=public");
  process.exit(1);
}
console.log("[db-url] formato OK.");
