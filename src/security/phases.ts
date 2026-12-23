// Progresso por fase de uma execução de segurança (gravado em SecurityScan.phases).
import type { PhaseStatus } from "./scanners/targeted";
import type { PhaseKey } from "./target";

export interface ScanPhase {
  key: PhaseKey;
  label: string;
  status: "pending" | PhaseStatus;
  note?: string;
  startedAt?: string;
  finishedAt?: string;
}

export const phasesOf = (s: { phases: unknown }): ScanPhase[] => (Array.isArray(s.phases) ? (s.phases as ScanPhase[]) : []);
