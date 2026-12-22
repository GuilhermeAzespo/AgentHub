// Diff de linhas (algoritmo de Myers) e diff unificado, sem dependências.
// Usado no servidor (gerar CodeChange/Commit/.patch) e no cliente (ler o diff).

export type Op = { t: "eq" | "add" | "del"; line: string };

const MAX_LINES = 20_000;

export function splitLines(text: string | null | undefined): string[] {
  if (text == null || text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Sequência de operações que transforma a em b (Myers O(ND)). */
export function diffLines(a: string[], b: string[]): Op[] {
  // corta prefixo e sufixo comuns (caso mais frequente: pequenas edições)
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head: Op[] = a.slice(0, start).map((line) => ({ t: "eq", line }));
  const tail: Op[] = a.slice(endA).map((line) => ({ t: "eq", line }));
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);

  let mid: Op[];
  if (A.length === 0) mid = B.map((line) => ({ t: "add", line }));
  else if (B.length === 0) mid = A.map((line) => ({ t: "del", line }));
  else if (A.length + B.length > MAX_LINES) {
    mid = [...A.map((line): Op => ({ t: "del", line })), ...B.map((line): Op => ({ t: "add", line }))];
  } else mid = myers(A, B);
  return [...head, ...mid, ...tail];
}

function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) break outer;
    }
  }
  // backtrack
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d--) {
    const vv = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vv[offset + k - 1] < vv[offset + k + 1])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vv[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ t: "eq", line: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ t: "add", line: b[y - 1] });
      else ops.push({ t: "del", line: a[x - 1] });
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

export interface FileDiff {
  path: string;
  oldContent: string | null;
  newContent: string | null;
  additions: number;
  deletions: number;
  /** texto unificado (com cabeçalho ---/+++) */
  unified: string;
}

/** Diff unificado de um arquivo. null = arquivo inexistente daquele lado. */
export function fileDiff(path: string, oldContent: string | null, newContent: string | null, context = 3): FileDiff {
  const a = splitLines(oldContent);
  const b = splitLines(newContent);
  const ops = diffLines(a, b);
  const additions = ops.filter((o) => o.t === "add").length;
  const deletions = ops.filter((o) => o.t === "del").length;
  const header = [
    `diff --git a/${path} b/${path}`,
    oldContent === null ? "new file mode 100644" : newContent === null ? "deleted file mode 100644" : null,
    `--- ${oldContent === null ? "/dev/null" : `a/${path}`}`,
    `+++ ${newContent === null ? "/dev/null" : `b/${path}`}`,
  ].filter((l): l is string => l !== null);
  const hunks = buildHunks(ops, context);
  const unified = hunks.length ? [...header, ...hunks].join("\n") + "\n" : "";
  return { path, oldContent, newContent, additions, deletions, unified };
}

function buildHunks(ops: Op[], context: number): string[] {
  const out: string[] = [];
  // posições (1-based) de cada op nos dois lados
  let oldNo = 0;
  let newNo = 0;
  const rows = ops.map((o) => {
    if (o.t !== "add") oldNo++;
    if (o.t !== "del") newNo++;
    return { ...o, oldNo, newNo };
  });
  let i = 0;
  while (i < rows.length) {
    while (i < rows.length && rows[i].t === "eq") i++;
    if (i >= rows.length) break;
    const start = Math.max(0, i - context);
    let end = i;
    // estende enquanto houver mudanças a até 2*context linhas de distância
    for (;;) {
      while (end < rows.length && rows[end].t !== "eq") end++;
      let next = end;
      while (next < rows.length && rows[next].t === "eq" && next - end < context * 2) next++;
      if (next < rows.length && rows[next].t !== "eq") {
        end = next;
        continue;
      }
      break;
    }
    const stop = Math.min(rows.length, end + context);
    const chunk = rows.slice(start, stop);
    const oldLen = chunk.filter((r) => r.t !== "add").length;
    const newLen = chunk.filter((r) => r.t !== "del").length;
    // Início = número da primeira linha daquele lado; lado vazio usa a linha anterior (git usa 0 no começo).
    const firstOld = chunk.find((r) => r.t !== "add");
    const firstNew = chunk.find((r) => r.t !== "del");
    const oldStart = firstOld ? firstOld.oldNo : chunk[0].oldNo;
    const newStart = firstNew ? firstNew.newNo : chunk[0].newNo;
    out.push(`@@ -${oldStart},${oldLen} +${newStart},${newLen} @@`);
    for (const r of chunk) out.push((r.t === "eq" ? " " : r.t === "add" ? "+" : "-") + r.line);
    i = stop;
  }
  return out;
}

// ---------------------------------------------------------------
// Leitura de diff unificado (visualizador)
// ---------------------------------------------------------------

export interface DiffLine {
  type: "context" | "add" | "del";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export function parseUnified(unified: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let cur: DiffHunk | null = null;
  let o = 0;
  let n = 0;
  for (const raw of unified.split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (m) {
      cur = { header: raw, lines: [] };
      hunks.push(cur);
      o = Number(m[1]);
      n = Number(m[3]);
      continue;
    }
    if (!cur) continue;
    if (raw.startsWith("+")) cur.lines.push({ type: "add", text: raw.slice(1), oldNo: null, newNo: n++ });
    else if (raw.startsWith("-")) cur.lines.push({ type: "del", text: raw.slice(1), oldNo: o++, newNo: null });
    else if (raw.startsWith(" ")) cur.lines.push({ type: "context", text: raw.slice(1), oldNo: o++, newNo: n++ });
  }
  return hunks;
}

/** Linhas pareadas para o modo lado a lado. */
export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export function toSplitRows(h: DiffHunk): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    const len = Math.max(dels.length, adds.length);
    for (let i = 0; i < len; i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const l of h.lines) {
    if (l.type === "del") dels.push(l);
    else if (l.type === "add") adds.push(l);
    else {
      flush();
      rows.push({ left: l, right: l });
    }
  }
  flush();
  return rows;
}

/** Separa um patch com vários arquivos (ex.: de um commit) em diffs por arquivo. */
export function splitPatch(patch: string): { path: string; type: "ADDED" | "MODIFIED" | "DELETED"; unified: string; additions: number; deletions: number }[] {
  const out: { path: string; type: "ADDED" | "MODIFIED" | "DELETED"; unified: string; additions: number; deletions: number }[] = [];
  const parts = patch.split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  for (const part of parts) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part);
    if (!m) continue;
    const type = /^new file mode/m.test(part) ? "ADDED" : /^deleted file mode/m.test(part) ? "DELETED" : "MODIFIED";
    let additions = 0;
    let deletions = 0;
    for (const l of part.split("\n")) {
      if (l.startsWith("+") && !l.startsWith("+++")) additions++;
      else if (l.startsWith("-") && !l.startsWith("---")) deletions++;
    }
    out.push({ path: m[2], type, unified: part, additions, deletions });
  }
  return out;
}

/** Junta diffs de arquivos num único .patch (aplicável com git apply). */
export function buildPatch(diffs: { unified: string }[], header?: string): string {
  const body = diffs.map((d) => d.unified).filter(Boolean).join("");
  return header ? `${header.trim()}\n\n${body}` : body;
}
