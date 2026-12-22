// Personalidade de cada agente nas pausas e o ritmo de cada período do dia.
// É o arquivo para AJUSTAR o comportamento: pesos maiores = atividade mais
// frequente; tempos em segundos. Nada aqui muda status, tarefas ou regras:
// é só o que o personagem faz na tela quando está ocioso.
import type { DayPhase } from "./daycycle";
import type { ActivityKind } from "./scene-config";

export interface Personality {
  /** peso de cada atividade (ausente = 0) */
  weights: Partial<Record<ActivityKind, number>>;
  /** quanto tempo fica sentado entre uma pausa e outra [mín, máx] */
  sit: [number, number];
  /** chance de emendar outra atividade em vez de voltar à mesa */
  chain: number;
  /** quantas salas visita numa ronda [mín, máx] (só quem tem peso em "patrol") */
  patrolStops?: [number, number];
}

export const PERSONALITY: Record<string, Personality> = {
  // Orquestrador: rondas pelas salas; raramente fica longe da mesa por muito tempo.
  atlas: { weights: { patrol: 6, board: 1, coffee: 1, window: 0.4, talk: 0.6 }, sit: [16, 32], chain: 0.1, patrolStops: [3, 4] },
  // Projetos: quadro de planejamento, conversa, café.
  sofia: { weights: { board: 4, talk: 3, coffee: 2.5, sofa: 0.5, window: 0.5, plants: 0.3 }, sit: [8, 22], chain: 0.35 },
  // Pesquisa: estante, janela, leitura no sofá.
  leo: { weights: { books: 4, window: 3, sofa: 2.5, coffee: 1, view: 1, talk: 0.6 }, sit: [8, 24], chain: 0.4 },
  // Código: café com frequência, alongamento, jardim para pensar.
  kai: { weights: { coffee: 4, stretch: 3, view: 2, bench: 1.5, talk: 0.8, window: 0.5 }, sit: [7, 20], chain: 0.35 },
  // Dados: painel de métricas, janela, café.
  mia: { weights: { board: 4, window: 2.5, coffee: 2.5, talk: 1, view: 0.5 }, sit: [8, 22], chain: 0.3 },
  // QA: checklist e ronda curta conferindo as salas.
  vera: { weights: { board: 3, patrol: 2.5, coffee: 1.5, talk: 1, window: 0.4 }, sit: [10, 26], chain: 0.3, patrolStops: [2, 2] },
  // Operações: jardim, plantas, café, equipamentos.
  otto: { weights: { plants: 4, equipment: 3, view: 2.5, coffee: 2.5, bench: 2, talk: 0.8 }, sit: [8, 22], chain: 0.4 },
  // Red Team: quadro de ameaças e café (de preferência os dois seguidos).
  rex: { weights: { board: 4, coffee: 3.5, talk: 1, window: 0.6, stretch: 0.6 }, sit: [8, 22], chain: 0.4 },
  // Blue Team: painel de monitoramento e janela.
  bia: { weights: { board: 4, window: 3.5, coffee: 1.2, talk: 1, plants: 0.5 }, sit: [9, 24], chain: 0.3 },
};

/** Agentes novos: pega a personalidade do departamento, ou esta. */
export const DEFAULT_PERSONALITY: Personality = {
  weights: { coffee: 2, sofa: 1, bench: 1, view: 1, window: 1, books: 0.5, board: 0.5, plants: 0.5, stretch: 1, talk: 1 },
  sit: [9, 24],
  chain: 0.3,
};
const BY_DEPARTMENT: Record<string, string> = {
  diretoria: "atlas",
  projetos: "sofia",
  pesquisa: "leo",
  engenharia: "kai",
  dados: "mia",
  qualidade: "vera",
  operacoes: "otto",
  seguranca: "rex",
};

export function personalityFor(slug: string, departmentSlug: string, isOrchestrator: boolean): Personality {
  if (PERSONALITY[slug]) return PERSONALITY[slug];
  if (isOrchestrator) return PERSONALITY.atlas;
  const bySlug = BY_DEPARTMENT[departmentSlug];
  return bySlug ? PERSONALITY[bySlug] : DEFAULT_PERSONALITY;
}

/** Quadro "da casa" vale mais (Sofia → kanban de projetos, Mia → métricas, Vera → checklist, Atlas → telão). */
export const OWN_BOARD_BONUS = 5;
export const OTHER_BOARD_FACTOR = 0.25;

export interface PhaseRhythm {
  /** multiplicador por atividade (ausente = 1) */
  mult: Partial<Record<ActivityKind, number>>;
  /** chance de continuar sentado quando chega a hora de levantar */
  stay: number;
  /** multiplica o tempo sentado entre pausas */
  sitFactor: number;
  /** multiplica a chance de emendar atividades */
  chainFactor: number;
  /** velocidade de caminhada */
  pace: number;
  /** fração máxima da equipe longe da mesa ao mesmo tempo */
  awayShare: number;
}

export const PHASE_RHYTHM: Record<DayPhase, PhaseRhythm> = {
  // Amanhecer: chegando, café e janela.
  dawn: { mult: { coffee: 2, window: 1.3, sofa: 1.2, view: 0.8, bench: 0.6 }, stay: 0.3, sitFactor: 1.2, chainFactor: 0.8, pace: 0.95, awayShare: 0.45 },
  // Manhã: mais idas ao café.
  morning: { mult: { coffee: 2.5 }, stay: 0.1, sitFactor: 1, chainFactor: 1, pace: 1, awayShare: 0.55 },
  // Tarde: alongamento e jardim mais frequentes.
  afternoon: { mult: { stretch: 1.8, view: 1.8, bench: 1.8, plants: 1.3 }, stay: 0.1, sitFactor: 0.9, chainFactor: 1, pace: 1, awayShare: 0.6 },
  // Entardecer: ritmo desacelera, sofá e janela vendo o pôr do sol.
  dusk: { mult: { sofa: 2, window: 2.2, view: 1.5, coffee: 0.6, stretch: 0.6, patrol: 0.7 }, stay: 0.25, sitFactor: 1.3, chainFactor: 0.8, pace: 0.88, awayShare: 0.45 },
  // Noite/madrugada: circulação bem reduzida; quem está ocioso fica na mesa ou no sofá.
  night: {
    mult: { sofa: 3, window: 0.5, view: 0.15, bench: 0.15, plants: 0.2, stretch: 0.4, talk: 0.4, coffee: 0.7, patrol: 0.4, board: 0.5, books: 0.6, equipment: 0.5 },
    stay: 0.75,
    sitFactor: 2.2,
    chainFactor: 0.3,
    pace: 0.82,
    awayShare: 0.3,
  },
};

/** Duração de cada atividade em segundos [mín, máx]. */
export const ACTIVITY_DURATION: Record<ActivityKind, [number, number]> = {
  coffee: [6, 9],
  sofa: [10, 18],
  bench: [10, 16],
  view: [7, 12],
  window: [6, 10],
  books: [8, 12],
  board: [6, 10],
  plants: [5, 8],
  equipment: [5, 8],
  stretch: [4, 6],
  talk: [6, 9],
  patrol: [1.8, 2.6],
};

/** Velocidade de caminhada (tiles/s) e variação por agente. */
export const WALK_SPEED = 1.55;
export const WALK_SPEED_JITTER = 0.12;
/** Multiplicador de passo de quem foi chamado de volta à mesa (tarefa, aprovação, erro). */
export const CALLED_BACK_PACE = 1.9;
/** Comemoração ao concluir uma tarefa (s) e quanto tempo o ✓ fica visível. */
export const CELEBRATE_S = 2.4;
export const CHECK_S = 4.5;
