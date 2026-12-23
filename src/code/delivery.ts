// Entrega de código sobre Prisma + disco (volume) + GitHub (opcional).
// SOMENTE NO SERVIDOR.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { createZip, extractTarGz } from "./archive";
import { missionBranch, parseAgentOutput } from "./blocks";
import { cleanEnv, kindOfCommand, parseAllowedCommand, runCommand, summarizeOutput } from "./commands";
import { buildPatch, fileDiff } from "./diff";
import { GITHUB_NOT_CONFIGURED, GitHubClient } from "./github";
import { mockTestRun, scaffoldFiles } from "./mock-code";
import { checkPath, languageOf } from "./paths";
import type { AppliedOutput, CheckResult, CodeDeliveryPort, DeliveryStatus, PreparedDelivery, ReviewInput, WorkspaceInfo } from "./port";
import { redact, scanFiles, scanText } from "./secrets";
import { WorkspaceFS, contentSha, workspaceRoot } from "./workspace";

export function execEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.WORKSPACE_EXEC_ENABLED ?? "").trim().toLowerCase() === "true";
}

const EXEC_TIMEOUT = () => Math.min(600_000, Number(process.env.WORKSPACE_EXEC_TIMEOUT_MS) || 120_000);

type Repo = NonNullable<Awaited<ReturnType<PrismaClient["repository"]["findUnique"]>>>;
type Ws = NonNullable<Awaited<ReturnType<PrismaClient["missionWorkspace"]["findUnique"]>>>;

/** Pasta do projeto novo (o que já foi mesclado vira a base das próximas missões). */
function projectDir(repoId: string) {
  if (!/^[a-z0-9]+$/i.test(repoId)) throw new Error("id inválido");
  return path.join(workspaceRoot(), "projects", repoId);
}

async function readProjectFiles(repoId: string): Promise<{ path: string; content: string }[]> {
  const root = projectDir(repoId);
  const out: { path: string; content: string }[] = [];
  async function walk(dir: string, prefix: string) {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile() && checkPath(rel).ok) out.push({ path: rel, content: await fs.readFile(path.join(dir, e.name), "utf8") });
    }
  }
  await walk(root, "");
  return out;
}

export class PrismaCodeDelivery implements CodeDeliveryPort {
  constructor(
    private readonly db: PrismaClient,
    private readonly gh: GitHubClient | null = GitHubClient.fromEnv(),
  ) {}

  // ------------------------------------------------------------------
  // Criação
  // ------------------------------------------------------------------

  async createWorkspace(p: { missionId: string; title: string; repositoryId: string; baseBranch?: string | null; isSimulated: boolean }) {
    const repo = await this.db.repository.findUnique({ where: { id: p.repositoryId } });
    if (!repo) throw new Error("Repositório não encontrado");
    const baseBranch = (p.baseBranch || repo.defaultBranch).trim();
    const branch = missionBranch(p.missionId, p.title);
    if (branch === baseBranch) throw new Error("A branch da missão não pode ser a branch base");

    let baseSha: string | null = null;
    let remoteError: string | null = null;
    let baseTree: string[] | null = null;
    let baseFiles: { path: string; content: string }[] = [];

    if (repo.kind === "NEW_PROJECT") {
      // O projeto de exemplo sempre recomeça do esqueleto: cada demonstração mostra a entrega completa.
      baseFiles = repo.isDemo ? [] : await readProjectFiles(repo.id);
      if (baseFiles.length === 0) baseFiles = scaffoldFiles(repo.name);
    } else if (this.gh && repo.owner && repo.repo) {
      baseSha = await this.gh.getBranchSha(repo.owner, repo.repo, baseBranch);
      if (!baseSha) throw new Error(`Branch base "${baseBranch}" não encontrada em ${repo.owner}/${repo.repo}.`);
      baseTree = (await this.gh.getTree(repo.owner, repo.repo, baseSha)).paths;
      await this.gh.ensureBranch(repo.owner, repo.repo, branch, baseSha);
    } else {
      remoteError = GITHUB_NOT_CONFIGURED;
      baseTree = [];
    }

    const ws = await this.db.missionWorkspace.create({
      data: {
        missionId: p.missionId,
        repositoryId: repo.id,
        baseBranch,
        branch,
        baseSha,
        headSha: baseSha,
        remoteError,
        isSimulated: p.isSimulated,
        previewKey: randomBytes(18).toString("base64url"),
      },
    });
    await new WorkspaceFS(ws.id).init({ baseFiles, baseTree });
    const tree = await new WorkspaceFS(ws.id).tree();
    const entry = previewEntryOf(tree);
    if (entry) await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { previewEntry: entry } });
    await this.db.event.create({
      data: {
        missionId: p.missionId,
        type: "WORKSPACE_CREATED",
        summary: `Workspace criado: branch ${branch} a partir de ${baseBranch}${repo.kind === "GITHUB" ? ` (${repo.owner}/${repo.repo})` : ` (projeto ${repo.name})`}.`,
      },
    });
    return ws;
  }

  // ------------------------------------------------------------------
  // Porta do orquestrador
  // ------------------------------------------------------------------

  async partialSummary(missionId: string): Promise<{ changes: number; commits: number }> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId }, select: { _count: { select: { changes: true, commits: true } } } });
    return { changes: ws?._count.changes ?? 0, commits: ws?._count.commits ?? 0 };
  }

  async getWorkspace(missionId: string): Promise<WorkspaceInfo | null> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId } });
    return ws ? { id: ws.id, status: ws.status, reviewRounds: ws.reviewRounds, isSimulated: ws.isSimulated, branch: ws.branch } : null;
  }

  async projectFiles(missionId: string): Promise<string[]> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId } });
    return ws ? new WorkspaceFS(ws.id).tree() : [];
  }

  async applyTaskOutput(p: { missionId: string; taskId: string; agent: { id: string; name: string; slug: string }; output: string; fallbackMessage: string }): Promise<AppliedOutput> {
    const { ws, repo } = await this.load(p.missionId);
    const fsw = new WorkspaceFS(ws.id);
    const parsed = parseAgentOutput(p.output);
    const rejected: { path: string; reason: string }[] = [];
    const writes: { path: string; content: string }[] = [];
    const deletes: string[] = [];

    for (const w of parsed.writes) {
      const c = checkPath(w.path);
      if (!c.ok) {
        rejected.push({ path: w.path, reason: c.reason });
        continue;
      }
      const secrets = scanText(w.path, w.content);
      if (secrets.length) {
        rejected.push({ path: w.path, reason: `possível segredo (${secrets[0].kind}, linha ${secrets[0].line}): arquivo não gravado` });
        continue;
      }
      writes.push(w);
    }
    for (const d of parsed.deletes) {
      const c = checkPath(d);
      if (!c.ok) rejected.push({ path: d, reason: c.reason });
      else deletes.push(d);
    }

    const fetchBase = this.baseFetcher(ws, repo);
    const fileDiffs = [];
    const written: { path: string; content: string }[] = [];
    const removed: string[] = [];
    for (const w of writes) {
      const before = await fsw.readCurrent(w.path, fetchBase);
      if (before === w.content) continue;
      try {
        await fsw.write(w.path, w.content);
        written.push(w);
        fileDiffs.push(fileDiff(w.path, before, w.content));
      } catch (e) {
        rejected.push({ path: w.path, reason: (e as Error).message });
      }
    }
    for (const d of deletes) {
      const before = await fsw.readCurrent(d, fetchBase);
      if (before === null) continue;
      await fsw.remove(d);
      removed.push(d);
      fileDiffs.push(fileDiff(d, before, null));
    }

    for (const r of rejected) {
      await this.db.event.create({
        data: { missionId: p.missionId, taskId: p.taskId, agentId: p.agent.id, type: "FILE_REJECTED", summary: `Arquivo recusado de ${p.agent.name}: ${r.path} — ${r.reason}` },
      });
    }

    let commitSha: string | null = null;
    const files = [...written.map((w) => w.path), ...removed];
    if (files.length) {
      const message = parsed.commitMessage || p.fallbackMessage;
      const patch = buildPatch(fileDiffs);
      const additions = fileDiffs.reduce((s, d) => s + d.additions, 0);
      const deletions = fileDiffs.reduce((s, d) => s + d.deletions, 0);
      commitSha = contentSha([ws.id, message, patch, String(Date.now())]);
      let remoteSha: string | null = null;
      if (repo.kind === "GITHUB" && this.gh && repo.owner && repo.repo && ws.headSha) {
        try {
          remoteSha = await this.gh.commit({
            owner: repo.owner,
            repo: repo.repo,
            branch: ws.branch,
            parentSha: ws.headSha,
            message: `${message}\n\nAgente: ${p.agent.name} (AgentHub)`,
            writes: written,
            deletes: removed,
            author: { name: `${p.agent.name} (AgentHub)`, email: "agenthub@users.noreply.github.com" },
          });
          await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { headSha: remoteSha, remoteError: null } });
        } catch (e) {
          await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { remoteError: `Commit não enviado ao GitHub: ${(e as Error).message}` } });
        }
      }
      await this.db.commit.create({
        data: {
          workspaceId: ws.id,
          sha: remoteSha ?? commitSha,
          remoteSha,
          message,
          authorAgentId: p.agent.id,
          taskId: p.taskId,
          files,
          additions,
          deletions,
          patch,
        },
      });
      await this.refreshChanges(ws, files, p.agent.id, fetchBase);
      const entry = previewEntryOf(await fsw.tree());
      if (entry !== ws.previewEntry) await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { previewEntry: entry } });
      await this.db.event.create({
        data: {
          missionId: p.missionId,
          taskId: p.taskId,
          agentId: p.agent.id,
          type: "CODE_COMMITTED",
          summary: `${p.agent.name} fez commit "${message}" (${files.length} arquivo${files.length > 1 ? "s" : ""}, +${additions} −${deletions}).`,
        },
      });
    }

    const lines = [parsed.text || "(sem relatório)"];
    if (files.length) lines.push("", `Arquivos no commit ${(commitSha ?? "").slice(0, 7)}: ${files.join(", ")}`);
    if (rejected.length) lines.push("", "Arquivos recusados pelo AgentHub:", ...rejected.map((r) => `- ${r.path}: ${r.reason}`));
    return { report: lines.join("\n"), files, rejected, commitSha };
  }

  async runChecks(p: { missionId: string; round: number; agentId: string; simulate: boolean }): Promise<CheckResult> {
    const { ws, repo } = await this.load(p.missionId);
    const fsw = new WorkspaceFS(ws.id);
    const runs: CheckResult["runs"] = [];
    const commands = repo.commands.filter((c) => parseAllowedCommand(c).ok);
    const simulate = p.simulate || ws.isSimulated;
    let runDir: string | null = null;
    let materializeError: string | null = null;
    if (execEnabled() && commands.length && !simulate) {
      try {
        runDir = await this.materialize(ws, repo);
      } catch (e) {
        materializeError = (e as Error).message;
      }
    }

    for (const command of commands) {
      const kind = kindOfCommand(command);
      let status: "PASSED" | "FAILED" | "TIMEOUT" | "SKIPPED";
      let durationMs = 0;
      let log: string;
      let isSimulated = false;
      if (runDir) {
        const argv = (parseAllowedCommand(command) as { ok: true; argv: string[] }).argv;
        const r = await runCommand(argv, runDir, { timeoutMs: EXEC_TIMEOUT(), env: cleanEnv(process.env, path.join(path.dirname(runDir), "home")) });
        status = r.status;
        durationMs = r.durationMs;
        log = redact(`> ${command}\n\n${r.output}`);
      } else if (simulate) {
        const tree = await fsw.tree();
        const tests = await Promise.all(tree.filter((f) => /^tests?\//.test(f)).map(async (f) => (await fsw.readCurrent(f)) ?? ""));
        const r = mockTestRun(command, tree, tests);
        status = r.status;
        durationMs = r.durationMs;
        log = r.log;
        isSimulated = true;
      } else {
        status = "SKIPPED";
        log = materializeError
          ? `Não foi possível preparar o código para executar: ${materializeError}`
          : "Execução de comandos desligada neste servidor (WORKSPACE_EXEC_ENABLED=false). Veja docs/deploy-easypanel.md para ligar com isolamento.";
      }
      const summary = status === "SKIPPED" ? log.split("\n")[0] : summarizeOutput(log, status);
      await this.db.testRun.create({
        data: { workspaceId: ws.id, round: p.round, kind, command, status, durationMs, summary, log: log.slice(0, 200_000), isSimulated, agentId: p.agentId },
      });
      runs.push({ command, status, summary });
    }
    const failed = runs.some((r) => r.status === "FAILED" || r.status === "TIMEOUT");
    const passing = runs.length > 0 && runs.every((r) => r.status === "PASSED");
    return { runs, failed, passing };
  }

  async reviewMaterial(missionId: string) {
    const ws = await this.db.missionWorkspace.findUniqueOrThrow({ where: { missionId }, include: { changes: { orderBy: { path: "asc" } } } });
    return {
      patch: buildPatch(ws.changes.map((c) => ({ unified: c.diff }))),
      files: ws.changes.map((c) => c.path),
      additions: ws.changes.reduce((s, c) => s + c.additions, 0),
      deletions: ws.changes.reduce((s, c) => s + c.deletions, 0),
    };
  }

  async recordReview(r: ReviewInput) {
    const ws = await this.db.missionWorkspace.findUniqueOrThrow({ where: { missionId: r.missionId } });
    await this.db.codeReview.create({
      data: {
        workspaceId: ws.id,
        round: r.round,
        reviewerId: r.reviewerId,
        verdict: r.approved ? "APPROVED" : "CHANGES_REQUESTED",
        summary: r.summary,
        approvedPoints: r.approvedPoints,
        risks: r.risks,
        requestedChanges: r.requestedChanges,
      },
    });
  }

  async setStatus(missionId: string, status: DeliveryStatus, extra: { reviewRounds?: number } = {}) {
    await this.db.missionWorkspace.update({ where: { missionId }, data: { status, ...extra } });
  }

  async prepareDelivery(p: {
    missionId: string;
    title: string;
    summary: string;
    agentNames: string[];
    security?: { summary: string; blocked: boolean } | null;
  }): Promise<PreparedDelivery> {
    const { ws, repo } = await this.load(p.missionId);
    const fsw = new WorkspaceFS(ws.id);
    const fetchBase = this.baseFetcher(ws, repo);
    const changes = await this.db.codeChange.findMany({ where: { workspaceId: ws.id }, orderBy: { path: "asc" } });
    const lastTests = await this.lastRound(ws.id);
    const testsPassing = lastTests.length > 0 && lastTests.every((t) => t.status === "PASSED");

    // 1) varredura de segredos em tudo que muda
    const current = await Promise.all(
      changes.filter((c) => c.type !== "DELETED").map(async (c) => ({ path: c.path, content: (await fsw.readCurrent(c.path, fetchBase)) ?? "" })),
    );
    const findings = scanFiles(current);
    const blocked = findings.length
      ? `Varredura de segredos encontrou ${findings.length} ocorrência(s): ${findings
          .slice(0, 5)
          .map((f) => `${f.path}:${f.line} (${f.kind})`)
          .join(", ")}. A entrega não pode seguir até a remoção.`
      : null;

    // 2) artefatos (.patch e .zip) — retidos enquanto o portão de segurança bloquear
    if (!blocked && !p.security?.blocked) await this.generateArtifacts(p.missionId, p.title);

    // 3) rascunho do pull request (título e descrição do Atlas)
    const prUnavailableReason =
      repo.kind === "NEW_PROJECT"
        ? "Projeto novo sem repositório no GitHub: a entrega fica no AgentHub (baixe o .zip ou o .patch)."
        : !this.gh
          ? GITHUB_NOT_CONFIGURED
          : null;
    const testsLine = lastTests.length
      ? lastTests.map((t) => `- \`${t.command}\`: ${t.status === "PASSED" ? "✅ passou" : t.status === "SKIPPED" ? "⏭ não executado" : "❌ falhou"}${t.isSimulated ? " (simulado)" : ""}`).join("\n")
      : "- Nenhum comando de teste configurado para o repositório.";
    const body = [
      "## Resumo",
      p.summary.trim().slice(0, 3000),
      "",
      "## Alterações",
      ...changes.map((c) => `- ${c.type === "ADDED" ? "🆕" : c.type === "DELETED" ? "🗑" : "✏️"} \`${c.path}\` (+${c.additions} −${c.deletions})`),
      "",
      "## Testes",
      testsLine,
      "",
      ...(p.security ? ["## Segurança (Rex e Bia)", p.security.summary.trim().slice(0, 3000), ""] : []),
      "## Agentes envolvidos",
      p.agentNames.join(", "),
      "",
      `_Gerado pelo AgentHub${ws.isSimulated ? " em modo simulação" : ""}. O merge exige aprovação humana no AgentHub._`,
    ].join("\n");
    const existing = await this.db.pullRequest.findUnique({ where: { workspaceId: ws.id } });
    const prTitle = p.title.slice(0, 120);
    if (!existing) {
      await this.db.pullRequest.create({
        data: { workspaceId: ws.id, title: prTitle, body, status: prUnavailableReason ? "UNAVAILABLE" : "DRAFT", unavailableReason: prUnavailableReason },
      });
    } else if (existing.status !== "MERGED") {
      await this.db.pullRequest.update({
        where: { id: existing.id },
        data: {
          title: prTitle,
          body,
          unavailableReason: prUnavailableReason,
          status: existing.status === "OPEN" ? "OPEN" : prUnavailableReason ? "UNAVAILABLE" : "DRAFT",
        },
      });
    }

    await this.db.missionWorkspace.update({ where: { id: ws.id }, data: { status: "AWAITING_APPROVAL" } });
    return { blocked, testsPassing, prAvailable: !prUnavailableReason, prUnavailableReason };
  }

  /** Gera (ou refaz) o .patch e o .zip da entrega. */
  async generateArtifacts(missionId: string, title: string) {
    const { ws, repo } = await this.load(missionId);
    const fsw = new WorkspaceFS(ws.id);
    const fetchBase = this.baseFetcher(ws, repo);
    const changes = await this.db.codeChange.findMany({ where: { workspaceId: ws.id }, orderBy: { path: "asc" } });
    const current = await Promise.all(
      changes.filter((c) => c.type !== "DELETED").map(async (c) => ({ path: c.path, content: (await fsw.readCurrent(c.path, fetchBase)) ?? "" })),
    );
    const base = `entrega-${ws.branch.replace(/^agenthub\//, "").replace(/[^a-z0-9._-]+/gi, "-")}`.slice(0, 80);
    const header = [`# ${title}`, `# Branch: ${ws.branch} (base ${ws.baseBranch})`, `# Aplicar: git apply ${base}.patch`].join("\n");
    const patch = Buffer.from(buildPatch(changes.map((c) => ({ unified: c.diff })), header), "utf8");
    let zipFiles: { path: string; content: string }[];
    if (repo.kind === "NEW_PROJECT") {
      const tree = await fsw.tree();
      zipFiles = await Promise.all(tree.map(async (f) => ({ path: f, content: (await fsw.readCurrent(f, fetchBase)) ?? "" })));
    } else {
      zipFiles = [...current];
      const deleted = changes.filter((c) => c.type === "DELETED").map((c) => c.path);
      zipFiles.push({
        path: "ENTREGA.md",
        content: `# ${title}\n\nArquivos alterados da branch ${ws.branch}.\n${deleted.length ? `\nRemovidos nesta entrega:\n${deleted.map((d) => `- ${d}`).join("\n")}\n` : ""}`,
      });
    }
    const safeZip = zipFiles.filter((f) => checkPath(f.path).ok);
    const zip = createZip(safeZip.map((f) => ({ path: f.path, content: f.content })));
    for (const [kind, name, data] of [
      ["patch", `${base}.patch`, patch],
      ["zip", `${base}.zip`, zip],
    ] as const) {
      const saved = await fsw.writeArtifact(name, data);
      await this.db.artifact.upsert({
        where: { workspaceId_kind: { workspaceId: ws.id, kind } },
        create: { workspaceId: ws.id, kind, fileName: name, sizeBytes: saved.size, sha256: saved.sha256 },
        update: { fileName: name, sizeBytes: saved.size, sha256: saved.sha256, createdAt: new Date() },
      });
    }
  }

  // ------------------------------------------------------------------
  // Fontes para os testes de segurança
  // ------------------------------------------------------------------

  /**
   * Arquivos do workspace da missão para a varredura. Projeto novo: tudo. GitHub:
   * arquivos alterados + manifestos (dependências, Dockerfile, CI). Com `wantDir`,
   * monta também uma cópia em disco para as ferramentas externas.
   */
  async securitySources(missionId: string, wantDir: boolean): Promise<{ files: { path: string; content: string }[]; dir: string | null; scope: string; patch: string; changed: string[] }> {
    const { ws, repo } = await this.load(missionId);
    const fsw = new WorkspaceFS(ws.id);
    const fetchBase = this.baseFetcher(ws, repo);
    const changes = await this.db.codeChange.findMany({ where: { workspaceId: ws.id }, orderBy: { path: "asc" } });
    const changed = changes.filter((c) => c.type !== "DELETED").map((c) => c.path);
    const tree = await fsw.tree();
    const manifests = tree.filter((f) => /(^|\/)(package(-lock)?\.json|requirements\.txt|pyproject\.toml|Dockerfile|[\w.-]*compose[\w.-]*\.ya?ml)$|^\.github\/workflows\//i.test(f));
    const wanted = repo.kind === "NEW_PROJECT" ? tree : [...new Set([...changed, ...manifests.slice(0, 40)])];
    const files: { path: string; content: string }[] = [];
    for (const f of wanted.slice(0, 2_000)) {
      const c = await fsw.readCurrent(f, fetchBase).catch(() => null);
      if (c !== null && c.length <= 1_000_000) files.push({ path: f, content: c });
    }
    let dir: string | null = null;
    if (wantDir) dir = await this.materialize(ws, repo).catch(() => null);
    const scope =
      repo.kind === "NEW_PROJECT"
        ? `Workspace da missão (branch ${ws.branch}): ${files.length} arquivo(s) do projeto ${repo.name}.`
        : `Workspace da missão (branch ${ws.branch} de ${repo.owner}/${repo.repo}): ${changed.length} arquivo(s) alterado(s) + ${manifests.length} manifesto(s)${dir ? "; cópia completa para as ferramentas externas" : ""}.`;
    return { files, dir, scope, patch: buildPatch(changes.map((c) => ({ unified: c.diff }))), changed };
  }

  /** Arquivos de um repositório conectado (testes regulares, sem missão). */
  async repositorySources(repositoryId: string, workDir: string): Promise<{ files: { path: string; content: string }[]; dir: string | null; scope: string; name: string }> {
    const repo = await this.db.repository.findUniqueOrThrow({ where: { id: repositoryId } });
    if (repo.kind === "NEW_PROJECT") {
      let files = await readProjectFiles(repo.id);
      const merged = files.length > 0;
      if (!merged) files = scaffoldFiles(repo.name);
      // As ferramentas externas leem de uma pasta: escrevemos uma cópia isolada.
      const dir = path.join(workDir, "src");
      for (const f of files) {
        if (!checkPath(f.path).ok) continue;
        const target = path.join(dir, ...f.path.split("/"));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, f.content, "utf8");
      }
      return { files, dir, scope: `Projeto ${repo.name}: ${files.length} arquivo(s) ${merged ? "da versão aprovada" : "do esqueleto (nada mesclado ainda)"}.`, name: repo.name };
    }
    if (!this.gh || !repo.owner || !repo.repo) throw new Error(GITHUB_NOT_CONFIGURED);
    const tar = await this.gh.downloadTarball(repo.owner, repo.repo, repo.defaultBranch);
    const dir = path.join(workDir, "src");
    const files: { path: string; content: string }[] = [];
    for (const e of extractTarGz(tar)) {
      if (!checkPath(e.path).ok) continue;
      const target = path.join(dir, ...e.path.split("/"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, e.content);
      const text = e.content.toString("utf8");
      if (files.length < 3_000 && text.length <= 1_000_000 && !text.includes("\0")) files.push({ path: e.path, content: text });
    }
    return { files, dir, scope: `${repo.owner}/${repo.repo} @ ${repo.defaultBranch}: ${files.length} arquivo(s) de texto.`, name: `${repo.owner}/${repo.repo}` };
  }

  async merge(p: { missionId: string; actor: string; note: string | null; acceptRisk: boolean }) {
    const { ws, repo } = await this.load(p.missionId);
    let detail: string;
    if (repo.kind === "GITHUB" && this.gh && repo.owner && repo.repo) {
      let pr = await this.db.pullRequest.findUnique({ where: { workspaceId: ws.id } });
      if (!pr || !pr.number) pr = await this.openPullRequest(ws.id);
      const sha = await this.gh.mergePull(repo.owner, repo.repo, pr.number!, `${pr.title} (#${pr.number})`);
      await this.db.pullRequest.update({ where: { id: pr.id }, data: { status: "MERGED", checkedAt: new Date() } });
      detail = `PR #${pr.number} mesclado em ${ws.baseBranch} (${sha.slice(0, 7)}).`;
    } else if (repo.kind === "NEW_PROJECT") {
      // o estado aprovado vira a base das próximas missões deste projeto
      const fsw = new WorkspaceFS(ws.id);
      const root = projectDir(repo.id);
      await fs.rm(root, { recursive: true, force: true });
      for (const f of await fsw.tree()) {
        const content = await fsw.readCurrent(f);
        if (content === null) continue;
        const target = path.join(root, ...f.split("/"));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content, "utf8");
      }
      detail = `Entrega incorporada ao projeto ${repo.name} (vira a base das próximas missões).`;
    } else {
      detail = "Entrega aprovada no AgentHub. Merge no GitHub indisponível (GITHUB_TOKEN não configurado): aplique o .patch manualmente.";
    }
    await this.db.missionWorkspace.update({
      where: { id: ws.id },
      data: { status: "MERGED", decidedBy: p.actor, decidedAt: new Date(), decisionNote: [p.acceptRisk ? "Risco aceito (testes sem passar)." : null, p.note].filter(Boolean).join(" ") || null },
    });
    return { detail };
  }

  async reject(p: { missionId: string; actor: string; note: string | null }) {
    await this.db.missionWorkspace.update({
      where: { missionId: p.missionId },
      data: { status: "REJECTED", decidedBy: p.actor, decidedAt: new Date(), decisionNote: p.note },
    });
  }

  async requestChanges(p: { missionId: string; actor: string; note: string }) {
    await this.db.missionWorkspace.update({
      where: { missionId: p.missionId },
      data: { status: "IN_PROGRESS", decidedBy: p.actor, decidedAt: new Date(), decisionNote: `Ajustes pedidos: ${p.note}` },
    });
  }

  // ------------------------------------------------------------------
  // Ações do usuário (rotas)
  // ------------------------------------------------------------------

  async openPullRequest(workspaceId: string) {
    const ws = await this.db.missionWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, include: { repository: true, pullRequest: true } });
    const repo = ws.repository;
    if (repo.kind !== "GITHUB" || !repo.owner || !repo.repo) throw new Error("Projeto novo: não há repositório no GitHub para abrir o PR.");
    if (!this.gh) throw new Error(GITHUB_NOT_CONFIGURED);
    if (!ws.pullRequest) throw new Error("O Atlas ainda não preparou a descrição do PR (a entrega ainda não foi para revisão).");
    if (ws.pullRequest.number) return ws.pullRequest;
    if (!ws.headSha || ws.headSha === ws.baseSha) throw new Error("A branch da missão não tem commits no GitHub para abrir o PR.");
    const created = await this.gh.createPull(repo.owner, repo.repo, { head: ws.branch, base: ws.baseBranch, title: ws.pullRequest.title, body: ws.pullRequest.body });
    const pr = await this.db.pullRequest.update({
      where: { id: ws.pullRequest.id },
      data: { number: created.number, url: created.url, status: "OPEN", unavailableReason: null },
    });
    await this.db.event.create({ data: { missionId: ws.missionId, type: "PR_OPENED", summary: `Pull request #${created.number} aberto no GitHub.` } });
    await this.refreshPullRequest(workspaceId).catch(() => undefined);
    return pr;
  }

  async refreshPullRequest(workspaceId: string) {
    const ws = await this.db.missionWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, include: { repository: true, pullRequest: true } });
    const repo = ws.repository;
    const pr = ws.pullRequest;
    if (!pr?.number || !this.gh || !repo.owner || !repo.repo) return pr;
    const info = await this.gh.getPull(repo.owner, repo.repo, pr.number);
    const checks = await this.gh.getChecks(repo.owner, repo.repo, info.headSha).catch((e) => ({ status: "none" as const, summary: (e as Error).message }));
    return this.db.pullRequest.update({
      where: { id: pr.id },
      data: {
        status: info.merged ? "MERGED" : info.state === "closed" ? "CLOSED" : "OPEN",
        url: info.url,
        checksStatus: checks.status,
        checksSummary: checks.summary,
        checkedAt: new Date(),
      },
    });
  }

  async readFile(workspaceId: string, rel: string): Promise<{ content: string | null; base: string | null }> {
    const ws = await this.db.missionWorkspace.findUniqueOrThrow({ where: { id: workspaceId }, include: { repository: true } });
    const fsw = new WorkspaceFS(ws.id);
    const fetchBase = this.baseFetcher(ws, ws.repository);
    return { content: await fsw.readCurrent(rel, fetchBase), base: await fsw.readBase(rel, fetchBase) };
  }

  async tree(workspaceId: string): Promise<string[]> {
    return new WorkspaceFS(workspaceId).tree();
  }

  // ------------------------------------------------------------------
  // Internos
  // ------------------------------------------------------------------

  private async load(missionId: string): Promise<{ ws: Ws; repo: Repo }> {
    const ws = await this.db.missionWorkspace.findUnique({ where: { missionId }, include: { repository: true } });
    if (!ws) throw new Error("Missão sem workspace de código");
    return { ws, repo: ws.repository };
  }

  private baseFetcher(ws: Ws, repo: Repo) {
    const gh = this.gh;
    if (repo.kind !== "GITHUB" || !gh || !repo.owner || !repo.repo) return undefined;
    const ref = ws.baseSha ?? ws.baseBranch;
    return (p: string) => gh.getFile(repo.owner!, repo.repo!, p, ref);
  }

  private async lastRound(workspaceId: string) {
    const last = await this.db.testRun.findFirst({ where: { workspaceId }, orderBy: { createdAt: "desc" } });
    if (!last) return [];
    return this.db.testRun.findMany({ where: { workspaceId, round: last.round }, orderBy: { createdAt: "asc" } });
  }

  /** Recalcula CodeChange dos caminhos tocados (base → atual). */
  private async refreshChanges(ws: Ws, paths: string[], agentId: string, fetchBase?: (p: string) => Promise<string | null>) {
    const fsw = new WorkspaceFS(ws.id);
    for (const p of paths) {
      const [base, current] = [await fsw.readBase(p, fetchBase), await fsw.readCurrent(p, fetchBase)];
      if (base === current) {
        await this.db.codeChange.deleteMany({ where: { workspaceId: ws.id, path: p } });
        continue;
      }
      const d = fileDiff(p, base, current);
      const type = base === null ? "ADDED" : current === null ? "DELETED" : "MODIFIED";
      const data = { type, additions: d.additions, deletions: d.deletions, diff: d.unified, language: languageOf(p), authorAgentId: agentId } as const;
      await this.db.codeChange.upsert({
        where: { workspaceId_path: { workspaceId: ws.id, path: p } },
        create: { workspaceId: ws.id, path: p, ...data },
        update: data,
      });
    }
  }

  /** Monta uma cópia completa do projeto para rodar comandos (só com execução ligada). */
  private async materialize(ws: Ws, repo: Repo): Promise<string> {
    const fsw = new WorkspaceFS(ws.id);
    const runDir = path.join(fsw.dir, "run");
    await fs.rm(runDir, { recursive: true, force: true });
    await fs.mkdir(runDir, { recursive: true });
    await fs.mkdir(path.join(fsw.dir, "home"), { recursive: true });
    const put = async (rel: string, content: string | Buffer) => {
      if (!checkPath(rel).ok) return;
      const target = path.join(runDir, ...rel.split("/"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content);
    };
    if (repo.kind === "GITHUB") {
      if (!this.gh || !repo.owner || !repo.repo) throw new Error(GITHUB_NOT_CONFIGURED);
      const tar = await this.gh.downloadTarball(repo.owner, repo.repo, ws.baseSha ?? ws.baseBranch);
      for (const e of extractTarGz(tar)) await put(e.path, e.content);
    } else {
      for (const f of await fsw.tree()) {
        const c = await fsw.readBase(f);
        if (c !== null) await put(f, c);
      }
    }
    for (const f of await fsw.listWork()) {
      const c = await fsw.readWork(f);
      if (c !== null) await put(f, c);
    }
    for (const d of await fsw.deleted()) await fs.rm(path.join(runDir, ...d.split("/")), { force: true });
    return runDir;
  }
}

export function previewEntryOf(tree: string[]): string | null {
  for (const c of ["index.html", "public/index.html", "dist/index.html", "docs/index.html"]) if (tree.includes(c)) return c;
  return null;
}
