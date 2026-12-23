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
| `src/providers` | Interface `LLMProvider`; `MockProvider`; `RouterProvider` (rota por agente, fila, breaker, retry, reparo, fallback só gratuito); adaptadores HTTP (Gemini/Groq/OpenRouter compatíveis com OpenAI; Anthropic/OpenAI pagos); configuração padrão < ambiente < tela. Ver [Camada de provedores](#camada-de-provedores-de-ia). |
| `src/tools` | Executores de ferramentas. Todos são simulados nesta versão. A checagem de permissão e de aprovação acontece **antes**, no motor. |
| `src/persistence` | Porta `Store` com duas implementações: `PrismaStore` (produção) e `MemoryStore` (testes rápidos, sem banco). |
| `src/lib` | Consultas para as telas e composição do orquestrador para o servidor (`getOrchestrator`, `runInBackground`). |
| `src/app` | Páginas e rotas HTTP. Grupo `(auth)` (login, público) e grupo `(app)` (layout chama `requireUser`). |
| `src/middleware.ts` + `src/auth` | Autenticação (ver abaixo). |
| `src/office` | Escritório virtual: `state.ts` (derivação pura), `geometry.ts` (isométrico, salas, rotas), `sprites.ts` (personagens), `render.ts` (Canvas 2D). |
| `src/components/form` | Componentes de formulário próprios (Select, DatePicker, DropdownMenu, Checkbox/RadioCard) e `date-utils`. |

### Modelo de dados

`Department` 1─N `Agent` (com hierarquia `reportsTo`) · `Agent` N─N `Tool` via `AgentToolPermission` · `Mission` 1─N `Task` · `Task` N─N `Task` via `TaskDependency` · `Mission` 1─N `Message`, `Approval`, `Run`, `Event`, `Memory`.

- **Run**: cada chamada a um provedor (planejar, executar, revisar, consolidar), com tentativa, modelo, flag `isMock`, tokens, custo, duração, status (`SUCCESS`/`FAILED`/`TIMEOUT`) e erro.
- **LlmCall**: cada requisição HTTP (ou bloqueio/pulo) feita pelo roteador: provedor, modelo, status, tipo de erro, fallback, retry, reparo, cache, latência, espera na fila, tokens, custo, corte de contexto. Base do painel Performance. Nunca guarda conteúdo nem chave.
- **AppSetting** (ajustes da tela Provedores de IA), **ProviderSecret** (chaves cifradas com AES-256-GCM), **ProviderHealth** (último teste, cota, modelos validados) e **BenchmarkRun**.
- **Mission** ganhou tetos (`maxCalls`, `maxCallsPerAgent`, `maxInputTokens`, `maxOutputTokens`, `maxMinutes`) e o consumo (`calls`, tokens, `modelMs`), além de `sensitive`/`allowDataUse` e `waitReason`/`resumeAt` (espera por cota).
- **Event**: log cronológico de tudo (tela de Atividade).
- **Memory**: conhecimento compartilhado (escopos `CORPORATE`, `MISSION`, `AGENT`). O plano e o resultado final de cada missão são gravados aqui.
- **User** / **Session** / **LoginAttempt**: usuários do painel (hash scrypt), sessões (só o hash SHA-256 do token) e tentativas de login para o limite por e-mail e por IP.
- **Entrega de código:** `Repository` 1─N `MissionWorkspace` 1─1 `Mission`.
  - **Repository**: GitHub `owner/repo`, ou projeto novo, com os comandos permitidos. Não guarda o token.
  - **MissionWorkspace**: branch da missão, branch base, sha base e atual, status da entrega, preview, rodadas de revisão e quem decidiu.
  - Cada workspace tem: `CodeChange` (estado de cada arquivo contra a base: tipo, +/−, diff e agente autor), `Commit` (um por tarefa: mensagem, autor, arquivos e patch), `TestRun` (comando, status, duração, resumo e log, por rodada), `CodeReview` (parecer da Vera: veredito, pontos aprovados, riscos e ajustes), `Artifact` (`.zip` e `.patch`, com tamanho e sha256) e `PullRequest` (título e descrição do Atlas, número, URL, status, checks ou motivo de indisponibilidade).
  - A aprovação do usuário reaproveita `Approval`, com o tipo novo `MERGE`.

## Autenticação

```
navegador ──cookie ah_session──▶ middleware (Edge)
                                   ├─ rota pública (/login, /api/health, /api/auth/login, /api/preview) ─▶ segue
                                   ├─ sem cookie ─▶ página: 307 /login?next=…   API: 401
                                   └─ com cookie ─▶ página/rota
                                                     └─ requireUser / requireApiUser
                                                          └─ hash(token) → Session válida e User ativo?
                                                               não ─▶ /login ou 401
```

O middleware só verifica se o cookie existe (no Edge não há Prisma); a validação de verdade acontece no servidor, em cada página (layout do grupo `(app)`) e em cada rota de API. O login (`POST /api/auth/login`) consulta as falhas recentes da chave `email:` e da chave `ip:`, verifica a senha (com um hash fictício quando o e-mail não existe, para o tempo de resposta não revelar nada), registra a tentativa e, no sucesso, cria a sessão e devolve o destino seguro (`safeNextPath`). Atrás do proxy, o redirect usa `X-Forwarded-Host`/`X-Forwarded-Proto`.

## Escritório virtual

```
banco ─▶ getOfficeSnapshot() ─▶ GET /api/office ─▶ OfficeView (polling 1,2 s ativo / 4 s ocioso)
            │                                         │
            └─ deriveOffice(agents, tasks, missions,  └─ OfficeScene: canvas (OfficeRenderer)
               approvals, now)  ← função pura            + plaquinhas/balões em HTML
```

Não há estado próprio da animação: cada snapshot recalcula o visual de cada agente e os fluxos (delegação, revisão, aprovação, entrega) a partir de tarefas, missões e aprovações. A animação em si (quadros do sprite, pacotes nas linhas) é só função do tempo. As salas são atribuídas por departamento a uma grade 3×3 (Atlas no centro); departamentos novos ocupam as células livres e o excedente aparece apenas nos cards.

**Ciclo do dia:** `useDayClock` lê a hora do navegador (ou `?hora=`) com um timer alinhado à virada do minuto; `lightAt(minutos)` ([src/office/daycycle.ts](../src/office/daycycle.ts)) interpola os pontos de referência do dia e o `OfficeRenderer` recebe essa luz por `setLight`. Ordem de desenho: céu (cache por minuto) → sol/lua → estrelas → nuvens → camada do mundo (cidade com névoa de distância só sobre os prédios + janelas, plataforma, fluxos, salas com luz natural localizada: borda iluminada nas paredes, faixas de sol aditivas no piso, sombras e luminárias) → correção de cor de no máximo 6% (`MAX_GRADE`) com `source-atop` sobre o mundo. Não existe véu claro global: o interior mantém contraste e saturação em todas as fases. A animação continua no mesmo ticker; não há timers de animação extras.

**Circulação dos personagens (só visual):** `OfficeLife` ([src/office/life.ts](../src/office/life.ts)) é uma máquina de estados por agente — `seated → trans (levantar) → walk → act (atividade) → walk → trans (sentar) → seated`, com `wait` para conversas. A necessidade vem do status real (`needOf`): `working/reviewing/queued/offline` = cadeira; `awaiting_approval/error` = em pé ao lado da mesa; o resto circula. Concluído dispara uma comemoração curta (pulinho + ✓). Destinos (`buildPois` em [scene-config.ts](../src/office/scene-config.ts)) têm vagas com capacidade (café 1, sofá 2, banco 2); a escolha é sorteada com os pesos da personalidade × multiplicador da fase do dia, com limite de quantos ficam fora ao mesmo tempo. Rotas: A* numa grade de 0,5 tile (48×48, [walkmap.ts](../src/office/walkmap.ts)) só nos eixos do chão (= diagonais da tela), com penalidade de curva e custo extra atrás das paredes altas; calculado só ao escolher destino. Colisão entre personagens por reserva de célula: espera, desvia após 0,6 s, desiste após 6 s. O relógio da simulação é próprio e limita o passo a 0,25 s, então aba oculta/cena fora da tela retomam sem teletransporte. Nada é persistido.

No renderizador, piso, luz e sombras vão numa passada de chão; móveis são pré-desenhados em camadas recortadas e, junto com os personagens, ordenados a cada quadro por separação de caixas no chão (ordenação topológica só entre itens que se sobrepõem na tela). Quem fica atrás de uma parede recebe um contorno translúcido. Enquanto alguém anda, o quadro é redesenhado a ~30 fps (`subscribeFrame`); parado, segue os ~12 fps do ticker. As plaquinhas acompanham quem anda por `transform` no DOM, sem re-render do React.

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
| `BUDGET` | custo, tokens ou um teto de uso ≥ limite | libera a opção escolhida (pequena ou grande, valor fechado) e retoma | missão CANCELLED, trabalho parcial mantido |
| `ITERATION_LIMIT` | iterações ≥ máximo | "+5 iterações e até +10 chamadas" ou "+10 e até +20" | missão CANCELLED, trabalho parcial mantido |
| `NO_PROGRESS` | mesma entrega ou mesma devolução da revisão repetida, N ondas sem tarefa concluída, Vera pedindo os mesmos ajustes, ou o mesmo travamento depois de liberar tentativas | 1 ou 2 tentativas a mais com a orientação do usuário (vai no prompt), com teto fechado de chamadas | missão CANCELLED, trabalho parcial mantido |
| `BLOCKED` | plano inválido, tarefas esgotaram tentativas, erro inesperado | 1 ou 2 tentativas a mais por tarefa com falha, com teto fechado de chamadas | missão FAILED, trabalho parcial mantido |
| `MERGE` | entrega de código revisada pela Vera e pelo portão de segurança | **mesclar** (exige testes passando ou aceite do risco, e nenhum crítico/alto aberto) → COMPLETED + checagem de release | **pedir ajustes** (vira tarefa `F<n>` do Kai, retoma) ou **rejeitar** (CANCELLED) |
| `SECURITY_FIX` | teste regular achou crítico/alto (Bia abre a missão de correção com a tarefa pronta) | cria o workspace e a missão roda (Kai/Otto corrigem → Vera → portão) | missão cancelada; achados seguem abertos no painel |
| `PROVIDER` | missão sensível só com provedor que usa o conteúdo; chave recusada (401/403/404); nenhum provedor com chave; gratuitos sem cota e sem previsão | libera o provedor nesta missão (sensível) ou tenta de novo depois de corrigir a configuração | missão CANCELLED |

O teto de uso (chamadas, tokens, minutos de modelo) gera um `BUDGET` com o consumo e duas opções fechadas. Toda aprovação de limite diz exatamente o que libera, mostra o que já foi feito (tarefas, arquivos, commits) e nunca libera sem limite ([src/orchestrator/progress.ts](../src/orchestrator/progress.ts)). Cota gratuita esgotada **com** previsão não gera aprovação: a missão fica `PAUSED` com `waitReason`/`resumeAt`, e o job de `src/lib/llm-jobs.ts` (a cada 30 s) a retoma no horário.

Depois de decidida a última aprovação pendente, a missão vai para `PAUSED` e a API a retoma automaticamente.

### Entrega de código

```
 missão com repositório ─▶ MissionWorkspace (pasta própria + branch agenthub/missao-<id>-<slug>)
 executar tarefa ─▶ agente devolve <<<ARQUIVO>>> / <<<REMOVER>>> / COMMIT:
     └─ applyTaskOutput: checkPath (sem .., absoluto, .git, sensíveis) → varredura de segredos
        → grava no workspace → Commit (+ commit na branch no GitHub) → recalcula CodeChange
 tudo DONE ─▶ finishCode
     ├─ Vera: runChecks (comandos permitidos; real / simulado / "não executado") + revisão do diff
     ├─ ajustes ou teste falhando (até 3 rodadas) ─▶ tarefa F<n> para o Kai ─▶ volta ao loop
     ├─ portão de segurança (SecurityPort):
     │    startGate (ferramentas) → Rex (red_team) → recordRedTeam → Bia (triage) → applyTriage → finishGate
     │    crítico/alto aberto e rodada ≤ 3 ─▶ tarefa [segurança] F<n> para Kai (código) / Otto (infra)
     │                                        ─▶ markInFix ─▶ volta ao loop (Vera → portão = reteste)
     └─ aprovado ─▶ Atlas consolida ─▶ prepareDelivery (varredura, .zip/.patch só sem bloqueio,
                    texto do PR com o relatório de segurança) ─▶ aprovação MERGE ─▶ AWAITING_APPROVAL
 merge ─▶ gateStatus ao vivo (aceite de risco vencido volta a bloquear) ─▶ afterMerge ─▶ checagem de release
```

### Segurança (Red Team / Blue Team)

O motor fala com o portão só pela porta `SecurityPort` ([src/security/port.ts](../src/security/port.ts)); `PrismaSecurity` ([src/security/service.ts](../src/security/service.ts)) implementa com Prisma e as ferramentas, e os testes usam uma versão em memória.

- **Modelos:** `SecurityScan` (execução: tipo, gatilho, ferramentas, escopo, log, SBOM, custo), `SecurityFinding` (achado com impressão digital, severidade, CWE/CVSS, evidência mascarada, dono, prazo, tarefa de correção, retestes, aceite de risco com validade, histórico), `SecuritySchedule` (diário/semanal/mensal por projeto, `nextRunAt`, trava `lockedUntil`), `SecurityTarget` (alvo DNS/FQDN, IP ou URL com ambiente, autorização com validade, escopo, limites e referência de credencial), `SecurityTargetResolution` (histórico de DNS), `SecurityTargetAudit` (quem criou, editou, autorizou, testou e executou), `Company` (empresa do projeto), `SecurityReport` (PDF guardado com SHA-256) e `SecurityAlert` (aviso com `dedupeKey` única: sem repetir o mesmo aviso sem mudança). Ligados a missão, workspace (entrega), repositório e agentes (Rex/Bia via eventos e execuções; Kai/Otto como responsáveis). Tarefas e aprovações existentes são reaproveitadas (`Task` de correção, `Approval` `MERGE`/`SECURITY_FIX`).
- **Deduplicação e reteste:** a impressão digital ignora o número da linha. Achado de ferramenta que não aparece mais numa execução em que a ferramenta rodou vira `FIXED`; achado do Rex fecha só quando ele repete a exploração e ela não reproduz. Ainda presente no reteste: volta a `OPEN` e conta mais um reteste.
- **Execuções fora da missão** ([src/security/runner.ts](../src/security/runner.ts)): "Rodar agora", checagem de release e o agendador (iniciado em `src/instrumentation.ts`, 1 por processo, trava por agenda no banco). Teste regular com crítico/alto abre uma missão de correção que espera a aprovação `SECURITY_FIX`.
- **Ferramentas** ([src/security/scanners/](../src/security/scanners/)): embutidas sempre; Gitleaks, Semgrep, OSV-Scanner, Trivy, Hadolint e Checkov quando instaladas (senão aparecem como "não instaladas" no relatório); DAST direcionado ([targeted.ts](../src/security/scanners/targeted.ts)) só em alvos com autorização válida: normalização e política de endereços em [target.ts](../src/security/target.ts), conexão presa ao IP validado e limitador (req/s, concorrência, duração, parada) em [net.ts](../src/security/net.ts), fases gravadas em `SecurityScan.phases`. O relatório PDF é montado em [report-data.ts](../src/security/report-data.ts) e desenhado em [pdf.ts](../src/security/pdf.ts) (pdf-lib, sem navegador).

O motor conversa com a entrega só pela porta `CodeDeliveryPort` ([src/code/port.ts](../src/code/port.ts)). Em produção, `PrismaCodeDelivery` ([src/code/delivery.ts](../src/code/delivery.ts)) usa Prisma, o disco (`WorkspaceFS`) e a API REST do GitHub (`GitHubClient`, sem `git` na imagem e com o token só no cabeçalho). Nos testes, uma implementação em memória exercita o fluxo completo. O diff é gerado com Myers ([src/code/diff.ts](../src/code/diff.ts)); o `.zip` e a leitura do tarball usam só `zlib` do Node.

**Isolamento:**

- Caminhos são validados em dois níveis: na string (`checkPath`) e no disco (`resolveSafe`, que recusa caminho fora da raiz e qualquer link simbólico no meio).
- Os comandos rodam sem shell, com ambiente limpo, timeout, limite de saída e morte da árvore de processos.
- O preview é servido com CSP `sandbox` (origem opaca), por uma chave aleatória no caminho e sem cookies.

### Proteções contra loop e custo

- **Iterações**: uma iteração é uma onda (as tarefas prontas rodam em paralelo; cada uma custa em geral 2 chamadas: execução + revisão). `maxIterations` é definido por missão (padrão 12) e anda junto com o teto de chamadas (padrão 40, 15 por agente).
- **Falta de progresso** (antes do teto): a tarefa que entrega o mesmo texto ou recebe a mesma devolução duas vezes, `MISSION_NO_PROGRESS_WAVES` ondas seguidas (padrão 3) sem tarefa concluída, a Vera pedindo os mesmos ajustes em duas rodadas de código, ou o mesmo travamento depois de liberar tentativas pausam a missão com `NO_PROGRESS`.
- **Contexto**: saídas de tarefas anteriores, observações e entregas revisadas entram cortadas (começo e fim) no prompt, para não repetir milhares de tokens a cada chamada.
- **Tetos de uso**: chamadas (missão e por agente), tokens de entrada/saída e minutos de modelo, verificados antes de cada chamada; ao bater, pausa com aprovação `BUDGET`.
- **Custo e tokens**: verificados antes de cada onda. Uma onda já iniciada termina, então o gasto pode passar um pouco do limite; isso é proposital para não deixar tarefas pela metade.
- **Timeout por chamada**: `withTimeout` aborta o `AbortSignal` entregue ao provedor e registra um Run `TIMEOUT`.
- **Tentativas por tarefa**: `maxAttempts` (padrão 3) vale para falhas e devoluções da revisão.
- **Registro de cada tentativa**: um `Run` por chamada, com sucesso ou falha.
- **Execução única**: um mapa em processo impede dois motores na mesma missão.

### Camada de provedores de IA

```
engine.call(agente, purpose, validate) ── checa tetos da missão e por agente
   └─ RouterProvider.complete
        ├─ corta contexto (LLM_MAX_INPUT_CHARS) · cache de resposta idêntica
        ├─ candidatos: [pago do agente → só no perfil paid] + cadeia gratuita do agente
        │     pago bloqueado ─▶ LlmCall BLOCKED (nunca vira fallback)
        │     sem chave ─▶ SKIPPED · sensível + Gemini gratuito ─▶ BLOCKED · breaker aberto ─▶ SKIPPED
        ├─ fila do provedor (req/min + simultâneas) ─▶ adapter.chat
        │     429 com Retry-After ≤ 8 s ─▶ espera e repete · senão breaker "quota" ─▶ próximo
        │     5xx/timeout ─▶ backoff ─▶ breaker "down" ─▶ próximo
        │     401/403/404 ─▶ breaker "misconfigured" ─▶ ProviderDecisionError (sem fallback)
        │     saída inválida ─▶ 1 reparo no mesmo provedor ─▶ próximo
        └─ nada respondeu ─▶ QuotaExhaustedError(retryAt) ou ProviderDecisionError
engine: erros viram MissionPauseError ─▶ pauseMission (PAUSED com resumeAt, ou aprovação PROVIDER)
        tarefas em andamento voltam para TODO; a onda usa Promise.allSettled
```

Configuração efetiva = padrão do catálogo < variáveis de ambiente < tela (cache em memória recarregado a cada 30 s). `ALLOW_PAID_MODELS` só vem do ambiente. Cada passo grava um `LlmCall` (pelo `prismaCallLogger`) e atualiza `ProviderHealth`; mensagens de erro passam por `scrubSecrets`.

### Execução em segundo plano

As rotas da API põem a missão na fila persistente (`runInBackground` → `Mission.queuedAt`) e respondem na hora; o host que recebeu o pedido roda já se tiver vaga, senão qualquer worker (`src/cluster/worker.ts`, um laço por processo) pega da fila. As telas acompanham por polling (`router.refresh`).

Entre hosts (todos no mesmo PostgreSQL):

- `Store.claimMission` reivindica por compare-and-set com o relógio do banco (`now() AT TIME ZONE 'UTC'`, igual ao que o Prisma grava); `heartbeat` e `releaseMission` só valem para o dono atual, e o laço do orquestrador para na próxima onda se o dono mudou.
- O watchdog (`src/lib/recovery.ts`) devolve para a fila a missão cujo dono parou de dar sinal, até `MISSION_AUTO_RECOVERIES` vezes; tarefas `IN_PROGRESS` dela voltam para `TODO`.
- Missão com workspace só vai para um host que enxerga a pasta (`WorkspaceFS.exists`).
- Laços únicos (watchdog, agendador de segurança, fila de reanálise) e a reanálise de cada execução usam `ClusterLease` (`src/cluster/lease.ts`).
- O limite do MCP usa `RateCounter` (`src/cluster/rate.ts`); breakers e consumo do dia dos provedores são sincronizados de `ProviderHealth`/`LlmCall` a cada 30 s.
- Cada processo registra o sinal em `WorkerNode` (tela **Workers e fila**).

## Estendendo

- **Novo agente/departamento/ferramenta**: edite `prisma/seed-data.json` e rode o seed. O planejador recebe a equipe e as ferramentas dinamicamente.
- **Ferramenta real**: `registerToolExecutor(slug, fn)` em `src/tools/executor.ts` e `isMock=false` na linha da ferramenta.
- **Novo provedor**: implemente `LLMProvider` e registre-o em `src/providers/index.ts`.
- **Outra persistência**: implemente `Store`.
