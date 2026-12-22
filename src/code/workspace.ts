// Workspace da missão no disco (volume persistente). Estrutura:
//   <WORKSPACE_ROOT>/<workspaceId>/base/   versão da branch base (cache)
//   <WORKSPACE_ROOT>/<workspaceId>/work/   arquivos escritos pelos agentes
//   <WORKSPACE_ROOT>/<workspaceId>/meta.json  árvore base, removidos, cache
//   <WORKSPACE_ROOT>/<workspaceId>/artifacts/ .zip e .patch gerados
// Conteúdo atual de um arquivo = work ?? (removido ? nada : base).
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { checkPath } from "./paths";

export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_WORKSPACE_FILES = 2_000;

export function workspaceRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.WORKSPACE_ROOT || path.join(process.cwd(), ".workspaces"));
}

interface Meta {
  /** lista completa de arquivos da branch base (GitHub) ou null = usar a pasta base */
  baseTree: string[] | null;
  /** caminhos cuja versão base já foi consultada: true = existe, false = não existe */
  baseKnown: Record<string, boolean>;
  deleted: string[];
}

export class WorkspaceFS {
  readonly dir: string;
  readonly baseDir: string;
  readonly workDir: string;
  readonly artifactsDir: string;

  constructor(
    readonly id: string,
    root = workspaceRoot(),
  ) {
    if (!/^[a-z0-9]+$/i.test(id)) throw new Error("Identificador de workspace inválido");
    this.dir = path.join(root, id);
    this.baseDir = path.join(this.dir, "base");
    this.workDir = path.join(this.dir, "work");
    this.artifactsDir = path.join(this.dir, "artifacts");
  }

  async init(opts: { baseFiles?: { path: string; content: string }[]; baseTree?: string[] | null } = {}) {
    await fs.mkdir(this.baseDir, { recursive: true });
    await fs.mkdir(this.workDir, { recursive: true });
    await fs.mkdir(this.artifactsDir, { recursive: true });
    const known: Record<string, boolean> = {};
    for (const f of opts.baseFiles ?? []) {
      const p = await this.resolveSafe(this.baseDir, f.path);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, f.content, "utf8");
      known[f.path] = true;
    }
    await this.saveMeta({ baseTree: opts.baseTree ?? null, baseKnown: known, deleted: [] });
  }

  async exists(): Promise<boolean> {
    return fs
      .stat(path.join(this.dir, "meta.json"))
      .then(() => true)
      .catch(() => false);
  }

  // ---------- leitura ----------

  async readWork(rel: string): Promise<string | null> {
    return readOrNull(await this.resolveSafe(this.workDir, rel));
  }

  /** Versão base; busca com fetchBase (GitHub) na primeira vez e guarda em cache. */
  async readBase(rel: string, fetchBase?: (p: string) => Promise<string | null>): Promise<string | null> {
    const meta = await this.meta();
    const p = await this.resolveSafe(this.baseDir, rel);
    if (meta.baseKnown[rel] === true) return readOrNull(p);
    if (meta.baseKnown[rel] === false) return null;
    if (meta.baseTree === null) {
      const c = await readOrNull(p);
      return c;
    }
    if (!meta.baseTree.includes(rel)) {
      meta.baseKnown[rel] = false;
      await this.saveMeta(meta);
      return null;
    }
    const content = fetchBase ? await fetchBase(rel) : null;
    if (content !== null) {
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, content, "utf8");
    }
    meta.baseKnown[rel] = content !== null;
    await this.saveMeta(meta);
    return content;
  }

  async readCurrent(rel: string, fetchBase?: (p: string) => Promise<string | null>): Promise<string | null> {
    const w = await this.readWork(rel);
    if (w !== null) return w;
    const meta = await this.meta();
    if (meta.deleted.includes(rel)) return null;
    return this.readBase(rel, fetchBase);
  }

  // ---------- escrita ----------

  async write(rel: string, content: string) {
    const check = checkPath(rel);
    if (!check.ok) throw new Error(`${rel}: ${check.reason}`);
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Error(`${rel}: arquivo maior que ${MAX_FILE_BYTES / 1024} KB`);
    const p = await this.resolveSafe(this.workDir, rel);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, content, "utf8");
    const meta = await this.meta();
    if (meta.deleted.includes(rel)) {
      meta.deleted = meta.deleted.filter((d) => d !== rel);
      await this.saveMeta(meta);
    }
  }

  async remove(rel: string) {
    const check = checkPath(rel);
    if (!check.ok) throw new Error(`${rel}: ${check.reason}`);
    const p = await this.resolveSafe(this.workDir, rel);
    await fs.rm(p, { force: true });
    const meta = await this.meta();
    if (!meta.deleted.includes(rel)) meta.deleted.push(rel);
    await this.saveMeta(meta);
  }

  // ---------- listagens ----------

  async listWork(): Promise<string[]> {
    return listFiles(this.workDir);
  }

  async baseList(): Promise<string[]> {
    const meta = await this.meta();
    return meta.baseTree ?? (await listFiles(this.baseDir));
  }

  async deleted(): Promise<string[]> {
    return (await this.meta()).deleted;
  }

  /** Árvore atual do projeto: base + novos − removidos. */
  async tree(): Promise<string[]> {
    const [base, work, deleted] = await Promise.all([this.baseList(), this.listWork(), this.deleted()]);
    const set = new Set([...base, ...work]);
    for (const d of deleted) if (!work.includes(d)) set.delete(d);
    return [...set].filter((p) => checkPath(p).ok).sort();
  }

  /** Caminhos que diferem da base (escritos ou removidos). */
  async touched(): Promise<string[]> {
    const [work, deleted] = await Promise.all([this.listWork(), this.deleted()]);
    return [...new Set([...work, ...deleted])].sort();
  }

  async writeArtifact(name: string, data: Buffer): Promise<{ path: string; size: number; sha256: string }> {
    if (!/^[a-z0-9._-]+$/i.test(name)) throw new Error("Nome de artefato inválido");
    await fs.mkdir(this.artifactsDir, { recursive: true });
    const p = path.join(this.artifactsDir, name);
    await fs.writeFile(p, data);
    return { path: p, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  }

  async readArtifact(name: string): Promise<Buffer | null> {
    if (!/^[a-z0-9._-]+$/i.test(name)) return null;
    return fs.readFile(path.join(this.artifactsDir, name)).catch(() => null);
  }

  // ---------- segurança ----------

  /**
   * Junta raiz + caminho relativo garantindo que o resultado fica DENTRO da raiz
   * e que nenhuma pasta no caminho é um link simbólico.
   */
  async resolveSafe(rootDir: string, rel: string): Promise<string> {
    const check = checkPath(rel);
    if (!check.ok) throw new Error(`Caminho recusado (${rel}): ${check.reason}`);
    const full = path.resolve(rootDir, ...rel.split("/"));
    const relToRoot = path.relative(rootDir, full);
    if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) throw new Error("Caminho fora do workspace");
    let cur = rootDir;
    for (const part of relToRoot.split(path.sep)) {
      cur = path.join(cur, part);
      const st = await fs.lstat(cur).catch(() => null);
      if (!st) break;
      if (st.isSymbolicLink()) throw new Error("Links simbólicos não são permitidos no workspace");
    }
    return full;
  }

  private async meta(): Promise<Meta> {
    const raw = await fs.readFile(path.join(this.dir, "meta.json"), "utf8").catch(() => null);
    if (!raw) return { baseTree: null, baseKnown: {}, deleted: [] };
    return JSON.parse(raw) as Meta;
  }

  private async saveMeta(m: Meta) {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, "meta.json"), JSON.stringify(m), "utf8");
  }
}

async function readOrNull(p: string): Promise<string | null> {
  return fs.readFile(p, "utf8").catch(() => null);
}

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string, prefix: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (out.length >= MAX_WORKSPACE_FILES) return;
      if (e.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      else if (e.isFile()) out.push(rel);
    }
  }
  await walk(root, "");
  return out.sort();
}

export function contentSha(parts: string[]): string {
  const h = createHash("sha1");
  for (const p of parts) h.update(p);
  return h.digest("hex");
}
