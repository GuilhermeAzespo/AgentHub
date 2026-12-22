# Arquitetura do AgentHub

## Visão geral

```
            ┌──────────────── Next.js (App Router) ────────────────┐
 Usuário ──▶│  Telas (server components)    Rotas /api             │
            │        │                          │                  │
            │        ▼                          ▼                  │
            │  lib/queries (leitura)     lib/runtime (composição)  │
            └────────┬──────────────────────────┬──────────────────┘
                     │                          │
                     │                ┌─────────▼──────────┐
                     │                │  orchestrator/     │
                     │                │  engine · policy   │
                     │                │  guards · prompts  │
                     │                └──┬───────┬──────┬──┘
                     │                   │       │      │
                     │         providers/ │  tools/│  persistence/Store
                     │      (LLMProvider) │ (exec.)│   ├ PrismaStore ──▶ PostgreSQL
                     ▼                    │        │   └ MemoryStore (testes)
                PostgreSQL ◀──────────────┴────────┘
```

### Módulos

| Módulo | Responsabilidade |
|---|---|
| `src/domain` | Tipos e estados do domínio (missão, tarefa, agente, aprovação...) e rótulos em português. Não depende de banco nem de framework. |
| `src/orchestrator/engine.ts` | O motor. Recebe um `Store` e um `LLMProvider` por injeção de dependência. |
| `src/orchestrator/policy.ts` | Regras puras: `canUseTool` (permissão por cargo) e `approvalRequiredForTool` (aprovação humana). |
| `src/orchestrator/guards.ts` | Limites de iterações, custo e tokens, e `withTimeout` com `AbortSignal`. |
| `src/orchestrator/prompts.ts` | Montagem de prompts, extração de JSON, schemas zod e validação do grafo do plano (chaves, agentes, dependências, ciclos). |
| `src/providers` | Interface `LLMProvider`, `MockProvider`, stubs de Anthropic/OpenAI/local e a fábrica por `LLM_PROVIDER`. |
| `src/tools` | Executores de ferramentas. Todos são simulados na v0.1. A checagem de permissão e de aprovação acontece **antes**, no motor. |
| `src/persistence` | Porta `Store` com duas implementações: `PrismaStore` (produção) e `MemoryStore` (testes rápidos, sem banco). |
| `src/lib` | Consultas para as telas e composição do orquestrador para o servidor (`getOrchestrator`, `runInBackground`). |
| `src/app` | Páginas e rotas HTTP. |

### Modelo de dados

`Department` 1─N `Agent` (com hierarquia `reportsTo`) · `Agent` N─N `Tool` via `AgentToolPermission` · `Mission` 1─N `Task` · `Task` N─N `Task` via `TaskDependency` · `Mission` 1─N `Message`, `Approval`, `Run`, `Event`, `Memory`.

- **Run**: cada chamada a um provedor (planejar, executar, revisar, consolidar), com tentativa, modelo, flag `isMock`, tokens, custo, duração, status (`SUCCESS`/`FAILED`/`TIMEOUT`) e erro.
- **Event**: log cronológico de tudo (tela de Atividade).
- **Memory**: conhecimento compartilhado (escopos `CORPORATE`, `MISSION`, `AGENT`). O plano e o resultado final de cada missão são gravados aqui.

## Fluxo de orquestração

```
 1. Usuário cria a missão ──▶ DRAFT
 2. Atlas delega o planejamento a Sofia ──▶ PLANNING
       Sofia (LLM) devolve JSON {summary, tasks[]} ─▶ validação (zod + grafo)
       inválido? ─▶ aprovação BLOCKED (missão pausa)
       autonomia RESTRICTED? ─▶ aprovação PLAN (missão pausa)
 3. RUNNING: loop em "ondas"
       ├─ checa guards (iterações, custo, tokens) ─▶ estourou? aprovação BUDGET / ITERATION_LIMIT
       ├─ tarefas prontas = TODO com dependências DONE/CANCELLED
       ├─ todas executam EM PARALELO (Promise.all)
       │     ├─ agente tem permissão para a ferramenta?  não ─▶ FAILED + PERMISSION_DENIED
       │     ├─ ferramenta sensível ou agente LOW?       sim ─▶ aprovação SENSITIVE_ACTION
       │     ├─ 4. executa (Run, timeout, custo somado à missão)
       │     ├─ executa a ferramenta (simulada)
       │     └─ 5. Vera revisa (Run) ─▶ aprovada: DONE · devolvida: volta a TODO com observações
       │                                (até maxAttempts; depois FAILED)
       └─ nada pronto?
             ├─ tudo DONE/CANCELLED ─▶ 6. Atlas consolida ─▶ COMPLETED + resultado final
             ├─ há tarefa aguardando aprovação ─▶ AWAITING_APPROVAL
             └─ tarefas falharam / impasse ─▶ 7. aprovação BLOCKED
```

### Decisões humanas (Approval)

| Tipo | Quando | Aprovar | Recusar |
|---|---|---|---|
| `PLAN` | missão RESTRICTED, após o plano | executa o plano | cancela a missão |
| `SENSITIVE_ACTION` | ferramenta sensível, ou agente com autonomia LOW | a tarefa executa a ação | só aquela tarefa é cancelada; as dependentes seguem |
| `BUDGET` | custo ou tokens ≥ limite | limite × 1,5 e retoma | missão FAILED |
| `ITERATION_LIMIT` | iterações ≥ máximo | + iterações e retoma | missão FAILED |
| `BLOCKED` | plano inválido, tarefas esgotaram tentativas, erro inesperado | tenta de novo as tarefas com falha (ou replaneja) | missão FAILED |

Depois de decidida a última aprovação pendente, a missão vai para `PAUSED` e a API a retoma automaticamente.

### Proteções contra loop e custo

- **Iterações**: cada onda conta 1 e `maxIterations` é definido por missão.
- **Custo e tokens**: verificados antes de cada onda. Uma onda já iniciada termina, então o gasto pode passar um pouco do limite; isso é proposital para não deixar tarefas pela metade.
- **Timeout por chamada**: `withTimeout` aborta o `AbortSignal` entregue ao provedor e registra um Run `TIMEOUT`.
- **Tentativas por tarefa**: `maxAttempts` (padrão 3) vale para falhas e devoluções da revisão.
- **Registro de cada tentativa**: um `Run` por chamada, com sucesso ou falha.
- **Execução única**: um mapa em processo impede dois motores na mesma missão.

### Execução em segundo plano

As rotas da API disparam `runMission` sem aguardar (`runInBackground`) e respondem na hora. As telas acompanham por polling (`router.refresh`). Limitação da v0.1: se o processo reiniciar no meio de uma missão, ela fica parada até alguém clicar em **Retomar**. Tarefas que estavam `IN_PROGRESS` nesse momento precisam de recuperação manual. O roadmap prevê uma fila persistente.

## Estendendo

- **Novo agente/departamento/ferramenta**: edite `prisma/seed-data.json` e rode o seed. O planejador recebe a equipe e as ferramentas dinamicamente.
- **Ferramenta real**: `registerToolExecutor(slug, fn)` em `src/tools/executor.ts` e `isMock=false` na linha da ferramenta.
- **Novo provedor**: implemente `LLMProvider` e registre-o em `src/providers/index.ts`.
- **Outra persistência**: implemente `Store`.
