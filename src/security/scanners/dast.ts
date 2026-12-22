// Teste dinâmico PASSIVO (DAST leve) em alvos AUTORIZADOS: headers de segurança,
// cookies, HTTPS/TLS e superfície exposta (/.env, /.git). Só requisições GET de
// leitura, sem payload de ataque, sem força bruta, com timeout. Quem chama
// garante que a URL está na lista de alvos permitidos (SecurityTarget).
import tls from "node:tls";
import { maskEvidence, type RawFinding, type ToolRun } from "../types";

const TIMEOUT_MS = 10_000;

async function get(url: string): Promise<Response | null> {
  try {
    return await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "AgentHub-SecurityCheck/1.0 (authorized target)" } });
  } catch {
    return null;
  }
}

function certDaysLeft(host: string, port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: TIMEOUT_MS }, () => {
      const cert = sock.getPeerCertificate();
      const authorized = sock.authorized;
      sock.end();
      if (!cert?.valid_to) return resolve(null);
      const days = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000);
      resolve(authorized ? days : -9999);
    });
    sock.on("error", () => resolve(null));
    sock.on("timeout", () => {
      sock.destroy();
      resolve(null);
    });
  });
}

export async function passiveDast(targetUrl: string): Promise<{ tool: ToolRun; findings: RawFinding[]; log: string[] }> {
  const started = Date.now();
  const findings: RawFinding[] = [];
  const log: string[] = [];
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return { tool: { name: "agenthub-dast", kind: "dast", status: "error", findings: 0, durationMs: 0, note: "URL inválida", external: false }, findings, log };
  }
  const f = (id: string, title: string, severity: RawFinding["severity"], cwe: string, evidence: string, impact: string, fix: string, category = "headers"): RawFinding => ({
    tool: "agenthub-dast",
    ruleId: id,
    title,
    description: `${title} em ${url.origin}.`,
    category,
    severity,
    cwe,
    location: `GET ${url.origin}${url.pathname}`,
    evidence: maskEvidence(evidence),
    impact,
    recommendation: fix,
    fpKey: `${id}:${url.origin}`,
  });

  const res = await get(url.toString());
  if (!res) {
    return { tool: { name: "agenthub-dast", kind: "dast", status: "error", findings: 0, durationMs: Date.now() - started, note: `alvo não respondeu em ${TIMEOUT_MS / 1000}s`, external: false }, findings, log: [`GET ${url} sem resposta`] };
  }
  log.push(`GET ${url} → ${res.status}`);
  const h = res.headers;
  const isHttps = url.protocol === "https:";
  if (!h.get("content-security-policy")) findings.push(f("hdr-csp", "Sem Content-Security-Policy", "MEDIUM", "CWE-693", "content-security-policy ausente", "Sem CSP, um XSS consegue carregar e executar qualquer script.", "Definir uma CSP restritiva (default-src 'self')."));
  if (!h.get("x-content-type-options")) findings.push(f("hdr-nosniff", "Sem X-Content-Type-Options: nosniff", "LOW", "CWE-693", "x-content-type-options ausente", "O navegador pode interpretar arquivos com o tipo errado.", "Enviar X-Content-Type-Options: nosniff."));
  if (!h.get("x-frame-options") && !/frame-ancestors/i.test(h.get("content-security-policy") ?? ""))
    findings.push(f("hdr-frame", "Página pode ser embutida em iframe (clickjacking)", "MEDIUM", "CWE-1021", "x-frame-options e frame-ancestors ausentes", "Outro site pode sobrepor a página e induzir cliques.", "X-Frame-Options: DENY ou CSP frame-ancestors 'none'."));
  if (!h.get("referrer-policy")) findings.push(f("hdr-referrer", "Sem Referrer-Policy", "LOW", "CWE-200", "referrer-policy ausente", "URLs internas podem vazar para outros sites.", "Referrer-Policy: strict-origin-when-cross-origin."));
  if (isHttps && !h.get("strict-transport-security")) findings.push(f("hdr-hsts", "Sem HSTS", "MEDIUM", "CWE-319", "strict-transport-security ausente", "Primeiro acesso pode ser rebaixado para HTTP.", "Strict-Transport-Security: max-age=31536000; includeSubDomains."));
  const server = h.get("server") ?? "";
  const powered = h.get("x-powered-by") ?? "";
  if (/\d/.test(server) || powered) findings.push(f("hdr-banner", "Servidor expõe versão/tecnologia", "INFO", "CWE-200", `server: ${server} ${powered ? `x-powered-by: ${powered}` : ""}`.trim(), "Facilita achar exploits para a versão exata.", "Remover X-Powered-By e a versão do header Server."));
  const cookies = typeof (h as unknown as { getSetCookie?: () => string[] }).getSetCookie === "function" ? (h as unknown as { getSetCookie: () => string[] }).getSetCookie() : [h.get("set-cookie") ?? ""].filter(Boolean);
  for (const c of cookies) {
    const name = c.split("=")[0];
    const flags = c.toLowerCase();
    const missing = [!flags.includes("httponly") && "HttpOnly", isHttps && !flags.includes("secure") && "Secure", !flags.includes("samesite") && "SameSite"].filter(Boolean);
    if (missing.length) findings.push(f(`cookie-${name}`, `Cookie ${name} sem ${missing.join(", ")}`, "MEDIUM", "CWE-1004", `${name}=…; faltando ${missing.join(", ")}`, "Cookie de sessão pode ser lido por script ou enviado em requisição de outro site (CSRF).", "Marcar cookies de sessão com HttpOnly, Secure e SameSite=Lax/Strict.", "sessão"));
  }

  if (isHttps) {
    const days = await certDaysLeft(url.hostname, Number(url.port) || 443);
    if (days === -9999) findings.push(f("tls-invalid", "Certificado TLS inválido ou não confiável", "HIGH", "CWE-295", "certificado não validou", "Usuários aprendem a ignorar o aviso; permite man-in-the-middle.", "Instalar certificado válido (ex.: Let's Encrypt no Easypanel).", "tls"));
    else if (days !== null && days < 15) findings.push(f("tls-expiring", `Certificado TLS vence em ${days} dia(s)`, days < 0 ? "HIGH" : "MEDIUM", "CWE-298", `vence em ${days} dia(s)`, "O site fica fora do ar ou com aviso de segurança.", "Renovar o certificado / conferir a renovação automática.", "tls"));
    log.push(`TLS: ${days === null ? "não verificado" : days === -9999 ? "inválido" : `${days} dia(s) de validade`}`);
  } else {
    findings.push(f("no-https", "Alvo servido sem HTTPS", "MEDIUM", "CWE-319", `${url.origin}`, "Tráfego (inclusive sessão) pode ser lido na rede.", "Servir só por HTTPS e redirecionar HTTP → HTTPS.", "tls"));
  }

  // Superfície exposta: arquivos que nunca deveriam ser públicos (só leitura).
  for (const [p, sevr, title] of [
    ["/.env", "CRITICAL", "Arquivo .env acessível publicamente"],
    ["/.git/config", "HIGH", "Pasta .git acessível publicamente"],
  ] as const) {
    const r = await get(new URL(p, url.origin).toString());
    if (r && r.status === 200) {
      const body = (await r.text().catch(() => "")).slice(0, 500);
      const looks = p === "/.env" ? /^[A-Z0-9_]+=/m.test(body) : /\[core\]/.test(body);
      if (looks) findings.push(f(`exposed-${p}`, title, sevr, "CWE-538", `GET ${p} → 200 (conteúdo mascarado)`, "Vazamento de configuração, credenciais ou código-fonte.", `Bloquear ${p} no servidor/proxy e trocar qualquer credencial exposta.`, "exposição"));
      log.push(`GET ${p} → ${r.status}${looks ? " (exposto!)" : ""}`);
    } else log.push(`GET ${p} → ${r?.status ?? "sem resposta"}`);
  }

  return {
    tool: { name: "agenthub-dast", kind: "dast", status: "ran", findings: findings.length, durationMs: Date.now() - started, note: `headers, cookies, TLS e superfície exposta de ${url.origin}`, external: false },
    findings,
    log,
  };
}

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
