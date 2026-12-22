/** Só aceita caminhos internos (evita open redirect). Padrão: escritório virtual. */
export function safeNextPath(next: string | null | undefined, fallback = "/escritorio"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || next.startsWith("/login")) {
    return fallback;
  }
  return next;
}
