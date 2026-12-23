// Ganchos de inicialização do Next.js (só no processo Node do servidor):
// - provedores de IA: carrega a configuração, valida os modelos e retoma
//   missões que pausaram esperando cota gratuita;
// - agendador dos testes regulares de segurança (fuso America/Sao_Paulo).
// SECURITY_SCHEDULER_ENABLED=false desliga o agendador (ex.: réplicas extras).
// Os imports ficam dentro do `if` de NEXT_RUNTIME para o webpack retirá-los do
// pacote edge (usam módulos node:*).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.DATABASE_URL) {
      const { startLlmJobs } = await import("./lib/llm-jobs");
      startLlmJobs();
      // Missões "em andamento" sem worker (reinício/queda) viram estado real e visível.
      const { startMissionWatchdog } = await import("./lib/recovery");
      startMissionWatchdog();
      // Achados de segurança duplicados de varreduras antigas viram um só (idempotente).
      void (async () => {
        try {
          const [{ prisma }, { dedupeFindings }, { isolateDemoTargets }] = await Promise.all([import("./persistence/db"), import("./security/dedupe"), import("./security/isolation")]);
          // Alvo real dentro do projeto de exemplo vai para o projeto dele (com histórico).
          const iso = await isolateDemoTargets(prisma);
          for (const m of iso.moved) console.log(`[seguranca] alvo ${m.host}: "${m.from}" → "${m.to}" (${m.scans} execução(ões), ${m.schedules} agenda(s), ${m.findings} achado(s), ${m.discarded} simulado(s) descartado(s))`);
          const r = await dedupeFindings(prisma);
          if (r.merged || r.alertsClosed) console.log(`[seguranca] deduplicação: ${r.merged} achado(s) mesclado(s), ${r.alertsClosed} aviso(s) repetido(s) encerrado(s)`);
        } catch (e) {
          console.error("[seguranca] deduplicação falhou:", (e as Error).message);
        }
      })();
    }
    if (process.env.SECURITY_SCHEDULER_ENABLED !== "false" && process.env.DATABASE_URL) {
      const { startSecurityScheduler } = await import("./security/runner");
      startSecurityScheduler();
    }
  }
}
