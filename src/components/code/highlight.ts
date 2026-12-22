// Realce de sintaxe leve, linha a linha (sem dependências). Não é um parser
// completo: o objetivo é leitura confortável do diff no tema escuro.

export type Token = { c: string; s: string };

const KEYWORDS: Record<string, string[]> = {
  js: "import export from default const let var function return if else for while do switch case break continue new class extends super this async await try catch finally throw typeof instanceof in of null undefined true false yield static get set void delete".split(" "),
  py: "def class return if elif else for while import from as with try except finally raise lambda None True False and or not in is pass break continue yield async await global nonlocal".split(" "),
  sh: "if then else elif fi for in do done case esac function return export local echo exit set RUN FROM COPY WORKDIR ENV CMD ENTRYPOINT ARG EXPOSE USER".split(" "),
  sql: "select from where insert into update delete create table alter drop join left right inner on and or not null primary key references index values set group by order limit as".split(" "),
  yaml: ["true", "false", "null"],
};
KEYWORDS.ts = [...KEYWORDS.js, "interface", "type", "enum", "implements", "private", "public", "protected", "readonly", "as", "satisfies", "keyof", "declare", "namespace", "model", "generator", "datasource"];

export const TOKEN_CLASS: Record<string, string> = {
  kw: "text-violet-300",
  str: "text-emerald-300",
  com: "text-slate-500 italic",
  num: "text-amber-300",
  tag: "text-cyan-300",
  attr: "text-sky-300",
  key: "text-cyan-200",
  punct: "text-slate-400",
  head: "text-violet-200 font-semibold",
  plain: "",
};

function wordTokens(line: string, kw: Set<string>, commentRe: RegExp | null, caseInsensitive = false): Token[] {
  const out: Token[] = [];
  const re = /(\s+)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\d_.]*\b)|([A-Za-z_$][\w$]*)|(.)/g;
  let rest = line;
  let comment = "";
  if (commentRe) {
    const m = commentRe.exec(line);
    if (m && !insideString(line, m.index)) {
      rest = line.slice(0, m.index);
      comment = line.slice(m.index);
    }
  }
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) {
    if (m[1]) out.push({ c: "plain", s: m[1] });
    else if (m[2]) out.push({ c: "str", s: m[2] });
    else if (m[3]) out.push({ c: "num", s: m[3] });
    else if (m[4]) out.push({ c: kw.has(caseInsensitive ? m[4].toLowerCase() : m[4]) ? "kw" : "plain", s: m[4] });
    else out.push({ c: /[{}()[\];,.:=<>+\-*/!&|?]/.test(m[5]) ? "punct" : "plain", s: m[5] });
  }
  if (comment) out.push({ c: "com", s: comment });
  return out;
}

function insideString(line: string, idx: number): boolean {
  let q: string | null = null;
  for (let i = 0; i < idx; i++) {
    const ch = line[i];
    if (q) {
      if (ch === "\\") i++;
      else if (ch === q) q = null;
    } else if (ch === '"' || ch === "'" || ch === "`") q = ch;
  }
  return q !== null;
}

function htmlTokens(line: string): Token[] {
  const out: Token[] = [];
  const re = /(<!--.*?(?:-->|$))|(<\/?[A-Za-z][\w-]*)|(\s[A-Za-z_:][\w:.-]*)(=)?|("[^"]*"?|'[^']*'?)|(\/?>)|([^<"'\s>]+|\s+)/g;
  let m: RegExpExecArray | null;
  let inTag = false;
  while ((m = re.exec(line))) {
    if (m[1]) out.push({ c: "com", s: m[1] });
    else if (m[2]) {
      inTag = true;
      out.push({ c: "tag", s: m[2] });
    } else if (m[3]) {
      out.push({ c: inTag ? "attr" : "plain", s: m[3] });
      if (m[4]) out.push({ c: "punct", s: m[4] });
    } else if (m[5]) out.push({ c: inTag ? "str" : "plain", s: m[5] });
    else if (m[6]) {
      inTag = false;
      out.push({ c: "tag", s: m[6] });
    } else out.push({ c: "plain", s: m[7] ?? m[0] });
  }
  return out;
}

function cssTokens(line: string): Token[] {
  const out: Token[] = [];
  const re = /(\/\*.*?(?:\*\/|$))|("[^"]*"|'[^']*')|(#[0-9a-fA-F]{3,8}\b|\b\d[\d.]*(?:px|rem|em|%|vh|vw|s|ms|deg)?\b)|(--[\w-]+|[a-z-]+(?=\s*:))|([{}();:,])|([^\s{}();:,"'/]+|\s+|\/)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m[1]) out.push({ c: "com", s: m[1] });
    else if (m[2]) out.push({ c: "str", s: m[2] });
    else if (m[3]) out.push({ c: "num", s: m[3] });
    else if (m[4]) out.push({ c: "attr", s: m[4] });
    else if (m[5]) out.push({ c: "punct", s: m[5] });
    else out.push({ c: "plain", s: m[6] ?? m[0] });
  }
  return out;
}

function jsonTokens(line: string): Token[] {
  const out: Token[] = [];
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d[\d.eE+-]*\b)|(\btrue\b|\bfalse\b|\bnull\b)|([{}[\],:])|(\s+|.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m[1]) {
      out.push({ c: m[2] ? "key" : "str", s: m[1] });
      if (m[2]) out.push({ c: "punct", s: m[2] });
    } else if (m[3]) out.push({ c: "num", s: m[3] });
    else if (m[4]) out.push({ c: "kw", s: m[4] });
    else if (m[5]) out.push({ c: "punct", s: m[5] });
    else out.push({ c: "plain", s: m[6] ?? m[0] });
  }
  return out;
}

function mdTokens(line: string): Token[] {
  if (/^#{1,6}\s/.test(line)) return [{ c: "head", s: line }];
  if (/^\s*([-*+]|\d+\.)\s/.test(line)) {
    const m = /^(\s*(?:[-*+]|\d+\.)\s)(.*)$/.exec(line)!;
    return [{ c: "kw", s: m[1] }, ...inlineMd(m[2])];
  }
  if (/^\s*\|/.test(line)) return [{ c: "punct", s: line }];
  return inlineMd(line);
}

function inlineMd(s: string): Token[] {
  const out: Token[] = [];
  const re = /(`[^`]*`)|(\*\*[^*]+\*\*)|(\[[^\]]*\]\([^)]*\))|([^`*[]+|.)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[1]) out.push({ c: "str", s: m[1] });
    else if (m[2]) out.push({ c: "head", s: m[2] });
    else if (m[3]) out.push({ c: "tag", s: m[3] });
    else out.push({ c: "plain", s: m[4] ?? m[0] });
  }
  return out;
}

export function highlightLine(line: string, language: string): Token[] {
  if (line.length > 2000) return [{ c: "plain", s: line }];
  switch (language) {
    case "js":
    case "ts":
      return wordTokens(line, new Set(KEYWORDS[language]), /\/\/.*$|\/\*.*$|^\s*\*.*$/);
    case "py":
      return wordTokens(line, new Set(KEYWORDS.py), /#.*$/);
    case "sh":
    case "yaml":
      return wordTokens(line, new Set(KEYWORDS[language]), /(^|\s)#.*$/);
    case "sql":
      return wordTokens(line, new Set(KEYWORDS.sql), /--.*$/, true);
    case "html":
      return htmlTokens(line);
    case "css":
      return cssTokens(line);
    case "json":
      return jsonTokens(line);
    case "md":
      return mdTokens(line);
    default:
      return [{ c: "plain", s: line }];
  }
}
