// Teste de protocolo MCP de ponta a ponta, com o cliente oficial do SDK,
// contra um servidor AgentHub rodando. Só roda com as variáveis abaixo:
//   MCP_E2E_URL=http://127.0.0.1:3123  MCP_E2E_EMAIL=...  MCP_E2E_PASSWORD=...
//   MCP_E2E_DATABASE_URL=postgresql://...  (o mesmo banco do servidor, para os dados de teste)
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PrismaClient } from "@prisma/client";

const BASE = process.env.MCP_E2E_URL;
const EMAIL = process.env.MCP_E2E_EMAIL;
const PASSWORD = process.env.MCP_E2E_PASSWORD;
const DB = process.env.MCP_E2E_DATABASE_URL;
const enabled = !!(BASE && EMAIL && PASSWORD && DB);

type ToolResult = {
  isError?: boolean;
  content: { type: string; text?: string }[];
};
const textOf = (r: unknown) =>
  ((r as ToolResult).content ?? []).map((c) => c.text ?? "").join("\n");

describe.skipIf(!enabled)("MCP de ponta a ponta", () => {
  let cookie = "";
  let db: PrismaClient;
  const keys: { id: string; key: string }[] = [];
  let readKey = { id: "", key: "" };
  let writeKey = { id: "", key: "" };
  const fixtures: { repoId?: string; targetId?: string; missionIds: string[] } =
    { missionIds: [] };

  async function api(path: string, init: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        cookie,
        ...(init.headers ?? {}),
      },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  async function newKey(name: string, scope: string) {
    const r = await api("/api/mcp-keys", {
      method: "POST",
      body: JSON.stringify({ name, scope, expiresInDays: 1 }),
    });
    expect(r.status).toBe(201);
    expect(r.body.key).toMatch(/^ahm_/);
    keys.push({ id: r.body.id, key: r.body.key });
    return { id: r.body.id as string, key: r.body.key as string };
  }

  async function connect(key: string) {
    const client = new Client({ name: "agenthub-e2e", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`${BASE}/mcp`),
      { requestInit: { headers: { authorization: `Bearer ${key}` } } },
    );
    await client.connect(transport);
    return client;
  }

  beforeAll(async () => {
    db = new PrismaClient({ datasourceUrl: DB });
    const res = await fetch(`${BASE}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
      redirect: "manual",
    });
    expect(res.status).toBeLessThan(400);
    cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    expect(cookie).toMatch(/^ah_session=/);
    readKey = await newKey("e2e leitura", "agenthub:read");
    writeKey = await newKey("e2e escrita", "agenthub:write");
    const repo = await db.repository.create({
      data: { kind: "NEW_PROJECT", name: "Projeto e2e MCP", commands: [] },
    });
    fixtures.repoId = repo.id;
    // Alvo SEM autorização registrada: nenhum teste dinâmico pode rodar nele.
    const t = await db.securityTarget.create({
      data: {
        repositoryId: repo.id,
        url: "https://sem-autorizacao.invalid/",
        host: "sem-autorizacao.invalid",
        value: "https://sem-autorizacao.invalid/",
        createdBy: "e2e",
      },
    });
    fixtures.targetId = t.id;
  }, 60_000);

  afterAll(async () => {
    for (const k of keys)
      await api(`/api/mcp-keys/${k.id}`, { method: "DELETE" }).catch(
        () => undefined,
      );
    if (fixtures.missionIds.length)
      await db.mission
        .deleteMany({ where: { id: { in: fixtures.missionIds } } })
        .catch(() => undefined);
    if (fixtures.targetId)
      await db.securityTarget
        .delete({ where: { id: fixtures.targetId } })
        .catch(() => undefined);
    if (fixtures.repoId)
      await db.repository
        .delete({ where: { id: fixtures.repoId } })
        .catch(() => undefined);
    await db?.$disconnect();
  });

  it("recusa sem chave (401) e com chave inválida", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "x", version: "1" },
      },
    });
    const h = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    const none = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: h,
      body,
    });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/Bearer/);
    const bad = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { ...h, authorization: `Bearer ahm_${"x".repeat(43)}` },
      body,
    });
    expect(bad.status).toBe(401);
    // Chave na URL não vale.
    const inUrl = await fetch(`${BASE}/mcp?key=${readKey.key}`, {
      method: "POST",
      headers: h,
      body,
    });
    expect(inUrl.status).toBe(401);
    const get = await fetch(`${BASE}/mcp`, {
      headers: { authorization: `Bearer ${readKey.key}` },
    });
    expect(get.status).toBe(405);
  });

  it("recusa Host não permitido (DNS rebinding)", async () => {
    const res = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "evil.exemplo.net",
        "x-forwarded-host": "evil.exemplo.net",
        "x-forwarded-proto": "https",
        authorization: `Bearer ${readKey.key}`,
      },
      body: "{}",
    });
    expect(res.status).toBe(403);
  });

  it("lista as ferramentas e lê com escopo de leitura", async () => {
    const c = await connect(readKey.key);
    const { tools } = await c.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("agenthub_system_status");
    expect(names).toContain("agenthub_create_mission");
    expect(names.length).toBe(20);
    const st = await c.callTool({
      name: "agenthub_system_status",
      arguments: {},
    });
    expect(st.isError).toBeFalsy();
    expect(JSON.parse(textOf(st)).service).toBe("agenthub");
    const ms = await c.callTool({
      name: "agenthub_list_missions",
      arguments: { limit: 5 },
    });
    expect(ms.isError).toBeFalsy();
    expect(Array.isArray(JSON.parse(textOf(ms)).items)).toBe(true);
    const prov = await c.callTool({
      name: "agenthub_provider_status",
      arguments: {},
    });
    expect(prov.isError).toBeFalsy();
    const res = await c.readResource({ uri: "agenthub://status" });
    expect(
      JSON.parse(String((res.contents[0] as { text?: string }).text)).service,
    ).toBe("agenthub");
    const prompts = await c.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toContain("diagnose_providers");
    await c.close();
  });

  it("recusa escrita com chave só de leitura", async () => {
    const c = await connect(readKey.key);
    const r = await c.callTool({
      name: "agenthub_create_mission",
      arguments: {
        idempotencyKey: "e2e-negado-0001",
        title: "Não deve existir",
        objective: "Esta missão não pode ser criada com chave de leitura.",
      },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/agenthub:write/);
    const n = await db.mission.count({ where: { title: "Não deve existir" } });
    expect(n).toBe(0);
    await c.close();
  });

  it("cria missão de forma idempotente (mesma chave → mesma missão)", async () => {
    const c = await connect(writeKey.key);
    const args = {
      idempotencyKey: `e2e-idem-${Date.now()}`,
      title: "Missão e2e MCP",
      objective: "Verificar a criação idempotente via MCP.",
      start: false,
    };
    const a = JSON.parse(
      textOf(
        await c.callTool({ name: "agenthub_create_mission", arguments: args }),
      ),
    );
    const b = JSON.parse(
      textOf(
        await c.callTool({ name: "agenthub_create_mission", arguments: args }),
      ),
    );
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.reused).toBe(true);
    expect(b.missionId).toBe(a.missionId);
    fixtures.missionIds.push(a.missionId);
    const m = await db.mission.findUnique({ where: { id: a.missionId } });
    // Chave de escrita: sempre autonomia restrita (o plano espera aprovação humana).
    expect(m?.autonomy).toBe("RESTRICTED");
    expect(
      await db.mission.count({
        where: { title: "Missão e2e MCP", id: a.missionId },
      }),
    ).toBe(1);

    // Pedido de aprovação: cria pendência, não executa nada.
    const ap = JSON.parse(
      textOf(
        await c.callTool({
          name: "agenthub_request_approval",
          arguments: {
            missionId: a.missionId,
            title: "Revisar escopo",
            reason: "O Muse pede uma decisão humana antes de continuar.",
          },
        }),
      ),
    );
    const row = await db.approval.findUnique({ where: { id: ap.approvalId } });
    expect(row?.status).toBe("PENDING");
    expect(row?.kind).toBe("MCP_REQUEST");
    await c.close();
  });

  it("recusa checagem em alvo sem autorização", async () => {
    const c = await connect(writeKey.key);
    const r = await c.callTool({
      name: "agenthub_run_security_check",
      arguments: { targetId: fixtures.targetId, profile: "quick" },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/autoriza/i);
    expect(
      await db.securityScan.count({ where: { targetId: fixtures.targetId } }),
    ).toBe(0);
    await c.close();
  });

  it("grava auditoria (ok e negado) sem segredos", async () => {
    const r = await api("/api/mcp-keys");
    expect(r.status).toBe(200);
    const audit = r.body.audit as {
      method: string;
      target: string | null;
      result: string;
      keyPrefix: string | null;
    }[];
    expect(
      audit.some(
        (a) => a.target === "agenthub_system_status" && a.result === "ok",
      ),
    ).toBe(true);
    expect(
      audit.some(
        (a) => a.target === "agenthub_create_mission" && a.result === "denied",
      ),
    ).toBe(true);
    expect(
      audit.some(
        (a) =>
          a.target === "agenthub_run_security_check" && a.result === "denied",
      ),
    ).toBe(true);
    expect(
      audit.some((a) => a.method === "auth" && a.result === "denied"),
    ).toBe(true);
    const rows = await db.mcpAudit.findMany({
      where: { keyId: { in: [readKey.id, writeKey.id] } },
    });
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(readKey.key);
    expect(dump).not.toContain(writeKey.key);
    expect(rows.every((x) => x.durationMs >= 0)).toBe(true);
    // A lista de chaves nunca devolve a chave nem o hash.
    expect(JSON.stringify(r.body.keys)).not.toContain(readKey.key);
    expect(JSON.stringify(r.body.keys)).not.toMatch(/"hash"/);
  });

  it("revogar vale na hora", async () => {
    const c = await connect(readKey.key);
    expect(
      (await c.callTool({ name: "agenthub_system_status", arguments: {} }))
        .isError,
    ).toBeFalsy();
    const del = await api(`/api/mcp-keys/${readKey.id}`, { method: "DELETE" });
    expect(del.status).toBe(200);
    await expect(
      c.callTool({ name: "agenthub_system_status", arguments: {} }),
    ).rejects.toThrow();
    await c.close().catch(() => undefined);
    await expect(connect(readKey.key)).rejects.toThrow();
  });
});
