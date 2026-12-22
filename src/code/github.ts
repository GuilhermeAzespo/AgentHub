// Cliente mínimo da API REST do GitHub. SOMENTE NO SERVIDOR.
// O token vem de GITHUB_TOKEN (variável de ambiente): nunca vai ao navegador,
// nunca é gravado no banco e nunca aparece em mensagens de erro.
import { redact } from "./secrets";

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

export function githubToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const t = (env.GITHUB_TOKEN ?? "").trim();
  return t ? t : null;
}

export function githubConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return githubToken(env) !== null;
}

export const GITHUB_NOT_CONFIGURED =
  "GitHub não configurado: defina GITHUB_TOKEN no servidor (Easypanel → Ambiente) para criar branch, commits e pull request. " +
  "Enquanto isso, a entrega funciona localmente (diff, .zip, .patch e aprovação no AgentHub).";

type Json = Record<string, unknown>;

export interface GitHubRepoSummary {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  canPush: boolean;
  description: string;
  pushedAt: string | null;
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    private readonly timeoutMs = 20_000,
  ) {}

  static fromEnv(): GitHubClient | null {
    const t = githubToken();
    return t ? new GitHubClient(t) : null;
  }

  private async req<T = Json>(method: string, url: string, body?: unknown, accept = "application/vnd.github+json"): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url.startsWith("http") ? url : `${API}${url}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "AgentHub",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: "no-store",
      });
    } catch (e) {
      throw new GitHubError(`Falha de rede ao falar com o GitHub: ${redact((e as Error).message, [this.token])}`, 0);
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      const msg = data.message ?? res.statusText;
      const hint =
        res.status === 401
          ? " (token inválido ou expirado)"
          : res.status === 403
            ? " (sem permissão: o token precisa de acesso de escrita a contents e pull requests)"
            : res.status === 404
              ? " (repositório, branch ou arquivo não encontrado, ou o token não tem acesso)"
              : "";
      throw new GitHubError(`GitHub ${res.status}: ${redact(msg, [this.token])}${hint}`, res.status);
    }
    if (accept.includes("raw")) return (await res.text()) as unknown as T;
    if (res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  async getRepo(owner: string, repo: string) {
    const r = await this.req<{ full_name: string; default_branch: string; private: boolean; html_url: string; permissions?: { push?: boolean } }>(
      "GET",
      `/repos/${enc(owner)}/${enc(repo)}`,
    );
    return { fullName: r.full_name, defaultBranch: r.default_branch, private: r.private, url: r.html_url, canPush: r.permissions?.push ?? false };
  }

  /** Repositórios que o token enxerga (seus, de colaboração e das organizações), mais recentes primeiro. */
  async listRepos(maxPages = 5): Promise<GitHubRepoSummary[]> {
    const out: GitHubRepoSummary[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const batch = await this.req<
        {
          name: string;
          full_name: string;
          owner: { login: string };
          default_branch: string;
          private: boolean;
          archived: boolean;
          description: string | null;
          pushed_at: string | null;
          permissions?: { push?: boolean };
        }[]
      >("GET", `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
      for (const r of batch) {
        out.push({
          owner: r.owner.login,
          name: r.name,
          fullName: r.full_name,
          defaultBranch: r.default_branch,
          private: r.private,
          archived: r.archived,
          canPush: r.permissions?.push ?? false,
          description: r.description ?? "",
          pushedAt: r.pushed_at,
        });
      }
      if (batch.length < 100) break;
    }
    return out;
  }

  /** Branches do repositório (até 300). */
  async listBranches(owner: string, repo: string, maxPages = 3): Promise<string[]> {
    const out: string[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const batch = await this.req<{ name: string }[]>("GET", `/repos/${enc(owner)}/${enc(repo)}/branches?per_page=100&page=${page}`);
      out.push(...batch.map((b) => b.name));
      if (batch.length < 100) break;
    }
    return out;
  }

  async getBranchSha(owner: string, repo: string, branch: string): Promise<string | null> {
    try {
      const r = await this.req<{ object: { sha: string } }>("GET", `/repos/${enc(owner)}/${enc(repo)}/git/ref/heads/${encPath(branch)}`);
      return r.object.sha;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  async getTree(owner: string, repo: string, sha: string): Promise<{ paths: string[]; truncated: boolean }> {
    const r = await this.req<{ tree: { path: string; type: string; size?: number }[]; truncated: boolean }>(
      "GET",
      `/repos/${enc(owner)}/${enc(repo)}/git/trees/${sha}?recursive=1`,
    );
    return { paths: r.tree.filter((t) => t.type === "blob").map((t) => t.path).slice(0, 5000), truncated: r.truncated };
  }

  async getFile(owner: string, repo: string, filePath: string, ref: string): Promise<string | null> {
    try {
      return await this.req<string>(
        "GET",
        `/repos/${enc(owner)}/${enc(repo)}/contents/${encPath(filePath)}?ref=${encodeURIComponent(ref)}`,
        undefined,
        "application/vnd.github.raw+json",
      );
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  /** Cria a branch da missão a partir do sha base. Se já existir, devolve o sha atual dela. */
  async ensureBranch(owner: string, repo: string, branch: string, fromSha: string): Promise<string> {
    const existing = await this.getBranchSha(owner, repo, branch);
    if (existing) return existing;
    await this.req("POST", `/repos/${enc(owner)}/${enc(repo)}/git/refs`, { ref: `refs/heads/${branch}`, sha: fromSha });
    return fromSha;
  }

  /** Um commit na branch com arquivos escritos e removidos (Git Data API). */
  async commit(p: {
    owner: string;
    repo: string;
    branch: string;
    parentSha: string;
    message: string;
    writes: { path: string; content: string }[];
    deletes: string[];
    author: { name: string; email: string };
  }): Promise<string> {
    const base = `/repos/${enc(p.owner)}/${enc(p.repo)}`;
    const parent = await this.req<{ tree: { sha: string } }>("GET", `${base}/git/commits/${p.parentSha}`);
    const tree = [
      ...(await Promise.all(
        p.writes.map(async (w) => {
          const blob = await this.req<{ sha: string }>("POST", `${base}/git/blobs`, { content: w.content, encoding: "utf-8" });
          return { path: w.path, mode: "100644", type: "blob", sha: blob.sha };
        }),
      )),
      ...p.deletes.map((d) => ({ path: d, mode: "100644", type: "blob", sha: null })),
    ];
    const newTree = await this.req<{ sha: string }>("POST", `${base}/git/trees`, { base_tree: parent.tree.sha, tree });
    const commit = await this.req<{ sha: string }>("POST", `${base}/git/commits`, {
      message: p.message,
      tree: newTree.sha,
      parents: [p.parentSha],
      author: { ...p.author, date: new Date().toISOString() },
    });
    // force:false — só avança a branch (nunca reescreve histórico)
    await this.req("PATCH", `${base}/git/refs/heads/${encPath(p.branch)}`, { sha: commit.sha, force: false });
    return commit.sha;
  }

  async createPull(owner: string, repo: string, p: { head: string; base: string; title: string; body: string }) {
    const r = await this.req<{ number: number; html_url: string; state: string }>("POST", `/repos/${enc(owner)}/${enc(repo)}/pulls`, {
      ...p,
      maintainer_can_modify: true,
    });
    return { number: r.number, url: r.html_url };
  }

  async getPull(owner: string, repo: string, n: number) {
    const r = await this.req<{ state: string; merged: boolean; html_url: string; head: { sha: string }; mergeable: boolean | null }>(
      "GET",
      `/repos/${enc(owner)}/${enc(repo)}/pulls/${n}`,
    );
    return { state: r.state, merged: r.merged, url: r.html_url, headSha: r.head.sha, mergeable: r.mergeable };
  }

  /** Situação dos checks (GitHub Actions e status externos) do sha. */
  async getChecks(owner: string, repo: string, sha: string): Promise<{ status: "pending" | "success" | "failure" | "none"; summary: string }> {
    const [runs, combined] = await Promise.all([
      this.req<{ check_runs: { name: string; status: string; conclusion: string | null }[] }>(
        "GET",
        `/repos/${enc(owner)}/${enc(repo)}/commits/${sha}/check-runs?per_page=50`,
      ),
      this.req<{ state: string; statuses: { context: string; state: string }[] }>("GET", `/repos/${enc(owner)}/${enc(repo)}/commits/${sha}/status`),
    ]);
    const items = [
      ...runs.check_runs.map((c) => ({ name: c.name, state: c.status !== "completed" ? "pending" : c.conclusion === "success" || c.conclusion === "skipped" || c.conclusion === "neutral" ? "success" : "failure" })),
      ...combined.statuses.map((s) => ({ name: s.context, state: s.state === "success" ? "success" : s.state === "pending" ? "pending" : "failure" })),
    ];
    if (items.length === 0) return { status: "none", summary: "Nenhum check configurado no repositório." };
    const failed = items.filter((i) => i.state === "failure");
    const pending = items.filter((i) => i.state === "pending");
    const status = failed.length ? "failure" : pending.length ? "pending" : "success";
    const summary = items.map((i) => `${i.state === "success" ? "✓" : i.state === "pending" ? "…" : "✗"} ${i.name}`).join("\n");
    return { status, summary };
  }

  async mergePull(owner: string, repo: string, n: number, title: string): Promise<string> {
    const r = await this.req<{ sha: string; merged: boolean; message: string }>("PUT", `/repos/${enc(owner)}/${enc(repo)}/pulls/${n}/merge`, {
      commit_title: title,
      merge_method: "squash",
    });
    if (!r.merged) throw new GitHubError(r.message || "O GitHub recusou o merge", 405);
    return r.sha;
  }

  async downloadTarball(owner: string, repo: string, ref: string): Promise<Buffer> {
    const res = await fetch(`${API}/repos/${enc(owner)}/${enc(repo)}/tarball/${encPath(ref)}`, {
      headers: { Authorization: `Bearer ${this.token}`, "User-Agent": "AgentHub" },
      signal: AbortSignal.timeout(60_000),
      redirect: "follow",
    });
    if (!res.ok) throw new GitHubError(`GitHub ${res.status} ao baixar o código da branch`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }
}

const enc = (s: string) => encodeURIComponent(s);
const encPath = (s: string) => s.split("/").map(encodeURIComponent).join("/");

/** owner e repo válidos no GitHub. */
export function validRepoName(owner: string, repo: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) && /^[A-Za-z0-9._-]{1,100}$/.test(repo) && repo !== "." && repo !== "..";
}

export function validBranchName(b: string): boolean {
  return (
    b.length > 0 &&
    b.length <= 200 &&
    !/[\s~^:?*[\\]/.test(b) &&
    !b.includes("..") &&
    !b.startsWith("/") &&
    !b.endsWith("/") &&
    !b.endsWith(".lock") &&
    !b.includes("@{")
  );
}
