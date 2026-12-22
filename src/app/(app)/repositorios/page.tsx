import { listRepositories } from "@/lib/queries";
import { githubConfigured } from "@/code/github";
import { execEnabled } from "@/code/delivery";
import { Badge, Card, Empty, PageHeader, SectionTitle, dateTime } from "@/components/ui";
import { NewRepositoryForm, RepositoryCommands } from "@/components/code/RepositoryForms";

export const dynamic = "force-dynamic";

export default async function RepositoriesPage() {
  const repos = await listRepositories();
  const gh = githubConfigured();
  const exec = execEnabled();
  return (
    <>
      <PageHeader
        title="Repositórios"
        subtitle="Onde a equipe entrega código. Cada missão de desenvolvimento trabalha numa branch própria, nunca direto na branch base."
      />
      <div className="mb-6 grid gap-3 md:grid-cols-2">
        <div className={`rounded-xl border px-4 py-3 text-sm ${gh ? "border-emerald-400/25 bg-emerald-400/[0.05] text-emerald-200" : "border-amber-400/25 bg-amber-400/[0.05] text-amber-200"}`}>
          <strong>GitHub {gh ? "configurado" : "não configurado"}.</strong>{" "}
          {gh
            ? "O token fica só no servidor (GITHUB_TOKEN) e nunca aparece aqui."
            : "Defina GITHUB_TOKEN no servidor para criar branch, commits e PR. Sem ele, a entrega funciona localmente (.zip, .patch e aprovação)."}
        </div>
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-slate-300">
          <strong>Execução de testes/build {exec ? "ligada" : "desligada"}.</strong>{" "}
          {exec
            ? "Os comandos permitidos rodam no servidor com timeout, limite de saída e ambiente limpo."
            : "Com WORKSPACE_EXEC_ENABLED=false os comandos aparecem como “não executado” (em simulação, os resultados são simulados)."}
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-5">
        <div className="xl:col-span-2">
          <SectionTitle>Conectar</SectionTitle>
          <NewRepositoryForm githubReady={gh} />
        </div>
        <div className="xl:col-span-3">
          <SectionTitle>Conectados</SectionTitle>
          {repos.length === 0 ? (
            <Empty>Nenhum repositório ainda. Conecte um repositório do GitHub ou crie um projeto novo.</Empty>
          ) : (
            <ul className="grid gap-3">
              {repos.map((r) => (
                <li key={r.id}>
                  <Card>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{r.name}</span>
                      <Badge tone={r.kind === "GITHUB" ? "border-cyan-400/40 text-cyan-300" : "border-violet-400/40 text-violet-300"}>
                        {r.kind === "GITHUB" ? "GitHub" : "Projeto novo"}
                      </Badge>
                      {r.isDemo && <Badge tone="border-amber-400/40 bg-amber-400/10 text-amber-300">SIMULAÇÃO</Badge>}
                      <span className="ml-auto text-xs text-slate-500">
                        base <code className="text-slate-300">{r.defaultBranch}</code> · {r._count.workspaces} missão(ões) · desde {dateTime(r.createdAt)}
                      </span>
                    </div>
                    {r.description && <p className="mt-1 text-sm text-slate-400">{r.description}</p>}
                    <RepositoryCommands id={r.id} commands={r.commands} canDelete={r._count.workspaces === 0} />
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
