// Identidade deste processo (worker) entre os hosts: aparece em Mission.runnerId,
// Task.claimedBy, WorkerNode.id e nas travas com prazo (ClusterLease).
// Fica em globalThis para ser a mesma em todos os bundles das rotas do Next.

const gr = globalThis as unknown as { __agenthubRunnerId?: string };

export function hostName(env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}): string {
  return (env.WORKER_NAME || env.HOSTNAME || "local").slice(0, 60);
}

/** host:pid:sufixo — o sufixo distingue reinícios com o mesmo pid. */
export const RUNNER_ID: string = (gr.__agenthubRunnerId ??= `${hostName()}:${typeof process !== "undefined" ? process.pid : 0}:${Math.random().toString(36).slice(2, 8)}`);

/** "host" de um runnerId, para a tela ("rodando em web-2"). */
export { hostOfRunner as runnerHost } from "@/domain/lifecycle";
