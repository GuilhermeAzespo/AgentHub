# AgentHub

**AgentHub** é um orquestrador de agentes de IA organizado como uma **corporação**. Você é o dono/diretor e entrega uma **missão** ao **Atlas** (CEO / Orquestrador). Atlas e Sofia (Gerente de Projetos) montam o plano, delegam tarefas para os agentes especializados, acompanham a execução, Vera (QA) revisa cada entrega e Atlas consolida o resultado final. Ações sensíveis sempre passam pela sua aprovação, e tudo fica registrado: quem fez o quê, quando, com qual modelo, quantos tokens e quanto custou.

> **Estado atual (v0.1):** o fluxo completo roda de verdade (orquestração, banco, permissões, aprovações, limites, telas), mas as **respostas dos agentes, as ferramentas e os custos são simulados** pelo `MockProvider`. A interface mostra isso claramente com uma faixa amarela e selos **SIMULADO**.

## Equipe inicial

| Agente | Cargo | Departamento | Ferramentas |
|---|---|---|---|
| Atlas | CEO / Orquestrador | Diretoria | ler docs, gravar memória |
| Sofia | Gerente de Projetos | Gestão de Projetos | ler docs, gravar memória |
| Leo | Pesquisador | Pesquisa | pesquisa web, ler docs |
| Kai | Engenheiro de Software | Engenharia | sandbox de código, ler docs |
| Mia | Analista de Dados | Dados | análise de dados, ler docs |
| Vera | QA / Revisora | Qualidade | ler docs |
| Otto | Operações / Executor | Operações | ler docs + **ferramentas sensíveis** (enviar mensagem, publicar, pagar, apagar dados, comando no servidor) |

Os dados iniciais ficam em [prisma/seed-data.json](prisma/seed-data.json). Para adicionar agentes, departamentos ou ferramentas, edite esse arquivo e rode o seed de novo. Ele é idempotente: faz upsert por `slug` e não duplica nada.

## Como rodar

### Opção A: Docker Compose (app + Postgres)

```bash
docker compose up --build
# http://localhost:3000   ·   http://localhost:3000/api/health
```

### Opção B: Node local

Requisitos: Node 20+ e um PostgreSQL acessível.

```bash
npm install                      # também roda "prisma generate"
cp .env.example .env             # ajuste DATABASE_URL
docker compose up -d db          # (opcional) só o Postgres
npm run db:deploy                # aplica as migrations
npm run db:seed                  # cria a equipe inicial
npm run dev                      # http://localhost:3000
```

### Testes e verificação

```bash
npm test          # Vitest: fluxo de orquestração, permissões, aprovações, limites
npm run typecheck
npm run build     # build de produção (standalone)
```

## Estrutura do projeto

```
prisma/
  schema.prisma            modelo de dados (Agent, Department, Mission, Task, ...)
  migrations/              migrations SQL versionadas
  seed-data.json           equipe, departamentos, ferramentas e permissões iniciais
  seed.mjs                 seed idempotente (JS puro, roda dentro da imagem)
src/
  domain/                  tipos e rótulos do domínio (sem dependência de banco)
  orchestrator/
    engine.ts              motor: planejar → delegar → executar → revisar → entregar
    policy.ts              regras de permissão por cargo e de aprovação humana
    guards.ts              limites de iterações/custo/tokens e timeout
    prompts.ts             prompts, parsing e validação do plano (zod, detecção de ciclos)
  providers/
    types.ts               interface LLMProvider
    mock.ts                MockProvider (simulação determinística)
    stubs.ts               pontos de integração Anthropic / OpenAI / local (não implementados)
    index.ts               fábrica pelo LLM_PROVIDER
  tools/executor.ts        executores de ferramentas (todos simulados nesta versão)
  persistence/
    store.ts               interface Store (porta de persistência)
    prisma-store.ts        implementação PostgreSQL/Prisma
    memory-store.ts        implementação em memória (testes)
  lib/                     consultas das telas e composição do runtime
  components/              UI (cards, organograma, ações)
  app/                     páginas (Next.js App Router) e rotas /api
tests/                     testes Vitest
docs/                      arquitetura, roadmap, deploy no Easypanel
Dockerfile, docker-entrypoint.sh, docker-compose.yml
```

## Telas

- **Dashboard** (`/`): missões ativas, tarefas em andamento, agentes trabalhando, custo acumulado, aprovações pendentes e atividade recente.
- **Organograma** (`/equipe`): Atlas no topo, departamentos e agentes com status, ferramentas e tarefa atual.
- **Nova missão** (`/missoes/nova`): objetivo, contexto, prazo, limite de custo, máximo de iterações e autonomia.
- **Detalhe da missão** (`/missoes/[id]`): plano, tarefas, linha do tempo, mensagens entre agentes, execuções e custos, aprovações e resultado final. Atualiza ao vivo enquanto roda.
- **Quadro de tarefas** (`/tarefas`): kanban (a fazer, fazendo, em revisão, aguardando aprovação, concluído).
- **Aprovações** (`/aprovacoes`): decisões pendentes com motivo, botões aprovar/recusar e histórico.
- **Atividade** (`/atividade`): log cronológico de todos os eventos.

## API

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/health` | status do serviço e do banco (`?strict=1` devolve 503 se o banco cair) |
| POST | `/api/missions` | cria a missão (e inicia, por padrão) |
| POST | `/api/missions/:id/run` | inicia ou retoma |
| POST | `/api/missions/:id/cancel` | cancela |
| POST | `/api/approvals/:id` | `{ "decision": "APPROVED" \| "REJECTED", "note"?: string }` |

## Como funciona o mock

O `MockProvider` ([src/providers/mock.ts](src/providers/mock.ts)) não chama nenhuma IA. Ele responde de forma determinística conforme o propósito da chamada:

- **plan**: gera 5 tarefas. Pesquisa (Leo) e dados (Mia) rodam **em paralelo**; depois vem a implementação (Kai), ou a proposta (Sofia) se o objetivo não falar de software; em seguida a consolidação (Sofia) e o envio (Otto, com `send_message`, que é **sensível** e pede sua aprovação).
- **execute**: texto marcado `[SIMULADO]`.
- **review**: Vera **devolve a 1ª entrega da tarefa T3** para demonstrar o ciclo de correção e aprova o resto.
- **consolidate**: relatório final marcado como simulado.

Os tokens são estimados (~4 caracteres por token) e o custo usa um preço **fictício** (`mock-1` em [src/providers/pricing.ts](src/providers/pricing.ts)), só para exercitar o controle de orçamento. `MOCK_LATENCY_MS` adiciona latência para você ver os agentes "trabalhando" na tela.

As ferramentas ([src/tools/executor.ts](src/tools/executor.ts)) também são simuladas: nenhuma mensagem é enviada, nenhum pagamento é feito e nada é apagado.

## Conectando um provedor de IA de verdade

1. Implemente `complete()` na classe correspondente em [src/providers/stubs.ts](src/providers/stubs.ts) (`AnthropicProvider`, `OpenAIProvider` ou `LocalProvider`). O contrato está em [src/providers/types.ts](src/providers/types.ts): receber `system` + `prompt`, devolver `text`, `inputTokens`, `outputTokens` e `costUsd` (use `estimateCostUsd`), e respeitar o `signal` para cancelar no timeout.
2. Adicione os preços reais do modelo em `pricing.ts`.
3. Configure as variáveis: `LLM_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` (opcional: `ANTHROPIC_MODEL`), ou `openai` + `OPENAI_API_KEY`, ou `local` + `LOCAL_LLM_BASE_URL`.

Os prompts ([src/orchestrator/prompts.ts](src/orchestrator/prompts.ts)) já pedem JSON para plano e revisão, e as respostas são validadas com zod. Um plano inválido (agente inexistente, dependência quebrada, ciclo) não executa: a missão pausa e pede orientação.

> Enquanto os stubs não forem implementados, escolher um provedor real faz as chamadas falharem com uma mensagem clara, e a missão pausa como "travada". Nada é fingido.

## Variáveis de ambiente

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `DATABASE_URL` | sim | — | URL do PostgreSQL. No Easypanel, use o host interno do serviço Postgres. |
| `PORT` | não | `3000` | Porta HTTP do servidor. |
| `HOSTNAME` | não | `0.0.0.0` | Interface de escuta (precisa ser `0.0.0.0` no container). |
| `NEXT_PUBLIC_APP_URL` | não | — | URL pública da aplicação. |
| `LLM_PROVIDER` | não | `mock` | `mock`, `anthropic`, `openai` ou `local`. |
| `ANTHROPIC_API_KEY` | se `anthropic` | — | Chave da Anthropic (segredo). |
| `OPENAI_API_KEY` | se `openai` | — | Chave da OpenAI (segredo). |
| `RUN_SEED` | não | `false` | `true` cria/atualiza a equipe inicial ao subir o container (idempotente). |
| `MOCK_LATENCY_MS` | não | `0` | Latência artificial do mock (ms). |
| `TASK_TIMEOUT_MS` | não | `60000` | Timeout por chamada de agente. |
| `APP_TIMEZONE` | não | `America/Sao_Paulo` | Fuso usado para exibir datas. |
| `LOCAL_LLM_BASE_URL` | se `local` | `http://localhost:11434/v1` | Endpoint compatível com OpenAI. |

Nenhum segredo fica no código, no repositório ou na imagem. Os valores vêm do ambiente ([.env.example](.env.example) documenta todos).

## Deploy

O projeto já sai pronto para o **Easypanel**: Dockerfile multi-stage com saída standalone, usuário não-root, migrations automáticas no start, seed opcional e `/api/health`. O passo a passo completo está em [docs/deploy-easypanel.md](docs/deploy-easypanel.md).

## Documentação

- [docs/arquitetura.md](docs/arquitetura.md): módulos e fluxo de orquestração
- [docs/roadmap.md](docs/roadmap.md): próximas fases
- [docs/deploy-easypanel.md](docs/deploy-easypanel.md): publicação no Easypanel
