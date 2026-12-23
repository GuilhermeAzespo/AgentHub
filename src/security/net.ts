// Rede dos testes dinâmicos. SOMENTE NO SERVIDOR.
// - resolve o DNS uma vez e conecta DIRETO no IP já validado (sem nova
//   resolução no meio: protege contra DNS rebinding para a rede interna);
// - nunca segue redirecionamento sozinho;
// - corpo limitado, tempo limitado, User-Agent identificável;
// - ritmo (req/s), concorrência, duração máxima e parada respeitados pelo Limiter.
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { TLSSocket } from "node:tls";
import { SECURITY_USER_AGENT } from "./target";

export async function resolveHost(host: string, timeoutMs = 5000): Promise<{ ips: string[]; error?: string }> {
  if (net.isIP(host)) return { ips: [host] };
  try {
    const res = await Promise.race([
      dns.lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("tempo esgotado")), timeoutMs).unref?.()),
    ]);
    const ips = [...new Set(res.map((r) => r.address))];
    return ips.length ? { ips } : { ips: [], error: "o DNS não devolveu endereços" };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ips: [], error: code === "ENOTFOUND" ? "domínio não encontrado no DNS" : code === "ENODATA" ? "o domínio não tem registro A/AAAA" : (e as Error).message };
  }
}

export interface TlsInfo {
  protocol: string | null;
  authorized: boolean;
  authorizationError: string | null;
  validTo: string | null;
  daysLeft: number | null;
  issuer: string | null;
  subject: string | null;
}

export interface PinnedResponse {
  status: number;
  headers: Record<string, string>;
  setCookies: string[];
  location: string | null;
  body: string;
  ms: number;
  ip: string;
  tls: TlsInfo | null;
}

export class StopError extends Error {}

/**
 * Modo TLS de uma requisição do teste dinâmico:
 *  - "verify" (padrão): certificado validado contra o host do alvo. Qualquer
 *    requisição com credencial SÓ sai assim.
 *  - "inspect": aceita certificado inválido apenas para LER cabeçalhos e
 *    registrar o problema (achado tls-invalid). Nunca leva credencial.
 */
export type TlsMode = "verify" | "inspect";

/** Cabeçalhos que nunca podem ir numa conexão sem verificação de certificado. */
const SAFE_INSPECT_HEADERS = new Set(["accept", "origin", "user-agent", "host"]);

export class InsecureCredentialError extends Error {
  constructor() {
    super("Recusado: credenciais nunca são enviadas por uma conexão TLS sem verificação de certificado.");
    this.name = "InsecureCredentialError";
  }
}

/** Opções TLS (puro, testável): verificação ligada salvo no modo de inspeção sem credencial. */
export function tlsOptions(hostname: string, mode: TlsMode = "verify", headers: Record<string, string> = {}) {
  if (mode === "inspect" && Object.keys(headers).some((h) => !SAFE_INSPECT_HEADERS.has(h.toLowerCase()))) throw new InsecureCredentialError();
  return { servername: net.isIP(hostname) ? undefined : hostname, rejectUnauthorized: mode !== "inspect" };
}

/** Erro de certificado (para cair na inspeção sem credencial e registrar o achado). */
export function isCertError(e: unknown): boolean {
  const code = String((e as { code?: string })?.code ?? "");
  return /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME|UNABLE_TO_GET_ISSUER|DEPTH_ZERO/i.test(code) || /certificate|self[- ]signed/i.test(String((e as Error)?.message ?? ""));
}

/**
 * Uma requisição para `url`, conectando no `ip` informado (já validado pela política).
 * Host e SNI continuam sendo o host do alvo. Nunca segue redirecionamentos.
 */
export function pinnedRequest(p: {
  url: URL;
  ip: string;
  method?: "GET" | "HEAD" | "OPTIONS";
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  /** padrão: "verify" */
  tls?: TlsMode;
}): Promise<PinnedResponse> {
  const started = Date.now();
  const isHttps = p.url.protocol === "https:";
  const hostname = p.url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(p.url.port) || (isHttps ? 443 : 80);
  const maxBytes = p.maxBytes ?? 64 * 1024;
  return new Promise((resolve, reject) => {
    const opts: https.RequestOptions = {
      host: p.ip,
      port,
      path: `${p.url.pathname}${p.url.search}`,
      method: p.method ?? "GET",
      headers: { host: p.url.host, "user-agent": SECURITY_USER_AGENT, accept: "*/*", ...(p.headers ?? {}) },
      timeout: p.timeoutMs ?? 10_000,
      agent: false,
      signal: p.signal,
    };
    if (isHttps) {
      try {
        Object.assign(opts, tlsOptions(hostname, p.tls ?? "verify", p.headers ?? {}));
      } catch (e) {
        reject(e);
        return;
      }
    }
    const req = (isHttps ? https : http).request(opts, (res) => {
      let tlsInfo: TlsInfo | null = null;
      if (isHttps) {
        const sock = res.socket as TLSSocket;
        try {
          const cert = sock.getPeerCertificate?.();
          const validTo = cert?.valid_to ?? null;
          tlsInfo = {
            protocol: sock.getProtocol?.() ?? null,
            authorized: !!sock.authorized,
            authorizationError: sock.authorizationError ? String(sock.authorizationError) : null,
            validTo,
            daysLeft: validTo ? Math.floor((new Date(validTo).getTime() - Date.now()) / 86_400_000) : null,
            issuer: cert?.issuer ? String(cert.issuer.O ?? cert.issuer.CN ?? "") || null : null,
            subject: cert?.subject ? String(cert.subject.CN ?? "") || null : null,
          };
        } catch {
          tlsInfo = null;
        }
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        if (size >= maxBytes) return;
        chunks.push(c);
        size += c.length;
        if (size >= maxBytes) res.destroy();
      });
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (k === "set-cookie") continue;
          headers[k] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
        }
        resolve({
          status: res.statusCode ?? 0,
          headers,
          setCookies: res.headers["set-cookie"] ?? [],
          location: (res.headers.location as string | undefined) ?? null,
          body: Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8"),
          ms: Date.now() - started,
          ip: p.ip,
          tls: tlsInfo,
        });
      };
      res.on("end", done);
      res.on("close", done);
      res.on("error", done);
    });
    req.on("timeout", () => req.destroy(new Error(`sem resposta em ${Math.round((p.timeoutMs ?? 10_000) / 1000)} s`)));
    req.on("error", (e) => reject(e));
    req.end();
  });
}

/** Conexão TCP simples numa porta autorizada: aberta, fechada ou filtrada (sem enviar dados). */
export function probePort(ip: string, port: number, timeoutMs = 3000): Promise<"open" | "closed" | "filtered"> {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port, timeout: timeoutMs });
    const end = (r: "open" | "closed" | "filtered") => {
      s.destroy();
      resolve(r);
    };
    s.once("connect", () => end("open"));
    s.once("timeout", () => end("filtered"));
    s.once("error", (e: NodeJS.ErrnoException) => end(e.code === "ECONNREFUSED" ? "closed" : "filtered"));
  });
}

/**
 * Ritmo e concorrência por alvo: no máximo `rps` inícios por segundo e
 * `concurrency` requisições simultâneas; respeita o prazo total e a parada.
 */
export class Limiter {
  private nextAt = 0;
  private active = 0;
  private queue: (() => void)[] = [];
  public requests = 0;

  constructor(
    private readonly rps: number,
    private readonly concurrency: number,
    private readonly deadlineAt: number,
    private readonly shouldStop: () => Promise<boolean> | boolean,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private async acquire() {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
  }

  private release() {
    this.active--;
    this.queue.shift()?.();
  }

  async check() {
    if (await this.shouldStop()) throw new StopError("execução interrompida pelo usuário");
    if (this.now() >= this.deadlineAt) throw new StopError("duração máxima do alvo atingida");
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.check();
    await this.acquire();
    try {
      const gap = 1000 / Math.max(0.1, this.rps);
      const t = this.now();
      const at = Math.max(t, this.nextAt);
      this.nextAt = at + gap;
      if (at > t) await this.sleep(at - t);
      await this.check();
      this.requests++;
      return await fn();
    } finally {
      this.release();
    }
  }
}
