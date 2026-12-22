// Ganchos de inicialização do Next.js: liga o agendador dos testes regulares de
// segurança (fuso America/Sao_Paulo) no processo Node do servidor.
// SECURITY_SCHEDULER_ENABLED=false desliga (ex.: réplicas extras; a trava no
// banco já impede execução duplicada, mas assim o trabalho fica num lugar só).
// O import fica dentro do `if` de NEXT_RUNTIME para o webpack retirá-lo do
// pacote edge (o agendador usa módulos node:*).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.SECURITY_SCHEDULER_ENABLED !== "false" && process.env.DATABASE_URL) {
      const { startSecurityScheduler } = await import("./security/runner");
      startSecurityScheduler();
    }
  }
}
