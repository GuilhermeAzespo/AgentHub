// Teste dinâmico DIRECIONADO a um alvo autorizado (substitui o DAST passivo
// genérico). Só leitura, sem payload de ataque, sem força bruta. Toda requisição:
//   - passa pela política de endereços (metadados/privados bloqueados);
//   - conecta no IP resolvido e validado (sem nova resolução);
//   - fica no host, porta e caminhos do escopo (redirecionamento para outro
//     domínio é registrado e NÃO seguido);
//   - respeita req/s, concorrência, janela de horário, duração máxima e o botão
//     de parar; usa o User-Agent do AgentHub Security.
// SOMENTE NO SERVIDOR.
import { isCertError, Limiter, pinnedRequest, probePort, resolveHost, StopError, type PinnedResponse } from "../net";
import {
  addressPolicy,
  inScope,
  inWindow,
  ipVersion,
  isReservedHost,
  PHASE_LABEL,
  type PhaseKey,
  type ScopeLike,
  type TargetEnvironment,
  type TargetKind,
} from "../target";
import { maskEvidence, type RawFinding, type Severity, type ToolRun } from "../types";

export interface DastTarget extends ScopeLike {
  id: string;
  kind: TargetKind;
  value: string;
  url: string;
  environment: TargetEnvironment;
  internalConfirmedBy: string | null;
  allowedTests: string[];
  allowedPorts: number[];
  credentialRef: string | null;
  maxRps: number;
  maxConcurrency: number;
  maxDurationMin: number;
  windowStart: string | null;
  windowEnd: string | null;
  isDemo: boolean;
}

export type PhaseStatus = "running" | "done" | "skipped" | "error" | "stopped";

export interface DastHooks {
  phase(key: PhaseKey, status: PhaseStatus, note?: string): Promise<void>;
  shouldStop(): Promise<boolean>;
  signal?: AbortSignal;
}

export interface DastResult {
  tools: ToolRun[];
  findings: RawFinding[];
  log: string[];
  ips: string[];
  pinnedIp: string | null;
  /** motivo da interrupção (parada do usuário ou duração máxima) */
  stopped: string | null;
  /** motivo de não ter testado (janela, autorização, endereço bloqueado, DNS) */
  blocked: string | null;
  requests: number;
  completed: PhaseKey[];
}

const SENSITIVE_PORTS: Record<number, string> = {
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  445: "SMB",
  1433: "SQL Server",
  2375: "Docker API",
  3306: "MySQL",
  3389: "RDP",
  5432: "PostgreSQL",
  5900: "VNC",
  6379: "Redis",
  9200: "Elasticsearch",
  11211: "Memcached",
  27017: "MongoDB",
};

const SURFACE: { path: string; id: string; severity: Severity; title: string; looks: (b: string) => boolean; impact: string }[] = [
  { path: ".env", id: "exposed-/.env", severity: "CRITICAL", title: "Arquivo .env acessível publicamente", looks: (b) => /^[A-Z0-9_]+=/m.test(b), impact: "Vazamento de configuração e credenciais." },
  { path: ".git/config", id: "exposed-/.git/config", severity: "HIGH", title: "Pasta .git acessível publicamente", looks: (b) => /\[core\]/.test(b), impact: "Permite baixar o código-fonte e o histórico (com segredos antigos)." },
  { path: ".git/HEAD", id: "exposed-/.git/HEAD", severity: "HIGH", title: "Pasta .git acessível publicamente (HEAD)", looks: (b) => /^ref: refs\//.test(b), impact: "Permite reconstruir o repositório publicado." },
  { path: ".DS_Store", id: "exposed-/.DS_Store", severity: "LOW", title: "Arquivo .DS_Store publicado", looks: (b) => b.includes("Bud1"), impact: "Revela nomes de arquivos e pastas internas." },
  { path: "server-status", id: "exposed-/server-status", severity: "MEDIUM", title: "Página server-status do Apache exposta", looks: (b) => /Apache Server Status/i.test(b), impact: "Mostra requisições em andamento, IPs de clientes e caminhos internos." },
  { path: "phpinfo.php", id: "exposed-/phpinfo.php", severity: "MEDIUM", title: "phpinfo() exposto", looks: (b) => /phpinfo\(\)|PHP Version/i.test(b), impact: "Expõe versões, caminhos e variáveis de ambiente do servidor." },
];

const lc = (h: Record<string, string>, k: string) => h[k.toLowerCase()] ?? "";

/** Junta o caminho base do alvo com um caminho relativo. */
function join(base: string, rel: string) {
  return `${base.endsWith("/") ? base : `${base}/`}${rel.replace(/^\//, "")}`;
}

export async function runTargetedDast(t: DastTarget, phases: PhaseKey[], hooks: DastHooks, opts: { simulate: boolean; now?: Date; env?: Record<string, string | undefined> }): Promise<DastResult> {
  const out: DastResult = { tools: [], findings: [], log: [], ips: [], pinnedIp: null, stopped: null, blocked: null, requests: 0, completed: [] };
  const dyn = phases.filter((p) => ["dns", "tls_headers", "surface", "auth", "ports"].includes(p));
  if (!dyn.length) return out;
  const started = Date.now();
  const base = new URL(t.url);

  const skipRest = async (from: number, status: PhaseStatus, note: string) => {
    for (const p of dyn.slice(from)) await hooks.phase(p, status, note);
  };

  if (!inWindow(t.windowStart, t.windowEnd, opts.now)) {
    out.blocked = `fora da janela permitida do alvo (${t.windowStart}–${t.windowEnd}, horário de Brasília)`;
    out.log.push(`Testes dinâmicos não rodaram: ${out.blocked}.`);
    out.tools.push(tool("skipped", 0, out.blocked, 0));
    await skipRest(0, "skipped", out.blocked);
    return out;
  }

  // ------------------------------------------------------------ simulação
  if (opts.simulate || t.isDemo) {
    // Simulação só existe para domínio reservado (.test, .example...). Alvo real nunca é imitado.
    if (!isReservedHost(t.host)) {
      out.blocked = "simulação recusada: o alvo é real (só domínios de exemplo são simulados)";
      out.log.push(`Testes dinâmicos não rodaram: ${out.blocked}.`);
      out.tools.push(tool("skipped", 0, out.blocked, 0));
      await skipRest(0, "skipped", out.blocked);
      return out;
    }
    return simulate(t, dyn, hooks, out);
  }

  const f = (phase: PhaseKey, id: string, title: string, severity: Severity, cwe: string, evidence: string, impact: string, fix: string, category: string, path: string = base.pathname, fpKey?: string): RawFinding => ({
    tool: "agenthub-dast",
    ruleId: id,
    title,
    description: `${title} em ${base.origin}${path === "/" ? "" : path}.`,
    category,
    severity,
    cwe,
    location: `GET ${base.origin}${path}`,
    evidence: maskEvidence(evidence),
    impact,
    recommendation: fix,
    fpKey: fpKey ?? `${id}:${base.origin}`,
    target: { id: t.id, host: t.host, ip: out.pinnedIp, port: t.port, path },
    phase,
  });

  let limiter: Limiter | null = null;
  // Certificado inválido visto nesta execução: credencial nunca é enviada.
  let certError: string | null = null;
  const request = async (path: string, headers?: Record<string, string>, credential = false): Promise<PinnedResponse | null> => {
    const u = new URL(path, base.origin);
    const s = inScope(t, u);
    if (!s.ok) {
      out.log.push(`[escopo] ${u.pathname} não testado: ${s.reason}.`);
      return null;
    }
    if (!limiter || !out.pinnedIp) return null;
    if (credential && certError) {
      out.log.push(`GET ${u.pathname} não enviado: certificado inválido (${certError}); a credencial de teste nunca vai por conexão sem verificação.`);
      return null;
    }
    try {
      const r = await limiter.run(() => pinnedRequest({ url: u, ip: out.pinnedIp!, headers, signal: hooks.signal, tls: "verify" }));
      out.log.push(`GET ${u.pathname} → ${r.status} (${r.ms} ms, ${out.pinnedIp})`);
      return r;
    } catch (e) {
      if (e instanceof StopError) throw e;
      if ((e as Error).name === "AbortError") throw new StopError("execução interrompida pelo usuário");
      if (u.protocol === "https:" && isCertError(e)) {
        certError = (e as Error).message;
        if (credential) {
          out.log.push(`GET ${u.pathname} não enviado com credencial: certificado inválido (${certError}).`);
          return null;
        }
        // Sem credencial: lê só os cabeçalhos para registrar o problema de TLS.
        try {
          const r = await limiter.run(() => pinnedRequest({ url: u, ip: out.pinnedIp!, headers, signal: hooks.signal, tls: "inspect" }));
          out.log.push(`GET ${u.pathname} → ${r.status} (certificado inválido; só inspeção de cabeçalhos, sem credencial)`);
          return r;
        } catch (e2) {
          if (e2 instanceof StopError) throw e2;
          out.log.push(`GET ${u.pathname} sem resposta: ${(e2 as Error).message}`);
          return null;
        }
      }
      out.log.push(`GET ${u.pathname} sem resposta: ${(e as Error).message}`);
      return null;
    }
  };

  let i = 0;
  try {
    for (i = 0; i < dyn.length; i++) {
      const phase = dyn[i];
      if (await hooks.shouldStop()) throw new StopError("execução interrompida pelo usuário");
      await hooks.phase(phase, "running");
      const t0 = Date.now();
      let note = "";

      if (phase === "dns") {
        const r = await resolveHost(t.host);
        out.ips = r.ips;
        if (!r.ips.length) {
          out.blocked = `DNS: ${r.error ?? "sem resposta"}`;
          await hooks.phase("dns", "error", out.blocked);
          out.tools.push(tool("error", 0, out.blocked, Date.now() - started));
          await skipRest(i + 1, "skipped", "o DNS não resolveu");
          return out;
        }
        const pol = addressPolicy(r.ips, t);
        out.log.push(`DNS ${t.host} → ${r.ips.join(", ")}`);
        if (!pol.ok) {
          out.blocked = `destino bloqueado pela proteção de rede: ${pol.blocked.map((b) => `${b.ip} (${b.reason})`).join("; ")}`;
          await hooks.phase("dns", "error", out.blocked);
          out.tools.push(tool("skipped", 0, out.blocked, Date.now() - started));
          await skipRest(i + 1, "skipped", "destino bloqueado");
          return out;
        }
        out.pinnedIp = r.ips.find((x) => ipVersion(x) === 4) ?? r.ips[0];
        limiter = new Limiter(t.maxRps, t.maxConcurrency, started + t.maxDurationMin * 60_000, () => hooks.shouldStop());
        note = `${r.ips.join(", ")} · conexões fixadas em ${out.pinnedIp}`;
      } else if (!limiter) {
        // Sem fase de DNS no plano (não acontece hoje): resolve e valida mesmo assim.
        await hooks.phase(phase, "skipped", "DNS não resolvido");
        continue;
      }

      if (phase === "tls_headers") {
        let res = await request(base.pathname);
        let path = base.pathname;
        for (let hop = 0; res && res.status >= 300 && res.status < 400 && res.location && hop < 3; hop++) {
          const next = new URL(res.location, new URL(path, base.origin));
          const s = inScope(t, next);
          if (!s.ok) {
            const other = `${next.protocol}//${next.host}`;
            out.log.push(`[redirecionamento] ${path} → ${other}${next.pathname}: ${s.reason}; registrado e NÃO seguido (sem autorização para esse destino).`);
            out.findings.push(
              f("tls_headers", "redirect-out-of-scope", `Redireciona para fora do alvo (${next.host})`, "INFO", "CWE-601", `${res.status} Location: ${other}${next.pathname}`, "O teste ativo parou no redirecionamento: o destino não está autorizado.", `Se ${next.host} também é seu, cadastre-o como alvo com autorização própria.`, "redirecionamento", path),
            );
            break;
          }
          path = next.pathname;
          res = await request(path);
        }
        if (!res) {
          out.blocked = out.blocked ?? "o alvo não respondeu";
          note = "o alvo não respondeu";
          await hooks.phase(phase, "error", note);
          continue;
        }
        const h = res.headers;
        const isHttps = base.protocol === "https:";
        if (!lc(h, "content-security-policy")) out.findings.push(f(phase, "hdr-csp", "Sem Content-Security-Policy", "MEDIUM", "CWE-693", "content-security-policy ausente", "Sem CSP, um XSS consegue carregar e executar qualquer script.", "Definir uma CSP restritiva (default-src 'self') e testar antes em modo report-only.", "headers"));
        if (!lc(h, "x-content-type-options")) out.findings.push(f(phase, "hdr-nosniff", "Sem X-Content-Type-Options: nosniff", "LOW", "CWE-693", "x-content-type-options ausente", "O navegador pode interpretar arquivos com o tipo errado.", "Enviar X-Content-Type-Options: nosniff.", "headers"));
        if (!lc(h, "x-frame-options") && !/frame-ancestors/i.test(lc(h, "content-security-policy")))
          out.findings.push(f(phase, "hdr-frame", "Página pode ser embutida em iframe (clickjacking)", "MEDIUM", "CWE-1021", "x-frame-options e frame-ancestors ausentes", "Outro site pode sobrepor a página e induzir cliques.", "X-Frame-Options: DENY ou CSP frame-ancestors 'none'.", "headers"));
        if (!lc(h, "referrer-policy")) out.findings.push(f(phase, "hdr-referrer", "Sem Referrer-Policy", "LOW", "CWE-200", "referrer-policy ausente", "URLs internas podem vazar para outros sites.", "Referrer-Policy: strict-origin-when-cross-origin.", "headers"));
        if (!lc(h, "permissions-policy")) out.findings.push(f(phase, "hdr-permissions", "Sem Permissions-Policy", "LOW", "CWE-693", "permissions-policy ausente", "Recursos do navegador (câmera, microfone, localização) ficam liberados por padrão.", "Desativar os recursos não usados com Permissions-Policy.", "headers"));
        if (isHttps && !lc(h, "strict-transport-security")) out.findings.push(f(phase, "hdr-hsts", "Sem HSTS", "MEDIUM", "CWE-319", "strict-transport-security ausente", "Primeiro acesso pode ser rebaixado para HTTP.", "Strict-Transport-Security: max-age=31536000; includeSubDomains.", "headers"));
        const server = lc(h, "server");
        const powered = lc(h, "x-powered-by");
        if (/\d/.test(server) || powered) out.findings.push(f(phase, "hdr-banner", "Servidor expõe versão/tecnologia", "INFO", "CWE-200", `server: ${server} ${powered ? `x-powered-by: ${powered}` : ""}`.trim(), "Facilita achar exploits para a versão exata.", "Remover X-Powered-By e a versão do header Server.", "headers"));
        for (const c of res.setCookies) {
          const name = c.split("=")[0];
          const flags = c.toLowerCase();
          const missing = [!flags.includes("httponly") && "HttpOnly", isHttps && !flags.includes("secure") && "Secure", !flags.includes("samesite") && "SameSite"].filter(Boolean);
          if (missing.length) out.findings.push(f(phase, `cookie-${name}`, `Cookie ${name} sem ${missing.join(", ")}`, "MEDIUM", "CWE-1004", `${name}=…; faltando ${missing.join(", ")}`, "Cookie de sessão pode ser lido por script ou enviado em requisição de outro site (CSRF).", "Marcar cookies de sessão com HttpOnly, Secure e SameSite=Lax/Strict.", "sessão"));
        }
        if (isHttps) {
          const tl = res.tls;
          if (tl && !tl.authorized) out.findings.push(f(phase, "tls-invalid", "Certificado TLS inválido ou não confiável", "HIGH", "CWE-295", `certificado não validou${tl.authorizationError ? ` (${tl.authorizationError})` : ""}`, "Usuários aprendem a ignorar o aviso; permite man-in-the-middle.", "Instalar certificado válido (ex.: Let's Encrypt no Easypanel).", "tls"));
          else if (tl?.daysLeft != null && tl.daysLeft < 15)
            out.findings.push(f(phase, "tls-expiring", `Certificado TLS vence em ${tl.daysLeft} dia(s)`, tl.daysLeft < 0 ? "HIGH" : "MEDIUM", "CWE-298", `vence em ${tl.daysLeft} dia(s)`, "O site fica fora do ar ou com aviso de segurança.", "Renovar o certificado / conferir a renovação automática.", "tls"));
          if (tl?.protocol && /^TLSv1(\.1)?$/.test(tl.protocol)) out.findings.push(f(phase, "tls-old", `Protocolo antigo aceito (${tl.protocol})`, "MEDIUM", "CWE-327", `negociado ${tl.protocol}`, "Versões antigas de TLS têm fraquezas conhecidas.", "Aceitar só TLS 1.2+ com cifras fortes.", "tls"));
          out.log.push(`TLS: ${tl ? `${tl.protocol ?? "?"}, ${tl.authorized ? "certificado válido" : "certificado NÃO confiável"}${tl.daysLeft != null ? `, vence em ${tl.daysLeft} dia(s)` : ""}` : "não verificado"}`);
          note = `HTTP ${res.status}; TLS ${tl?.protocol ?? "?"}${tl ? (tl.authorized ? ", certificado válido" : ", certificado inválido") : ""}`;
        } else {
          out.findings.push(f(phase, "no-https", "Alvo servido sem HTTPS", "MEDIUM", "CWE-319", base.origin, "Tráfego (inclusive sessão) pode ser lido na rede.", "Servir só por HTTPS e redirecionar HTTP → HTTPS.", "tls"));
          note = `HTTP ${res.status}; sem HTTPS`;
        }
      }

      if (phase === "surface") {
        let tested = 0;
        for (const s of SURFACE) {
          const path = join(base.pathname, s.path);
          const r = await request(path);
          if (!r) continue;
          tested++;
          if (r.status === 200 && s.looks(r.body.slice(0, 2000))) {
            out.findings.push(f(phase, s.id, s.title, s.severity, "CWE-538", `GET ${path} → 200 (conteúdo mascarado)`, s.impact, `Bloquear ${path} no servidor/proxy${s.severity === "CRITICAL" || s.severity === "HIGH" ? " e trocar qualquer credencial exposta" : ""}.`, "exposição", base.pathname, `${s.id}:${base.origin}`));
          }
        }
        // CORS: a API reflete qualquer origem com credenciais?
        const probeOrigin = "https://agenthub-cors-check.invalid";
        const c = await request(base.pathname, { origin: probeOrigin });
        if (c) {
          tested++;
          const acao = lc(c.headers, "access-control-allow-origin");
          const creds = /true/i.test(lc(c.headers, "access-control-allow-credentials"));
          if (acao === probeOrigin && creds) out.findings.push(f(phase, "cors-reflect", "CORS aceita qualquer origem com credenciais", "MEDIUM", "CWE-942", `Origin: ${probeOrigin} → Access-Control-Allow-Origin refletido + Allow-Credentials: true`, "Outro site pode ler respostas autenticadas do usuário.", "Listar só as origens necessárias e nunca refletir qualquer origem com credenciais.", "configuração"));
        }
        const sec = await request("/.well-known/security.txt");
        if (sec) {
          tested++;
          if (sec.status !== 200 || !/contact:/i.test(sec.body)) out.findings.push(f(phase, "no-security-txt", "Sem /.well-known/security.txt", "INFO", "CWE-1059", `GET /.well-known/security.txt → ${sec.status}`, "Quem encontra uma falha não sabe a quem avisar.", "Publicar security.txt com contato e política de divulgação.", "governança", "/.well-known/security.txt"));
        }
        note = `${tested} verificação(ões) de superfície`;
      }

      if (phase === "auth") {
        const env = opts.env ?? process.env;
        const raw = t.credentialRef ? env[t.credentialRef] : undefined;
        const m = raw?.match(/^([A-Za-z0-9-]{1,60}):\s*(.+)$/s);
        if (!raw || !m) {
          note = raw ? `o segredo ${t.credentialRef} não está no formato "Header: valor"` : `o segredo ${t.credentialRef} não está configurado no servidor`;
          out.log.push(`Autenticação não testada: ${note}.`);
          await hooks.phase(phase, "skipped", note);
          continue;
        }
        const r = await request(base.pathname, { [m[1].toLowerCase()]: m[2].trim() }, true);
        if (!r) note = certError ? "não testado: certificado TLS inválido, a credencial não foi enviada" : "sem resposta";
        else if (r.status === 401 || r.status === 403) note = `a credencial de teste foi recusada (HTTP ${r.status})`;
        else {
          const cc = lc(r.headers, "cache-control");
          if (!/no-store|private/i.test(cc)) out.findings.push(f(phase, "auth-cache", "Página autenticada pode ficar em cache", "MEDIUM", "CWE-525", `cache-control: ${cc || "ausente"} (com credencial de teste)`, "Dados do usuário podem ficar em cache compartilhado ou no navegador.", "Cache-Control: no-store em respostas autenticadas e sensíveis.", "sessão", base.pathname, `auth-cache:${base.origin}`));
          for (const c of r.setCookies) {
            const name = c.split("=")[0];
            const flags = c.toLowerCase();
            if (!/max-age|expires/.test(flags) && /sess|sid|token|auth/i.test(name)) continue; // cookie de sessão sem validade: ok
            if (/max-age=(\d+)/.test(flags) && Number(flags.match(/max-age=(\d+)/)![1]) > 30 * 86_400)
              out.findings.push(f(phase, `auth-cookie-long-${name}`, `Sessão ${name} com validade longa`, "MEDIUM", "CWE-613", `${name}=…; max-age > 30 dias`, "Sessão roubada continua válida por muito tempo.", "Expiração curta com renovação controlada e revogação ao sair.", "sessão"));
          }
          note = `área autenticada respondeu HTTP ${r.status}`;
        }
        out.log.push(`Autenticação (credencial ${t.credentialRef}, valor nunca registrado): ${note}`);
      }

      if (phase === "ports") {
        const ports = [...new Set(t.allowedPorts)].slice(0, 20);
        const open: number[] = [];
        for (const p of ports) {
          const state = await limiter.run(() => probePort(out.pinnedIp!, p));
          out.log.push(`porta ${p}: ${state === "open" ? "aberta" : state === "closed" ? "fechada" : "sem resposta (filtrada)"}`);
          if (state !== "open") continue;
          open.push(p);
          if (p === t.port) continue;
          const svc = SENSITIVE_PORTS[p];
          out.findings.push({
            tool: "agenthub-portas",
            ruleId: `port-${p}`,
            title: svc ? `Porta ${p} (${svc}) aberta` : `Porta ${p} aberta`,
            description: `A porta ${p}${svc ? ` (${svc})` : ""} aceita conexões em ${t.host}.`,
            category: "rede",
            severity: svc ? (t.environment === "INTERNAL" ? "LOW" : "MEDIUM") : "INFO",
            cwe: "CWE-200",
            location: `tcp://${t.host}:${p}`,
            evidence: `conexão TCP aceita em ${out.pinnedIp}:${p}`,
            impact: svc ? `${svc} exposto aumenta a superfície de ataque (força bruta, falhas do serviço).` : "Serviço adicional exposto.",
            recommendation: svc ? `Restringir ${svc} por firewall/VPN a quem precisa.` : "Confirmar se a porta precisa estar exposta.",
            fpKey: `port-${p}:${t.host}`,
            target: { id: t.id, host: t.host, ip: out.pinnedIp, port: p, path: null },
            phase: "ports",
          });
        }
        note = `${ports.length} porta(s) autorizada(s); abertas: ${open.join(", ") || "nenhuma"}`;
      }

      out.completed.push(phase);
      await hooks.phase(phase, "done", `${note}${note ? " · " : ""}${Math.round((Date.now() - t0) / 100) / 10} s`);
    }
  } catch (e) {
    if (!(e instanceof StopError)) throw e;
    out.stopped = e.message;
    out.log.push(`Testes dinâmicos interrompidos: ${e.message}.`);
    await hooks.phase(dyn[i], "stopped", e.message);
    await skipRest(i + 1, "stopped", e.message);
  }
  out.requests = limiter?.requests ?? 0;
  const status = out.stopped ? "error" : out.blocked && !out.completed.length ? "error" : "ran";
  out.tools.push(
    tool(
      status,
      out.findings.length,
      `${t.value} (${t.url}) · ${out.completed.map((p) => PHASE_LABEL[p].toLowerCase()).join(", ") || "nada concluído"} · ${out.requests} requisição(ões), máx. ${t.maxRps}/s e ${t.maxConcurrency} simultânea(s)${out.stopped ? ` · interrompido: ${out.stopped}` : ""}`,
      Date.now() - started,
    ),
  );
  return out;
}

function tool(status: ToolRun["status"], findings: number, note: string, ms: number): ToolRun {
  return { name: "agenthub-dast", kind: "dast direcionado", status, findings, durationMs: ms, note, external: false };
}

/** Simulação: nenhuma requisição real; resultados de exemplo marcados como simulados. */
async function simulate(t: DastTarget, dyn: PhaseKey[], hooks: DastHooks, out: DastResult): Promise<DastResult> {
  const base = new URL(t.url);
  out.ips = ["192.0.2.10"];
  out.pinnedIp = "192.0.2.10";
  const f = (phase: PhaseKey, id: string, title: string, severity: Severity, evidence: string, impact: string, fix: string, category: string, path = base.pathname): RawFinding => ({
    tool: "agenthub-dast",
    ruleId: id,
    title: `${title} (simulado)`,
    description: `${title} em ${base.origin} — resultado de exemplo do modo simulação.`,
    category,
    severity,
    cwe: null,
    location: `GET ${base.origin}${path}`,
    evidence,
    impact,
    recommendation: fix,
    fpKey: `${id}:${base.origin}`,
    target: { id: t.id, host: t.host, ip: "192.0.2.10", port: t.port, path },
    phase,
  });
  for (const phase of dyn) {
    if (await hooks.shouldStop()) {
      out.stopped = "execução interrompida pelo usuário";
      await hooks.phase(phase, "stopped", out.stopped);
      continue;
    }
    await hooks.phase(phase, "running", "simulação");
    await new Promise((r) => setTimeout(r, 400));
    if (phase === "dns") out.log.push(`DNS ${t.host} → 192.0.2.10 (simulado)`);
    if (phase === "tls_headers") {
      out.findings.push(f(phase, "hdr-csp", "Sem Content-Security-Policy", "MEDIUM", "content-security-policy ausente (exemplo)", "Sem CSP, um XSS consegue carregar e executar qualquer script.", "Definir uma CSP restritiva (default-src 'self').", "headers"));
      out.findings.push(f(phase, "hdr-hsts", "Sem HSTS", "MEDIUM", "strict-transport-security ausente (exemplo)", "Primeiro acesso pode ser rebaixado para HTTP.", "Strict-Transport-Security: max-age=31536000; includeSubDomains.", "headers"));
      out.findings.push(f(phase, "hdr-banner", "Servidor expõe versão/tecnologia", "INFO", "server: exemplo/1.2.3", "Facilita achar exploits para a versão exata.", "Remover a versão do header Server.", "headers"));
    }
    if (phase === "surface") {
      out.findings.push(f(phase, "exposed-/.git/config", "Pasta .git acessível publicamente", "HIGH", "GET /.git/config → 200 (conteúdo mascarado, exemplo)", "Permite baixar o código-fonte e o histórico.", "Bloquear /.git no servidor/proxy e trocar credenciais que já passaram pelo histórico.", "exposição"));
      out.findings.push(f(phase, "no-security-txt", "Sem /.well-known/security.txt", "INFO", "GET /.well-known/security.txt → 404 (exemplo)", "Quem encontra uma falha não sabe a quem avisar.", "Publicar security.txt com contato.", "governança", "/.well-known/security.txt"));
    }
    out.completed.push(phase);
    await hooks.phase(phase, "done", "simulado (nenhuma requisição real)");
  }
  out.log.push("Modo simulação: nenhum pacote foi enviado ao alvo; resultados de exemplo marcados como (simulado).");
  out.tools.push({ name: "agenthub-dast", kind: "dast direcionado", status: "simulated", findings: out.findings.length, durationMs: 0, note: `${t.value} (${t.url}) · simulação, nenhuma requisição real`, external: false });
  return out;
}
