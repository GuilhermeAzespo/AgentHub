// Servidor MCP do AgentHub: um McpServer novo por requisição (modo sem sessão),
// já ligado ao chamador autenticado. Cada ferramenta confere o escopo no
// servidor, tem tempo-limite, mascara a saída e grava auditoria.
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { validBranchName } from "@/code/github";
import { audit, type McpCaller } from "./auth";
import { decodeCursor, maskOutput, pageLimit, type McpConfig } from "./guard";
import { hasScope, type McpScope } from "./keys";
import * as data from "./data";
import * as act from "./actions";
import { TOOL_SCOPES } from "./catalog";

export { TOOL_SCOPES };

export const SERVER_INFO = { name: "agenthub", version: "1.0.0" };

class Timeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Timeout(
              `A operação passou do tempo-limite de ${Math.round(ms / 1000)} s.`,
            ),
          ),
        ms,
      );
    }),
  ]);
}

const text = (v: unknown) =>
  maskOutput(typeof v === "string" ? v : JSON.stringify(v, null, 2));

const id = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "id inválido");
const paging = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Itens por página (1–50, padrão 20)."),
  cursor: z
    .string()
    .max(64)
    .optional()
    .describe("Cursor devolvido em nextCursor da página anterior."),
};

export function buildMcpServer(caller: McpCaller, cfg: McpConfig): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      "AgentHub: missões de agentes, entregas de código e testes de segurança. Leitura com agenthub:read; ações seguras com agenthub:write. Merge, deploy, aceite de risco, exclusão e mudança de permissão não existem via MCP: ficam com o usuário na tela. Evidências e segredos sempre mascarados.",
  });

  const run = async (
    kind: string,
    target: string,
    need: McpScope,
    params: unknown,
    fn: () => Promise<unknown>,
  ): Promise<CallToolResult> => {
    const t0 = Date.now();
    const base = {
      keyId: caller.keyId,
      keyPrefix: caller.prefix,
      method: kind,
      target,
      params,
      ip: caller.ip,
    };
    if (!hasScope(caller.scopes, need)) {
      await audit({
        ...base,
        result: "denied",
        error: `escopo ${need} necessário`,
        durationMs: Date.now() - t0,
      });
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Acesso negado: esta ferramenta exige o escopo ${need}. A chave tem: ${caller.scopes.join(", ")}.`,
          },
        ],
      };
    }
    try {
      const out = await withTimeout(fn(), cfg.toolTimeoutMs);
      await audit({ ...base, result: "ok", durationMs: Date.now() - t0 });
      return { content: [{ type: "text", text: text(out) }] };
    } catch (e) {
      const known =
        e instanceof act.Refused ||
        e instanceof data.NotFound ||
        e instanceof Timeout;
      const msg = known
        ? (e as Error).message
        : "Erro interno ao executar a ferramenta.";
      if (!known) console.error(`[mcp] ${target}:`, e);
      await audit({
        ...base,
        result: e instanceof act.Refused ? "denied" : "error",
        error: known ? msg : (e as Error).message,
        durationMs: Date.now() - t0,
      });
      return {
        isError: true,
        content: [{ type: "text", text: maskOutput(msg) }],
      };
    }
  };

  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    fn: (a: z.objectOutputType<S, z.ZodTypeAny>) => Promise<unknown>,
    readOnly = TOOL_SCOPES[name] === "agenthub:read",
  ) => {
    server.registerTool(
      name,
      {
        description: `${description} (escopo: ${TOOL_SCOPES[name]})`,
        inputSchema: shape,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (async (args: any) =>
        run("tools/call", name, TOOL_SCOPES[name], args, () =>
          fn(args),
        )) as never,
    );
  };

  const pg = (a: { limit?: number; cursor?: string }) => ({
    offset: decodeCursor(a.cursor),
    limit: pageLimit(a.limit, cfg),
  });

  // ---------------------------------------------------------------- leitura
  tool(
    "agenthub_system_status",
    "Estado geral: banco, perfil de IA, missões por status, aprovações pendentes, achados abertos e provedores.",
    {},
    () => data.systemStatus(),
  );
  tool(
    "agenthub_list_missions",
    "Lista missões (mais recentes primeiro) com o estado real derivado.",
    { status: z.enum(data.MISSION_STATUSES).optional(), ...paging },
    (a) => data.listMissions({ status: a.status, ...pg(a) }),
  );
  tool(
    "agenthub_get_mission",
    "Detalhe de uma missão: estado, plano, resultado, uso, tarefas, aprovações pendentes e eventos recentes.",
    { missionId: id },
    (a) => data.getMission(a.missionId),
  );
  tool(
    "agenthub_list_tasks",
    "Lista tarefas (de uma missão ou de todas).",
    {
      missionId: id.optional(),
      status: z.enum(data.TASK_STATUSES).optional(),
      ...paging,
    },
    (a) =>
      data.listTasks({ missionId: a.missionId, status: a.status, ...pg(a) }),
  );
  tool(
    "agenthub_list_deliveries",
    "Lista entregas de código com o checklist (testes, revisão, segurança, PR).",
    { ...paging },
    (a) => data.listDeliveries(pg(a)),
  );
  tool(
    "agenthub_get_delivery",
    "Detalhe de uma entrega: arquivos alterados, commits, testes, revisão da Vera, PR e segurança (sem diff completo).",
    { missionId: id },
    (a) => data.getDelivery(a.missionId),
  );
  tool(
    "agenthub_list_security_targets",
    "Lista alvos de segurança e se a autorização para testes dinâmicos está válida.",
    {
      projectId: id.optional().describe("id do projeto (repositório)"),
      ...paging,
    },
    (a) => data.listSecurityTargets({ repositoryId: a.projectId, ...pg(a) }),
  );
  tool(
    "agenthub_list_security_runs",
    "Lista execuções de segurança com o resultado honesto (análise de IA pendente nunca aparece como aprovado).",
    { projectId: id.optional(), targetId: id.optional(), ...paging },
    (a) =>
      data.listSecurityRuns({
        repositoryId: a.projectId,
        targetId: a.targetId,
        ...pg(a),
      }),
  );
  tool(
    "agenthub_get_security_run",
    "Detalhe de uma execução de segurança: fases, ferramentas, parecer, análise de IA e versões do relatório.",
    { scanId: id },
    (a) => data.getSecurityRun(a.scanId),
  );
  tool(
    "agenthub_list_security_findings",
    "Lista achados de segurança (padrão: abertos). Evidência sempre mascarada.",
    {
      projectId: id.optional(),
      scanId: id.optional(),
      severity: z.enum(data.SEVERITIES).optional(),
      status: z.enum(data.FINDING_STATUSES).optional(),
      ...paging,
    },
    (a) =>
      data.listSecurityFindings({
        repositoryId: a.projectId,
        scanId: a.scanId,
        severity: a.severity,
        status: a.status,
        ...pg(a),
      }),
  );
  tool(
    "agenthub_provider_status",
    "Diagnóstico de cada provedor de IA: causa classificada do último erro, disjuntor, próxima tentativa e previsão de retorno.",
    {},
    () => data.providerSummary(),
  );
  tool(
    "agenthub_performance_summary",
    "Resumo de desempenho: chamadas, taxa de sucesso, latência, tokens, por modelo, agente e missão.",
    { period: z.enum(["24h", "7d", "30d"]).default("24h") },
    (a) => data.performanceSummary(a.period),
  );
  tool(
    "agenthub_recent_activity",
    "Atividade recente (eventos), geral ou de uma missão.",
    { missionId: id.optional(), ...paging },
    (a) => data.recentActivity({ missionId: a.missionId, ...pg(a) }),
  );

  // ---------------------------------------------------------------- ações seguras
  tool(
    "agenthub_create_mission",
    "Cria uma missão. Exige idempotencyKey: repetir a chamada com a mesma chave devolve a mesma missão. Com chave de escrita, a autonomia é sempre restrita (o plano espera aprovação humana).",
    {
      idempotencyKey: z
        .string()
        .trim()
        .min(8)
        .max(100)
        .regex(/^[A-Za-z0-9._:-]+$/, "use letras, números, . _ : -"),
      title: z.string().trim().min(3).max(120),
      objective: z.string().trim().min(10).max(4000),
      context: z.string().trim().max(8000).optional(),
      maxIterations: z.number().int().min(1).max(50).optional(),
      maxCalls: z.number().int().min(5).max(200).optional(),
      sensitive: z
        .boolean()
        .optional()
        .describe(
          "dados sensíveis: não usa provedor gratuito que pode usar o conteúdo",
        ),
      autonomy: z
        .enum(["RESTRICTED", "SUPERVISED"])
        .optional()
        .describe("SUPERVISED só com escopo agenthub:admin"),
      projectId: id
        .optional()
        .describe("projeto (repositório) para missão de código"),
      baseBranch: z
        .string()
        .trim()
        .max(200)
        .refine((v) => validBranchName(v), "branch inválida")
        .optional(),
      start: z.boolean().optional(),
    },
    (a) => act.createMission(caller, { ...a, repositoryId: a.projectId }),
  );
  tool(
    "agenthub_pause_mission",
    "Pausa uma missão (termina a etapa em andamento e para).",
    { missionId: id, note: z.string().trim().max(300).optional() },
    (a) => act.pauseMission(caller, a.missionId, a.note),
  );
  tool(
    "agenthub_resume_mission",
    "Retoma uma missão pausada. Não passa por cima de decisão humana pendente.",
    { missionId: id },
    (a) => act.resumeMission(caller, a.missionId),
  );
  tool(
    "agenthub_cancel_mission",
    "Cancela uma missão (a entrega parcial continua disponível).",
    { missionId: id },
    (a) => act.cancelMission(caller, a.missionId),
  );
  tool(
    "agenthub_run_security_check",
    "Roda a checagem de segurança num alvo cadastrado. Recusa alvo sem autorização válida, desativado ou interno sem confirmação.",
    {
      targetId: id,
      profile: z.enum(["quick", "full", "code"]).default("quick"),
    },
    (a) =>
      act.runSecurityCheck(caller, {
        targetId: a.targetId,
        profile: a.profile,
      }),
  );
  tool(
    "agenthub_retry_ai_analysis",
    "Tenta de novo a análise de IA (Rex/Bia) de uma execução com análise pendente. Nunca usa modelo pago.",
    { scanId: id },
    (a) => act.retryAi(caller, a.scanId),
  );
  tool(
    "agenthub_request_approval",
    "Pede uma decisão humana sobre uma missão. Não executa nada; a decisão é do usuário em Aprovações.",
    {
      missionId: id,
      title: z.string().trim().min(3).max(150),
      reason: z.string().trim().min(10).max(2000),
    },
    (a) => act.requestApproval(caller, a),
  );

  // ---------------------------------------------------------------- recursos
  const resource = async (uri: string, fn: () => Promise<unknown>) => {
    const r = await run(
      "resources/read",
      uri.split("/").slice(0, 3).join("/"),
      "agenthub:read",
      { uri },
      fn,
    );
    const body = r.content[0]?.type === "text" ? r.content[0].text : "";
    if (r.isError) throw new Error(body);
    return { contents: [{ uri, mimeType: "application/json", text: body }] };
  };
  server.registerResource(
    "status",
    "agenthub://status",
    { title: "Estado do AgentHub", mimeType: "application/json" },
    (u) => resource(u.href, () => data.systemStatus()),
  );
  server.registerResource(
    "providers",
    "agenthub://providers",
    { title: "Provedores de IA", mimeType: "application/json" },
    (u) => resource(u.href, () => data.providerSummary()),
  );
  server.registerResource(
    "mission",
    new ResourceTemplate("agenthub://missions/{id}", { list: undefined }),
    { title: "Missão", mimeType: "application/json" },
    (u, v) => resource(u.href, () => data.getMission(String(v.id))),
  );
  server.registerResource(
    "security-run",
    new ResourceTemplate("agenthub://security/runs/{id}", { list: undefined }),
    { title: "Execução de segurança", mimeType: "application/json" },
    (u, v) => resource(u.href, () => data.getSecurityRun(String(v.id))),
  );

  // ---------------------------------------------------------------- prompts de diagnóstico
  const prompt = (
    name: string,
    title: string,
    description: string,
    args: z.ZodRawShape,
    build: (a: Record<string, string | undefined>) => string,
  ) => {
    server.registerPrompt(
      name,
      { title, description, argsSchema: args as never },
      (async (a: Record<string, string | undefined>) => {
        await audit({
          keyId: caller.keyId,
          keyPrefix: caller.prefix,
          method: "prompts/get",
          target: name,
          params: a,
          result: "ok",
          ip: caller.ip,
        });
        return {
          messages: [
            { role: "user", content: { type: "text", text: build(a) } },
          ],
        };
      }) as never,
    );
  };
  prompt(
    "diagnose_mission",
    "Diagnosticar missão",
    "Por que uma missão parou ou não avança.",
    { missionId: z.string().max(64) },
    (a) =>
      `Use agenthub_get_mission com missionId=${a.missionId} e agenthub_recent_activity da mesma missão. Explique em português, em poucas linhas: o estado real, por que parou (limite, cota, aprovação pendente, erro), e qual é a próxima ação do usuário. Não aprove nada: decisões ficam em Aprovações.`,
  );
  prompt(
    "diagnose_providers",
    "Diagnosticar provedores de IA",
    "Qual provedor está fora, por quê e quando volta.",
    {},
    () =>
      "Use agenthub_provider_status. Para cada provedor, diga a causa classificada do último erro, se esperar resolve ou se é configuração (chave, modelo, permissão), e a previsão de retorno indicando se veio do provedor ou é estimativa. Modelos pagos continuam desligados: não sugira gasto pago sem decisão explícita do usuário.",
  );
  prompt(
    "security_overview",
    "Resumo de segurança",
    "Situação de segurança de um projeto.",
    { projectId: z.string().max(64).optional() },
    (a) =>
      `Use agenthub_list_security_runs${a.projectId ? ` com projectId=${a.projectId}` : ""} e agenthub_list_security_findings (abertos). Resuma: último resultado (deixe claro quando a análise de IA está pendente: isso não é aprovação), críticos/altos abertos, e o que falta. Não exponha evidências além do que já vem mascarado.`,
  );

  return server;
}
