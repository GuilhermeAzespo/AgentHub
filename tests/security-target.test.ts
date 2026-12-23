// Alvos de segurança: normalização (DNS/FQDN, IP, URL), bloqueio de destinos,
// autorização, escopo, janela, plano de fases, mudança de DNS, limitador e o
// DAST direcionado (simulação, redirecionamento fora do escopo, parada).
import { describe, expect, it, vi } from "vitest";

vi.mock("@/security/net", async (orig) => {
  const actual = await orig<typeof import("@/security/net")>();
  return { ...actual, resolveHost: vi.fn(), pinnedRequest: vi.fn(), probePort: vi.fn() };
});

import * as net from "@/security/net";
import { Limiter, StopError } from "@/security/net";
import { runTargetedDast, type DastTarget } from "@/security/scanners/targeted";
import {
  addressPolicy,
  authorizationState,
  classifyIp,
  dnsChangedALot,
  inScope,
  inWindow,
  normalizeTarget,
  parsePortList,
  phasePlan,
  profileForKind,
  validCredentialRef,
  type PhaseKey,
} from "@/security/target";

const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("normalizeTarget", () => {
  it("FQDN: aceita com https://, maiúsculas, caminho e ponto final", () => {
    const n = normalizeTarget({ kind: "FQDN", value: "HTTPS://Financas.Azespo.com.br./painel?x=1" });
    expect(n.host).toBe("financas.azespo.com.br");
    expect(n.url).toBe("https://financas.azespo.com.br/");
    expect(n.notes.length).toBeGreaterThan(0);
  });

  it("FQDN: IDN vira punycode", () => {
    const n = normalizeTarget({ kind: "FQDN", value: "café.example.com" });
    expect(n.host).toBe("xn--caf-dma.example.com");
  });

  it("FQDN com protocolo, porta e caminho base informados", () => {
    const n = normalizeTarget({ kind: "FQDN", value: "app.empresa.com.br", protocol: "http", port: 8080, basePath: "api" });
    expect(n.url).toBe("http://app.empresa.com.br:8080/api");
  });

  it("IPv4 e IPv6", () => {
    expect(normalizeTarget({ kind: "IP", value: "203.0.113.7" }).url).toBe("https://203.0.113.7/");
    const v6 = normalizeTarget({ kind: "IP", value: "2001:DB8:0:0::10" });
    expect(v6.host).toBe("2001:db8::10");
    expect(v6.ipVersion).toBe(6);
    expect(v6.url).toBe("https://[2001:db8::10]/");
  });

  it("URL completa: mantém porta e caminho, tira query e âncora", () => {
    const n = normalizeTarget({ kind: "URL", value: "https://App.Empresa.com.br:8443/painel/?a=1#x" });
    expect(n.url).toBe("https://app.empresa.com.br:8443/painel/");
    expect(n.port).toBe(8443);
    expect(n.basePath).toBe("/painel/");
  });

  it("rejeita texto livre, espaços, curingas, listas, faixas e intervalos", () => {
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "meu site" }))).toMatch(/espaços/);
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "*.empresa.com" }))).toMatch(/Curingas/);
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "a.com,b.com" }))).toMatch(/único alvo/);
    expect(err(() => normalizeTarget({ kind: "IP", value: "10.0.0.0/24" }))).toMatch(/CIDR/);
    expect(err(() => normalizeTarget({ kind: "IP", value: "2001:db8::/32" }))).toMatch(/CIDR/);
    expect(err(() => normalizeTarget({ kind: "IP", value: "10.0.0.1-10.0.0.9" }))).toMatch(/Intervalos/);
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "localhost" }))).not.toBe("");
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "texto qualquer" }))).not.toBe("");
    expect(err(() => normalizeTarget({ kind: "IP", value: "999.1.1.1" }))).not.toBe("");
    expect(err(() => normalizeTarget({ kind: "IP", value: "2130706433" }))).not.toBe("");
    expect(err(() => normalizeTarget({ kind: "URL", value: "ftp://empresa.com/" }))).toMatch(/http/);
    expect(err(() => normalizeTarget({ kind: "URL", value: "https://user:senha@empresa.com/" }))).not.toBe("");
    expect(err(() => normalizeTarget({ kind: "FQDN", value: "" }))).toMatch(/Informe/);
  });
});

describe("endereços e política de rede", () => {
  it("classifica IPs", () => {
    expect(classifyIp("169.254.169.254")).toBe("metadata");
    expect(classifyIp("fd00:ec2::254")).toBe("metadata");
    expect(classifyIp("10.1.2.3")).toBe("private");
    expect(classifyIp("192.168.0.1")).toBe("private");
    expect(classifyIp("100.64.0.1")).toBe("cgnat");
    expect(classifyIp("127.0.0.1")).toBe("loopback");
    expect(classifyIp("::1")).toBe("loopback");
    expect(classifyIp("::ffff:10.0.0.1")).toBe("private");
    expect(classifyIp("8.8.8.8")).toBe("public");
  });

  it("metadados de nuvem sempre bloqueados, mesmo em alvo interno confirmado", () => {
    expect(addressPolicy(["169.254.169.254"], { environment: "INTERNAL", internalConfirmedBy: "admin@x" }).ok).toBe(false);
  });

  it("rede privada só com ambiente interno + confirmação do admin", () => {
    expect(addressPolicy(["10.0.0.5"], { environment: "PRODUCTION" }).ok).toBe(false);
    expect(addressPolicy(["10.0.0.5"], { environment: "INTERNAL", internalConfirmedBy: null }).ok).toBe(false);
    expect(addressPolicy(["10.0.0.5"], { environment: "INTERNAL", internalConfirmedBy: "admin@x" }).ok).toBe(true);
    expect(addressPolicy(["8.8.8.8"], { environment: "PRODUCTION" }).ok).toBe(true);
  });
});

describe("autorização, escopo e janela", () => {
  const now = new Date("2026-12-22T15:00:00Z");
  it("estados da autorização", () => {
    expect(authorizationState({}, now).state).toBe("missing");
    expect(authorizationState({ authorizedBy: "Dir. TI", authorizedAt: new Date("2026-01-01"), authorizationExpiresAt: new Date("2026-12-01") }, now).state).toBe("expired");
    expect(authorizationState({ authorizedBy: "Dir. TI", authorizedAt: new Date("2026-12-01"), authorizationExpiresAt: new Date("2026-12-25") }, now)).toMatchObject({ state: "expiring", valid: true });
    expect(authorizationState({ authorizedBy: "Dir. TI", authorizedAt: new Date("2026-12-01"), authorizationExpiresAt: new Date("2027-03-01") }, now)).toMatchObject({ state: "valid", valid: true });
  });

  it("escopo: host, porta, caminho base, incluídos e excluídos", () => {
    const t = { host: "app.empresa.com", port: 443, protocol: "https", basePath: "/painel/", includePaths: [], excludePaths: ["/painel/pagamentos"], allowSubdomains: false };
    expect(inScope(t, new URL("https://app.empresa.com/painel/x")).ok).toBe(true);
    expect(inScope(t, new URL("https://outro.com/painel/")).ok).toBe(false);
    expect(inScope(t, new URL("https://api.app.empresa.com/painel/")).ok).toBe(false);
    expect(inScope({ ...t, allowSubdomains: true }, new URL("https://api.app.empresa.com/painel/")).ok).toBe(true);
    expect(inScope(t, new URL("https://app.empresa.com:8443/painel/")).ok).toBe(false);
    expect(inScope(t, new URL("https://app.empresa.com/admin")).ok).toBe(false);
    expect(inScope(t, new URL("https://app.empresa.com/painel/pagamentos/1")).ok).toBe(false);
  });

  it("janela em horário de Brasília, inclusive cruzando a meia-noite", () => {
    // 15:00Z = 12:00 em São Paulo
    expect(inWindow("09:00", "18:00", now)).toBe(true);
    expect(inWindow("22:00", "06:00", now)).toBe(false);
    expect(inWindow("22:00", "06:00", new Date("2026-12-22T04:00:00Z"))).toBe(true); // 01:00 SP
    expect(inWindow(null, null, now)).toBe(true);
  });

  it("listas de portas e referência de credencial", () => {
    expect(parsePortList("443, 22 ,22, 5432")).toEqual([22, 443, 5432]);
    expect(validCredentialRef("SECURITY_CRED_FINANCAS")).toBe("SECURITY_CRED_FINANCAS");
    expect(err(() => validCredentialRef("minha-senha-123"))).not.toBe("");
  });
});

describe("plano de fases por perfil", () => {
  const t = { allowedTests: ["passive", "dast_safe", "authenticated", "ports"], credentialRef: "SECURITY_CRED_X", allowedPorts: [22] };
  it("rápida, completa, release e só código", () => {
    expect(phasePlan("MANUAL", "quick", t)).toEqual(["dns", "tls_headers", "surface", "code", "triage", "report"]);
    expect(phasePlan("MANUAL", "full", t)).toEqual(["dns", "tls_headers", "surface", "auth", "ports", "code", "red_team", "triage", "report"]);
    expect(phasePlan("RELEASE", "release", t)).toContain("red_team");
    expect(phasePlan("MANUAL", "code", t)).toEqual(["code", "red_team", "triage", "report"]);
    expect(phasePlan("MANUAL", "full", { allowedTests: ["passive"] })).toEqual(["dns", "tls_headers", "code", "red_team", "triage", "report"]);
    expect(profileForKind("DAILY")).toBe("code");
    expect(profileForKind("WEEKLY")).toBe("quick");
  });
});

describe("mudança de DNS", () => {
  it("só alerta quando não há IP em comum e a rede é outra", () => {
    expect(dnsChangedALot(["203.0.113.5"], ["203.0.113.9"])).toBe(false);
    expect(dnsChangedALot(["203.0.113.5"], ["198.51.100.1"])).toBe(true);
    expect(dnsChangedALot(["203.0.113.5", "198.51.100.1"], ["198.51.100.1"])).toBe(false);
    expect(dnsChangedALot([], ["198.51.100.1"])).toBe(false);
  });
});

describe("Limiter", () => {
  it("respeita req/s e a duração máxima (relógio falso)", async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const l = new Limiter(2, 1, 10_000, () => false, () => clock, async (ms) => {
      sleeps.push(ms);
      clock += ms;
    });
    for (let i = 0; i < 4; i++) await l.run(async () => i);
    expect(l.requests).toBe(4);
    expect(clock).toBeGreaterThanOrEqual(1500); // 4 requisições a 2/s
    clock = 10_000;
    await expect(l.run(async () => 1)).rejects.toBeInstanceOf(StopError);
  });

  it("respeita a concorrência", async () => {
    let active = 0;
    let peak = 0;
    const l = new Limiter(1000, 2, Date.now() + 60_000, () => false);
    await Promise.all(
      Array.from({ length: 6 }, () =>
        l.run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        }),
      ),
    );
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("para quando o usuário pede", async () => {
    const l = new Limiter(10, 1, Date.now() + 60_000, () => true);
    await expect(l.run(async () => 1)).rejects.toThrow(/interrompida/);
  });
});

const target = (over: Partial<DastTarget> = {}): DastTarget => ({
  id: "t1",
  kind: "FQDN",
  value: "app.empresa.com.br",
  url: "https://app.empresa.com.br/",
  host: "app.empresa.com.br",
  port: 443,
  protocol: "https",
  basePath: "/",
  includePaths: [],
  excludePaths: [],
  allowSubdomains: false,
  environment: "PRODUCTION",
  internalConfirmedBy: null,
  allowedTests: ["passive", "dast_safe"],
  allowedPorts: [],
  credentialRef: null,
  maxRps: 1000,
  maxConcurrency: 2,
  maxDurationMin: 5,
  windowStart: null,
  windowEnd: null,
  isDemo: false,
  ...over,
});

const hooks = (stopAfter = Infinity) => {
  const seen: { key: PhaseKey; status: string; note?: string }[] = [];
  let calls = 0;
  return {
    seen,
    h: {
      phase: async (key: PhaseKey, status: string, note?: string) => {
        seen.push({ key, status, note });
      },
      shouldStop: async () => ++calls > stopAfter,
    },
  };
};

const resp = (o: Partial<net.PinnedResponse> = {}): net.PinnedResponse =>
  ({ status: 200, headers: {}, setCookies: [], location: null, body: "", ms: 3, ip: "8.8.8.8", tls: { protocol: "TLSv1.3", authorized: true, authorizationError: null, validTo: null, daysLeft: 90, issuer: "x", subject: "x" }, ...o }) as net.PinnedResponse;

describe("DAST direcionado", () => {
  it("simulação: não faz requisição real e marca os achados como simulados", async () => {
    const { h, seen } = hooks();
    const r = await runTargetedDast(target({ isDemo: true, host: "app.exemplo.test", value: "app.exemplo.test", url: "https://app.exemplo.test/" }), ["dns", "tls_headers", "surface"], h, { simulate: true });
    expect(net.resolveHost).not.toHaveBeenCalled();
    expect(net.pinnedRequest).not.toHaveBeenCalled();
    expect(r.findings.length).toBeGreaterThan(0);
    expect(r.findings.every((f) => /simulad/i.test(f.title))).toBe(true);
    expect(seen.filter((s) => s.status === "done").map((s) => s.key)).toEqual(["dns", "tls_headers", "surface"]);
  });

  it("simulação recusada em alvo real: nada simulado, nada enviado", async () => {
    vi.mocked(net.resolveHost).mockClear();
    vi.mocked(net.pinnedRequest).mockClear();
    const { h, seen } = hooks();
    const r = await runTargetedDast(target(), ["dns", "tls_headers", "surface"], h, { simulate: true });
    expect(r.findings).toHaveLength(0);
    expect(r.blocked).toMatch(/simulação recusada/);
    expect(net.resolveHost).not.toHaveBeenCalled();
    expect(net.pinnedRequest).not.toHaveBeenCalled();
    expect(seen.every((s) => s.status === "skipped")).toBe(true);
  });

  it("bloqueia destino privado sem enviar requisição", async () => {
    vi.mocked(net.resolveHost).mockResolvedValueOnce({ ips: ["10.0.0.8"], error: null } as never);
    vi.mocked(net.pinnedRequest).mockClear();
    const { h } = hooks();
    const r = await runTargetedDast(target(), ["dns", "tls_headers"], h, { simulate: false });
    expect(r.blocked).toMatch(/bloqueado/);
    expect(net.pinnedRequest).not.toHaveBeenCalled();
  });

  it("fora da janela: nada roda", async () => {
    const { h, seen } = hooks();
    const r = await runTargetedDast(target({ windowStart: "01:00", windowEnd: "02:00" }), ["dns", "tls_headers"], h, { simulate: false, now: new Date("2026-12-22T15:00:00Z") });
    expect(r.blocked).toMatch(/janela/);
    expect(seen.every((s) => s.status === "skipped")).toBe(true);
  });

  it("redirecionamento para outro domínio é registrado e não seguido; conexão fixada no IP validado", async () => {
    vi.mocked(net.resolveHost).mockResolvedValueOnce({ ips: ["8.8.8.8"], error: null } as never);
    vi.mocked(net.pinnedRequest).mockReset();
    vi.mocked(net.pinnedRequest).mockResolvedValueOnce(resp({ status: 302, location: "https://login.terceiro.com/entrar" })).mockResolvedValue(resp());
    const { h } = hooks();
    const r = await runTargetedDast(target(), ["dns", "tls_headers"], h, { simulate: false });
    const calls = vi.mocked(net.pinnedRequest).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][0].ip).toBe("8.8.8.8");
    expect(calls[0][0].url.hostname).toBe("app.empresa.com.br");
    expect(r.findings.some((f) => f.ruleId === "redirect-out-of-scope")).toBe(true);
    expect(r.log.join("\n")).toMatch(/NÃO seguido/);
  });

  it("caminho excluído nunca é acessado", async () => {
    vi.mocked(net.resolveHost).mockResolvedValueOnce({ ips: ["8.8.8.8"], error: null } as never);
    vi.mocked(net.pinnedRequest).mockReset();
    vi.mocked(net.pinnedRequest).mockResolvedValue(resp({ status: 404 }));
    const { h } = hooks();
    await runTargetedDast(target({ excludePaths: ["/.git"] }), ["dns", "tls_headers", "surface"], h, { simulate: false });
    const paths = vi.mocked(net.pinnedRequest).mock.calls.map((c) => c[0].url.pathname);
    expect(paths.some((p) => p.startsWith("/.git"))).toBe(false);
    expect(paths).toContain("/.env");
  });

  it("interrompida pelo usuário: fases restantes ficam como interrompidas", async () => {
    vi.mocked(net.resolveHost).mockResolvedValueOnce({ ips: ["8.8.8.8"], error: null } as never);
    vi.mocked(net.pinnedRequest).mockReset();
    vi.mocked(net.pinnedRequest).mockResolvedValue(resp());
    const { h, seen } = hooks(3);
    const r = await runTargetedDast(target(), ["dns", "tls_headers", "surface"], h, { simulate: false });
    expect(r.stopped).toMatch(/interrompida/);
    expect(seen.some((s) => s.status === "stopped")).toBe(true);
    expect(r.completed).not.toContain("surface");
  });

  it("TLS: certificado inválido → só inspeção sem credencial; a credencial de teste nunca é enviada", async () => {
    vi.mocked(net.resolveHost).mockResolvedValueOnce({ ips: ["8.8.8.8"], error: null } as never);
    vi.mocked(net.pinnedRequest).mockReset();
    const certErr = Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    vi.mocked(net.pinnedRequest).mockImplementation(async (p) => {
      if ((p.tls ?? "verify") === "verify") throw certErr;
      return resp({ tls: { protocol: "TLSv1.3", authorized: false, authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT", validTo: null, daysLeft: 30, issuer: "x", subject: "x" } });
    });
    const { h } = hooks();
    const r = await runTargetedDast(target({ credentialRef: "AUTH_TESTE" }), ["dns", "tls_headers", "auth"], h, { simulate: false, env: { AUTH_TESTE: "Authorization: Bearer valor-de-teste" } });
    const calls = vi.mocked(net.pinnedRequest).mock.calls.map((c) => c[0]);
    // Toda chamada sem verificação vai sem nenhum cabeçalho de credencial.
    for (const c of calls.filter((x) => x.tls === "inspect")) expect(Object.keys(c.headers ?? {}).map((k) => k.toLowerCase())).not.toContain("authorization");
    // A credencial não foi nem tentada depois do erro de certificado.
    expect(calls.some((c) => Object.keys(c.headers ?? {}).some((k) => k.toLowerCase() === "authorization"))).toBe(false);
    expect(r.log.join("\n")).toMatch(/credencial/);
    expect(r.log.join("\n")).not.toMatch(/valor-de-teste/);
  });

  it("TLS: tlsOptions verifica por padrão e recusa credencial na inspeção", () => {
    expect(net.tlsOptions("app.empresa.com.br").rejectUnauthorized).toBe(true);
    expect(net.tlsOptions("app.empresa.com.br", "verify", { authorization: "x" }).rejectUnauthorized).toBe(true);
    expect(net.tlsOptions("app.empresa.com.br", "inspect", { "user-agent": "AgentHub" }).rejectUnauthorized).toBe(false);
    expect(() => net.tlsOptions("app.empresa.com.br", "inspect", { Authorization: "Bearer x" })).toThrow(net.InsecureCredentialError);
    expect(() => net.tlsOptions("app.empresa.com.br", "inspect", { cookie: "sid=1" })).toThrow(/nunca/);
    expect(net.tlsOptions("8.8.8.8").servername).toBeUndefined();
  });
});
