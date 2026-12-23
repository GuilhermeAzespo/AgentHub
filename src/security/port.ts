// Contrato entre o orquestrador e o portão de segurança. O motor não sabe de
// Prisma, ferramentas ou disco: PrismaSecurity em produção, uma implementação
// em memória nos testes.
import type { GateItem, RedTeamResult, TriageResult } from "./ai";

export interface GateStart {
  scanId: string;
  round: number;
  /** ainda dá para devolver automaticamente para correção (rodada ≤ MAX_SECURITY_ROUNDS) */
  autoFix: boolean;
  /** resumo dos achados das ferramentas automáticas, para o Rex */
  toolReport: string;
  /** achados do Rex que aguardam reteste (a mesma exploração de novo) */
  retest: GateItem[];
  patch: string;
  files: string[];
  /** alvo dinâmico autorizado, se houver */
  target: string | null;
  simulated: boolean;
}

export interface GateVerdict {
  scanId: string | null;
  /** crítico/alto abertos: bloqueiam merge, entrega e deploy */
  blocking: GateItem[];
  /** médio/baixo confirmados: seguem com tarefa agendada */
  scheduled: GateItem[];
  fixed: number;
  falsePositives: number;
  accepted: number;
  /** relatório curto para a entrega, o PR e a aprovação */
  summary: string;
  /**
   * Rex/Bia não concluíram: o resultado vale só pelas ferramentas e NÃO é
   * aprovação. O merge espera a reanálise ou a decisão explícita do usuário.
   */
  aiPending?: string | null;
}

export interface SecurityPort {
  /** Abre a rodada do portão: roda as ferramentas automáticas no workspace. null = missão sem workspace. */
  startGate(p: { missionId: string; simulate: boolean; rexId: string | null }): Promise<GateStart | null>;
  recordRedTeam(p: { scanId: string; result: RedTeamResult | null; note?: string; rexId: string | null }): Promise<void>;
  /** achados ainda sem triagem da Bia */
  untriaged(scanId: string): Promise<GateItem[]>;
  applyTriage(p: { scanId: string; result: TriageResult | null; note?: string; biaId: string | null; owners: Record<"kai" | "otto", string | null> }): Promise<void>;
  /** aiInterrupted: a missão pausou no meio do portão (cota/teto) antes do Rex/Bia terminarem */
  finishGate(scanId: string, opts?: { aiInterrupted?: string | null }): Promise<GateVerdict>;
  /** achados que viraram tarefa de correção */
  markInFix(findingIds: string[], taskId: string): Promise<void>;
  /** situação do portão agora (aceite de risco vencido volta a bloquear) */
  gateStatus(missionId: string): Promise<GateVerdict>;
  /** após o merge: achados do projeto ligados à missão passam a aguardar reteste; devolve o repositório */
  afterMerge(missionId: string): Promise<string | null>;
}
