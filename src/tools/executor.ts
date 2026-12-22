// Executores de ferramentas. NESTA VERSÃO TODOS SÃO SIMULADOS (mock):
// nenhuma mensagem é enviada, nenhum pagamento é feito, nada é apagado.
// A checagem de permissão e de aprovação acontece ANTES, no orquestrador.

export interface ToolExecution {
  output: string;
  isMock: boolean;
}

export type ToolExecutor = (input: { agentName: string; taskTitle: string; content: string }) => Promise<ToolExecution>;

const mock =
  (verb: string): ToolExecutor =>
  async ({ agentName, taskTitle }) => ({
    output: `[FERRAMENTA SIMULADA] ${agentName} ${verb} para "${taskTitle}". Nenhuma ação real foi executada.`,
    isMock: true,
  });

const executors: Record<string, ToolExecutor> = {
  read_docs: mock("consultou documentos e memória"),
  write_memory: mock("registrou aprendizados na memória"),
  web_search: mock("pesquisou na web"),
  code_sandbox: mock("executou código no sandbox"),
  data_analysis: mock("analisou dados"),
  send_message: mock("enviaria a mensagem"),
  publish_content: mock("publicaria o conteúdo"),
  spend_money: mock("realizaria o pagamento"),
  delete_data: mock("apagaria os dados"),
  shell_exec: mock("executaria o comando"),
};

export function getToolExecutor(slug: string): ToolExecutor | undefined {
  return executors[slug];
}

/** Para adicionar uma ferramenta real: registre aqui e crie a linha em Tool (seed). */
export function registerToolExecutor(slug: string, fn: ToolExecutor) {
  executors[slug] = fn;
}
