// Contrato entre o orquestrador e a entrega de código. O motor não sabe de
// Prisma, disco ou GitHub: só chama estas operações (PrismaCodeDelivery em
// produção, uma implementação em memória nos testes).

export type DeliveryStatus = "IN_PROGRESS" | "IN_REVIEW" | "AWAITING_APPROVAL" | "MERGED" | "REJECTED";

export interface WorkspaceInfo {
  id: string;
  status: DeliveryStatus;
  reviewRounds: number;
  isSimulated: boolean;
  branch: string;
}

export interface AppliedOutput {
  /** relatório da tarefa sem os blocos de arquivo + resumo dos arquivos */
  report: string;
  files: string[];
  rejected: { path: string; reason: string }[];
  commitSha: string | null;
}

export interface CheckResult {
  runs: { command: string; status: "PASSED" | "FAILED" | "TIMEOUT" | "SKIPPED"; summary: string }[];
  /** algum comando falhou ou estourou o tempo */
  failed: boolean;
  /** todos os comandos rodaram e passaram */
  passing: boolean;
}

export interface ReviewInput {
  missionId: string;
  round: number;
  reviewerId: string;
  approved: boolean;
  summary: string;
  approvedPoints: string[];
  risks: string[];
  requestedChanges: string[];
}

export interface PreparedDelivery {
  /** motivo do bloqueio (ex.: segredo encontrado); null = pode ir para aprovação */
  blocked: string | null;
  testsPassing: boolean;
  prAvailable: boolean;
  prUnavailableReason: string | null;
}

export interface CodeDeliveryPort {
  getWorkspace(missionId: string): Promise<WorkspaceInfo | null>;
  /** trabalho parcial já feito (mostrado nas aprovações de limite) */
  partialSummary?(missionId: string): Promise<{ changes: number; commits: number }>;
  /** árvore atual do projeto (para o prompt dos agentes) */
  projectFiles(missionId: string): Promise<string[]>;
  applyTaskOutput(p: {
    missionId: string;
    taskId: string;
    agent: { id: string; name: string; slug: string };
    output: string;
    fallbackMessage: string;
  }): Promise<AppliedOutput>;
  runChecks(p: { missionId: string; round: number; agentId: string; simulate: boolean }): Promise<CheckResult>;
  /** diff completo (para a revisão da Vera) */
  reviewMaterial(missionId: string): Promise<{ patch: string; files: string[]; additions: number; deletions: number }>;
  recordReview(r: ReviewInput): Promise<void>;
  setStatus(missionId: string, status: DeliveryStatus, extra?: { reviewRounds?: number }): Promise<void>;
  prepareDelivery(p: {
    missionId: string;
    title: string;
    summary: string;
    agentNames: string[];
    /** resultado do portão de segurança: bloqueado retém os artefatos */
    security?: { summary: string; blocked: boolean } | null;
  }): Promise<PreparedDelivery>;
  merge(p: { missionId: string; actor: string; note: string | null; acceptRisk: boolean }): Promise<{ detail: string }>;
  reject(p: { missionId: string; actor: string; note: string | null }): Promise<void>;
  requestChanges(p: { missionId: string; actor: string; note: string }): Promise<void>;
}

export const MAX_REVIEW_ROUNDS = 3;
