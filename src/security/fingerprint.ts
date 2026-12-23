// Impressão digital estável de um achado (servidor): a mesma falha em outra
// varredura é o mesmo achado — base da deduplicação, do reteste e da supressão
// de falso positivo.
import { createHash } from "node:crypto";
import type { RawFinding } from "./types";

export function fingerprint(parts: (string | number | null | undefined)[]): string {
  const norm = parts.map((p) => String(p ?? "").replace(/\s+/g, " ").trim().toLowerCase()).join("|");
  return createHash("sha1").update(norm).digest("hex").slice(0, 20);
}

/**
 * Local normalizado: sem número de linha, barras unificadas, sem "./", sem query
 * string, e segmentos variáveis de rota (ids, uuids, números, [param]) viram ":id".
 */
export function normalizeLocation(location: string): string {
  let s = (location ?? "").trim().replace(/\\/g, "/");
  s = s.replace(/:\d+(-\d+)?$/, "").replace(/^\.\//, "").replace(/[?#].*$/, "");
  s = s
    .split("/")
    .map((seg) => (/^(\[\.{0,3}[^\]]+\]|:[\w-]+|\d+|[0-9a-f]{8}-[0-9a-f-]{27,}|[0-9a-f]{16,}|c[a-z0-9]{20,})$/i.test(seg) ? ":id" : seg))
    .join("/");
  return s.toLowerCase();
}

/**
 * Regra + projeto/alvo (pelo escopo) + arquivo/rota normalizado + identificador.
 *  - Ferramentas: regra, categoria, arquivo e o trecho normalizado (fpKey). O
 *    número da linha muda; o conteúdo, não.
 *  - Rex (IA): o título é escrito pela IA e muda a cada rodada, então NÃO entra:
 *    CWE (ou categoria) + local normalizado.
 */
export function findingFingerprint(f: RawFinding): string {
  if (f.tool === "rex") return fingerprint(["rex", f.cwe || f.category, normalizeLocation(f.location)]);
  const file = f.location.replace(/:\d+(-\d+)?$/, "");
  return fingerprint([f.ruleId, f.category, file, f.fpKey ?? f.title]);
}

/** Recalcula a impressão de um achado salvo (para mesclar duplicados antigos). */
export function storedFingerprint(f: { tool: string; ruleId: string; category: string; cwe: string | null; location: string; fingerprint: string }): string {
  return f.tool === "rex" ? fingerprint(["rex", f.cwe || f.category, normalizeLocation(f.location)]) : f.fingerprint;
}
