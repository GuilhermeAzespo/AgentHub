import { mkdtempSync, promises as fs, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { checkPath, languageOf, sensitiveReason } from "@/code/paths";
import { redact, scanText } from "@/code/secrets";
import { buildPatch, diffLines, fileDiff, parseUnified, splitLines, splitPatch, toSplitRows } from "@/code/diff";
import { crc32, createZip, extractTarGz, readZipNames } from "@/code/archive";
import { formatFileBlocks, isProtectedBranch, missionBranch, parseAgentOutput, slugify } from "@/code/blocks";
import { cleanEnv, isAllowed, kindOfCommand, parseAllowedCommand, runCommand } from "@/code/commands";
import { WorkspaceFS } from "@/code/workspace";
import { mockCodeOutput, scaffoldFiles } from "@/code/mock-code";
import { previewEntryOf } from "@/code/delivery";
import { GitHubClient } from "@/code/github";

const tmpRoots: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(path.join(tmpdir(), p));
  tmpRoots.push(d);
  return d;
};
afterAll(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

describe("caminhos do workspace", () => {
  it("recusa sair do workspace, caminho absoluto e pastas reservadas", () => {
    for (const bad of ["../x.js", "src/../../etc/passwd", "/etc/passwd", "C:/Windows/x", "C:\\x", "~/x", "src//x", "./x", ".git/config", "node_modules/a.js", "a/\0b"]) {
      expect(checkPath(bad).ok, bad).toBe(false);
    }
  });
  it("bloqueia arquivos sensíveis", () => {
    for (const bad of [".env", ".env.local", "config/.env.production", "Github", "id_rsa", "deploy/key.pem", ".npmrc", "credentials.json", "secrets.yaml", ".ssh/known_hosts"]) {
      expect(checkPath(bad).ok, bad).toBe(false);
      expect(sensitiveReason(bad), bad).not.toBeNull();
    }
  });
  it("aceita caminhos normais e o .env.example", () => {
    for (const ok of ["src/main.js", "README.md", ".env.example", ".github/workflows/ci.yml", "docs/a b.md"]) expect(checkPath(ok).ok, ok).toBe(true);
    expect(languageOf("src/a.tsx")).toBe("ts");
    expect(languageOf("Dockerfile")).toBe("sh");
  });
});

describe("varredura de segredos", () => {
  it("encontra tokens e chaves sem devolver o valor", () => {
    const token = "ghp_" + "a".repeat(36);
    const f = scanText("a.js", `const x = 1;\nconst t = "${token}";`);
    expect(f).toEqual([{ path: "a.js", line: 2, kind: "token do GitHub" }]);
    expect(JSON.stringify(f)).not.toContain(token);
    expect(scanText("k", "-----BEGIN RSA PRIVATE KEY-----")).toHaveLength(1);
    expect(scanText("c.js", 'const password = "hunter2hunter2";')).toHaveLength(1);
    expect(scanText("u", "postgres://user:supersecret@db:5432/x")).toHaveLength(1);
  });
  it("ignora exemplos e variáveis de ambiente", () => {
    expect(scanText("c.js", 'const apiKey = "process.env.API_KEY_X";')).toHaveLength(0);
    expect(scanText("c.js", 'password: "<sua-senha-aqui>"')).toHaveLength(0);
    expect(scanText("c.js", "const token = process.env.GITHUB_TOKEN;")).toHaveLength(0);
  });
  it("redact troca o segredo por ***", () => {
    expect(redact("erro com abc123secret", ["abc123secret"])).toBe("erro com ***");
    expect(redact(`t=ghp_${"b".repeat(36)}`)).toBe("t=***");
  });
});

describe("diff", () => {
  it("diff de linhas mínimo e unificado com números corretos", () => {
    const a = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const b = "a\nb\nC\nd\ne\nf\ng\nh\ni\n";
    const d = fileDiff("x.txt", a, b);
    expect(d.additions).toBe(2);
    expect(d.deletions).toBe(1);
    const hunks = parseUnified(d.unified);
    expect(hunks.length).toBe(1);
    expect(hunks[0].header).toBe("@@ -1,8 +1,9 @@");
    const added = hunks[0].lines.filter((l) => l.type === "add").map((l) => [l.text, l.newNo]);
    expect(added).toEqual([
      ["C", 3],
      ["i", 9],
    ]);
  });
  it("arquivo novo e removido", () => {
    const n = fileDiff("n.js", null, "x\ny\n");
    expect(n.unified).toContain("new file mode");
    expect(n.unified).toContain("--- /dev/null");
    expect(n.unified).toContain("@@ -0,0 +1,2 @@");
    const r = fileDiff("r.js", "x\n", null);
    expect(r.unified).toContain("deleted file mode");
    expect(r.unified).toContain("@@ -1,1 +0,0 @@");
    expect(fileDiff("s.js", "x\n", "x\n").unified).toBe("");
  });
  it("hunks separados quando as mudanças estão longe", () => {
    const a = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const b = a.replace("l2", "L2").replace("l35", "L35");
    expect(parseUnified(fileDiff("f", a, b).unified)).toHaveLength(2);
  });
  it("Myers reconstrói o destino", () => {
    const a = splitLines("q\nw\ne\nr\nt\ny\n");
    const b = splitLines("w\ne\nX\nr\ny\nZ\n");
    const ops = diffLines(a, b);
    expect(ops.filter((o) => o.t !== "del").map((o) => o.line)).toEqual(b);
    expect(ops.filter((o) => o.t !== "add").map((o) => o.line)).toEqual(a);
  });
  it("lado a lado pareia remoções e adições", () => {
    const rows = toSplitRows(parseUnified(fileDiff("f", "a\nb\nc\n", "a\nB\nc\n").unified)[0]);
    expect(rows.map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ["a", "a"],
      ["b", "B"],
      ["c", "c"],
    ]);
  });
  it("patch com vários arquivos se divide de volta por arquivo", () => {
    const patch = buildPatch([fileDiff("a.js", null, "1\n"), fileDiff("b.js", "x\n", "y\n"), fileDiff("c.js", "z\n", null)]);
    expect(splitPatch(patch).map((p) => [p.path, p.type, p.additions, p.deletions])).toEqual([
      ["a.js", "ADDED", 1, 0],
      ["b.js", "MODIFIED", 1, 1],
      ["c.js", "DELETED", 0, 1],
    ]);
  });
});

describe("artefatos", () => {
  it("zip válido com nomes UTF-8", () => {
    expect(crc32(Buffer.from("abc"))).toBe(0x352441c2);
    const zip = createZip([
      { path: "README.md", content: "# olá\n".repeat(50) },
      { path: "src/ação.js", content: "x" },
    ]);
    expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(readZipNames(zip)).toEqual(["README.md", "src/ação.js"]);
  });

  it("tar.gz: extrai arquivos comuns e ignora links", () => {
    const header = (name: string, size: number, type: string, link = "") => {
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write("0000644\0", 100);
      h.write(size.toString(8).padStart(11, "0") + "\0", 124);
      h.write(type, 156);
      h.write(link, 157);
      h.write("        ", 148);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
      return h;
    };
    const body = (s: string) => {
      const b = Buffer.from(s);
      return Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
    };
    const tar = Buffer.concat([
      header("repo-abc/", 0, "5"),
      header("repo-abc/src/a.js", 3, "0"),
      body("a=1"),
      header("repo-abc/evil", 0, "2", "/etc/passwd"),
      Buffer.alloc(1024),
    ]);
    const out = extractTarGz(gzipSync(tar));
    expect(out.map((e) => [e.path, e.content.toString()])).toEqual([["src/a.js", "a=1"]]);
  });
});

describe("saída dos agentes e branch", () => {
  it("separa relatório, commit, arquivos e remoções", () => {
    const out = ["Fiz a página.", "COMMIT: feat: página", formatFileBlocks([{ path: "a.js", content: "x\n" }], ["old.js"]), "<<<ARQUIVO truncado.js>>>", "sem fim"].join("\n");
    const p = parseAgentOutput(out);
    expect(p.commitMessage).toBe("feat: página");
    expect(p.writes).toEqual([{ path: "a.js", content: "x\n" }]);
    expect(p.deletes).toEqual(["old.js"]);
    expect(p.text).toBe("Fiz a página.");
  });
  it("branch da missão nunca é protegida", () => {
    const b = missionBranch("cmabc123xyz9", "Landing Page de Lançamento!");
    expect(b).toBe("agenthub/missao-c123xyz9-landing-page-de-lancamento");
    expect(b.startsWith("agenthub/missao-")).toBe(true);
    expect(isProtectedBranch(b)).toBe(false);
    expect(isProtectedBranch("main")).toBe(true);
    expect(slugify("   ")).toBe("missao");
  });
});

describe("comandos de teste/build", () => {
  it("lista de permitidos: só executáveis conhecidos e argumentos seguros", () => {
    expect(parseAllowedCommand("npm run lint").ok).toBe(true);
    expect(parseAllowedCommand("npm test").ok).toBe(true);
    for (const bad of ["rm -rf /", "npm test; curl x", "npm test && echo", "bash -c x", "node ../x.js", "npm run $(whoami)", "npm test | tee"]) {
      expect(parseAllowedCommand(bad).ok, bad).toBe(false);
    }
    expect(isAllowed("npm test", ["npm run lint", "npm test"])).toBe(true);
    expect(isAllowed("npm test -- --update", ["npm test"])).toBe(false);
    expect(kindOfCommand("npm run build")).toBe("build");
    expect(kindOfCommand("npm run lint")).toBe("lint");
  });
  it("ambiente limpo: nenhuma variável do AgentHub chega ao comando", () => {
    const env = cleanEnv({ PATH: "/bin", DATABASE_URL: "postgres://x", GITHUB_TOKEN: "t", ADMIN_PASSWORD: "p", ANTHROPIC_API_KEY: "k" } as unknown as NodeJS.ProcessEnv);
    expect(env.PATH).toBe("/bin");
    for (const k of ["DATABASE_URL", "GITHUB_TOKEN", "ADMIN_PASSWORD", "ANTHROPIC_API_KEY"]) expect(env[k]).toBeUndefined();
  });
  it("executa sem herdar segredos e respeita o timeout", async () => {
    const dir = tmp("ah-cmd-");
    writeFileSync(path.join(dir, "env.mjs"), "process.stdout.write(String(process.env.SEGREDO_TESTE));");
    writeFileSync(path.join(dir, "slow.mjs"), "setTimeout(() => {}, 10000);");
    process.env.SEGREDO_TESTE = "vazou";
    const r = await runCommand(["node", "env.mjs"], dir, { timeoutMs: 15_000, env: cleanEnv() });
    delete process.env.SEGREDO_TESTE;
    expect(r.status).toBe("PASSED");
    expect(r.output.trim()).toBe("undefined");
    const t = await runCommand(["node", "slow.mjs"], dir, { timeoutMs: 400, env: cleanEnv() });
    expect(t.status).toBe("TIMEOUT");
  }, 20_000);
});

describe("workspace no disco", () => {
  it("base + escrita + remoção + árvore, sem escapar da pasta", async () => {
    const root = tmp("ah-ws-");
    const ws = new WorkspaceFS("ws1", root);
    await ws.init({ baseFiles: [{ path: "README.md", content: "# a\n" }, { path: "src/app.js", content: "1\n" }] });
    await ws.write("src/main.js", "2\n");
    await ws.write("README.md", "# b\n");
    await ws.remove("src/app.js");
    expect(await ws.tree()).toEqual(["README.md", "src/main.js"]);
    expect(await ws.touched()).toEqual(["README.md", "src/app.js", "src/main.js"]);
    expect(await ws.readBase("README.md")).toBe("# a\n");
    expect(await ws.readCurrent("README.md")).toBe("# b\n");
    expect(await ws.readCurrent("src/app.js")).toBeNull();
    await expect(ws.write("../fora.txt", "x")).rejects.toThrow();
    await expect(ws.write(".env", "SECRET=1")).rejects.toThrow(/sensível/);
    await expect(fs.stat(path.join(root, "fora.txt"))).rejects.toThrow();
    expect(() => new WorkspaceFS("../x", root)).toThrow();
  });
  it("recusa escrever através de link simbólico", async () => {
    const root = tmp("ah-ws-");
    const outside = tmp("ah-out-");
    const ws = new WorkspaceFS("ws2", root);
    await ws.init();
    try {
      await fs.symlink(outside, path.join(ws.workDir, "link"), "junction");
    } catch {
      return; // sem permissão para criar links neste sistema
    }
    await expect(ws.write("link/x.txt", "x")).rejects.toThrow(/simbólico/);
  });
  it("preview: acha a página de entrada", () => {
    expect(previewEntryOf(["src/a.js", "index.html"])).toBe("index.html");
    expect(previewEntryOf(["dist/index.html"])).toBe("dist/index.html");
    expect(previewEntryOf(["api/server.js"])).toBeNull();
  });
});

describe("projeto da entrega simulada", () => {
  it("todos os arquivos passam na validação e na varredura de segredos", () => {
    for (const agentSlug of ["leo", "sofia", "kai", "mia", "otto"]) {
      for (const attempt of [1, 2]) {
        const p = parseAgentOutput(mockCodeOutput({ agentSlug, taskKey: "T1", taskTitle: "t", missionTitle: "Landing <x>", objective: "o", attempt }));
        for (const w of p.writes) {
          expect(checkPath(w.path).ok, w.path).toBe(true);
          expect(scanText(w.path, w.content), w.path).toEqual([]);
        }
      }
    }
  });

  it("lint, testes e build do projeto simulado rodam de verdade com node", async () => {
    const dir = tmp("ah-demo-");
    const files = new Map(scaffoldFiles("Demo").map((f) => [f.path, f.content]));
    const apply = (agentSlug: string, attempt = 1, taskKey = "T1") => {
      const p = parseAgentOutput(mockCodeOutput({ agentSlug, taskKey, taskTitle: "t", missionTitle: "Demo", objective: "o", attempt, reviewNotes: "x" }));
      for (const w of p.writes) files.set(w.path, w.content);
      for (const d of p.deletes) files.delete(d);
    };
    apply("leo");
    apply("sofia");
    apply("kai", 1, "T3");
    apply("kai", 2, "T3");
    apply("mia");
    apply("otto");
    apply("kai", 1, "F1");
    expect(files.has("src/app.js")).toBe(false);
    for (const [p, c] of files) {
      const target = path.join(dir, ...p.split("/"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, c);
    }
    const env = cleanEnv();
    const lint = await runCommand(["node", "scripts/check.mjs"], dir, { timeoutMs: 20_000, env });
    expect(lint.status, lint.output).toBe("PASSED");
    const test = await runCommand(["node", "--test"], dir, { timeoutMs: 30_000, env });
    expect(test.status, test.output).toBe("PASSED");
    expect(test.output).toMatch(/pass 4/);
    const build = await runCommand(["node", "scripts/build.mjs"], dir, { timeoutMs: 20_000, env });
    expect(build.status, build.output).toBe("PASSED");
    await expect(fs.stat(path.join(dir, "dist", "index.html"))).resolves.toBeTruthy();
  }, 60_000);
});

describe("lista de repositórios do GitHub", () => {
  afterEach(() => vi.unstubAllGlobals());
  const repo = (i: number) => ({
    name: `r${i}`,
    full_name: `org/r${i}`,
    owner: { login: "org" },
    default_branch: i % 2 ? "main" : "develop",
    private: i % 3 === 0,
    archived: false,
    description: null,
    pushed_at: null,
    permissions: { push: i !== 1 },
  });
  it("pagina, mapeia permissões e manda o token só no cabeçalho", async () => {
    const urls: string[] = [];
    const auth: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        urls.push(url);
        auth.push((init.headers as Record<string, string>).Authorization);
        const page = Number(new URL(url).searchParams.get("page"));
        const items = page === 1 ? Array.from({ length: 100 }, (_, i) => repo(i)) : [repo(100), repo(101)];
        return new Response(JSON.stringify(items), { status: 200 });
      }),
    );
    const list = await new GitHubClient("tok-123").listRepos();
    expect(list).toHaveLength(102);
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => !u.includes("tok-123"))).toBe(true);
    expect(auth.every((a) => a === "Bearer tok-123")).toBe(true);
    expect(list[1]).toMatchObject({ owner: "org", name: "r1", fullName: "org/r1", defaultBranch: "main", canPush: false, description: "" });
    expect(list[0].private).toBe(true);
  });
  it("erro do GitHub não vaza o token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "Bad credentials tok-123" }), { status: 401 })));
    await expect(new GitHubClient("tok-123").listRepos()).rejects.toThrow(/401.*token inválido/);
    await expect(new GitHubClient("tok-123").listRepos()).rejects.not.toThrow(/tok-123/);
  });
});