"use client";
import { useMemo, useState } from "react";
import { parseUnified, toSplitRows, type DiffLine } from "@/code/diff";
import { CodeText } from "./CodeLine";

export interface DiffFile {
  path: string;
  type: "ADDED" | "MODIFIED" | "DELETED";
  additions: number;
  deletions: number;
  diff: string;
  language: string;
  author?: { name: string; color: string } | null;
}

export const CHANGE_LABEL: Record<DiffFile["type"], { label: string; tone: string; short: string }> = {
  ADDED: { label: "novo", short: "A", tone: "border-emerald-400/40 text-emerald-300" },
  MODIFIED: { label: "modificado", short: "M", tone: "border-cyan-400/40 text-cyan-300" },
  DELETED: { label: "removido", short: "D", tone: "border-rose-400/40 text-rose-300" },
};

const rowTone = {
  add: "bg-emerald-400/[0.08]",
  del: "bg-rose-400/[0.09]",
  context: "",
};
const signTone = { add: "text-emerald-300", del: "text-rose-300", context: "text-slate-600" };

export function DiffViewer({ files, emptyText = "Nenhum arquivo alterado." }: { files: DiffFile[]; emptyText?: string }) {
  const [selected, setSelected] = useState(files[0]?.path ?? null);
  const [mode, setMode] = useState<"unified" | "split">("unified");
  const file = files.find((f) => f.path === selected) ?? files[0];
  const hunks = useMemo(() => (file ? parseUnified(file.diff) : []), [file]);

  if (!file) return <p className="text-sm text-slate-500">{emptyText}</p>;

  return (
    <div className="grid min-h-[420px] gap-4 lg:grid-cols-[minmax(220px,300px)_1fr]">
      <ul className="grid content-start gap-1" aria-label="Arquivos alterados">
        {files.map((f) => {
          const t = CHANGE_LABEL[f.type];
          const active = f.path === file.path;
          return (
            <li key={f.path}>
              <button
                type="button"
                onClick={() => setSelected(f.path)}
                aria-current={active ? "true" : undefined}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                  active ? "bg-cyan-400/10 text-white ring-1 ring-cyan-400/30" : "text-slate-300 hover:bg-white/[0.04]"
                }`}
              >
                <span className={`w-5 shrink-0 rounded border text-center font-mono text-[10px] ${t.tone}`} title={t.label}>
                  {t.short}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 tabular-nums text-emerald-300">+{f.additions}</span>
                <span className="shrink-0 tabular-nums text-rose-300">−{f.deletions}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="min-w-0 overflow-hidden rounded-xl border border-white/[0.06] bg-navy-950/60">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-200" title={file.path}>
            {file.path}
          </span>
          {file.author && <span className="text-[11px] text-slate-500">por {file.author.name}</span>}
          <div className="flex rounded-lg bg-white/[0.04] p-0.5 text-[11px]" role="group" aria-label="Modo do diff">
            {(["unified", "split"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                aria-pressed={mode === m}
                className={`rounded-md px-2 py-0.5 ${mode === m ? "bg-cyan-400/15 text-cyan-200" : "text-slate-400 hover:text-slate-200"}`}
              >
                {m === "unified" ? "Unificado" : "Lado a lado"}
              </button>
            ))}
          </div>
        </div>
        <div className="max-h-[640px] overflow-auto">
          {hunks.length === 0 ? (
            <p className="p-4 text-sm text-slate-500">Sem diferenças de texto para mostrar.</p>
          ) : (
            <table className={`w-full border-collapse font-mono text-[12px] leading-[1.55] ${mode === "split" ? "table-fixed" : ""}`}>
              {mode === "split" && (
                // Lado a lado: as duas metades têm a mesma largura e linhas longas quebram dentro da metade.
                <colgroup>
                  <col style={{ width: "2.75rem" }} />
                  <col style={{ width: "1.25rem" }} />
                  <col />
                  <col style={{ width: "2.75rem" }} />
                  <col style={{ width: "1.25rem" }} />
                  <col />
                </colgroup>
              )}
              <tbody>
                {hunks.map((h, hi) => (
                  <HunkRows key={hi} header={h.header} lines={h.lines} mode={mode} language={file.language} />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function HunkRows({ header, lines, mode, language }: { header: string; lines: DiffLine[]; mode: "unified" | "split"; language: string }) {
  const hunkHeader = (
    <tr>
      <td colSpan={mode === "unified" ? 4 : 6} className="bg-violet-400/[0.06] px-3 py-1 text-[11px] text-violet-300/80">
        {header}
      </td>
    </tr>
  );
  if (mode === "unified") {
    return (
      <>
        {hunkHeader}
        {lines.map((l, i) => (
          <tr key={i} className={rowTone[l.type]}>
            <Num n={l.oldNo} />
            <Num n={l.newNo} />
            <td className={`w-4 select-none pl-1 ${signTone[l.type]}`}>{l.type === "add" ? "+" : l.type === "del" ? "−" : ""}</td>
            <td className="whitespace-pre pr-4 text-slate-200">
              <CodeText text={l.text} language={language} />
            </td>
          </tr>
        ))}
      </>
    );
  }
  const rows = toSplitRows({ header, lines });
  return (
    <>
      {hunkHeader}
      {rows.map((r, i) => (
        <tr key={i}>
          <SplitCell line={r.left} side="left" language={language} />
          <SplitCell line={r.right} side="right" language={language} />
        </tr>
      ))}
    </>
  );
}

function SplitCell({ line, side, language }: { line: DiffLine | null; side: "left" | "right"; language: string }) {
  if (!line) {
    return (
      <>
        <td className="bg-white/[0.015]" />
        <td className={`bg-white/[0.015] ${side === "left" ? "border-r border-white/[0.06]" : ""}`} colSpan={2} />
      </>
    );
  }
  const tone = line.type === "context" ? "" : rowTone[line.type];
  return (
    <>
      <Num n={side === "left" ? line.oldNo : line.newNo} className={tone} />
      <td className={`w-4 select-none pl-1 ${tone} ${signTone[line.type]}`}>{line.type === "add" ? "+" : line.type === "del" ? "−" : ""}</td>
      <td className={`whitespace-pre-wrap break-all pr-3 text-slate-200 ${tone} ${side === "left" ? "border-r border-white/[0.06]" : ""}`}>
        <CodeText text={line.text} language={language} />
      </td>
    </>
  );
}

function Num({ n, className = "" }: { n: number | null; className?: string }) {
  return <td className={`w-10 select-none px-2 text-right align-top tabular-nums text-slate-600 ${className}`}>{n ?? ""}</td>;
}
