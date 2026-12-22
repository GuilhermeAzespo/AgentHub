// Impressão digital estável de um achado (servidor): a mesma falha em outra
// varredura é o mesmo achado — base da deduplicação e do reteste.
import { createHash } from "node:crypto";
import type { RawFinding } from "./types";

export function fingerprint(parts: (string | number | null | undefined)[]): string {
  const norm = parts.map((p) => String(p ?? "").replace(/\s+/g, " ").trim().toLowerCase()).join("|");
  return createHash("sha1").update(norm).digest("hex").slice(0, 20);
}

/** Arquivo + regra + trecho normalizado (o número da linha muda; o conteúdo, não). */
export function findingFingerprint(f: RawFinding): string {
  const file = f.location.replace(/:\d+(-\d+)?$/, "");
  return fingerprint([f.tool === "rex" ? "rex" : f.ruleId, f.category, file, f.fpKey ?? f.title]);
}
