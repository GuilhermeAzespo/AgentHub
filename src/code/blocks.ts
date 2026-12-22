// Formato com que um agente devolve código (provedores reais e o mock usam o mesmo):
//
//   COMMIT: feat(site): estrutura inicial
//   <<<ARQUIVO src/main.js>>>
//   ...conteúdo completo do arquivo...
//   <<<FIM>>>
//   <<<REMOVER src/antigo.js>>>
//
// O texto fora dos blocos é o relatório da tarefa.

export interface ParsedOutput {
  commitMessage: string | null;
  writes: { path: string; content: string }[];
  deletes: string[];
  /** relatório sem os blocos de arquivo */
  text: string;
}

const OPEN = /^<<<ARQUIVO\s+(.+?)>>>\s*$/;
const DEL = /^<<<REMOVER\s+(.+?)>>>\s*$/;
const CLOSE = /^<<<FIM>>>\s*$/;
const COMMIT = /^COMMIT:\s*(.+)$/;

export function parseAgentOutput(output: string): ParsedOutput {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  const writes: ParsedOutput["writes"] = [];
  const deletes: string[] = [];
  const text: string[] = [];
  let commitMessage: string | null = null;
  let current: { path: string; lines: string[] } | null = null;
  for (const line of lines) {
    if (current) {
      if (CLOSE.test(line)) {
        writes.push({ path: current.path, content: current.lines.join("\n") + (current.lines.length ? "\n" : "") });
        current = null;
      } else current.lines.push(line);
      continue;
    }
    const open = OPEN.exec(line);
    if (open) {
      current = { path: open[1].trim(), lines: [] };
      continue;
    }
    const del = DEL.exec(line);
    if (del) {
      deletes.push(del[1].trim());
      continue;
    }
    const commit = COMMIT.exec(line);
    if (commit && commitMessage === null) {
      commitMessage = commit[1].trim().slice(0, 200);
      continue;
    }
    text.push(line);
  }
  // bloco sem <<<FIM>>>: descarta (resposta truncada não vira arquivo pela metade)
  return { commitMessage, writes, deletes, text: text.join("\n").trim() };
}

export function formatFileBlocks(files: { path: string; content: string }[], deletes: string[] = []): string {
  return [
    ...files.map((f) => `<<<ARQUIVO ${f.path}>>>\n${f.content.replace(/\n$/, "")}\n<<<FIM>>>`),
    ...deletes.map((d) => `<<<REMOVER ${d}>>>`),
  ].join("\n");
}

export const FILE_FORMAT_INSTRUCTIONS = [
  "Esta missão tem um workspace de código. Entregue os arquivos neste formato exato:",
  "COMMIT: <mensagem curta no padrão tipo(escopo): descrição>",
  "<<<ARQUIVO caminho/relativo.ext>>>",
  "<conteúdo COMPLETO do arquivo>",
  "<<<FIM>>>",
  "Para remover um arquivo: <<<REMOVER caminho/relativo.ext>>>",
  "Regras: caminhos relativos à raiz do projeto, sem '..', sem caminho absoluto; nunca crie .env, chaves ou credenciais;",
  "nunca escreva tokens, senhas ou chaves no código (use variáveis de ambiente). Depois dos blocos, escreva um resumo curto do que fez.",
].join("\n");

// ---------------------------------------------------------------
// Nome da branch
// ---------------------------------------------------------------

export function slugify(text: string, max = 40): string {
  const s = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "missao";
}

/** agenthub/missao-<id curto>-<slug> — nunca a main. */
export function missionBranch(missionId: string, title: string): string {
  const short = missionId.replace(/[^a-z0-9]/gi, "").slice(-8).toLowerCase();
  return `agenthub/missao-${short}-${slugify(title, 32)}`;
}

export function isProtectedBranch(branch: string): boolean {
  return ["main", "master", "production", "prod", "release"].includes(branch.toLowerCase());
}
