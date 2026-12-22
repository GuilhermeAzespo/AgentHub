import { memo } from "react";
import { TOKEN_CLASS, highlightLine } from "./highlight";

/** Uma linha de código com realce (sem HTML injetado: só spans de texto). */
export const CodeText = memo(function CodeText({ text, language }: { text: string; language: string }) {
  if (text === "") return <span> </span>;
  return (
    <>
      {highlightLine(text, language).map((t, i) =>
        t.c === "plain" ? <span key={i}>{t.s}</span> : <span key={i} className={TOKEN_CLASS[t.c]}>{t.s}</span>,
      )}
    </>
  );
});
