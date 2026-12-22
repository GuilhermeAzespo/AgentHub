# AgentHub

**AgentHub** é um orquestrador de agentes de IA organizado como uma **corporação**. Você é o dono/diretor e entrega uma **missão** ao **Atlas** (CEO / Orquestrador). Atlas e Sofia (Gerente de Projetos) montam o plano, delegam tarefas para os agentes especializados, acompanham a execução, Vera (QA) revisa cada entrega e Atlas consolida o resultado final. Ações sensíveis sempre passam pela sua aprovação, e tudo fica registrado: quem fez o quê, quando, com qual modelo, quantos tokens e quanto custou.

> **Estado atual (v0.2):** login real, componentes de formulário próprios e escritório virtual em pixel art. O fluxo completo roda de verdade (orquestração, banco, permissões, aprovações, limites, telas), mas as **respostas dos agentes, as ferramentas e os custos são simulados** pelo `MockProvider`. A interface mostra isso claramente com uma faixa amarela e selos **SIMULADO**.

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
    types.ts               interface LLMProvider
    mock.ts                MockProvider (simulação determinística)
    stubs.ts               pontos de integração Anthropic / OpenAI / local (não implementados)
    index.ts               fábrica pelo LLM_PROVIDER
  tools/executor.ts        executores de ferramentas (todos simulados nesta versão)
  code/                    entrega de código: workspace no disco, diff (Myers), .zip/.patch,
                           GitHub (REST), validação de caminhos, varredura de segredos,
                           comandos permitidos, entrega simulada
  security/                portão Red/Blue Team: scanners (embutidos e externos), Rex/Bia (IA),
                           achados com impressão digital e reteste, aceite de risco, agenda,
                           relatório; instrumentation.ts liga o agendador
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

**Testes regulares** (por projeto, fuso America/Sao_Paulo, editáveis em **Segurança → Testes regulares**):

| Frequência | Padrão | O que roda |
|---|---|---|
| Por entrega/PR | sempre | o portão completo acima |
| Diário | todo dia às 03:00 | segredos, dependências novas vulneráveis e licenças; crítico abre uma missão de correção (esperando sua aprovação) e avisa |
| Semanal | domingo às 04:00 | DAST passivo no alvo autorizado: headers, cookies, TLS e superfície exposta |
| Mensal | dia 1 às 05:00 | exercício mais profundo do Rex + relatório e plano de correção da Bia |
| Por release | depois de cada merge | checagem final (e reteste do que a missão corrigiu) |

Há botão **Rodar testes de segurança agora** por projeto (e **Checagem de release**) e por entrega (aba Segurança). Histórico de execuções e próxima execução ficam visíveis no painel.

**Painel `/seguranca`:** visão por projeto (score, status, abertos por severidade, tendência, próximas execuções), avisos, lista de achados com filtros (projeto, severidade, status, responsável) e detalhe com evidência mascarada, impacto, recomendação da Bia, prazo e histórico. Cada execução mostra ferramentas, duração, escopo testado e log, e exporta o relatório em **Markdown** ou **PDF** (versão para impressão) e o **SBOM**.

**Avisos:** achado crítico/alto novo, teste regular bloqueado ou com erro e aceite de risco vencido criam um aviso no app (selo no menu **Segurança** e bloco em **Aprovações**), sem repetir o aviso do mesmo achado enquanto nada mudar.

**No escritório**, Rex e Bia ficam numa ala de Segurança anexa à direita, lado a lado (lado vermelho e lado azul, discretos). Rex tem o quadro de ameaças e prefere o café; Bia tem o painel de monitoramento e prefere a janela. Durante uma varredura os dois ficam sentados, com a tela e o quadro em atividade.

**Isolamento:** as ferramentas rodam sem shell, com ambiente limpo (nenhuma variável/segredo do AgentHub), timeout e limite de saída; o teste dinâmico só acessa os **alvos autorizados** do projeto (allow-list), nunca sites de terceiros, e cada execução é registrada. Detalhes, variáveis e o serviço `worker` opcional: [docs/deploy-easypanel.md](docs/deploy-easypanel.md#segurança-rex-red-team-e-bia-blue-team).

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
| POST | `/api/security/scans` | `{ "repositoryId" \| "workspaceId", "kind"?: "MANUAL" \| "RELEASE" }`: roda os testes de segurança agora (em segundo plano) |
| GET | `/api/security/scans/:id/report.md\|sbom.json` | relatório em Markdown / SBOM CycloneDX |
| POST | `/api/security/findings/:id` | `{ "action": "accept_risk", "justification", "until": "AAAA-MM-DD" }`, `{ "action": "false_positive", "justification" }` ou `{ "action": "reopen" }` |
| PATCH | `/api/security/schedules/:id` | `{ enabled?, hour?, minute?, weekday?, monthDay? }` |
| POST/DELETE | `/api/security/targets` · `/api/security/targets/:id` | autoriza / remove alvo do teste dinâmico |
| POST | `/api/security/alerts/:id` | marca aviso como visto (`all` = todos) |

## Como funciona o mock

O `MockProvider` ([src/providers/mock.ts](src/providers/mock.ts)) não chama nenhuma IA. Ele responde de forma determinística conforme o propósito da chamada:

- **plan**: gera 5 tarefas. Pesquisa (Leo) e dados (Mia) rodam **em paralelo**; depois vem a implementação (Kai), ou a proposta (Sofia) se o objetivo não falar de software; em seguida a consolidação (Sofia) e o envio (Otto, com `send_message`, que é **sensível** e pede sua aprovação). Em missão com repositório, o plano é de desenvolvimento (pesquisa, plano técnico, implementação, métricas, build/preview).
- **execute**: texto marcado `[SIMULADO]`; em missão com repositório, devolve também os arquivos do projeto de exemplo.
- **code_review**: parecer simulado da Vera sobre o diff (pede ajustes se algum teste falhar).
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
| `ADMIN_EMAIL` | no 1º deploy | — | E-mail do administrador inicial (usado só pelo seed). |
| `ADMIN_PASSWORD` | no 1º deploy | — | Senha do administrador inicial (segredo; mín. 10 caracteres com letras e números). Remova depois do primeiro acesso. |
| `ADMIN_NAME` | não | `Administrador` | Nome exibido do administrador inicial. |
| `MOCK_LATENCY_MS` | não | `0` | Latência artificial do mock (ms). |
| `TASK_TIMEOUT_MS` | não | `60000` | Timeout por chamada de agente. |
| `APP_TIMEZONE` | não | `America/Sao_Paulo` | Fuso usado para exibir datas, o "hoje" do calendário e o custo do dia. |
| `LOCAL_LLM_BASE_URL` | se `local` | `http://localhost:11434/v1` | Endpoint compatível com OpenAI. |
| `GITHUB_TOKEN` | não | — | Token do GitHub (segredo, só no servidor) para branch, commits, PR, checks e merge. Vazio = entrega local com `.zip`/`.patch`. |
| `WORKSPACE_ROOT` | não | `./.workspaces` (imagem: `/data/workspaces`) | Pasta dos workspaces. No Easypanel, monte um volume persistente nela. |
| `WORKSPACE_EXEC_ENABLED` | não | `false` | `true` executa de verdade os comandos permitidos neste container (veja os riscos no guia de deploy). |
| `WORKSPACE_EXEC_TIMEOUT_MS` | não | `120000` | Tempo máximo de cada comando de teste/build. |
| `SECURITY_SCHEDULER_ENABLED` | não | `true` | `false` desliga o agendador dos testes regulares neste serviço (ex.: quando há um `worker`). |
| `SECURITY_SCHEDULER_INTERVAL_MS` | não | `60000` | De quanto em quanto tempo o agendador procura testes vencidos. |
| `SECURITY_EXTERNAL_TOOLS` | não | `true` | `false` não tenta rodar as ferramentas externas (só as verificações embutidas). |
| `SECURITY_TOOL_TIMEOUT_MS` | não | `180000` | Timeout de cada ferramenta externa. |
| `SEMGREP_RULES` | não | `p/default` | Regras do Semgrep. |
| `SECURITY_OSV_API` | não | `false` | `true` consulta a base OSV.dev (envia só nomes e versões das dependências). |

Nenhum segredo fica no código, no repositório ou na imagem. Os valores vêm do ambiente ([.env.example](.env.example) documenta todos).

## Deploy

O projeto já sai pronto para o **Easypanel**: Dockerfile multi-stage com saída standalone, usuário não-root, migrations automáticas no start, seed opcional e `/api/health`. O passo a passo completo está em [docs/deploy-easypanel.md](docs/deploy-easypanel.md).

## Documentação

- [docs/arquitetura.md](docs/arquitetura.md): módulos e fluxo de orquestração
- [docs/roadmap.md](docs/roadmap.md): próximas fases
- [docs/deploy-easypanel.md](docs/deploy-easypanel.md): publicação no Easypanel
