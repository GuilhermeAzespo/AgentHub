// Alvos de segurança: normalização de DNS/FQDN, IP e URL, classificação de
// endereços (privado, metadados de nuvem...), autorização, escopo, janela de
// horário e plano de fases por perfil. Sem Node e sem Prisma: roda no servidor,
// no navegador (prévia da URL final) e nos testes.
import { zonedParts } from "./schedule";

export type TargetKind = "FQDN" | "IP" | "URL";
export type TargetEnvironment = "PRODUCTION" | "STAGING" | "DEVELOPMENT" | "INTERNAL";
export type TestType = "passive" | "dast_safe" | "authenticated" | "ports";
export type ScanProfile = "quick" | "full" | "release" | "code";
export type PhaseKey = "dns" | "tls_headers" | "surface" | "auth" | "ports" | "code" | "red_team" | "triage" | "report";

export const TARGET_KIND_LABEL: Record<TargetKind, string> = { FQDN: "DNS/FQDN", IP: "IP", URL: "URL completa" };
export const ENVIRONMENT_LABEL: Record<TargetEnvironment, string> = {
  PRODUCTION: "Produção",
  STAGING: "Homologação",
  DEVELOPMENT: "Desenvolvimento",
  INTERNAL: "Interno",
};
export const TEST_TYPE_LABEL: Record<TestType, string> = {
  passive: "Passivo: DNS, TLS e headers",
  dast_safe: "DAST seguro: superfície exposta e CORS, só leitura, sem payload de ataque",
  authenticated: "Autenticado: com a credencial de teste do servidor",
  ports: "Checagem de portas autorizadas",
};
export const TEST_TYPES: TestType[] = ["passive", "dast_safe", "authenticated", "ports"];

export const PROFILE_LABEL: Record<ScanProfile, string> = {
  quick: "Rápida",
  full: "Completa",
  release: "Release",
  code: "Somente código/repositório",
};
export const PROFILE_HELP: Record<ScanProfile, string> = {
  quick: "DNS, TLS, headers e superfície exposta no alvo + segredos e dependências do código. Sem exercício do Rex.",
  full: "Tudo o que o escopo do alvo libera (inclui autenticação e portas, se autorizados) + varredura completa do código + exercício do Rex.",
  release: "Igual à completa, registrada como checagem final de release.",
  code: "Só código, segredos, dependências, licenças e container. Nenhuma requisição ao alvo; o relatório deixa isso explícito.",
};

export const PHASE_LABEL: Record<PhaseKey, string> = {
  dns: "Resolvendo DNS",
  tls_headers: "Verificando TLS e headers",
  surface: "Mapeando superfície exposta",
  auth: "Testando autenticação",
  ports: "Checando portas autorizadas",
  code: "Varrendo código e dependências",
  red_team: "Rex: exercício Red Team",
  triage: "Triagem da Bia",
  report: "Gerando relatório",
};
export const DYNAMIC_PHASES: PhaseKey[] = ["dns", "tls_headers", "surface", "auth", "ports"];

/** User-Agent de todo o tráfego dinâmico (identificável nos logs do alvo). */
export const SECURITY_USER_AGENT = "AgentHub-Security/1.0 (+teste de seguranca autorizado; Rex/Bia)";

/** Limites máximos aceitos no cadastro (protegem o alvo de configuração exagerada). */
export const LIMITS = { maxRps: 10, maxConcurrency: 5, maxDurationMin: 120, maxPorts: 20, maxPaths: 30, maxAuthDays: 365 };

export class TargetError extends Error {}

// ---------------------------------------------------------------- IP

const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isIPv4(s: string): boolean {
  return V4.test(s);
}

/** IPv6 canônico (minúsculo, comprimido) ou null. Aceita com ou sem colchetes. */
export function canonicalIPv6(s: string): string | null {
  const raw = s.replace(/^\[|\]$/g, "");
  if (!raw.includes(":") || !/^[0-9a-fA-F:.]+$/.test(raw)) return null;
  try {
    const h = new URL(`http://[${raw}]/`).hostname;
    return h.replace(/^\[|\]$/g, "");
  } catch {
    return null;
  }
}

export function ipVersion(s: string): 0 | 4 | 6 {
  if (isIPv4(s)) return 4;
  return canonicalIPv6(s) ? 6 : 0;
}

/** Expande um IPv6 canônico em 8 grupos de 16 bits. */
function v6Groups(ip: string): number[] {
  let s = ip.toLowerCase();
  // IPv4 embutido no fim (::ffff:1.2.3.4)
  const m = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const o = m[1].split(".").map(Number);
    s = s.slice(0, -m[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const fill = s.includes("::") ? new Array(8 - h.length - t.length).fill("0") : [];
  return [...h, ...fill, ...t].map((x) => parseInt(x || "0", 16));
}

export type AddressClass = "public" | "private" | "cgnat" | "loopback" | "link_local" | "metadata" | "unspecified" | "multicast" | "documentation" | "reserved";

export const ADDRESS_CLASS_LABEL: Record<AddressClass, string> = {
  public: "público",
  private: "rede privada",
  cgnat: "rede privada (CGNAT)",
  loopback: "loopback (a própria máquina)",
  link_local: "link-local",
  metadata: "metadados de nuvem",
  unspecified: "não especificado",
  multicast: "multicast",
  documentation: "reservado para documentação (não roteável)",
  reserved: "reservado (não roteável)",
};

/** Endereços de metadados de nuvem: SEMPRE bloqueados (AWS, GCP, Azure, Alibaba, ECS). */
const METADATA_V4 = new Set(["169.254.169.254", "169.254.170.2", "100.100.100.200", "169.254.169.253"]);

export function classifyIp(ip: string): AddressClass {
  if (isIPv4(ip)) {
    const [a, b, c] = ip.split(".").map(Number);
    if (METADATA_V4.has(ip)) return "metadata";
    if (a === 0) return "unspecified";
    if (a === 10) return "private";
    if (a === 100 && b >= 64 && b <= 127) return "cgnat";
    if (a === 127) return "loopback";
    if (a === 169 && b === 254) return "link_local";
    if (a === 172 && b >= 16 && b <= 31) return "private";
    if (a === 192 && b === 168) return "private";
    if (a === 192 && b === 0 && c === 0) return "reserved";
    if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return "documentation";
    if (a === 198 && (b === 18 || b === 19)) return "reserved";
    if (a >= 224 && a <= 239) return "multicast";
    if (a >= 240) return "reserved";
    return "public";
  }
  const c6 = canonicalIPv6(ip);
  if (!c6) return "reserved";
  const g = v6Groups(c6);
  if (g.every((x) => x === 0)) return "unspecified";
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return "loopback";
  // ::ffff:a.b.c.d (IPv4 mapeado) e ::a.b.c.d
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    return classifyIp(v4);
  }
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x254) return "metadata";
  if ((g[0] & 0xfe00) === 0xfc00) return "private";
  if ((g[0] & 0xffc0) === 0xfe80) return "link_local";
  if ((g[0] & 0xff00) === 0xff00) return "multicast";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "documentation";
  if (g[0] === 0x0064 && g[1] === 0xff9b) return "reserved";
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return "reserved";
  if (g[0] === 0x2001 && g[1] === 0) return "reserved";
  return "public";
}

const INTERNAL_CLASSES: AddressClass[] = ["private", "cgnat", "link_local"];
const ALWAYS_BLOCKED: AddressClass[] = ["metadata", "loopback", "unspecified", "multicast", "documentation", "reserved"];

/** Nomes que só existem em rede interna (exigem alvo marcado como interno). */
export function isInternalHostname(host: string): boolean {
  return /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|corp|localdomain)$/.test(host);
}

export function isMetadataHostname(host: string): boolean {
  return /^(metadata|metadata\.google\.internal|instance-data|instance-data\.ec2\.internal)$/.test(host);
}

export interface AddressVerdict {
  ok: boolean;
  blocked: { ip: string; cls: AddressClass; reason: string }[];
  internal: boolean;
}

/**
 * Política de destino: metadados de nuvem, loopback e faixas não roteáveis são
 * sempre bloqueados; rede privada só com alvo marcado como Interno E confirmado
 * por um administrador.
 */
export function addressPolicy(ips: string[], t: { environment: TargetEnvironment; internalConfirmedBy?: string | null; host?: string }): AddressVerdict {
  const blocked: AddressVerdict["blocked"] = [];
  let internal = false;
  const internalOk = t.environment === "INTERNAL" && !!t.internalConfirmedBy;
  if (t.host && isMetadataHostname(t.host)) blocked.push({ ip: t.host, cls: "metadata", reason: "nome de serviço de metadados de nuvem: sempre bloqueado" });
  for (const ip of ips) {
    const cls = classifyIp(ip);
    if (ALWAYS_BLOCKED.includes(cls)) {
      blocked.push({ ip, cls, reason: `${ADDRESS_CLASS_LABEL[cls]}: sempre bloqueado` });
    } else if (INTERNAL_CLASSES.includes(cls)) {
      internal = true;
      if (!internalOk) {
        blocked.push({
          ip,
          cls,
          reason: `${ADDRESS_CLASS_LABEL[cls]}: só com o alvo marcado como Interno e confirmado por um administrador`,
        });
      }
    }
  }
  if (!ips.length && !blocked.length) blocked.push({ ip: "—", cls: "reserved", reason: "nenhum IP resolvido" });
  return { ok: blocked.length === 0, blocked, internal };
}

// ---------------------------------------------------------------- Normalização

export interface TargetInput {
  kind: TargetKind;
  value: string;
  protocol?: "https" | "http" | null;
  port?: number | null;
  basePath?: string | null;
}

export interface NormalizedTarget {
  kind: TargetKind;
  /** valor normalizado (host, IP canônico ou URL final) */
  value: string;
  /** host ASCII (punycode) ou IP, sem colchetes */
  host: string;
  ipVersion: 0 | 4 | 6;
  protocol: "https" | "http";
  port: number;
  basePath: string;
  /** URL final: exatamente o que será testado */
  url: string;
  /** ajustes feitos na normalização (mostrados na prévia) */
  notes: string[];
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

function validHostname(h: string): boolean {
  if (h.length > 253) return false;
  const parts = h.split(".");
  if (parts.length < 2) return false;
  return parts.every((p) => LABEL.test(p)) && TLD.test(parts[parts.length - 1]);
}

function cleanPath(p: string | null | undefined, notes: string[]): string {
  let s = (p ?? "/").trim() || "/";
  if (/\s/.test(s)) throw new TargetError("O caminho base não pode ter espaços.");
  if (!s.startsWith("/")) s = `/${s}`;
  if (s.split("/").some((seg) => seg === ".." || seg === ".")) throw new TargetError("O caminho base não pode ter “..” nem “.”.");
  const q = s.search(/[?#]/);
  if (q >= 0) {
    notes.push("parâmetros (?…) e âncora (#…) removidos do caminho");
    s = s.slice(0, q) || "/";
  }
  try {
    s = new URL(s, "https://x.invalid").pathname;
  } catch {
    throw new TargetError("Caminho base inválido.");
  }
  return s.replace(/\/{2,}/g, "/");
}

function defaultPort(protocol: "https" | "http") {
  return protocol === "https" ? 443 : 80;
}

export function buildUrl(protocol: "https" | "http", host: string, port: number, basePath: string): string {
  const h = ipVersion(host) === 6 ? `[${host}]` : host;
  const p = port === defaultPort(protocol) ? "" : `:${port}`;
  return `${protocol}://${h}${p}${basePath || "/"}`;
}

function rejectCommon(raw: string) {
  if (!raw) throw new TargetError("Informe o alvo.");
  if (raw.length > 500) throw new TargetError("Alvo longo demais.");
  if (/\s/.test(raw)) throw new TargetError("O alvo não pode ter espaços: informe um único DNS/FQDN, IP ou URL.");
  if (raw.includes("*")) throw new TargetError("Curingas (*) não são aceitos: cadastre cada host separadamente.");
  if (/[,;|]/.test(raw)) throw new TargetError("Informe um único alvo por cadastro (sem listas separadas por vírgula).");
}

function rejectRange(raw: string) {
  const bare = raw.replace(/^[a-z]+:\/\//i, "");
  if (/^(\d{1,3}(\.\d{1,3}){3}|\[?[0-9a-f]*:[0-9a-f:.]*\]?)\/\d{1,3}$/i.test(bare)) throw new TargetError("Faixas de rede (CIDR, ex.: /24) não são aceitas nesta etapa: cadastre um IP por vez.");
  if (/^\d{1,3}(\.\d{1,3}){3}\s*-\s*\d/.test(bare)) throw new TargetError("Intervalos de IPs não são aceitos nesta etapa: cadastre um IP por vez.");
}

function parsePort(p: number | null | undefined, fallback: number): number {
  if (p === null || p === undefined || Number.isNaN(p)) return fallback;
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new TargetError("Porta inválida (1 a 65535).");
  return p;
}

/**
 * Normaliza o alvo informado. Lança TargetError com mensagem em português quando
 * inválido. Regras: FQDN com ou sem https:// (caminho removido), IPv4/IPv6 válidos
 * (sem faixas), URL completa http/https sem usuário/senha.
 */
export function normalizeTarget(input: TargetInput): NormalizedTarget {
  const notes: string[] = [];
  const raw = (input.value ?? "").trim();
  rejectCommon(raw);
  rejectRange(raw);
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (hasScheme && !/^https?:\/\//i.test(raw)) throw new TargetError("Só http:// ou https://.");

  if (input.kind === "IP") {
    let protocol: "https" | "http" = input.protocol ?? "https";
    let bare = raw;
    let port = input.port ?? null;
    if (hasScheme) {
      const u = safeUrl(raw);
      protocol = u.protocol === "http:" ? "http" : "https";
      bare = u.hostname;
      if (u.port) port = Number(u.port);
      if (u.pathname !== "/" || u.search) notes.push("caminho removido do IP (use o campo “Caminho base” ou o tipo URL completa)");
    } else {
      // "1.2.3.4:8443" (IPv4 com porta)
      const m4 = bare.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
      const m6 = bare.match(/^\[([^\]]+)\]:(\d{1,5})$/);
      if (m4) {
        bare = m4[1];
        port = Number(m4[2]);
      } else if (m6) {
        bare = m6[1];
        port = Number(m6[2]);
      }
    }
    bare = bare.replace(/^\[|\]$/g, "");
    if (bare.includes("%")) throw new TargetError("IPv6 com zona (%) não é aceito.");
    let host: string;
    let v: 0 | 4 | 6;
    if (isIPv4(bare)) {
      host = bare;
      v = 4;
    } else {
      const c6 = canonicalIPv6(bare);
      if (!c6) throw new TargetError("IP inválido. Exemplos: 192.168.0.10 ou 2001:db8::10.");
      host = c6;
      v = 6;
      if (c6 !== bare.toLowerCase()) notes.push(`IPv6 escrito na forma canônica (${c6})`);
    }
    const p = parsePort(port, defaultPort(protocol));
    const basePath = cleanPath(input.basePath, notes);
    const url = buildUrl(protocol, host, p, basePath);
    return { kind: "IP", value: host, host, ipVersion: v, protocol, port: p, basePath, url, notes };
  }

  if (input.kind === "FQDN") {
    const u = safeUrl(hasScheme ? raw : `${input.protocol ?? "https"}://${raw}`);
    if (u.username || u.password) throw new TargetError("Não coloque usuário/senha no alvo.");
    const protocol: "https" | "http" = u.protocol === "http:" ? "http" : "https";
    let host = u.hostname.toLowerCase();
    if (host.endsWith(".")) {
      host = host.replace(/\.+$/, "");
      notes.push("ponto final removido");
    }
    if (ipVersion(host.replace(/^\[|\]$/g, ""))) throw new TargetError("Isto é um endereço IP: escolha o tipo IP.");
    if (!validHostname(host)) throw new TargetError("DNS/FQDN inválido. Exemplo: financas.azespo.com.br");
    const typed = raw.replace(/^https?:\/\//i, "").split(/[/:?#]/)[0].replace(/\.+$/, "");
    if (host.startsWith("xn--") || host.includes(".xn--")) {
      if (typed.toLowerCase() !== host) notes.push(`domínio internacional convertido para punycode (${host})`);
    } else if (typed !== host) notes.push("convertido para minúsculas");
    if (u.pathname !== "/" || u.search || u.hash) notes.push("caminho removido do DNS (use o campo “Caminho base” ou o tipo URL completa)");
    const p = parsePort(u.port ? Number(u.port) : input.port ?? null, defaultPort(protocol));
    const basePath = cleanPath(input.basePath, notes);
    const url = buildUrl(protocol, host, p, basePath);
    return { kind: "FQDN", value: host, host, ipVersion: 0, protocol, port: p, basePath, url, notes };
  }

  // URL completa
  if (!hasScheme) notes.push("sem protocolo: assumido https://");
  const u = safeUrl(hasScheme ? raw : `https://${raw}`);
  if (u.username || u.password) throw new TargetError("Não coloque usuário/senha na URL do alvo: use a credencial de teste (referência a segredo do servidor).");
  const protocol: "https" | "http" = u.protocol === "http:" ? "http" : "https";
  let host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.endsWith(".")) {
    host = host.replace(/\.+$/, "");
    notes.push("ponto final removido");
  }
  const v = ipVersion(host);
  if (v === 4 && !isIPv4(raw.replace(/^https?:\/\//i, "").split(/[/:?#]/)[0])) {
    throw new TargetError("Endereço IP em formato não padrão (ex.: decimal ou hexadecimal) não é aceito.");
  }
  if (!v && !validHostname(host)) throw new TargetError("Host da URL inválido. Exemplo: https://financas.azespo.com.br/app");
  if (u.search || u.hash) notes.push("parâmetros (?…) e âncora (#…) removidos");
  const basePath = cleanPath(input.basePath && input.basePath !== "/" ? input.basePath : u.pathname, notes);
  const p = parsePort(u.port ? Number(u.port) : input.port ?? null, defaultPort(protocol));
  const url = buildUrl(protocol, host, p, basePath);
  return { kind: "URL", value: url, host, ipVersion: v, protocol, port: p, basePath, url, notes };
}

function safeUrl(s: string): URL {
  try {
    return new URL(s);
  } catch {
    throw new TargetError("Endereço inválido. Exemplos: financas.azespo.com.br, 192.168.0.10, 2001:db8::10 ou https://financas.azespo.com.br/app");
  }
}

/** Lista de caminhos (um por linha ou separados por vírgula), cada um começando com "/". */
export function parsePathList(s: string | string[] | null | undefined): string[] {
  const list = (Array.isArray(s) ? s : (s ?? "").split(/[\n,]/)).map((x) => x.trim()).filter(Boolean);
  if (list.length > LIMITS.maxPaths) throw new TargetError(`No máximo ${LIMITS.maxPaths} caminhos.`);
  return [...new Set(list.map((p) => cleanPath(p, [])))];
}

export function parsePortList(s: string | number[] | null | undefined): number[] {
  const list = Array.isArray(s) ? s : (s ?? "").split(/[\s,;]+/).filter(Boolean).map(Number);
  if (list.length > LIMITS.maxPorts) throw new TargetError(`No máximo ${LIMITS.maxPorts} portas.`);
  for (const p of list) if (!Number.isInteger(p) || p < 1 || p > 65535) throw new TargetError(`Porta inválida: ${p}.`);
  return [...new Set(list)].sort((a, b) => a - b);
}

const CRED_REF = /^SECURITY_CRED_[A-Z0-9_]{1,60}$/;
/** A credencial de teste é só o NOME de um segredo do servidor (variável SECURITY_CRED_*). */
export function validCredentialRef(s: string | null | undefined): string | null {
  const v = (s ?? "").trim();
  if (!v) return null;
  if (!CRED_REF.test(v)) throw new TargetError("Credencial de teste: informe só o nome do segredo do servidor, no formato SECURITY_CRED_NOME (nunca a senha).");
  return v;
}

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export function validWindow(start: string | null | undefined, end: string | null | undefined): { start: string | null; end: string | null } {
  const s = (start ?? "").trim();
  const e = (end ?? "").trim();
  if (!s && !e) return { start: null, end: null };
  if (!HM.test(s) || !HM.test(e)) throw new TargetError("Janela de horário: use HH:MM nos dois campos (horário de Brasília).");
  if (s === e) throw new TargetError("Janela de horário: início e fim iguais.");
  return { start: s, end: e };
}

// ---------------------------------------------------------------- Autorização, escopo, janela

export interface AuthorizationLike {
  authorizedBy?: string | null;
  authorizedAt?: Date | null;
  authorizationExpiresAt?: Date | null;
}

export type AuthorizationState = "missing" | "expired" | "expiring" | "valid";

export function authorizationState(t: AuthorizationLike, now = new Date()): { state: AuthorizationState; valid: boolean; label: string } {
  if (!t.authorizedBy || !t.authorizedAt || !t.authorizationExpiresAt) return { state: "missing", valid: false, label: "sem autorização registrada" };
  if (t.authorizedAt.getTime() > now.getTime()) return { state: "missing", valid: false, label: "autorização com data futura" };
  const left = t.authorizationExpiresAt.getTime() - now.getTime();
  if (left <= 0) return { state: "expired", valid: false, label: "autorização vencida" };
  if (left < 7 * 86_400_000) return { state: "expiring", valid: true, label: `autorização vence em ${Math.max(1, Math.ceil(left / 86_400_000))} dia(s)` };
  return { state: "valid", valid: true, label: "autorização válida" };
}

export interface ScopeLike {
  host: string;
  port: number;
  protocol: string;
  basePath: string;
  includePaths: string[];
  excludePaths: string[];
  allowSubdomains: boolean;
}

const under = (path: string, base: string) => base === "/" || path === base || path.startsWith(base.endsWith("/") ? base : `${base}/`);

/** A URL está dentro do alvo e do escopo cadastrado? (mesmo host, porta, caminho permitido) */
export function inScope(t: ScopeLike, u: URL): { ok: boolean; reason?: string } {
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const sameHost = host === t.host || (t.allowSubdomains && host.endsWith(`.${t.host}`));
  if (!sameHost) return { ok: false, reason: `outro host (${host})` };
  const proto = u.protocol.replace(":", "");
  const port = Number(u.port) || (proto === "https" ? 443 : 80);
  if (port !== t.port || proto !== t.protocol) return { ok: false, reason: `outra porta/protocolo (${proto}:${port})` };
  const path = u.pathname || "/";
  if (!under(path, t.basePath)) return { ok: false, reason: `fora do caminho base (${t.basePath})` };
  if (t.includePaths.length && !t.includePaths.some((p) => under(path, p))) return { ok: false, reason: "fora dos caminhos incluídos" };
  if (t.excludePaths.some((p) => under(path, p))) return { ok: false, reason: "caminho excluído do escopo" };
  return { ok: true };
}

/** Agora está dentro da janela permitida (horário de Brasília)? Janela que cruza a meia-noite é aceita. */
export function inWindow(start: string | null | undefined, end: string | null | undefined, now = new Date()): boolean {
  if (!start || !end) return true;
  const z = zonedParts(now);
  const cur = z.hour * 60 + z.minute;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  const s = sh * 60 + sm;
  const e = eh * 60 + em;
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

// ---------------------------------------------------------------- Plano de fases

export interface PlanTarget {
  allowedTests: string[];
  credentialRef?: string | null;
  allowedPorts?: number[];
}

/** Fases dinâmicas que um perfil roda num alvo, conforme o escopo autorizado. */
export function dynamicPhases(profile: ScanProfile, t: PlanTarget | null): PhaseKey[] {
  if (!t || profile === "code") return [];
  const allow = new Set(t.allowedTests);
  const out: PhaseKey[] = [];
  if (allow.has("passive") || allow.has("dast_safe")) out.push("dns", "tls_headers");
  if (allow.has("dast_safe")) out.push("surface");
  if (profile !== "quick") {
    if (allow.has("authenticated") && t.credentialRef) out.push("auth");
    if (allow.has("ports") && (t.allowedPorts?.length ?? 0) > 0) {
      if (!out.includes("dns")) out.unshift("dns");
      out.push("ports");
    }
  }
  return out;
}

export type ScanKindLike = "GATE" | "MANUAL" | "DAILY" | "WEEKLY" | "MONTHLY" | "RELEASE";

/** Perfil padrão de cada tipo de execução (agendas e portão). */
export function profileForKind(kind: ScanKindLike): ScanProfile {
  return kind === "DAILY" ? "code" : kind === "WEEKLY" ? "quick" : kind === "MONTHLY" ? "full" : kind === "RELEASE" ? "release" : kind === "GATE" ? "quick" : "full";
}

/** Fases completas (em ordem) de uma execução. */
export function phasePlan(kind: ScanKindLike, profile: ScanProfile, t: PlanTarget | null): PhaseKey[] {
  const out: PhaseKey[] = [...dynamicPhases(profile, t)];
  if (kind !== "WEEKLY") out.push("code");
  const rex = kind === "MONTHLY" || kind === "RELEASE" || (kind === "MANUAL" && profile !== "quick");
  if (rex) out.push("red_team");
  out.push("triage", "report");
  return out;
}

/** O que o perfil executa, em linguagem simples (tela de confirmação e relatório). */
export function describePlan(kind: ScanKindLike, profile: ScanProfile, t: PlanTarget | null): string[] {
  return phasePlan(kind, profile, t).map((p) => {
    switch (p) {
      case "dns":
        return "Resolver o DNS do alvo e conferir se os IPs são permitidos";
      case "tls_headers":
        return "Verificar TLS (certificado e versão) e headers de segurança, cookies e redirecionamentos";
      case "surface":
        return "Mapear superfície exposta (arquivos sensíveis, CORS, security.txt) só com leitura";
      case "auth":
        return "Testar a área autenticada com a credencial de teste do servidor (sessão, cache, cookies)";
      case "ports":
        return `Checar as portas autorizadas (${(t?.allowedPorts ?? []).join(", ")})`;
      case "code":
        return kind === "DAILY" || profile === "quick" ? "Varrer segredos, dependências e licenças do código" : "Varrer código, segredos, dependências, licenças e container";
      case "red_team":
        return "Exercício Red Team do Rex sobre o código e os achados";
      case "triage":
        return "Triagem da Bia: severidade, falsos positivos, recomendação e critério de reteste";
      case "report":
        return "Gerar o relatório em PDF";
    }
  });
}

/** Mudança "grande" de DNS: nenhum IP em comum e prefixo de rede diferente (/16 IPv4, /32 IPv6). */
export function dnsChangedALot(previous: string[], now: string[]): boolean {
  if (!previous.length || !now.length) return false;
  if (now.some((ip) => previous.includes(ip))) return false;
  const net = (ip: string) => (isIPv4(ip) ? ip.split(".").slice(0, 2).join(".") : v6Groups(canonicalIPv6(ip) ?? "::").slice(0, 2).join(":"));
  const prev = new Set(previous.map(net));
  return !now.some((ip) => prev.has(net(ip)));
}

export function slugify(s: string): string {
  return (
    s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "alvo"
  );
}

// ------------------------------------------------------------------ simulação isolada

/** Domínios reservados (RFC 2606/6761): nunca existem na internet. Só eles são "alvo de exemplo". */
export function isReservedHost(host: string): boolean {
  return /(^|\.)(test|example|invalid|localhost)$/i.test(host.trim().replace(/\.$/, "")) || /^example\.(com|net|org)$/i.test(host.trim());
}

export type DynamicMode = { mode: "simulate" } | { mode: "real" } | { mode: "blocked"; reason: string };

/**
 * Como o teste dinâmico pode rodar neste alvo. Regras:
 *  - alvo de exemplo (domínio reservado) é SEMPRE simulado: nunca recebe tráfego real;
 *  - em modo simulação, alvo real não é simulado (nada de achado de mentira em nome
 *    de um sistema de verdade) nem testado: as fases dinâmicas ficam de fora;
 *  - projeto de exemplo nunca testa alvo real;
 *  - alvo marcado como exemplo com host real é inconsistente: bloqueado.
 */
export function dynamicMode(p: { simulate: boolean; host: string; targetIsDemo: boolean; repoIsDemo: boolean }): DynamicMode {
  const reserved = isReservedHost(p.host);
  if (reserved) return { mode: "simulate" };
  if (p.targetIsDemo) return { mode: "blocked", reason: "alvo marcado como exemplo, mas o host é real: nenhum teste roda até corrigir o cadastro" };
  if (p.repoIsDemo) return { mode: "blocked", reason: "o projeto de exemplo (simulação) não testa alvo real: mova o alvo para o projeto dele" };
  if (p.simulate) return { mode: "blocked", reason: "modo simulação: alvo real não é simulado nem testado (só o código roda). Configure um provedor de IA para o teste real" };
  return { mode: "real" };
}

const PT_WORDS: Record<string, string> = {
  financas: "Finanças", servicos: "Serviços", gestao: "Gestão", cobranca: "Cobrança", seguranca: "Segurança", publico: "Público", saude: "Saúde",
  educacao: "Educação", logistica: "Logística", credito: "Crédito", juridico: "Jurídico", administracao: "Administração", informacoes: "Informações", portal: "Portal",
};
const SUFFIX_2ND = new Set(["com", "net", "org", "gov", "edu", "co", "ind", "adv", "eng", "med", "art", "blog", "app"]);
const title = (s: string) => PT_WORDS[s.toLowerCase()] ?? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/**
 * Nome do projeto e da empresa a partir do host de um alvo real
 * (ex.: financas.azespo.com.br → "Finanças (Azespo)", empresa "Azespo").
 */
export function projectNameForHost(host: string): { project: string; company: string } {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (ipVersion(h)) return { project: `Alvo ${h}`, company: "Empresa não informada" };
  const labels = h.split(".").filter(Boolean);
  if (labels.length > 1) labels.pop(); // TLD
  if (labels.length > 1 && SUFFIX_2ND.has(labels[labels.length - 1])) labels.pop(); // com.br, co.uk...
  const org = labels[labels.length - 1] ?? h;
  const sub = labels.length > 1 ? labels[0] : null;
  const company = title(org);
  return { project: sub && sub !== "www" ? `${title(sub)} (${company})` : company, company };
}

/**
 * Alvo atual de um projeto (mesma regra no painel, no portão da entrega e nas agendas):
 * o primeiro ativo e autorizado; sem autorização válida, o primeiro ativo (para mostrar
 * o que falta), a menos que requireAuth.
 */
export function pickCurrentTarget<T extends AuthorizationLike & { enabled: boolean; archivedAt: Date | null; createdAt: Date }>(list: T[], opts: { requireAuth?: boolean; now?: Date } = {}): T | null {
  const active = list.filter((t) => t.enabled && !t.archivedAt).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const valid = active.find((t) => authorizationState(t, opts.now).valid);
  return valid ?? (opts.requireAuth ? null : (active[0] ?? null));
}