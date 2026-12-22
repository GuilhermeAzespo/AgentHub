// Limite simples de tentativas de login, persistido no banco (sobrevive a
// restarts). Regra: MAX_FAILURES falhas dentro de WINDOW_MS, por e-mail ou por
// IP, bloqueiam novas tentativas até a mais antiga dessas falhas sair da janela.

export const MAX_FAILURES = 5;
export const WINDOW_MS = 15 * 60 * 1000;

/**
 * Dadas as datas das falhas recentes de uma chave, devolve até quando ela está
 * bloqueada (ou null se pode tentar). Função pura, testada.
 */
export function lockedUntil(failures: Date[], now: Date, max = MAX_FAILURES, windowMs = WINDOW_MS): Date | null {
  const recent = failures
    .map((d) => d.getTime())
    .filter((t) => now.getTime() - t < windowMs)
    .sort((a, b) => b - a);
  if (recent.length < max) return null;
  // A max-ésima falha mais recente define quando a janela "esvazia" o suficiente.
  return new Date(recent[max - 1] + windowMs);
}

export function attemptKeys(email: string, ip: string | null): string[] {
  const keys = [`email:${email.trim().toLowerCase()}`];
  if (ip) keys.push(`ip:${ip}`);
  return keys;
}

export function minutesUntil(date: Date, now = new Date()): number {
  return Math.max(1, Math.ceil((date.getTime() - now.getTime()) / 60_000));
}
