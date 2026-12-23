// Scanner confiável: impressão digital estável, deduplicação, falso positivo por
// contexto/supressão, agrupamento de avisos e recomendações, e regressões de
// IDOR / path traversal / symlink no acesso a arquivos do workspace.
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkPath } from "@/code/paths";
import { WorkspaceFS } from "@/code/workspace";
import { applyContext, contextVerdict } from "@/security/context";
import { planDedupe } from "@/security/dedupe";
import { findingFingerprint, normalizeLocation, storedFingerprint } from "@/security/fingerprint";
import { groupAlerts, projectFindings, urgentRecommendations } from "@/security/queries";
import { isActive, type RawFinding } from "@/security/types";

const raw = (o: Partial<RawFinding> = {}): RawFinding => ({
  tool: "agenthub-segredos",
  ruleId: "secret-url-password",
  title: "Possível segredo no código: URL com senha",
  description: "",
  category: "segredos",
  severity: "HIGH",
  cwe: "CWE-798",
  location: "src/db.ts:10",
  evidence: "",
  impact: "",
  recommendation: "",
  ...o,
});

describe("impressão digital estável", () => {
  it("Rex: título reescrito pela IA não cria achado novo", () => {
    const a = findingFingerprint(raw({ tool: "rex", title: "IDOR permite ler a fatura de outro cliente", cwe: "CWE-639", location: "GET /api/invoices/123" }));
    const b = findingFingerprint(raw({ tool: "rex", title: "Acesso indevido a faturas alheias (IDOR)", cwe: "CWE-639", location: "GET /api/invoices/987?x=1" }));
    expect(a).toBe(b);
  });

  it("ferramenta: mudar a linha não muda o achado; mudar o trecho muda", () => {
    const a = findingFingerprint(raw({ location: "src/db.ts:10", fpKey: "postgres://u:***@h" }));
    const b = findingFingerprint(raw({ location: "src/db.ts:42", fpKey: "postgres://u:***@h" }));
    const c = findingFingerprint(raw({ location: "src/db.ts:42", fpKey: "mysql://u:***@outro" }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("local normalizado: ids, uuids, [param], barras e query", () => {
    expect(normalizeLocation("GET /api/Users/42/orders?page=2")).toBe("get /api/users/:id/orders");
    expect(normalizeLocation("src\\app\\api\\[id]\\route.ts:12")).toBe("src/app/api/:id/route.ts");
    expect(normalizeLocation("/r/550e8400-e29b-41d4-a716-446655440000")).toBe("/r/:id");
  });

  it("achado antigo do Rex é recalculado para mesclar", () => {
    const fp = findingFingerprint(raw({ tool: "rex", cwe: "CWE-639", location: "GET /api/invoices/1" }));
    expect(storedFingerprint({ tool: "rex", ruleId: "x", category: "segredos", cwe: "CWE-639", location: "GET /api/invoices/777", fingerprint: "antigo" })).toBe(fp);
    expect(storedFingerprint({ tool: "semgrep", ruleId: "x", category: "c", cwe: null, location: "a.ts:1", fingerprint: "mantida" })).toBe("mantida");
  });
});

describe("regras de contexto (falso positivo justificado)", () => {
  it("a linha da própria regra do scanner não é SQL concatenado", () => {
    const line = '  { id: "sql-concat", re: /(SELECT|INSERT|UPDATE|DELETE)[^;]*["\'`]\\s*\\+\\s*\\w+/i,';
    expect(contextVerdict({ category: "injeção", tool: "agenthub-sast" }, "src/security/scanners/builtin.ts", "re: /(SELECT|INSERT)[^;]*\\+/i,")).toMatch(/definição de um padrão/);
    expect(contextVerdict({ category: "injeção", tool: "agenthub-sast" }, "src/security/scanners/builtin.ts", line)).toBeNull();
  });

  it(".env.example com placeholder é falso positivo; com senha real, não", () => {
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, ".env.example", "DATABASE_URL=postgresql://agenthub:agenthub@localhost:5432/agenthub")).toMatch(/exemplo/);
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, ".env.example", "DATABASE_URL=postgresql://user:changeme@db.interno.com.br/app")).toMatch(/exemplo/);
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, ".env.example", "DATABASE_URL=postgresql://admin:Xk93-jf2Q@prod-db.empresa.com.br/app")).toBeNull();
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, ".env.example", "# Local (docker-compose): postgresql://agenthub:agenthub@localhost:5432/agenthub?schema=public")).toMatch(/exemplo/);
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, ".env.example", "# Produção: postgresql://admin:Xk93-jf2Q@prod-db.empresa.com.br/app")).toBeNull();
    // fora de arquivo modelo, o mesmo placeholder continua sendo achado
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, "src/config.ts", "postgresql://agenthub:agenthub@localhost/agenthub")).toBeNull();
  });

  it("teste/fixture: só para o que não é segredo", () => {
    expect(contextVerdict({ category: "injeção", tool: "agenthub-sast" }, "tests/sql.test.ts", "db.query('SELECT ' + x)")).toMatch(/teste/);
    expect(contextVerdict({ category: "segredos", tool: "agenthub-segredos" }, "tests/fixtures/keys.ts", 'const k = "AKIA..."')).toBeNull();
  });

  it("applyContext lê a linha citada e marca só o que cabe", () => {
    const files = [
      { path: ".env.example", content: "# exemplo\nDATABASE_URL=postgresql://agenthub:agenthub@localhost:5432/agenthub\n" },
      { path: "src/db.ts", content: "const u = 'postgresql://admin:Xk93-jf2Q@prod-db.empresa.com.br/app';\n" },
    ];
    const list = [raw({ location: ".env.example:2" }), raw({ location: "src/db.ts:1" }), raw({ tool: "rex", location: ".env.example:2" })];
    expect(applyContext(list, files)).toBe(1);
    expect(list[0].contextFalsePositive).toBeTruthy();
    expect(list[1].contextFalsePositive).toBeUndefined();
    expect(list[2].contextFalsePositive).toBeUndefined();
  });
});

type Row = Parameters<typeof planDedupe>[0][number];
const row = (o: Partial<Row>): Row => ({
  id: "x",
  tool: "rex",
  ruleId: "r",
  category: "acesso",
  cwe: "CWE-639",
  location: "GET /api/invoices/1",
  fingerprint: "old",
  severity: "HIGH",
  status: "OPEN",
  riskAcceptedUntil: null,
  createdAt: new Date("2026-12-01T10:00:00Z"),
  seenCount: 1,
  repositoryId: "repo1",
  workspaceId: null,
  ...o,
});

describe("deduplicação de achados antigos", () => {
  it("três achados do Rex com títulos diferentes viram um, somando as ocorrências", () => {
    const rows = [
      row({ id: "a", location: "GET /api/invoices/1", status: "FIXED", createdAt: new Date("2026-12-01") }),
      row({ id: "b", location: "GET /api/invoices/2", createdAt: new Date("2026-12-02"), seenCount: 2 }),
      row({ id: "c", location: "GET /api/invoices/3", createdAt: new Date("2026-12-03") }),
    ];
    const plans = planDedupe(rows);
    expect(plans).toHaveLength(1);
    // fica o ativo mais antigo; o corrigido e o repetido viram duplicados
    expect(plans[0].keeperId).toBe("b");
    expect(plans[0].duplicateIds.sort()).toEqual(["a", "c"]);
    expect(plans[0].seenCount).toBe(4);
  });

  it("escopos diferentes (projeto x entrega) não se misturam; DUPLICATE já mesclado é ignorado", () => {
    const fp = storedFingerprint(row({}));
    const rows = [row({ id: "a", fingerprint: fp }), row({ id: "b", fingerprint: fp, workspaceId: "ws1" }), row({ id: "c", fingerprint: fp, status: "DUPLICATE" })];
    expect(planDedupe(rows)).toEqual([]);
  });

  it("idempotente: rodar de novo sobre o resultado não muda nada", () => {
    const rows = [row({ id: "a" }), row({ id: "b", location: "GET /api/invoices/9" })];
    const [p] = planDedupe(rows);
    const after = rows.map((r) => (p.duplicateIds.includes(r.id) ? { ...r, status: "DUPLICATE" as const } : { ...r, fingerprint: p.fingerprint, seenCount: p.seenCount }));
    expect(planDedupe(after)).toEqual([]);
  });

  it("DUPLICATE não conta como ativo (não bloqueia, não entra no score)", () => {
    expect(isActive({ status: "DUPLICATE", severity: "CRITICAL", riskAcceptedUntil: null })).toBe(false);
  });
});

describe("painel, avisos e recomendações sem repetição", () => {
  const f = (o: Record<string, unknown>) => ({ id: "f", repositoryId: "repo1", workspaceId: null, fingerprint: "fp", ruleId: "secret-url-password", title: "Possível segredo no código: URL com senha", severity: "HIGH" as const, status: "OPEN" as const, riskAcceptedUntil: null, dueAt: null, recommendation: "Tirar a senha do código.", location: ".env.example:8", ...o });

  it("as 3 recomendações mais urgentes não repetem a mesma regra/título", () => {
    const list = [f({ id: "1", fingerprint: "a", location: ".env.example:8" }), f({ id: "2", fingerprint: "b", location: ".env.example:10" }), f({ id: "3", fingerprint: "c", title: "IDOR", ruleId: "rex", severity: "CRITICAL" })];
    const top = urgentRecommendations(list);
    expect(top.map((t) => t.title)).toEqual(["IDOR", "Possível segredo no código: URL com senha"]);
    expect(top[1].occurrences).toBe(2);
  });

  it("score do projeto: só achados do projeto, um por impressão digital (igual ao PDF)", () => {
    const list = [f({ id: "1" }), f({ id: "2" }), f({ id: "3", workspaceId: "ws1" }), f({ id: "4", status: "FALSE_POSITIVE", fingerprint: "z" }), f({ id: "5", repositoryId: "outro" })];
    expect(projectFindings(list, "repo1").map((x) => x.id)).toEqual(["1"]);
  });

  it("avisos iguais viram um cartão com N ocorrências", () => {
    const t0 = new Date("2026-12-20T10:00:00Z");
    const t1 = new Date("2026-12-22T10:00:00Z");
    const g = groupAlerts([
      { id: "a1", kind: "NEW_FINDING", title: "Alto: URL com senha", repositoryId: "r", createdAt: t0, seenCount: 3, lastSeenAt: t1 },
      { id: "a2", kind: "NEW_FINDING", title: "alto: url com senha ", repositoryId: "r", createdAt: t0 },
      { id: "a3", kind: "SCAN_FAILED", title: "Teste falhou", repositoryId: "r", createdAt: t0 },
    ]);
    expect(g).toHaveLength(2);
    expect(g[0].ids).toEqual(["a1", "a2"]);
    expect(g[0].occurrences).toBe(4);
    expect(g[0].lastAt).toEqual(t1);
  });
});

describe("IDOR / path traversal / symlink no acesso a arquivos (regressão)", () => {
  it("checkPath recusa saída do workspace, caminho absoluto e segredos", () => {
    for (const bad of ["../etc/passwd", "a/../../b", "/etc/passwd", "C:/Windows/win.ini", "a\\..\\b", "~/.ssh/id_rsa", ".git/config", ".env", "config/Github", "a/%00b\0", "x/.aws/credentials"]) {
      expect(checkPath(bad).ok, bad).toBe(false);
    }
    expect(checkPath("src/app/page.tsx").ok).toBe(true);
    expect(checkPath(".env.example").ok).toBe(true);
  });

  const root = mkdtempSync(path.join(tmpdir(), "agenthub-ws-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("resolveSafe fica dentro da raiz e recusa link simbólico no caminho", async () => {
    const ws = new WorkspaceFS("wsteste1", root);
    await ws.init({ baseFiles: [{ path: "index.html", content: "<h1>ok</h1>" }] });
    expect(await ws.resolveSafe(ws.workDir, "src/a.ts")).toBe(path.join(ws.workDir, "src", "a.ts"));
    await expect(ws.resolveSafe(ws.workDir, "../meta.json")).rejects.toThrow(/recusado/);
    const outside = path.join(root, "fora");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "segredo.txt"), "nao-pode-ler");
    let linked = true;
    try {
      symlinkSync(outside, path.join(ws.workDir, "atalho"), "junction");
    } catch {
      linked = false; // sem permissão para criar links neste sistema
    }
    if (linked) {
      await expect(ws.resolveSafe(ws.workDir, "atalho/segredo.txt")).rejects.toThrow(/simbólicos/);
      await expect(ws.readWork("atalho/segredo.txt")).rejects.toThrow(/simbólicos/);
    }
  });

  it("id do workspace só aceita identificador simples (sem ../ nem barras)", () => {
    expect(() => new WorkspaceFS("../outro", root)).toThrow(/inválido/);
    expect(() => new WorkspaceFS("a/b", root)).toThrow(/inválido/);
  });
});
