"use client";
import { useEffect, useMemo, useState } from "react";
import { languageOf } from "@/code/paths";
import { CodeText } from "./CodeLine";

type Node = { name: string; path: string; children: Node[]; isFile: boolean };

function buildTree(paths: string[]): Node {
  const root: Node = { name: "", path: "", children: [], isFile: false };
  for (const p of paths) {
    let cur = root;
    const parts = p.split("/");
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let next = cur.children.find((c) => c.name === part && c.isFile === isFile);
      if (!next) {
        next = { name: part, path, children: [], isFile };
        cur.children.push(next);
      }
      cur = next;
    });
  }
  const sort = (n: Node) => {
    n.children.sort((a, b) => (a.isFile === b.isFile ? a.name.localeCompare(b.name) : a.isFile ? 1 : -1));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

const MARK: Record<string, string> = { ADDED: "text-emerald-300", MODIFIED: "text-cyan-300", DELETED: "text-rose-300 line-through" };

export function FileTree({ workspaceId, paths, changed }: { workspaceId: string; paths: string[]; changed: Record<string, string> }) {
  const tree = useMemo(() => buildTree(paths), [paths]);
  const first = paths.find((p) => p === "README.md") ?? paths.find((p) => changed[p] && changed[p] !== "DELETED") ?? paths[0] ?? null;
  const [selected, setSelected] = useState<string | null>(first);
  const [state, setState] = useState<{ path: string; content?: string; error?: string; truncated?: boolean } | null>(null);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    setState({ path: selected });
    fetch(`/api/deliveries/${workspaceId}/file?path=${encodeURIComponent(selected)}`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!alive) return;
        setState(r.ok ? { path: selected, content: d.content, truncated: d.truncated } : { path: selected, error: d.error ?? `Erro ${r.status}` });
      })
      .catch((e) => alive && setState({ path: selected, error: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [selected, workspaceId]);

  if (paths.length === 0) return <p className="text-sm text-slate-500">O workspace ainda está vazio.</p>;
  const lang = selected ? languageOf(selected) : "text";
  const lines = state?.content?.replace(/\n$/, "").split("\n") ?? [];

  return (
    <div className="grid min-h-[420px] gap-4 lg:grid-cols-[minmax(220px,300px)_1fr]">
      <div className="max-h-[640px] overflow-auto rounded-xl border border-white/[0.06] bg-white/[0.02] p-2 text-xs" role="tree" aria-label="Arquivos do workspace">
        {tree.children.map((n) => (
          <TreeNode key={n.path} node={n} depth={0} selected={selected} onSelect={setSelected} changed={changed} />
        ))}
      </div>
      <div className="min-w-0 overflow-hidden rounded-xl border border-white/[0.06] bg-navy-950/60">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 truncate font-mono text-slate-200">{selected}</span>
          {selected && changed[selected] && <span className={`text-[11px] ${MARK[changed[selected]]}`}>alterado nesta entrega</span>}
          <span className="text-[11px] text-slate-600">somente leitura</span>
        </div>
        <div className="max-h-[640px] overflow-auto">
          {!state || (state.content === undefined && !state.error) ? (
            <p className="p-4 text-sm text-slate-500">Carregando…</p>
          ) : state.error ? (
            <p className="p-4 text-sm text-rose-300">{state.error}</p>
          ) : (
            <table className="w-full border-collapse font-mono text-[12px] leading-[1.55]">
              <tbody>
                {lines.map((l, i) => (
                  <tr key={i}>
                    <td className="w-10 select-none px-2 text-right align-top tabular-nums text-slate-600">{i + 1}</td>
                    <td className="whitespace-pre pr-4 text-slate-200">
                      <CodeText text={l} language={lang} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {state?.truncated && <p className="p-3 text-xs text-amber-300">Arquivo grande: mostrando só o começo.</p>}
        </div>
      </div>
    </div>
  );
}

function TreeNode({
  node,
  depth,
  selected,
  onSelect,
  changed,
}: {
  node: Node;
  depth: number;
  selected: string | null;
  onSelect: (p: string) => void;
  changed: Record<string, string>;
}) {
  const [open, setOpen] = useState(depth < 1 || (selected ?? "").startsWith(`${node.path}/`));
  const pad = { paddingLeft: 8 + depth * 14 };
  if (node.isFile) {
    const mark = changed[node.path];
    return (
      <button
        type="button"
        role="treeitem"
        aria-selected={selected === node.path}
        onClick={() => onSelect(node.path)}
        style={pad}
        className={`flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left font-mono ${
          selected === node.path ? "bg-cyan-400/10 text-white" : "text-slate-300 hover:bg-white/[0.04]"
        }`}
      >
        <span className="text-slate-600" aria-hidden>
          ·
        </span>
        <span className={`truncate ${mark ? MARK[mark] : ""}`}>{node.name}</span>
      </button>
    );
  }
  return (
    <div role="treeitem" aria-expanded={open}>
      <button type="button" onClick={() => setOpen(!open)} style={pad} className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-slate-400 hover:bg-white/[0.04]">
        <span className="w-2 text-[9px]" aria-hidden>
          {open ? "▼" : "▶"}
        </span>
        <span className="truncate">{node.name}/</span>
      </button>
      {open && (
        <div role="group">
          {node.children.map((c) => (
            <TreeNode key={c.path} node={c} depth={depth + 1} selected={selected} onSelect={onSelect} changed={changed} />
          ))}
        </div>
      )}
    </div>
  );
}
