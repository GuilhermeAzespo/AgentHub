import { headers } from "next/headers";
import { requireUser } from "@/auth/guard";
import { PageHeader } from "@/components/ui";
import { McpKeysPanel } from "@/components/mcp/McpKeysPanel";
import { listKeys, recentAudit } from "@/mcp/keys-store";
import { TOOL_SCOPES } from "@/mcp/catalog";
import { mcpConfig } from "@/mcp/guard";

export const dynamic = "force-dynamic";

async function endpointUrl(): Promise<string> {
  const env = process.env;
  const app = env["APP_URL"] || env["NEXT_PUBLIC_APP_URL"];
  if (app) return `${app.replace(/\/+$/, "")}/mcp`;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? "https";
  return `${proto.split(",")[0]}://${host.split(",")[0]}/mcp`;
}

export default async function McpAccessPage() {
  const user = await requireUser();
  const endpoint = await endpointUrl();
  const cfg = mcpConfig();
  const byScope = (s: string) =>
    Object.entries(TOOL_SCOPES)
      .filter(([, v]) => v === s)
      .map(([k]) => k);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Acesso MCP"
        subtitle="Conecte clientes MCP (como o Muse) ao AgentHub com uma chave própria, escopo mínimo e auditoria de cada chamada."
      />
      {user.role !== "ADMIN" ? (
        <div className="card card-pad text-sm text-slate-300">
          Só administradores criam, giram e revogam chaves MCP.
        </div>
      ) : (
        <McpKeysPanel
          keys={await listKeys()}
          audit={await recentAudit()}
          endpoint={endpoint}
        />
      )}

      <section
        className="card card-pad space-y-3 text-sm text-slate-300"
        aria-labelledby="mcp-help"
      >
        <h2
          id="mcp-help"
          className="font-display text-lg font-semibold text-white"
        >
          Ajuda: como conectar o Muse
        </h2>
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            Clique em <b>Nova chave</b>, dê um nome (ex.: “Muse leitura”) e
            escolha <b>Leitura (agenthub:read)</b>. Comece sempre pela leitura.
          </li>
          <li>Copie a chave no diálogo: ela aparece uma única vez.</li>
          <li>
            No Muse, adicione um servidor MCP remoto do tipo{" "}
            <b>Streamable HTTP</b> com a URL{" "}
            <code className="text-cyan-200">{endpoint}</code> e cole a chave no
            campo de token (ela vai no cabeçalho{" "}
            <code>Authorization: Bearer</code>). Nunca coloque a chave na URL.
          </li>
          <li>
            Peça ao Muse para listar as ferramentas: com chave de leitura, as de
            ação respondem “acesso negado”.
          </li>
          <li>
            Precisa de ações? Crie outra chave com escopo de escrita, separada
            da de leitura. Revogue a que não usar mais.
          </li>
        </ol>
        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <h3 className="font-semibold text-slate-100">
              Leitura (agenthub:read)
            </h3>
            <ul className="mt-1 space-y-0.5 font-mono text-xs text-slate-400">
              {byScope("agenthub:read").map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="font-semibold text-slate-100">
              Escrita (agenthub:write e agenthub:admin)
            </h3>
            <ul className="mt-1 space-y-0.5 font-mono text-xs text-slate-400">
              {byScope("agenthub:write").map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>
        <h3 className="pt-2 font-semibold text-slate-100">
          Limites de segurança
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-slate-400">
          <li>
            Só HTTPS; Host e Origin conferidos (proteção contra DNS rebinding);
            CORS só para origens em MCP_ALLOWED_ORIGINS.
          </li>
          <li>
            {cfg.ratePerMin} requisições/min por chave; corpo até{" "}
            {Math.round(cfg.maxBodyBytes / 1024)} KB; cada ferramenta com
            tempo-limite de {Math.round(cfg.toolTimeoutMs / 1000)} s; listas com
            até 50 itens por página.
          </li>
          <li>
            Revogar vale na próxima requisição. A chave completa nunca é
            guardada: só o hash.
          </li>
          <li>
            Sem ferramenta de shell, SQL, arquivos, variáveis de ambiente ou
            segredos. Evidências sempre mascaradas.
          </li>
          <li>
            O MCP não passa por cima da autorização do alvo, da aprovação humana
            nem do portão de segurança. Merge, deploy, aceite de risco, exclusão
            e mudança de permissão não existem via MCP.
          </li>
        </ul>
      </section>
    </div>
  );
}
