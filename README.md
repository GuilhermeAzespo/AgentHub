# AgentHub

**AgentHub** é um orquestrador de agentes de IA organizado como uma **corporação**. Você é o dono/diretor e entrega uma **missão** ao **Atlas** (CEO / Orquestrador). Atlas e Sofia (Gerente de Projetos) montam o plano, delegam tarefas para os agentes especializados, acompanham a execução, Vera (QA) revisa cada entrega e Atlas consolida o resultado final. Ações sensíveis sempre passam pela sua aprovação, e tudo fica registrado: quem fez o quê, quando, com qual modelo, quantos tokens e quanto custou.

> **Estado atual (v0.3):** login real, escritório virtual em pixel art e agentes usando **modelos gratuitos de verdade** (Google Gemini, Groq e OpenRouter), com roteamento por agente, fallback só entre gratuitos, controle de cota e painel de **Performance**. Basta colar uma chave em **Provedores de IA**. Sem nenhuma chave, o AgentHub continua em **modo simulação** (`MockProvider`) e diz isso com uma faixa amarela e selos **SIMULADO**. As **ferramentas** dos agentes (enviar mensagem, pagamento etc.) continuam simuladas.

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
| Rex | Red Team / Segurança ofensiva | Segurança | varredura de segurança, ler docs (ataca e prova; não corrige código) |
| Bia | Blue Team / Segurança defensiva | Segurança | varredura de segurança, ler docs, gravar memória (triagem, correção, reteste) |

Os dados iniciais ficam em [prisma/seed-data.json](prisma/seed-data.json). Para adicionar agentes, departamentos ou ferramentas, edite esse arquivo e rode o seed de novo. Ele é idempotente: faz upsert por `slug` e não duplica nada.

## Como rodar

### Opção A: Docker Compose (app + Postgres)

```bash
# crie um .env com ADMIN_EMAIL e ADMIN_PASSWORD (veja .env.example)
docker compose up --build
# http://localhost:3000   ·   http://localhost:3000/api/health
```

### Opção B: Node local

Requisitos: Node 20+ e um PostgreSQL acessível.

```bash
npm install                      # também roda "prisma generate"
cp .env.example .env             # ajuste DATABASE_URL, ADMIN_EMAIL e ADMIN_PASSWORD
docker compose up -d db          # (opcional) só o Postgres
npm run db:deploy                # aplica as migrations
npm run db:seed                  # cria a equipe inicial e o administrador
npm run dev                      # http://localhost:3000
```

### Testes e verificação

```bash
npm test          # Vitest: orquestração, permissões, aprovações, limites, login, datas, escritório, segurança
npx vitest run tests/security.test.ts   # só o portão de segurança (Rex/Bia, aceite de risco, agenda)
npx vitest run tests/security-target.test.ts tests/security-report.test.ts   # alvos (DNS/IP/URL, bloqueios, escopo, limites, parada) e PDF
npm run typecheck
npm run build     # build de produção (standalone)
npx vitest run tests/mcp.test.ts   # MCP: chaves, escopos, Host/Origin, limites, auditoria sem segredos
npx vitest run tests/cluster.test.ts   # vários hosts: reivindicação, parada quando outro host assume, fila na tela
```

Testes com PostgreSQL real (banco **descartável** já migrado e com seed; ficam pulados sem a variável, e os arquivos rodam em sequência):

```bash
RECOVERY_TEST_DATABASE_URL=postgresql://... npx vitest run   # inclui tests/cluster.pg.test.ts: dois hosts ao mesmo tempo, queda e retomada, travas, limite comum
```

Teste de protocolo MCP de ponta a ponta (cliente oficial do SDK contra um servidor rodando; fica pulado sem as variáveis):

```bash
MCP_E2E_URL=http://127.0.0.1:3000 MCP_E2E_EMAIL=<admin> MCP_E2E_PASSWORD=<senha> \
MCP_E2E_DATABASE_URL=<mesma DATABASE_URL do servidor> npx vitest run tests/mcp.e2e.test.ts
```

## Estrutura do projeto

```
prisma/
  schema.prisma            modelo de dados (Agent, Department, Mission, Task, ...)
  migrations/              migrations SQL versionadas
  seed-data.json           equipe, departamentos, ferramentas e permissões iniciais
  seed.mjs                 seed idempotente (JS puro, roda dentro da imagem)
  password.mjs             hash de senha (scrypt), compartilhado pelo seed e pela app
src/
  middleware.ts            barreira de rotas: sem sessão → /login (páginas) ou 401 (API)
  auth/                    sessão (cookie httpOnly), guardas, limite de tentativas, redirect seguro
  office/                  escritório virtual: estado derivado, geometria isométrica, sprites, renderer
  domain/                  tipos e rótulos do domínio (sem dependência de banco)
  orchestrator/
    engine.ts              motor: planejar → delegar → executar → revisar → entregar
    policy.ts              regras de permissão por cargo e de aprovação humana
    guards.ts              limites de iterações/custo/tokens e timeout
    prompts.ts             prompts, parsing e validação do plano (zod, detecção de ciclos)
  providers/
    types.ts               interface LLMProvider e erros (cota, decisão, falha classificada)
    catalog.ts             provedores (Gemini, Groq, OpenRouter; Anthropic/OpenAI pagos, desligados)
    settings.ts            perfil (mock/free/paid), modelos, roteamento, tetos: padrão < ambiente < tela
    adapters.ts            HTTP compatível com OpenAI (+ Anthropic), classificação de erros, Retry-After
    control.ts             fila por provedor (req/min + simultâneas), breaker, cache, corte de contexto
    router.ts              RouterProvider: rota por agente, retry, reparo de saída, fallback gratuito
    mock.ts                MockProvider (simulação determinística)
    index.ts               fábrica pelo perfil efetivo
config/llm-routing.json    roteamento inicial por agente (a tela Provedores de IA sobrescreve)
  tools/executor.ts        executores de ferramentas (todos simulados nesta versão)
  code/                    entrega de código: workspace no disco, diff (Myers), .zip/.patch,
                           GitHub (REST), validação de caminhos, varredura de segredos,
                           comandos permitidos, entrega simulada
  security/                portão Red/Blue Team: scanners (embutidos e externos), Rex/Bia (IA),
                           achados com impressão digital e reteste, aceite de risco, agenda,
                           relatório; instrumentation.ts liga o agendador
  mcp/                     servidor MCP: chaves (hash) e escopos, Host/Origin/HTTPS, limites,
                           auditoria, ferramentas/recursos/prompts (rota em app/mcp/route.ts)
  cluster/                 vários hosts: fila de missões, worker, travas com prazo e limite comum
  persistence/
    store.ts               interface Store (porta de persistência)
    prisma-store.ts        implementação PostgreSQL/Prisma
    memory-store.ts        implementação em memória (testes)
  lib/                     consultas das telas e composição do runtime
  components/              UI (cards, organograma, ações)
    form/                  Select, DatePicker, DropdownMenu, Checkbox/RadioCard (componentes próprios)
    office/                cena do escritório (canvas), painel do agente, cards para telas pequenas
  app/
    (auth)/login           tela de login (pública)
    (app)/                 telas protegidas (layout chama requireUser)
    api/                   rotas HTTP
public/brand/              logo e ícone oficiais (recortados de Imagens/Logo.png)
tests/                     testes Vitest
docs/                      arquitetura, roadmap, deploy no Easypanel
Dockerfile, docker-entrypoint.sh, docker-compose.yml
```

## Telas

- **Login** (`/login`): e-mail e senha, mostrar/ocultar senha, "lembrar de mim". Todas as outras telas exigem sessão.
- **Escritório** (`/escritorio`, tela inicial após o login): escritório virtual em pixel art com uma sala por agente. Veja [Escritório virtual](#escritório-virtual).
- **Dashboard** (`/`): missões ativas, tarefas em andamento, agentes trabalhando, custo acumulado, aprovações pendentes e atividade recente.
- **Organograma** (`/equipe`): Atlas no topo, departamentos e agentes com status, ferramentas e tarefa atual.
- **Nova missão** (`/missoes/nova`): objetivo, contexto, prazo, limite de custo, máximo de iterações, autonomia e, para missões de desenvolvimento, repositório e branch base.
- **Detalhe da missão** (`/missoes/[id]`): plano, tarefas, linha do tempo, mensagens entre agentes, execuções e custos, aprovações e resultado final. Atualiza ao vivo enquanto roda. Missões com repositório ganham a aba **Entrega de código**.
- **Entregas** (`/entregas`): todas as entregas de código com status, missão, repositório, branch, testes e PR. Selo no menu quando há entrega em revisão ou aguardando você.
- **Repositórios** (`/repositorios`): conectar repositório do GitHub ou criar projeto novo, com a lista de comandos permitidos de teste/build. Com `GITHUB_TOKEN` configurado, os repositórios que o token enxerga aparecem numa lista com busca (e as branches para escolher a base); também dá para digitar `owner/repo` manualmente.
- **Quadro de tarefas** (`/tarefas`): kanban (a fazer, fazendo, em revisão, aguardando aprovação, concluído), com filtros por missão, status e responsável (ficam na URL).
- **Segurança** (`/seguranca`): painel do Red Team / Blue Team. Veja [Segurança: Rex e Bia](#segurança-rex-red-team-e-bia-blue-team).
- **Aprovações** (`/aprovacoes`): decisões pendentes com motivo, botões aprovar/recusar e histórico, mais os avisos de segurança que pedem atenção.
- **Atividade** (`/atividade`): log cronológico de todos os eventos.
- **Performance** (`/performance`): chamadas, sucesso, latência média e p95, tokens, retries, fallbacks e erros de cota por provedor/modelo, por agente e por missão; filtros, exportação e benchmark. Veja [Performance e benchmark](#performance-e-benchmark).
- **Provedores de IA** (`/configuracoes/ia`): perfil, chaves, modelo de cada agente, tetos e ritmo. Veja [Modelos gratuitos](#modelos-gratuitos-gemini-groq-e-openrouter).
- **Acesso MCP** (`/configuracoes/mcp`, só administrador): criar, listar, girar e revogar chaves MCP, auditoria recente e a ajuda "como conectar o Muse". Veja [Servidor MCP](#servidor-mcp-muse-e-outros-clientes).
- **Workers e fila** (`/configuracoes/workers`): hosts vivos, capacidade e ocupação, o que roda em cada um e a fila de missões. Veja [Vários hosts](#vários-hosts-divisão-automática-de-missões).

## Login e segurança

- **Primeiro acesso:** o seed cria o administrador a partir de `ADMIN_EMAIL` e `ADMIN_PASSWORD` (e `ADMIN_NAME`, opcional). Ele só cria se o e-mail ainda não existir e nunca troca a senha de um usuário existente. Não há senha fixa no código. Depois do primeiro login, remova `ADMIN_PASSWORD` do ambiente.
- **Senhas:** guardadas só como hash **scrypt** com salt aleatório ([prisma/password.mjs](prisma/password.mjs)); a comparação é em tempo constante.
- **Sessão:** token aleatório de 256 bits no cookie `ah_session` (`httpOnly`, `SameSite=Lax`, `Secure` quando a requisição chega por HTTPS). No banco fica apenas o hash SHA-256 do token. Sem "lembrar de mim", a sessão dura 12 h e o cookie morre ao fechar o navegador; com ele, dura 30 dias.
- **Rotas protegidas:** o `middleware` barra quem não tem cookie (páginas → `/login?next=…`, API → 401), e cada página e rota de API valida a sessão no banco. Depois do login, o usuário volta para a página que tentou abrir (só caminhos internos, contra open redirect).
- **Limite de tentativas:** 5 falhas em 15 minutos, por e-mail e por IP, bloqueiam o login até a janela passar (HTTP 429 com `Retry-After`). A mensagem de erro é sempre "E-mail ou senha incorretos.", exista o e-mail ou não, e o tempo de resposta é igualado.
- **Sair:** menu do usuário na barra lateral → "Sair" (apaga a sessão no banco e o cookie).
- Aprovações e cancelamentos registram o e-mail de quem decidiu.

## Escritório virtual

Em `/escritorio`, a corporação aparece como um escritório isométrico em pixel art (referência visual: [docs/referencia-escritorio-virtual-pixel.png](docs/referencia-escritorio-virtual-pixel.png)). O Atlas fica na sala central, de vidro, com telão; cada agente tem a sala do seu departamento (Sofia com kanban, Leo com telas de busca e mapa, Kai com `</>`, Mia com gráficos, Vera com checklist e escudo, Otto com terminal, servidores e engrenagens).

**A fonte da verdade são os dados do sistema.** Não existe estado paralelo da animação: `GET /api/office` lê agentes, missões, tarefas, aprovações e execuções do banco, e a função pura `deriveOffice` ([src/office/state.ts](src/office/state.ts)) traduz isso em estado visual:

| Estado visual | Vem de |
|---|---|
| trabalhando (digitando) | tarefa do agente `IN_PROGRESS` (Atlas: missão ativa; Sofia: missão em planejamento) |
| revisando | revisor de uma tarefa `IN_REVIEW` |
| em revisão | dono de uma tarefa `IN_REVIEW` esperando o revisor |
| aguardando aprovação | aprovação `PENDING` ligada à tarefa do agente (balão com link "decidir agora") |
| erro / bloqueado | tarefa `FAILED`/`BLOCKED`, ou agente com status de erro |
| concluído | tarefa `DONE` nos últimos 20 s |
| ocioso | nada do acima |

As linhas ciano/violeta entre as salas e o Atlas mostram delegação, revisão, aprovação e entrega, com pacotes animados. Acima da cena, uma faixa compacta mostra quem está trabalhando agora, as missões ativas, as aprovações pendentes e o custo do dia (no fuso `APP_TIMEZONE`); a missão em andamento aparece numa linha discreta sob o título.

**A cena mostra pouco texto, de propósito:**

- **Plaquinha:** só o nome numa pílula com a bolinha de status. Cargo, tarefa e progresso aparecem num tooltip ao passar o mouse ou focar pelo teclado, e o painel completo abre ao clicar. Em telas menores (escala 2×), fica só a bolinha; o nome aparece no hover ou quando o agente é selecionado.
- **Balão:** só quando há algo relevante: trabalhando ou revisando (título curto da tarefa e barra de progresso), aguardando aprovação (com link "decidir"), erro/bloqueio e concluído (some após ~20 s). Agentes ociosos não têm balão.
- **Legenda das linhas:** aparece sozinha quando há linhas ativas; sem fluxos, fica atrás do botão "Legenda".
- **Relógio da fase e selo SIMULAÇÃO:** pequenos, no canto superior da cena.

Clicar numa sala ou na plaquinha abre um painel com tarefa atual, ferramentas, atividades e mensagens.

### Ciclo de dia, tarde e noite

O escritório acompanha o **relógio do seu computador** (hora e fuso do navegador, nunca do servidor). A hora é conferida a cada virada de minuto e quando você volta para a aba. No topo da cena, um relógio mostra a hora, o ícone (sol, sol baixo ou lua) e o nome da fase.

| Fase | Horário | Visual |
|---|---|---|
| Amanhecer | 05h30–07h00 | céu rosa/laranja, sol nascendo atrás da cidade, luminárias apagando |
| Manhã | 07h00–12h00 | céu azul, nuvens passando, luz natural forte, sombras curtas, café fumegando para quem está ocioso |
| Tarde | 12h00–17h30 | luz dourada, sol descendo, sombras mais longas |
| Entardecer | 17h30–19h00 | céu laranja → rosa → violeta, luminárias acendendo uma a uma, janelas da cidade acendendo |
| Noite | 19h00–05h30 | o visual original: céu escuro, estrelas, lua, cidade acesa, luminárias e telas como luz principal; "Zzz" discreto para quem está ocioso |

A transição é **contínua**: [src/office/daycycle.ts](src/office/daycycle.ts) define pontos de referência ao longo das 24 h (cores do céu, cor e força da luz ambiente, estrelas, nuvens, janelas, luminárias e luz natural) e interpola linearmente para o minuto atual. Sol e lua andam em arco entre o nascer e o pôr. **Não há véu claro sobre o escritório:** a luz do dia aparece no céu, nas janelas, numa névoa de distância aplicada só aos prédios da cidade e em luz localizada nas salas (borda iluminada no topo das paredes, faixas de sol no piso em modo de mistura aditiva, sombras de mesa e personagem). Sobre o interior vai no máximo uma correção de cor de 6% (`MAX_GRADE`), então piso azul-marinho, madeira, plantas e telas mantêm contraste e saturação em qualquer hora. À noite essa correção é zero e o visual é o original. Nada disso altera status, tarefas ou regras dos agentes.

**Testar uma fase sem esperar o relógio:** acrescente `?hora=HH:MM` à URL, por exemplo:

- `/escritorio?hora=08:00` (manhã)
- `/escritorio?hora=15:30` (tarde)
- `/escritorio?hora=18:15` (entardecer)
- `/escritorio?hora=22:00` (noite)
- `/escritorio?hora=06:15` (amanhecer)

Com o parâmetro, o relógio mostra a marca **hora simulada**. Ele só muda o visual daquela aba (não grava nada) e funciona também em produção. Sem o parâmetro, vale sempre o relógio real.

**Personagens circulando:** quem está ocioso levanta depois de um tempo e vai ao café, ao sofá, ao jardim, à estante, ao quadro, às plantas, à borda da plataforma ("janela") ou conversa com um colega; cada um tem preferências (Kai vive no café, Leo na estante, Otto nas plantas, Atlas faz a ronda). Quem trabalha nunca sai da cadeira; ao chegar uma tarefa, quem está fora volta andando (apressado), senta e digita. Aguardando aprovação ou com erro: em pé ao lado da própria mesa, com o alerta. À noite a circulação cai bastante. Tudo isso é **só visual**: derivado do status real, nada é salvo e nada altera tarefas. Com `prefers-reduced-motion`, todos ficam sentados.

- Ajustar tempos e preferências: [src/office/life-config.ts](src/office/life-config.ts) (`PERSONALITY`, `PHASE_RHYTHM`, `ACTIVITY_DURATION`, `WALK_SPEED`, `CALLED_BACK_PACE`).
- Ajustar móveis, colisão e destinos: [src/office/scene-config.ts](src/office/scene-config.ts) (as mesmas caixas servem para colisão e desenho).
- Ver a grade de caminhada: `/escritorio?grade=1` (vermelho = bloqueado; âmbar = trecho escondido atrás de parede, evitado nas rotas).

Detalhes técnicos: Canvas 2D em resolução lógica de 360×236, ampliado em escala inteira com `image-rendering: pixelated`; sprites gerados a partir de mapas de pixels parametrizados (cabelo, roupa, acessório), então um novo agente ganha um personagem automaticamente. Um único relógio de ~12 fps pausa quando a aba fica oculta ou a cena sai da tela; com `prefers-reduced-motion`, a cena fica estática (sem nuvens nem estrelas piscando), mas a fase do dia continua correta. Balões e plaquinhas são posicionados por uma função pura ([src/office/labels.ts](src/office/labels.ts)) que evita sobreposição entre eles, sobre os personagens e sobre as mesas (testado nas escalas 2×, 3× e 4×). Os textos são HTML por cima do canvas (leitores de tela e zoom funcionam). Em telas estreitas, a cena vira uma lista de cards. Enquanto o provedor for o mock, o escritório exibe o selo **SIMULAÇÃO**.

## Estado real das missões (worker, heartbeat e reconciliação)

O que a tela mostra vem de uma fonte única ([src/domain/lifecycle.ts](src/domain/lifecycle.ts)), calculada a partir do estado real: status no banco, aprovação pendente, sinal de vida do worker e conteúdo da entrega.

- **Reivindicação idempotente:** uma tarefa só passa de "A fazer" para "Fazendo" por compare-and-set, que grava quem pegou (`claimedBy`) e quando. Um segundo worker nunca executa a mesma tarefa.
- **Heartbeat:** enquanto roda, o worker dá sinal a cada 15 s (missão e tarefas), no relógio do banco. O sinal só vale para o dono atual: um worker nunca "rouba de volta" uma missão que outro host assumiu.
- **Reconciliação no boot e watchdog:** ao subir e depois a cada minuto, uma missão "executando" sem sinal vira **Interrompida** (reinício) ou **Travada** (sem sinal), com o host, o motivo e a última etapa. As tarefas que estavam "Fazendo" voltam para a fila. Dentro do limite de retomadas automáticas, ela volta sozinha para a fila e outro worker continua (veja abaixo). Tarefas e aprovações abertas de missões já encerradas são fechadas com o motivo. Nada é apagado: tudo fica em eventos.
- **Limites e falta de progresso:** uma iteração é uma onda de tarefas em paralelo (em geral 2 chamadas por tarefa). Os padrões são conservadores (12 iterações, 40 chamadas, 15 por agente) e aparecem na criação da missão. Se a missão andar em círculo (mesma entrega, mesma devolução, mesmos ajustes pedidos, várias iterações sem concluir nada) ela pausa **antes** do teto. Cada aprovação de limite diz exatamente o que libera ("+5 iterações e até +10 chamadas"), mostra o trabalho feito até ali e oferece encerrar mantendo o parcial. Nunca é ilimitado.
- **Ações:** **Retomar**, **Cancelar** e **Reenfileirar** (tarefas com falha voltam para a fila) aparecem na missão e em Entregas, conforme o estado.
- **Entregas:** mostram o estado real, o próximo passo, a última atividade e **o que falta** para concluir: arquivos, commits, testes/build (ou o motivo de não rodarem), revisão da Vera, portão de segurança, PR (ou o motivo) e sua aprovação.

## Vários hosts (divisão automática de missões)

Dá para rodar o AgentHub em mais de um host (réplicas no Easypanel, outra máquina) usando o **mesmo PostgreSQL**. Não há nada para ligar: cada host com o worker ativo pega missões de uma fila comum.

- **Fila:** "Iniciar", "Retomar", aprovações e a retomada por cota põem a missão na fila (`Mission.queuedAt`). O host que recebeu o clique roda na hora se tiver vaga; senão, qualquer outro worker pega em até `MISSION_QUEUE_POLL_MS` (5 s), em ordem de chegada, até `MISSION_WORKER_CONCURRENCY` missões por host.
- **Nunca duas vezes:** pegar a missão é uma reivindicação atômica no banco (compare-and-set com o relógio do PostgreSQL, em UTC). Dois hosts clicando "Retomar" ao mesmo tempo: um pega, o outro desiste. Pausar tira da fila.
- **Queda de host:** sem sinal por `MISSION_STALL_MINUTES`, o watchdog põe a missão de volta na fila e outro worker continua de onde parou, até `MISSION_AUTO_RECOVERIES` vezes por missão (padrão 2). Passou disso, ela pausa e espera você. Retomar ou aprovar zera a contagem.
- **Arquivos do código:** missão com workspace só vai para um host que enxerga a pasta dela. Monte **o mesmo volume** em `WORKSPACE_ROOT` em todos os hosts para qualquer um pegar qualquer missão; sem isso, a missão espera o host que a criou (a tela avisa).
- **Um host por vez:** watchdog, agendador de segurança e fila de reanálise do Rex/Bia usam travas com prazo no banco (`ClusterLease`). Se o host que segura cair, a trava vence e outro assume. A reanálise de uma execução também é travada (o botão em um host e a fila em outro não rodam juntos).
- **Estado comum:** o limite por minuto do MCP é contado no banco (vale para todos os hosts juntos); bloqueios de provedor por cota/queda e o consumo do dia são sincronizados a cada 30 s.
- **Host só de interface:** `MISSION_WORKER_ENABLED=false` faz o host atender a tela e a API sem rodar missões.
- **Tela:** **Workers e fila** mostra os hosts vivos, capacidade, ocupação, último sinal, o que está rodando em cada um e a fila (com o motivo de espera). A missão mostra em que host está rodando; o `agenthub_system_status` do MCP também traz os workers.

## Entrega de código

Missões de desenvolvimento entregam **código revisável**, não só texto. Ao criar a missão, escolha um repositório (GitHub ou projeto novo) e a branch base.

**Fluxo**

1. O AgentHub cria o **workspace isolado** da missão (pasta própria em `WORKSPACE_ROOT`) e a branch `agenthub/missao-<id>-<slug>`. A equipe nunca escreve na branch base.
2. Atlas e Sofia planejam tarefas de desenvolvimento. Cada agente devolve arquivos num formato fixo (`<<<ARQUIVO caminho>>> … <<<FIM>>>`, `<<<REMOVER caminho>>>`, `COMMIT: mensagem`). O AgentHub valida e grava os arquivos e registra um **commit por tarefa**, com o agente como autor. No GitHub, o commit vai para a branch da missão.
3. Kai escreve o código, Mia dados/scripts, Leo pesquisa e referências, Sofia o plano, Otto build/preview. Vera revisa cada tarefa.
4. Com tudo pronto, a **Vera roda os comandos permitidos** (lint, testes, build) e revisa o diff completo. Ela registra o parecer: pontos aprovados, riscos e ajustes pedidos.
   - Se pedir ajustes, ou se algum teste falhar, a entrega volta **automaticamente** para o Kai como tarefa `F1`, `F2`… com os comentários.
   - O limite é de 3 rodadas. Depois disso, a decisão é sua, com os riscos à vista.
5. Com o código aprovado, o fechamento acontece em três passos:
   - Atlas consolida o resumo.
   - O AgentHub roda a **varredura de segredos** e gera os artefatos `.zip` e `.patch`.
   - Atlas escreve o título e a descrição do **pull request** e pede a **sua aprovação** (tipo `MERGE`).
6. Você decide na aba **Entrega de código**:
   - **Aprovar e mesclar.** Faz o merge do PR no GitHub. Num projeto novo, incorpora a entrega como base das próximas missões.
   - **Pedir ajustes.** O comentário vira tarefa do Kai, e a entrega volta para a Vera e depois para você.
   - **Rejeitar entrega.** A missão é encerrada sem merge.

   Ficam registrados quem decidiu, quando e o comentário. O merge só acontece com os testes passando ou com o seu **aceite explícito do risco**, que também fica registrado.

**Aba “Entrega de código”** (sub-abas, para não despejar tudo numa tela):

| Sub-aba | O que mostra |
|---|---|
| Resumo | Pedido, o que foi feito, agentes, branch, status, custo, parecer da Vera e os botões de decisão. |
| Arquivos e diff | Lista com tipo (novo, modificado, removido), +/− e autor. Diff com realce de sintaxe e linhas numeradas, em modo unificado ou lado a lado. |
| Código | Árvore de arquivos do workspace, somente leitura. |
| Commits | Hash curto, mensagem, agente e horário. Cada commit abre o próprio diff. |
| Testes e build | Comando, status, duração e resumo, com o log completo. As falhas ficam em destaque. |
| Preview | Quando há página estática (`index.html`, `public/` ou `dist/`). Sem preview, a aba diz isso claramente. |
| Artefatos | Download do `.zip` e do `.patch`, com tamanho e sha256. |
| Pull request | Botão para abrir o PR, número, link, status e checks do GitHub. Sem GitHub, o PR aparece como indisponível, com o motivo. |

**Segurança**

- O token do GitHub fica só no servidor (`GITHUB_TOKEN`): nunca no navegador, no banco ou na tela.
- Os caminhos passam por validação: sem `..`, sem caminho absoluto, sem `.git`, sem `node_modules` e sem links simbólicos.
- Arquivos sensíveis são bloqueados: `.env*` (exceto `.env.example`), `Github`, chaves, certificados e credenciais.
- Arquivos com cara de segredo são recusados na hora da escrita, e a entrega passa por mais uma varredura antes de gerar os artefatos.
- Os comandos de teste e build saem só da lista do repositório. Rodam sem shell, com timeout, limite de saída e ambiente limpo, e a execução real fica desligada por padrão (veja [docs/deploy-easypanel.md](docs/deploy-easypanel.md#execução-de-testes-e-build)).
- O preview roda num iframe com CSP `sandbox` (origem opaca): sem cookies do AgentHub, sem acesso à API e sem rede externa.

**Sem GitHub configurado**, tudo continua funcionando localmente: diff, commits, testes, `.zip`, `.patch` e aprovação. O PR aparece como indisponível, com o motivo.

**No escritório virtual**, um selo discreto (⧉) aparece na plaquinha do Atlas e da Vera quando há entrega em revisão ou aguardando você.

**Modo simulação:** em `/entregas`, o botão **Gerar entrega de exemplo** cria uma missão “Landing page de lançamento” num projeto de exemplo. Os agentes entregam:

- uma página estática com formulário;
- a validação, com 4 testes em `node --test`;
- um script de métricas;
- os scripts de lint e build.

A Vera devolve a 1ª versão do Kai, ele acrescenta os testes, e os comandos aparecem como passando (marcados SIMULADO). O preview e os downloads são reais. É um projeto de verdade: com `WORKSPACE_EXEC_ENABLED=true`, os comandos rodam de fato, e o teste automatizado `tests/code-delivery.test.ts` faz isso.

## Segurança: Rex (Red Team) e Bia (Blue Team)

**Rex** ataca e prova (não corrige código). **Bia** faz a triagem, define a correção e o hardening, escreve o teste de regressão e valida o reteste; ela trabalha com o **Kai** (código) e o **Otto** (infra). A **Vera** continua como QA funcional.

**Portão obrigatório antes da entrega** (toda missão com repositório):

1. Kai termina → Vera revisa (testes, build, diff).
2. **Varreduras automáticas:** segredos, SAST (com regras de prompt injection), dependências + licenças + **SBOM CycloneDX**, container/IaC/CI. Usa Gitleaks, Semgrep, OSV-Scanner, Trivy, Hadolint e Checkov **se estiverem instalados**; as verificações embutidas do AgentHub rodam sempre. O relatório diz exatamente o que rodou e o que não está instalado.
3. **Rex ataca** o diff no workspace isolado/preview: autenticação/sessão, IDOR, injeção, XSS, CSRF, SSRF, upload, path traversal, rate limit, headers, exposição de dados e prompt injection (exfiltrar segredos, sair do workspace, agir sem aprovação). Provas de conceito seguras e evidência mascarada.
4. **Bia faz a triagem:** confirma ou descarta (falso positivo sempre com justificativa), severidade com CWE/CVSS, correção, prazo e responsável. Crítico/alto vira tarefa `[segurança]` para o Kai (código) ou o Otto (infra).
5. **Correção → reteste:** a Vera revisa de novo, as varreduras rodam de novo e o Rex repete a mesma exploração. Um achado só fecha com o reteste passando. Até 3 rodadas automáticas.
6. Só então a entrega chega a você, com o **relatório de segurança** (aba **Segurança** da entrega, no PR e na aprovação).

**Regra do portão**

- Achado **crítico ou alto aberto bloqueia** merge, download dos artefatos, abertura do PR e deploy.
- Destrava com **correção + reteste aprovado**, ou com **aceite de risco explícito**: justificativa (mín. 10 caracteres) e data de expiração (máx. 90 dias), registrados com seu e-mail. **Depois da data, o bloqueio volta sozinho** (e gera um aviso).
- **Médio e baixo** seguem com tarefa e prazo de correção visíveis na entrega (padrão: médio 14 dias, baixo 30).

**Achados sem duplicata e falso positivo com justificativa**

- **Impressão digital estável:** regra + projeto/alvo + arquivo/rota normalizado + identificador. O número da linha, os ids de rota e a query string não entram. Os achados do Rex usam CWE + local normalizado, porque o título muda a cada rodada. Quando a mesma falha reaparece, o achado existente ganha "visto N vezes / última vez" e não vira uma linha nova.
- **Reconciliação no boot** (idempotente): duplicados antigos são mesclados ao achado original (status *Duplicado*, com histórico) e avisos repetidos são encerrados.
- **Avisos:** um por falha (projeto + impressão digital). Em Aprovações, avisos iguais viram um cartão com "N ocorrências". "Marcar como visto" só encerra o aviso. A lista **Críticos/altos ainda abertos** vem dos achados, então só sai dela o que foi corrigido com reteste, o falso positivo justificado ou o risco aceito com prazo.
- **Falso positivo:** quando você ou a Bia marcam um falso positivo, nasce uma **supressão** por impressão digital, com motivo, responsável e validade (180 dias). Ela vale para as próximas checagens e para outras entregas do projeto. Vencida ou revogada (reabrir o achado revoga), a falha volta a contar e a bloquear.
- **Regras de contexto da Bia:** linha que define a regra do próprio scanner, código de teste/fixture (nunca para segredos) e placeholder em arquivo modelo (`.env.example` com `localhost`, `changeme`, usuário = senha). Esses achados ficam registrados como falso positivo justificado; não somem.
- **Mesmos números em todo lugar:** painel, PDF e recomendações contam os achados ativos do projeto, um por impressão digital. Críticos/altos de entregas em andamento aparecem à parte, porque bloqueiam a entrega e não o score. O PDF tem a seção "Como os números foram contados", com duplicados mesclados, reincidências, falsos positivos e riscos aceitos.
- **TLS:** a verificação de certificado fica sempre ligada. Com certificado inválido, o AgentHub só lê os cabeçalhos para registrar o problema e **nunca envia a credencial de teste** por uma conexão sem verificação.

**Testes regulares** (por projeto, fuso America/Sao_Paulo, editáveis em **Segurança → Testes regulares**):

| Frequência | Padrão | O que roda |
|---|---|---|
| Por entrega/PR | sempre | o portão completo acima |
| Diário | todo dia às 03:00 | segredos, dependências novas vulneráveis e licenças; crítico abre uma missão de correção (esperando sua aprovação) e avisa |
| Semanal | domingo às 04:00 | checagem rápida no alvo da agenda: DNS, TLS, headers, cookies e superfície exposta |
| Mensal | dia 1 às 05:00 | exercício mais profundo do Rex + relatório e plano de correção da Bia |
| Por release | depois de cada merge | checagem final (e reteste do que a missão corrigiu) |

Cada agenda aponta para um **alvo** (seletor na própria agenda). Sem alvo, só a parte de código roda. Se a autorização do alvo vencer, ou se o alvo for desativado ou mudar de host, a agenda **pausa**, avisa e mostra o motivo. Ela volta sozinha quando a autorização é registrada de novo.

**Alvos** (`/seguranca/alvos`): o que pode ser testado, por projeto e empresa.

- **Tipos:** DNS/FQDN (com ou sem `https://`; o caminho é tirado do DNS), IP (IPv4 ou IPv6, um por vez) ou URL completa. O formulário mostra a **URL final** antes de salvar: minúsculas, sem ponto final, IDN em punycode, IPv6 canônico, sem `?query`.
- **Recusados:** texto livre, espaços, curingas `*`, listas, faixas CIDR (`/24`), intervalos de IP, `usuário:senha@` e esquemas que não sejam http/https.
- **Cadastro:** ambiente (produção, homologação, desenvolvimento, interno), responsável e **autorização**: quem autorizou, data e validade (máx. 365 dias). Sem autorização válida, **nenhum teste dinâmico roda**.
- **Escopo:** passivo, DAST seguro, autenticado, portas; caminhos incluídos/excluídos; subdomínios.
- **Limites:** req/s, concorrência, janela de horário (Brasília) e duração máxima.
- **Credencial de teste:** só o **nome** de uma variável do servidor, `SECURITY_CRED_<NOME>`. O valor nunca aparece na tela, no log ou no relatório.
- **Bloqueios de rede:** metadados de nuvem (`169.254.169.254`, `metadata.google.internal`…), loopback, multicast e faixas de documentação são **sempre** bloqueados. Rede privada, CGNAT e link-local só com ambiente **Interno**, autorização reforçada (documento descrito) e **confirmação de um administrador**.
- **Testar conexão:** resolve o DNS, mostra os IPs e a classe de cada um, verifica TLS e faz **uma** requisição GET identificada.
- **Histórico e auditoria:** o **histórico de DNS** avisa quando os IPs mudam muito. A **auditoria** registra quem criou, editou, autorizou, testou, iniciou e interrompeu.
- **Arquivar** nunca apaga histórico.

**Simulação isolada**

- Só domínios reservados (`.test`, `.example`, `.invalid`) são alvos de exemplo. Eles são **sempre** simulados e nunca recebem tráfego real.
- Em modo simulação (sem provedor de IA real), um **alvo real não é simulado nem testado**: as fases dinâmicas ficam de fora, com o motivo, e só o código roda. Nenhum achado "de mentira" sai em nome de um sistema de verdade.
- O projeto de exemplo só aceita alvos de exemplo. Se houver um alvo real dentro dele (ex.: `financas.azespo.com.br`), o boot o move para um projeto próprio (**Finanças (Azespo)**, empresa **Azespo**). Vão junto a autorização, as agendas com a última execução, as execuções, os achados do alvo, os avisos, o histórico de DNS e a auditoria. Achados simulados atribuídos ao alvo real são descartados com justificativa. A operação é idempotente.

**Dados do alvo, de uma fonte só:** o card do painel, a lista de alvos, a confirmação da checagem e o relatório usam a mesma visão do alvo (URL, IPs, horário e origem da resolução, autorização e empresa). O "alvo atual" segue a mesma regra no painel, no portão e nas agendas. A confirmação da checagem consulta só o DNS e registra os IPs com o horário, que passam a aparecer no card. Projeto sem empresa mostra **Informar empresa** ali mesmo.

**Checagem direcionada:** o botão **Rodar checagem** (por projeto ou no alvo) abre uma confirmação com:

- empresa/projeto, alvo, IPs resolvidos agora, ambiente e validade da autorização;
- o **perfil**: Rápida, Completa, Release ou Somente código/repositório;
- a lista do que vai rodar, os limites e o que bloqueia.

Durante a execução, a tela mostra o progresso **por fase** ("Resolvendo DNS", "Verificando TLS e headers", "Mapeando superfície exposta", "Triagem da Bia", "Gerando relatório"…) e tem o botão **Interromper checagem**.

O tráfego:

- usa o User-Agent `AgentHub-Security/1.0`;
- conecta no IP já validado (DNS resolvido uma vez, sem rebinding);
- respeita escopo, req/s, concorrência, janela e duração;
- **não segue** redirecionamento para outro domínio: ele vira um achado informativo.

Cada achado guarda o alvo (host, IP, porta, caminho e fase), com a evidência mascarada.

**Relatório em PDF:** é gerado no servidor, sem navegador, ao fim de cada checagem.

- **Onde baixar:** botão **Baixar relatório em PDF** na execução, no histórico, no painel e na aba Segurança da entrega. Execuções antigas geram o PDF na hora e podem ser **regeneradas**.
- **Conteúdo** (no modelo aprovado): capa com score e status, identificação, recomendações prioritárias, resumo executivo, distribuição por severidade, escopo e método, plano de ação, todas as falhas por escrito, conclusão da Bia e apêndice com rotina e alvos.
- **Armazenamento:** cada versão fica guardada com **SHA-256** e data, com o nome `relatorio-seguranca-<empresa>-<alvo>-<data>.pdf`.
- **Simulação:** relatórios de simulação levam SIMULAÇÃO no nome e em todas as páginas.
- **Modelo de referência:** [docs/relatorio-seguranca-red-blue-team-exemplo.pdf](docs/relatorio-seguranca-red-blue-team-exemplo.pdf).

**Painel `/seguranca`:** cada projeto mostra:

- empresa, **alvo atual** (com o estado da autorização), última execução e **o que bloqueia**;
- as **3 recomendações mais urgentes**, score, abertos por severidade e tendência;
- as agendas com alvo e motivo de pausa, e o botão do PDF.

Também há avisos, lista de achados com filtros (projeto, severidade, status, responsável) e detalhe do achado: alvo testado, evidência mascarada, impacto, recomendação e **critério de reteste** da Bia, prazo e histórico. Cada execução mostra alvo, fases, ferramentas, duração, escopo e log, e exporta **PDF**, **Markdown** e o **SBOM**.

**Avisos:** achado crítico/alto novo, teste regular bloqueado ou com erro e aceite de risco vencido criam um aviso no app (selo no menu **Segurança** e bloco em **Aprovações**), sem repetir o aviso do mesmo achado enquanto nada mudar.

**No escritório**, Rex e Bia ficam numa ala de Segurança anexa à direita, lado a lado (lado vermelho e lado azul, discretos). Rex tem o quadro de ameaças e prefere o café; Bia tem o painel de monitoramento e prefere a janela. Durante uma varredura os dois ficam sentados, com a tela e o quadro em atividade.

**Isolamento:** as ferramentas rodam sem shell, com ambiente limpo (nenhuma variável/segredo do AgentHub), timeout e limite de saída; o teste dinâmico só acessa **alvos cadastrados com autorização válida**, dentro do escopo e dos limites, nunca sites de terceiros, e cada execução é registrada. Detalhes, variáveis e o serviço `worker` opcional: [docs/deploy-easypanel.md](docs/deploy-easypanel.md#segurança-rex-red-team-e-bia-blue-team).

**Modo simulação:** a entrega de exemplo passa pelo ciclo completo. O Rex encontra um **XSS alto** real no código de exemplo, a Bia confirma, o Kai corrige (com teste de regressão) e o reteste fecha o achado; um **médio** (CSP ausente no preview) fica agendado para o Otto; e um segredo de documentação é descartado pela Bia como **falso positivo**. Tudo marcado como SIMULAÇÃO.

## Componentes de formulário

Nenhum `<select>` ou `<input type="date">` nativo: [src/components/form/](src/components/form/) tem `Select`, `DatePicker` (pt-BR, `dd/mm/aaaa`, hoje e selecionado destacados, Limpar/Hoje, mín./máx.), `DropdownMenu`, `Checkbox` e `RadioCard`. Todos funcionam pelo teclado, seguem os padrões ARIA (combobox/listbox, grid, menu), abrem num portal que vira para cima quando falta espaço e fecham com Esc ou clique fora. Os valores continuam os mesmos para o formulário (input oculto com o `name`; datas em `yyyy-mm-dd`).

## API

Todas as rotas exigem sessão, exceto `/api/health`, `/api/auth/login` e `/api/preview/:chave/*` (preview isolado, acessado pela chave aleatória do workspace).

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/health` | status do serviço e do banco (`?strict=1` devolve 503 se o banco cair) |
| POST | `/api/auth/login` | `{ email, password, remember?, next? }` → cookie de sessão |
| POST | `/api/auth/logout` | encerra a sessão |
| GET | `/api/office` | estado do escritório virtual (derivado dos dados reais) |
| POST | `/api/missions` | cria a missão (e inicia, por padrão) |
| POST | `/api/missions/:id/run` | inicia ou retoma |
| POST | `/api/missions/:id/cancel` | cancela |
| POST | `/api/approvals/:id` | `{ "decision": "APPROVED" \| "REJECTED", "note"?: string }` |
| POST | `/api/repositories` | conecta repositório do GitHub ou cria projeto novo (com comandos permitidos) |
| PATCH/DELETE | `/api/repositories/:id` | atualiza comandos / remove (se nenhuma missão usa) |
| GET | `/api/github/repos` | repositórios que o `GITHUB_TOKEN` enxerga (marca os já conectados); o token não sai do servidor |
| GET | `/api/github/branches?owner=&repo=` | branches de um repositório, para escolher a base |
| POST | `/api/deliveries/:id/decision` | `{ "action": "merge" \| "changes" \| "reject", "note"?, "acceptRisk"? }` |
| POST | `/api/deliveries/:id/pull-request` | `{ "action": "open" \| "refresh" }` (abre o PR ou atualiza status e checks) |
| GET | `/api/deliveries/:id/artifacts/zip\|patch` | download dos artefatos |
| GET | `/api/deliveries/:id/file?path=` | conteúdo de um arquivo do workspace (somente leitura) |
| GET | `/api/deliveries/:id/tests/:runId` | log completo de um comando |
| POST | `/api/deliveries/demo` | modo simulação: cria e roda a entrega de exemplo |
| POST | `/api/security/scans` | `{ "repositoryId" \| "workspaceId", "kind"?, "profile"?: "quick" \| "full" \| "release" \| "code", "targetId"? }`: roda a checagem em segundo plano e devolve `scanId` (perfis dinâmicos exigem alvo com autorização válida) |
| POST | `/api/security/scans/:id/stop` | interrompe a execução |
| GET | `/api/security/scans/:id/report.pdf\|report.md\|sbom.json` | relatório em PDF (gera se faltar; `?ver=1` abre no navegador; header `X-Report-SHA256`) / Markdown / SBOM CycloneDX |
| POST | `/api/security/scans/:id/report` | gera o PDF de novo (nova versão com hash) |
| POST | `/api/security/findings/:id` | `{ "action": "accept_risk", "justification", "until": "AAAA-MM-DD" }`, `{ "action": "false_positive", "justification" }` ou `{ "action": "reopen" }` |
| PATCH | `/api/security/schedules/:id` | `{ enabled?, hour?, minute?, weekday?, monthDay?, targetId? }` |
| POST | `/api/security/targets` | cadastra alvo (`kind`: `FQDN` \| `IP` \| `URL`, `value`, ambiente, escopo, limites, `credentialRef`, `authorization`?) |
| PATCH/DELETE | `/api/security/targets/:id` | edita (mudar host/porta zera a autorização) ou liga/desliga / arquiva (sem apagar histórico) |
| POST | `/api/security/targets/:id/authorize` | `{ authorizedBy, authorizedAt, expiresAt, note? }` ou, admin, `{ "confirmInternal": true }` |
| POST | `/api/security/targets/:id/check` | Testar conexão (DNS, IPs, TLS, 1 requisição) |
| GET | `/api/security/targets/:id/preflight` | dados da tela de confirmação |
| POST | `/api/security/targets/demo` | modo simulação: alvo de exemplo `app.exemplo.test` |
| POST | `/api/security/alerts/:id` | marca aviso como visto (`all` = todos) |
| POST | `/api/llm/settings` | (admin) perfil, modelos, roteamento, tetos, ritmo, orçamento e preços; nunca recebe nem devolve chaves |
| POST/DELETE | `/api/llm/keys` | (admin) `{ provider, key }` salva cifrada / `{ provider }` remove; a resposta nunca contém a chave |
| POST | `/api/llm/test` | (admin) `{ provider }`: teste de conexão (consome 1 requisição da cota) |
| POST | `/api/llm/paid` | (admin) `{ action: "approve", confirm: "ATIVAR PAGO" }` ou `{ action: "revoke" }`; 409 se `ALLOW_PAID_MODELS=false` |
| POST / GET | `/api/llm/benchmark` | (admin) inicia o benchmark / `?id=` baixa o relatório .md |
| GET | `/api/performance/export?format=md\|csv&periodo=24h\|7d\|30d&missao=&agente=` | exportação do painel Performance |

## Como funciona o mock

O `MockProvider` ([src/providers/mock.ts](src/providers/mock.ts)) não chama nenhuma IA. Ele responde de forma determinística conforme o propósito da chamada:

- **plan**: gera 5 tarefas. Pesquisa (Leo) e dados (Mia) rodam **em paralelo**; depois vem a implementação (Kai), ou a proposta (Sofia) se o objetivo não falar de software; em seguida a consolidação (Sofia) e o envio (Otto, com `send_message`, que é **sensível** e pede sua aprovação). Em missão com repositório, o plano é de desenvolvimento (pesquisa, plano técnico, implementação, métricas, build/preview).
- **execute**: texto marcado `[SIMULADO]`; em missão com repositório, devolve também os arquivos do projeto de exemplo.
- **code_review**: parecer simulado da Vera sobre o diff (pede ajustes se algum teste falhar).
- **review**: Vera **devolve a 1ª entrega da tarefa T3** para demonstrar o ciclo de correção e aprova o resto.
- **consolidate**: relatório final marcado como simulado.

Os tokens são estimados (~4 caracteres por token) e o custo usa um preço **fictício** (`mock-1` em [src/providers/pricing.ts](src/providers/pricing.ts)), só para exercitar o controle de orçamento. `MOCK_LATENCY_MS` adiciona latência para você ver os agentes "trabalhando" na tela.

As ferramentas ([src/tools/executor.ts](src/tools/executor.ts)) também são simuladas: nenhuma mensagem é enviada, nenhum pagamento é feito e nada é apagado.

## Modelos gratuitos (Gemini, Groq e OpenRouter)

### Onde criar as chaves

| Provedor | Onde criar | Observação |
|---|---|---|
| Google Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Tier gratuito: **o Google pode usar o conteúdo enviado** para melhorar os produtos dele. Missões marcadas como sensíveis nunca vão para ele sem sua decisão. |
| Groq | [console.groq.com/keys](https://console.groq.com/keys) | Rápido; bom para Leo e Otto. |
| OpenRouter | [openrouter.ai/keys](https://openrouter.ai/keys) | Usa `openrouter/free` (ou qualquer modelo `:free`). Último fallback. |

Uma chave já basta para sair da simulação. Com as três, cada agente tem dois fallbacks.

### Como configurar (sem deploy)

1. Entre como administrador e abra **Provedores de IA** no menu.
2. Cole a chave no card do provedor e clique em **Salvar**. Ela é **cifrada (AES-256-GCM) no servidor** e nunca volta ao navegador: a tela mostra só "configurada", a origem (painel/ambiente) e a saúde. A chave salva na tela tem prioridade sobre a variável de ambiente.
3. Ao salvar, o AgentHub confere na lista de modelos do provedor se os modelos configurados existem (✓/✗), sem gastar cota de geração. **Testar conexão** faz uma chamada mínima e **consome uma requisição da cota** (a tela avisa antes).
4. Pronto: no perfil **Automático** (padrão), havendo uma chave gratuita os agentes passam a usar IA real; sem chave, ficam em simulação e a faixa amarela explica o motivo.

Também dá para usar só variáveis de ambiente (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`). Para voltar à simulação, escolha **Simulação** na tela ou defina `LLM_PROFILE=mock`.

### Perfis

| Perfil | O que faz |
|---|---|
| `mock` | Nenhuma IA é chamada (MockProvider). |
| `free` | Padrão quando há chave. Só Gemini, Groq e OpenRouter no tier gratuito; custo US$ 0,00. |
| `paid` | Preparado e **desligado**. Exige `ALLOW_PAID_MODELS=true` no servidor, orçamento por missão > 0, preço do modelo, chave e a sua aprovação digitando "ATIVAR PAGO". |

**Nunca há fallback para pago.** Se todos os gratuitos ficarem sem cota, a missão pausa "aguardando cota gratuita" com a previsão de retorno e retoma sozinha; sem previsão, ela pede sua decisão.

### Modelo de cada agente (padrão)

| Agentes | 1º | 2º | 3º |
|---|---|---|---|
| Atlas, Kai, Vera, Rex, Bia | Gemini principal (`gemini-3.8-flash`) | Groq principal (`openai/gpt-oss-120b`) | OpenRouter (`openrouter/free`) |
| Sofia, Mia | Gemini rápido (`gemini-3.5-flash-lite`) | Groq rápido (`openai/gpt-oss-20b`) | OpenRouter |
| Leo, Otto | Groq rápido | Gemini rápido | OpenRouter |

A tabela inicial está em [config/llm-routing.json](config/llm-routing.json) e a tela **Provedores de IA** muda tudo (cadeia de cada agente e nome dos modelos, ex.: `qwen/qwen3.8-27b` no Groq) sem deploy. O Organograma mostra o modelo atual de cada agente.

### Limites e fallback

- **Fila por provedor**: requisições por minuto e chamadas simultâneas (padrão Gemini 10/2, Groq 30/3, OpenRouter 20/2), para não estourar a cota.
- **Retry com backoff** respeitando `Retry-After`/`retryDelay` (até 8 s no mesmo provedor); acima disso, o provedor entra em pausa (circuit breaker) e a chamada vai para o próximo gratuito.
- **Fallback só** em 429, 5xx, tempo esgotado ou saída inválida depois de **uma** tentativa de reparo. **401/403/404** marcam o provedor como mal configurado e pedem sua decisão, sem trocar de provedor em silêncio.
- **Saída validada** (plano, revisão, Red/Blue Team) antes de agir; nada é feito com resposta não validada.
- **Tetos por missão** (padrão): 60 chamadas, 25 por agente, 400 mil tokens de entrada, 100 mil de saída, 45 min de modelo. Ao bater um teto, a missão pausa e pede decisão mostrando o consumo; aprovar aumenta o limite e retoma.
- **Economia de contexto**: prompts acima de 24 mil caracteres são cortados no meio (com marcador e registro de quanto foi cortado), respostas idênticas vêm do cache (1 h) e as saídas pedidas são curtas e estruturadas.
- **Missão sensível** (caixa no formulário de nova missão): provedores que podem usar o conteúdo (Gemini gratuito) são pulados; se não houver alternativa, a missão pede decisão antes de enviar qualquer coisa.

### Diagnóstico dos provedores (cota, configuração e rede)

Cada erro de provedor é classificado pela causa real, sem expor a chave: **cota diária**, **limite por minuto**, **pedido de crédito** (402, nunca vira gasto), **chave inválida**, **acesso negado**, **modelo indisponível/desativado**, **pedido grande demais**, **DNS**, **TLS**, **rede**, **tempo esgotado**, **sobrecarga (503/529)**, **erro 5xx** e **resposta inválida**. Em Provedores de IA, a seção **Diagnóstico e uso (últimas 24 h)** mostra por provedor gratuito:

- último erro (causa, o que fazer, mensagem do provedor já sem segredos, horário de Brasília, HTTP e modelo tentado);
- estado do **circuit breaker** e a **próxima tentativa permitida**;
- **previsão de retorno da cota**: "informado pelo provedor" quando vem `Retry-After`, `X-RateLimit-Reset` (OpenRouter), `x-ratelimit-reset-*` (Groq) ou `retryDelay` (Gemini); senão "estimativa" (Gemini: meia-noite do Pacífico; OpenRouter: meia-noite UTC; Groq: janela móvel, ~1 h), sondando de novo a cada 15 min;
- chamadas, sucessos, erros por causa, puladas e tokens de entrada/saída.

**Erro de configuração** (chave, acesso, modelo) não é tratado como falta de cota: não tem previsão, o breaker fica aberto até salvar a chave ou testar de novo, e a missão pede decisão. O breaker de cota/queda sobrevive a reinício (é reaberto a partir do último estado gravado), e listar modelos no boot não "desmarca" uma espera de cota ainda vigente.

### Sem cota gratuita: resultado honesto e reserva

- **Reserva de cota:** cada provedor gratuito tem um teto diário estimado (`LLM_*_DAILY_CALLS`). Os últimos 30% (`LLM_FREE_RESERVE_PCT`) ficam para **segurança** (Rex/Bia) e **aprovações** (plano e revisão de código); o trabalho comum é pulado ali com o motivo "cota reservada" e espera o reset (o dia de cota vira no fuso do provedor: meia-noite do Pacífico no Gemini, UTC no OpenRouter). A tela Provedores de IA mostra o consumo do dia por tipo de trabalho, o teto e a linha da reserva.
- **Menos chamadas:** a triagem da Bia é uma chamada só para todos os achados; respostas iguais vêm do cache; diff, relatório das ferramentas e evidências vão **mascarados** e curtos para o modelo (nada de segredo cru).
- **Checagem de segurança sem Rex/Bia** (cota, provedor fora, resposta inválida): o resultado **nunca é "aprovado"**. Fica **"concluído com ressalvas — análise de IA pendente"** (ou **"bloqueado — análise de IA pendente"**), na tela, nas listas, no Markdown e no PDF (aviso na capa e no resumo). Crítico/alto encontrado pelas ferramentas continua bloqueando com ou sem IA, e o merge de uma entrega espera a análise ou a sua decisão.
- **Triagem determinística (sem IA):** severidade da regra, recomendação e critério de reteste padrão, dono pela categoria (Kai código, Otto infra), prazo pela severidade e agrupamento do mesmo problema em vários lugares. Não confirma nem descarta nada: isso continua com a Bia.
- **Fila de reanálise:** tenta sozinha com espera crescente (2, 4, 8 min… até 6 h), nunca antes do reset informado pelo provedor, até 6 tentativas; se todos os gratuitos estão em espera, não gasta tentativa. Na execução: **Tentar novamente agora**, **Aguardar o reset**, **Seguir só com o determinístico** (fica registrado e o resultado vira "concluído sem IA", não "aprovado") e, quando todos os gratuitos acabaram, **Quero decidir sobre modelo pago** — que só registra o pedido: o pago continua desligado até o administrador ligar `ALLOW_PAID_MODELS`, definir orçamento e aprovar.
- **PDF versionado:** cada reanálise ou decisão gera uma nova versão (`-v2`, `-v3`…); as anteriores continuam baixáveis no histórico da execução.

### Trocar um agente para pago (futuro)

Só por configuração: em **Provedores de IA → Modelo pago**, escolha o provedor/modelo do agente (ex.: Kai → Anthropic `claude-sonnet-5-5`), informe o preço por milhão de tokens e o orçamento por missão, defina `ALLOW_PAID_MODELS=true` e a chave do provedor pago no Easypanel e aprove a primeira ativação. O resto da corporação continua nos gratuitos, e se o pago falhar a cadeia gratuita assume (nunca o contrário).

Os prompts ([src/orchestrator/prompts.ts](src/orchestrator/prompts.ts)) pedem JSON para plano e revisão, e as respostas são validadas com zod. Um plano inválido (agente inexistente, dependência quebrada, ciclo) não executa.

## Servidor MCP (Muse e outros clientes)

O AgentHub expõe um servidor **MCP remoto** em **`/mcp`** (ex.: `https://agenthub.seudominio.com/mcp`), no transporte **Streamable HTTP** do SDK oficial `@modelcontextprotocol/sdk` (versão fixa no `package.json`), em modo sem sessão: cada `POST` é autenticado e respondido em JSON.

### Criar uma chave de leitura e conectar o Muse

1. Entre como administrador e abra **Acesso MCP** (`/configuracoes/mcp`).
2. **Nova chave** → nome (ex.: "Muse leitura") → escopo **Leitura (`agenthub:read`)** → validade.
3. A chave completa aparece **uma única vez** no diálogo. O AgentHub guarda só o hash SHA-256 e um prefixo curto para reconhecer na lista.
4. No Muse, adicione um servidor MCP remoto (Streamable HTTP) com a URL `https://<seu-domínio>/mcp` e cole a chave no campo de token: ela vai em `Authorization: Bearer <chave>`. Nunca na URL, em chat, commit ou arquivo do repositório.
5. **Girar** cria uma chave nova e revoga a antiga na hora; **Revogar** vale na próxima requisição (a chave é conferida no banco a cada chamada).

### Ferramentas por escopo

Hierarquia: `agenthub:admin` ⊇ `agenthub:write` ⊇ `agenthub:read`. O escopo é conferido no servidor em cada ferramenta; recusas ficam na auditoria.

| Escopo | Ferramentas |
|---|---|
| `agenthub:read` | `agenthub_system_status`, `agenthub_list_missions`, `agenthub_get_mission`, `agenthub_list_tasks`, `agenthub_list_deliveries`, `agenthub_get_delivery`, `agenthub_list_security_targets`, `agenthub_list_security_runs`, `agenthub_get_security_run`, `agenthub_list_security_findings`, `agenthub_provider_status`, `agenthub_performance_summary`, `agenthub_recent_activity` |
| `agenthub:write` | as de leitura + `agenthub_create_mission` (exige `idempotencyKey`; autonomia sempre restrita, o plano espera aprovação humana), `agenthub_pause_mission`, `agenthub_resume_mission` (não passa por cima de decisão pendente), `agenthub_cancel_mission`, `agenthub_run_security_check` (recusa alvo sem autorização válida), `agenthub_retry_ai_analysis` (nunca usa modelo pago), `agenthub_request_approval` (cria um pedido "Pedido via MCP" em Aprovações; não executa nada) |
| `agenthub:admin` | igual a escrita; além disso pode criar missão com autonomia supervisionada |

Recursos: `agenthub://status`, `agenthub://providers`, `agenthub://missions/{id}`, `agenthub://security/runs/{id}`. Prompts de diagnóstico: `diagnose_mission`, `diagnose_providers`, `security_overview`.

**Não existe via MCP (v1):** merge, deploy, aceite de risco, exclusão, mudança de permissão, shell, SQL, arquivos, variáveis de ambiente ou segredos. O MCP não contorna a autorização do alvo, a aprovação humana nem o portão de segurança: crítico/alto continua bloqueando, e análise de IA pendente nunca aparece como aprovado.

### Limites de segurança

- **HTTPS obrigatório** (atrás do proxy vale `X-Forwarded-Proto: https`); HTTP só no loopback ou com `MCP_ALLOW_HTTP=true` em teste.
- **Host** precisa ser o de `APP_URL`/`NEXT_PUBLIC_APP_URL` ou estar em `MCP_ALLOWED_HOSTS`; **Origin**, quando enviado, precisa ser a própria origem ou estar em `MCP_ALLOWED_ORIGINS` (proteção contra DNS rebinding). CORS só para essas origens.
- Cabeçalhos `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: default-src 'none'`.
- **Limite por chave**: `MCP_RATE_LIMIT_PER_MIN` (padrão 60/min, resposta 429 com `Retry-After`); tentativas sem chave válida também são limitadas por IP.
- **Tamanho**: corpo até `MCP_MAX_BODY_BYTES` (padrão 256 KB, 413 acima disso), lote de até 20 mensagens; listas com no máximo 50 itens por página e cursor (`nextCursor`); cada ferramenta com tempo-limite `MCP_TOOL_TIMEOUT_MS` (padrão 20 s).
- **Auditoria** (`McpAudit`, visível na tela): chave (prefixo), ferramenta/recurso, parâmetros resumidos sem segredos, resultado (`ok`/`denied`/`error`), duração e IP. Inclui as recusas de autenticação e de limite.
- Saída sempre mascarada (tokens, chaves, senhas, URLs com credencial); evidências de achados cortadas e mascaradas; sem diff completo, logs brutos ou chave de preview.
## Performance e benchmark

Toda chamada a um provedor vira um registro (`LlmCall`): missão, tarefa, agente, provedor, modelo, horário, latência, espera na fila, tokens, tentativa, fallback, reparo, cache, erro e custo. **Nunca** o conteúdo nem as chaves.

- **Performance** (`/performance`): totais, tabela por provedor/modelo e por agente (chamadas, taxa de sucesso, latência média e p95, tokens, retries, fallbacks, erros de cota, bloqueios, missões) e tabela por missão (tempo de modelo, tempo total, espera por cota, custo). Filtros por período, missão e agente; **Exportar .md / .csv**.
- **Aba Desempenho** da missão: consumo contra cada teto, tempo por agente e a lista cronológica das chamadas (com selos de fallback, retry, reparo e cache).
- **Benchmark reproduzível** (no fim da página Performance, só administrador): roda as mesmas 3 missões de exemplo (plano simples, função de código pequena com testes executados num processo isolado e revisão de um código com bug) em cada provedor configurado e compara tempo, tokens, sucesso e qualidade básica. Antes de começar, avisa quantas chamadas vai fazer, porque **consome cota**. O relatório sai em Markdown.
- O escritório e os cards mostram **GRATUITO · Gemini/Groq** no perfil gratuito, e o "custo do dia" é o real (US$ 0,00 nos gratuitos).

## Variáveis de ambiente

| Variável | Obrigatória | Padrão | Descrição |
|---|---|---|---|
| `DATABASE_URL` | sim | — | URL do PostgreSQL. No Easypanel, use o host interno do serviço Postgres. |
| `PORT` | não | `3000` | Porta HTTP do servidor. |
| `HOSTNAME` | não | `0.0.0.0` | Interface de escuta (precisa ser `0.0.0.0` no container). |
| `NEXT_PUBLIC_APP_URL` | não | — | URL pública da aplicação. |
| `LLM_PROFILE` | não | automático | `free`, `mock` ou `paid`. Vazio: `free` se houver chave gratuita, senão `mock`. A tela Provedores de IA tem prioridade. |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` | não | — | Chaves gratuitas (segredo). Alternativa a colar na tela. |
| `GEMINI_MODEL` / `GEMINI_FAST_MODEL` | não | `gemini-3.8-flash` / `gemini-3.5-flash-lite` | Modelos do Gemini. |
| `GROQ_MODEL` / `GROQ_FAST_MODEL` | não | `openai/gpt-oss-120b` / `openai/gpt-oss-20b` | Modelos do Groq (ex.: `qwen/qwen3.8-27b`). |
| `OPENROUTER_MODEL` | não | `openrouter/free` | Modelo gratuito do OpenRouter (ou um `:free`). |
| `SETTINGS_ENCRYPTION_KEY` | recomendado | gerada em `WORKSPACE_ROOT/.keys` | Chave (32+ caracteres) que cifra as chaves salvas na tela. Se mudar, cole as chaves de novo. |
| `ALLOW_PAID_MODELS` | não | `false` | Só `true` permite o perfil pago (ainda exige orçamento e sua aprovação). |
| `PAID_BUDGET_USD_PER_MISSION` | não | `0` | Orçamento pago por missão. |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | não | — | Provedores pagos (preparados, desligados). |
| `LLM_PRICES_JSON` | não | — | Preço por milhão de tokens: `{"modelo":{"inputPerMTok":3,"outputPerMTok":15}}`. |
| `MISSION_MAX_CALLS` / `MISSION_MAX_CALLS_PER_AGENT` | não | `40` / `15` | Tetos de chamadas por missão / por agente (o máximo de iterações padrão é 12, ajustável na criação). |
| `MISSION_NO_PROGRESS_WAVES` | não | `3` | Iterações seguidas sem nenhuma tarefa concluída antes de pausar por falta de progresso. |
| `MISSION_MAX_INPUT_TOKENS` / `MISSION_MAX_OUTPUT_TOKENS` / `MISSION_MAX_MINUTES` | não | `400000` / `100000` / `45` | Tetos de tokens e minutos de modelo por missão. |
| `LLM_GEMINI_RPM` / `LLM_GEMINI_CONCURRENCY` (idem `GROQ`, `OPENROUTER`) | não | 10/2, 30/3, 20/2 | Ritmo de cada provedor. |
| `LLM_GEMINI_DAILY_CALLS` (idem `GROQ`, `OPENROUTER`) | não | 250, 1000, 50 | Teto diário estimado de chamadas no plano gratuito (0 = sem teto). |
| `LLM_FREE_RESERVE_PCT` | não | `30` | % do teto diário guardada para segurança (Rex/Bia) e aprovações (plano e revisão); o trabalho comum para antes dela. |
| `LLM_MAX_INPUT_CHARS` | não | `24000` | Acima disso o prompt é cortado (com registro). |
| `LLM_CALL_TIMEOUT_MS` | não | `45000` | Tempo máximo de cada chamada ao provedor. |
| `RUN_SEED` | não | `false` | `true` cria/atualiza a equipe inicial ao subir o container (idempotente). |
| `ADMIN_EMAIL` | no 1º deploy | — | E-mail do administrador inicial (usado só pelo seed). |
| `ADMIN_PASSWORD` | no 1º deploy | — | Senha do administrador inicial (segredo; mín. 10 caracteres com letras e números). Remova depois do primeiro acesso. |
| `ADMIN_NAME` | não | `Administrador` | Nome exibido do administrador inicial. |
| `MOCK_LATENCY_MS` | não | `0` | Latência artificial do mock (ms). |
| `TASK_TIMEOUT_MS` | não | `60000` | Timeout por chamada de agente. |
| `MISSION_STALL_MINUTES` | não | `3` | Sem sinal do worker por mais que isso, a missão aparece como travada e o watchdog a devolve para a fila (ou pausa com o motivo, passado o limite de retomadas). |
| `MISSION_WATCHDOG_INTERVAL_MS` | não | `60000` | Intervalo do watchdog de missões (mínimo 15 s). |
| `MISSION_WORKER_ENABLED` | não | `true` | `false` = este host só atende interface/API e não roda missões. |
| `MISSION_WORKER_CONCURRENCY` | não | `3` | Missões ao mesmo tempo neste host (1 a 20). |
| `MISSION_QUEUE_POLL_MS` | não | `5000` | De quanto em quanto tempo o worker olha a fila (1 s a 60 s). |
| `MISSION_AUTO_RECOVERIES` | não | `2` | Retomadas automáticas em outro worker por missão depois de queda (0 = sempre pausa e espera você). |
| `WORKER_NAME` | não | `HOSTNAME` | Nome do host na tela Workers e no estado da missão. |
| `APP_TIMEZONE` | não | `America/Sao_Paulo` | Fuso usado para exibir datas, o "hoje" do calendário e o custo do dia. |
| `GITHUB_TOKEN` | não | — | Token do GitHub (segredo, só no servidor) para branch, commits, PR, checks e merge. Vazio = entrega local com `.zip`/`.patch`. |
| `WORKSPACE_ROOT` | não | `./.workspaces` (imagem: `/data/workspaces`) | Pasta dos workspaces. No Easypanel, monte um volume persistente nela. |
| `WORKSPACE_EXEC_ENABLED` | não | `false` | `true` executa de verdade os comandos permitidos neste container (veja os riscos no guia de deploy). |
| `WORKSPACE_EXEC_TIMEOUT_MS` | não | `120000` | Tempo máximo de cada comando de teste/build. |
| `SECURITY_SCHEDULER_ENABLED` | não | `true` | `false` desliga o agendador dos testes regulares neste serviço. Com vários hosts não é preciso: ele roda em um por vez (trava no banco). |
| `SECURITY_SCHEDULER_INTERVAL_MS` | não | `60000` | De quanto em quanto tempo o agendador procura testes vencidos. |
| `SECURITY_EXTERNAL_TOOLS` | não | `true` | `false` não tenta rodar as ferramentas externas (só as verificações embutidas). |
| `SECURITY_TOOL_TIMEOUT_MS` | não | `180000` | Timeout de cada ferramenta externa. |
| `SEMGREP_RULES` | não | `p/default` | Regras do Semgrep. |
| `SECURITY_OSV_API` | não | `false` | `true` consulta a base OSV.dev (envia só nomes e versões das dependências). |
| `APP_URL` | recomendado com MCP | `NEXT_PUBLIC_APP_URL` | URL pública lida em tempo de execução; define o Host e a Origin aceitos no `/mcp`. |
| `MCP_ALLOWED_HOSTS` | não | — | Hosts extras aceitos no `/mcp` (separados por vírgula). |
| `MCP_ALLOWED_ORIGINS` | não | — | Origens de navegador permitidas (CORS) no `/mcp`. Clientes de servidor, como o Muse, não precisam. |
| `MCP_RATE_LIMIT_PER_MIN` | não | `60` | Requisições por minuto por chave MCP. |
| `MCP_MAX_BODY_BYTES` | não | `262144` | Tamanho máximo do corpo de uma requisição MCP. |
| `MCP_TOOL_TIMEOUT_MS` | não | `20000` | Tempo-limite de cada ferramenta MCP. |
| `MCP_ALLOW_HTTP` | não | `false` | Só para teste local: aceita HTTP fora do loopback. Nunca em produção. |

Nenhum segredo fica no código, no repositório ou na imagem. Os valores vêm do ambiente ([.env.example](.env.example) documenta todos).

## Deploy

O projeto já sai pronto para o **Easypanel**: Dockerfile multi-stage com saída standalone, usuário não-root, migrations automáticas no start, seed opcional e `/api/health`. O passo a passo completo está em [docs/deploy-easypanel.md](docs/deploy-easypanel.md).

## Documentação

- [docs/arquitetura.md](docs/arquitetura.md): módulos e fluxo de orquestração
- [docs/roadmap.md](docs/roadmap.md): próximas fases
- [docs/deploy-easypanel.md](docs/deploy-easypanel.md): publicação no Easypanel
