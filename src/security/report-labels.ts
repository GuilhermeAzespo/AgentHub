// Rótulos de execuções e ferramentas (sem dependências: telas e relatório).
export const SCAN_KIND_LABEL: Record<string, string> = {
  GATE: "Portão da entrega",
  MANUAL: "Manual",
  DAILY: "Diário",
  WEEKLY: "Semanal",
  MONTHLY: "Mensal (Red Team)",
  RELEASE: "Release/deploy",
};

export const TOOL_STATUS_LABEL: Record<string, string> = {
  ran: "rodou",
  unavailable: "não instalada",
  error: "erro",
  skipped: "pulada",
  simulated: "simulada",
};
