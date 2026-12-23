import { describe, expect, it } from "vitest";
import {
  displayPrefix,
  generateMcpKey,
  hashMcpKey,
  hasScope,
  keyState,
  looksLikeMcpKey,
  normalizeScopes,
  parseBearer,
  sameHash,
} from "@/mcp/keys";
import {
  checkTransport,
  corsHeaders,
  decodeCursor,
  encodeCursor,
  maskOutput,
  mcpConfig,
  pageLimit,
  RateLimiter,
  redactParams,
  securityHeaders,
} from "@/mcp/guard";
import { TOOL_SCOPES } from "@/mcp/catalog";

const req = (url: string, h: Record<string, string> = {}) => ({
  url,
  headers: new Headers(h),
});

describe("chaves MCP", () => {
  it("gera chave forte, guarda só hash e mostra só o prefixo", () => {
    const a = generateMcpKey();
    const b = generateMcpKey();
    expect(a.key).not.toBe(b.key);
    expect(looksLikeMcpKey(a.key)).toBe(true);
    expect(a.hash).toBe(hashMcpKey(a.key));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.key.slice(4, 20));
    expect(a.prefix).toBe(displayPrefix(a.key));
    expect(a.prefix.length).toBeLessThan(14);
    expect(sameHash(a.hash, hashMcpKey(a.key))).toBe(true);
    expect(sameHash(a.hash, b.hash)).toBe(false);
  });

  it("aceita só Authorization: Bearer com chave no formato certo", () => {
    const { key } = generateMcpKey();
    expect(parseBearer(`Bearer ${key}`)).toBe(key);
    expect(parseBearer(`bearer ${key}`)).toBe(key);
    expect(parseBearer(key)).toBeNull();
    expect(parseBearer("Bearer abc")).toBeNull();
    expect(parseBearer(`Basic ${key}`)).toBeNull();
    expect(parseBearer(null)).toBeNull();
  });

  it("hierarquia de escopos: admin ⊇ write ⊇ read", () => {
    expect(hasScope(["agenthub:read"], "agenthub:read")).toBe(true);
    expect(hasScope(["agenthub:read"], "agenthub:write")).toBe(false);
    expect(hasScope(["agenthub:write"], "agenthub:read")).toBe(true);
    expect(hasScope(["agenthub:write"], "agenthub:admin")).toBe(false);
    expect(hasScope(["agenthub:admin"], "agenthub:write")).toBe(true);
    expect(hasScope(["agenthub:root", "*"], "agenthub:read")).toBe(false);
    expect(
      normalizeScopes(["agenthub:read", "agenthub:write", "lixo"]),
    ).toEqual(["agenthub:write"]);
    expect(normalizeScopes(["lixo"])).toEqual([]);
  });

  it("estado: revogada e expirada não valem", () => {
    const now = new Date("2026-12-23T12:00:00Z");
    expect(keyState({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(keyState({ revokedAt: now, expiresAt: null }, now)).toBe("revoked");
    expect(
      keyState(
        { revokedAt: null, expiresAt: new Date("2026-12-23T11:59:59Z") },
        now,
      ),
    ).toBe("expired");
  });
});

describe("transporte do /mcp", () => {
  const cfg = mcpConfig({
    APP_URL: "https://agenthub.exemplo.com",
    MCP_ALLOWED_ORIGINS: "https://muse.exemplo.com",
  });

  it("exige HTTPS fora do loopback", () => {
    expect(checkTransport(req("http://agenthub.exemplo.com/mcp"), cfg).ok).toBe(
      false,
    );
    expect(
      checkTransport(
        req("http://interno:3000/mcp", {
          host: "agenthub.exemplo.com",
          "x-forwarded-proto": "https",
        }),
        cfg,
      ).ok,
    ).toBe(true);
    expect(checkTransport(req("http://127.0.0.1:3123/mcp"), cfg).ok).toBe(true);
    expect(
      checkTransport(req("http://agenthub.exemplo.com/mcp"), {
        ...cfg,
        allowHttp: true,
      }).ok,
    ).toBe(true);
  });

  it("recusa Host fora da lista (DNS rebinding)", () => {
    const r = checkTransport(
      req("https://agenthub.exemplo.com/mcp", { host: "evil.exemplo.net" }),
      cfg,
    );
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
    const none = mcpConfig({});
    expect(checkTransport(req("https://qualquer.com/mcp"), none).error).toMatch(
      /APP_URL/,
    );
  });

  it("Origin: própria ou permitida passa; outra ou 'null' é recusada", () => {
    const base = "https://agenthub.exemplo.com/mcp";
    expect(
      checkTransport(req(base, { origin: "https://agenthub.exemplo.com" }), cfg)
        .ok,
    ).toBe(true);
    expect(
      checkTransport(req(base, { origin: "https://muse.exemplo.com" }), cfg).ok,
    ).toBe(true);
    expect(
      checkTransport(req(base, { origin: "https://evil.exemplo.net" }), cfg).ok,
    ).toBe(false);
    expect(checkTransport(req(base, { origin: "null" }), cfg).ok).toBe(false);
    expect(checkTransport(req(base), cfg).ok).toBe(true);
  });

  it("CORS só para origem permitida; cabeçalhos de segurança", () => {
    expect(corsHeaders("https://evil.exemplo.net", cfg)).toEqual({});
    expect(
      corsHeaders("https://muse.exemplo.com", cfg)[
        "access-control-allow-origin"
      ],
    ).toBe("https://muse.exemplo.com");
    const h = securityHeaders();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["cache-control"]).toBe("no-store");
    expect(h["x-frame-options"]).toBe("DENY");
  });

  it("limites com valores padrão e teto", () => {
    const d = mcpConfig({});
    expect(d.ratePerMin).toBe(60);
    expect(d.maxBodyBytes).toBe(256 * 1024);
    expect(d.toolTimeoutMs).toBe(20_000);
    expect(mcpConfig({ MCP_MAX_BODY_BYTES: "999999999" }).maxBodyBytes).toBe(
      4 * 1024 * 1024,
    );
    expect(pageLimit(500, d)).toBe(50);
    expect(pageLimit(undefined, d)).toBe(20);
  });
});

describe("limite por chave", () => {
  it("janela de 1 minuto", () => {
    const rl = new RateLimiter(3);
    const t = 1_000_000;
    expect(rl.take("k", t).ok).toBe(true);
    expect(rl.take("k", t + 1).ok).toBe(true);
    expect(rl.take("k", t + 2).ok).toBe(true);
    const no = rl.take("k", t + 3);
    expect(no.ok).toBe(false);
    expect(no.retryAfterSec).toBeGreaterThan(0);
    expect(rl.take("outra", t + 3).ok).toBe(true);
    expect(rl.take("k", t + 60_001).ok).toBe(true);
  });
});

describe("auditoria e saída sem segredos", () => {
  it("resume parâmetros e esconde segredos", () => {
    const r = redactParams({
      title: "ok",
      token: "abc",
      nested: { password: "x", text: "chave " + "ghp" + "_ABCDEFGHIJKLMNOPQRSTUV1234" },
      long: "a".repeat(500),
    }) as Record<string, unknown>;
    expect(r.token).toBe("****");
    expect((r.nested as Record<string, unknown>).password).toBe("****");
    expect(String((r.nested as Record<string, unknown>).text)).not.toContain(
      "ABCDEFGHIJ",
    );
    expect(String(r.long).length).toBeLessThan(260);
  });

  it("mascara chave MCP e tokens na saída", () => {
    const { key } = generateMcpKey();
    const out = maskOutput(`erro com ${key} e sk-abcdefghijklmnop`);
    expect(out).not.toContain(key);
    expect(out).toContain("ahm_****");
    expect(out).not.toContain("abcdefghijklmnop");
  });

  it("cursor opaco", () => {
    expect(decodeCursor(encodeCursor(40))).toBe(40);
    expect(decodeCursor("lixo")).toBe(0);
    expect(decodeCursor(undefined)).toBe(0);
  });
});

describe("catálogo de ferramentas", () => {
  it("tem as ferramentas pedidas, com escopo certo", () => {
    const reads = Object.entries(TOOL_SCOPES)
      .filter(([, s]) => s === "agenthub:read")
      .map(([n]) => n);
    const writes = Object.entries(TOOL_SCOPES)
      .filter(([, s]) => s === "agenthub:write")
      .map(([n]) => n);
    expect(reads).toHaveLength(13);
    expect(writes).toEqual([
      "agenthub_create_mission",
      "agenthub_pause_mission",
      "agenthub_resume_mission",
      "agenthub_cancel_mission",
      "agenthub_run_security_check",
      "agenthub_retry_ai_analysis",
      "agenthub_request_approval",
    ]);
  });

  it("nenhuma ferramenta de merge, deploy, risco, exclusão, permissão, shell, SQL, arquivo, env ou segredo", () => {
    for (const name of Object.keys(TOOL_SCOPES)) {
      expect(name).not.toMatch(
        /merge|deploy|accept|risk|delete|remove|permission|role|shell|exec|sql|file|env|secret|key|token/i,
      );
    }
  });
});
