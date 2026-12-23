# Deploy no Easypanel

O AgentHub roda no Easypanel como **dois serviços** no mesmo projeto:

1. **PostgreSQL**, o serviço de banco gerenciado do Easypanel (os dados persistem no volume dele);
2. **App**, construído a partir do repositório GitHub com o `Dockerfile`.

O container da aplicação é *stateless*: não guarda dados em disco e não embute banco. Tudo o que precisa persistir fica no Postgres.

## O que a imagem faz

- Build multi-stage: `deps` (npm ci) → `builder` (prisma generate + next build standalone) → `prisma-cli` (CLI do Prisma isolado) → `runner` (`node:22-alpine`, usuário não-root `nextjs`).
- Escuta em `0.0.0.0:$PORT` (padrão `3000`).
- No start, o `docker-entrypoint.sh`:
  1. roda `prisma migrate deploy` (aplica migrations pendentes; é seguro rodar sempre);
  2. se `RUN_SEED=true`, roda o seed idempotente da equipe inicial;
  3. sobe `node server.js`.
- `HEALTHCHECK` interno em `GET /api/health`.

## Passo a passo

### 1. Criar o projeto
No painel do Easypanel: **Create Project** → nome, por exemplo `agenthub`.

### 2. Criar o serviço PostgreSQL
Dentro do projeto: **+ Service → Postgres**.
- Nome do serviço: `db` (por exemplo).
- Defina usuário, senha e nome do banco (ou aceite os gerados).
- Depois de criado, abra o serviço e copie a **Internal Connection URL**. Ela tem o formato
  `postgres://USUARIO:SENHA@agenthub_db:5432/NOME_DO_BANCO`
  O host interno costuma ser `<projeto>_<serviço>`. Use exatamente o que o painel mostrar.
- Não exponha a porta do Postgres publicamente; o app acessa pela rede interna.

### 3. Criar o serviço da aplicação
**+ Service → App**, nome `app`.
- **Source → GitHub**: selecione o repositório `GuilhermeAzespo/AgentHub`, branch `main`, build path `/`.
  - Repositório privado: conecte sua conta GitHub em *Settings → GitHub* do Easypanel (token com acesso ao repo), ou use *Git* com uma deploy key.
- **Build → Dockerfile**, caminho `Dockerfile`.

### 4. Variáveis de ambiente
Na aba **Environment** do serviço `app`:

```env
DATABASE_URL=postgres://USUARIO:SENHA@agenthub_db:5432/NOME_DO_BANCO?schema=public
PORT=3000
HOSTNAME=0.0.0.0
NEXT_PUBLIC_APP_URL=https://agenthub.seudominio.com
MOCK_LATENCY_MS=600
# IA: vazio = automático (gratuito se houver chave; senão simulação)
LLM_PROFILE=free
# Chaves gratuitas: opcional aqui, o recomendado é colar na tela Provedores de IA
GEMINI_API_KEY=
GROQ_API_KEY=
OPENROUTER_API_KEY=
# 32+ caracteres aleatórios; cifra as chaves salvas na tela
SETTINGS_ENCRYPTION_KEY=
# Pago: desligado
ALLOW_PAID_MODELS=false
PAID_BUDGET_USD_PER_MISSION=0
# Cota gratuita: teto diário estimado e % reservada para segurança e aprovações (opcionais)
LLM_GEMINI_DAILY_CALLS=250
LLM_GROQ_DAILY_CALLS=1000
LLM_OPENROUTER_DAILY_CALLS=50
LLM_FREE_RESERVE_PCT=30
# Servidor MCP (/mcp): URL pública lida em tempo de execução (Host/Origin aceitos)
APP_URL=https://agenthub.seudominio.com
MCP_RATE_LIMIT_PER_MIN=60
RUN_SEED=true
ADMIN_EMAIL=voce@suaempresa.com
ADMIN_PASSWORD=uma-senha-forte-com-10+caracteres
ADMIN_NAME=Seu Nome
APP_TIMEZONE=America/Sao_Paulo
# Entrega de código (opcionais)
GITHUB_TOKEN=
WORKSPACE_ROOT=/data/workspaces
WORKSPACE_EXEC_ENABLED=false
```

- Use a Internal Connection URL do passo 2 e acrescente `?schema=public`.
- `GITHUB_TOKEN` (opcional): token do GitHub usado **só no servidor** para criar a branch da missão, fazer os commits, abrir o pull request, ler os checks e mesclar depois da sua aprovação. Os repositórios que o token enxerga aparecem numa lista na tela **Repositórios**, mas o AgentHub só trabalha nos que você conectar ali. Use um *fine-grained token* (com *All repositories* ou só os repositórios escolhidos), com permissão **Contents: read and write**, **Pull requests: read and write** e **Commit statuses / Checks: read**. Ele nunca vai para o navegador, nunca é gravado no banco e nunca aparece na interface. Sem ele, a entrega funciona localmente (diff, `.zip`, `.patch` e aprovação no AgentHub) e o PR aparece como indisponível, com o motivo.
- `WORKSPACE_ROOT`: pasta dos workspaces das missões. Na imagem já vale `/data/workspaces`; monte um volume nela (ver [Volumes](#volumes)).
- `WORKSPACE_EXEC_ENABLED`: deixe `false` (padrão). Ver [Execução de testes e build](#execução-de-testes-e-build).
- `RUN_SEED=true` **apenas no primeiro deploy** (ver passo 7).
- `ADMIN_EMAIL`/`ADMIN_PASSWORD` criam o primeiro usuário (só se o e-mail ainda não existir; a senha nunca é sobrescrita). Senha com no mínimo 10 caracteres, letras e números. **Depois do primeiro login, apague `ADMIN_PASSWORD`** do Environment.
- Chaves de API e senhas só entram aqui (ou na tela Provedores de IA), nunca no repositório.
- **Modelos gratuitos**: depois do deploy, entre como administrador, abra **Provedores de IA** e cole as chaves do Gemini ([aistudio.google.com/apikey](https://aistudio.google.com/apikey)), do Groq ([console.groq.com/keys](https://console.groq.com/keys)) e/ou do OpenRouter ([openrouter.ai/keys](https://openrouter.ai/keys)). Elas ficam cifradas no banco; a chave de cifragem é `SETTINGS_ENCRYPTION_KEY` ou, sem ela, um arquivo gerado em `/data/workspaces/.keys` (por isso o volume é importante). Se trocar `SETTINGS_ENCRYPTION_KEY`, cole as chaves de novo. Detalhes, tetos e roteamento no [README](../README.md#modelos-gratuitos-gemini-groq-e-openrouter).
- `LLM_PROVIDER` (versões anteriores) não é mais usado: pode remover. Para forçar a simulação, use `LLM_PROFILE=mock`.

### 5. Porta e domínio
Aba **Domains**:
- adicione o domínio (ex.: `agenthub.seudominio.com`) ou use o domínio gerado pelo Easypanel;
- **Port: `3000`** (porta interna do container);
- ative HTTPS (o Easypanel emite o certificado Let's Encrypt).

No DNS, aponte o domínio (registro A) para o IP do servidor.

### 6. Primeiro deploy
Clique em **Deploy**. O build leva alguns minutos na primeira vez.

### 7. Acompanhar logs e conferir
Aba **Logs** do serviço `app`. Você deve ver:

```
[entrypoint] Aplicando migrations (prisma migrate deploy)...
All migrations have been successfully applied.
[entrypoint] RUN_SEED=true: criando/atualizando dados iniciais (idempotente)...
[seed] ok: 8 departamentos, 9 agentes, 11 ferramentas.
[seed] admin: usuário voce@suaempresa.com criado. Depois do primeiro acesso, remova ADMIN_PASSWORD do ambiente.
[entrypoint] Iniciando AgentHub em 0.0.0.0:3000
```

Abra o domínio: você cai em `/login`. Entre com `ADMIN_EMAIL`/`ADMIN_PASSWORD`.

Depois abra `https://SEU_DOMINIO/api/health`. A resposta esperada é:

```json
{ "status": "ok", "service": "agenthub", "db": "ok", "provider": "mock", "time": "..." }
```

Se `db` vier `"error"`, revise a `DATABASE_URL` (host interno, usuário, senha, nome do banco).

**Seed:** depois que o primeiro deploy terminar com sucesso, troque `RUN_SEED` para `false` e salve. O seed é idempotente (não duplica nada), mas, se ficar ligado, ele **sobrescreve** a cada deploy as edições feitas nos agentes do seed. Para rodar o seed de novo mais tarde, volte para `true`, faça o deploy e desligue novamente. Também dá para rodar pelo **Console** do serviço: `node prisma/seed.mjs`.

### 8. Próximos deploys
- Ative **Auto Deploy** no serviço `app` (o Easypanel cria um webhook no GitHub) para cada push na `main` gerar um deploy, ou clique em **Deploy** manualmente.
- Migrations novas (`prisma/migrations/*`) são aplicadas sozinhas no start do container.
- Fluxo para mudar o banco: altere `prisma/schema.prisma` → `npm run db:migrate` localmente (gera a migration) → commit → push → deploy.

### Atualizando uma instalação da v0.1 (sem login) para a v0.2
A v0.2 exige login em todas as telas. No deploy da v0.2, a migration `20261222120000_auth` cria as tabelas de usuários e sessões sozinha (só acrescenta, não mexe nos dados existentes). Para criar o primeiro usuário:

1. No Environment, defina `ADMIN_EMAIL`, `ADMIN_PASSWORD` (e `ADMIN_NAME`, opcional) e `RUN_SEED=true`. Ou, depois do deploy, rode `node prisma/seed.mjs` no **Console** do serviço com essas variáveis definidas.
2. Faça o deploy, entre em `/login` e confira.
3. Volte `RUN_SEED=false` e **apague `ADMIN_PASSWORD`**.

O app fica atrás do proxy HTTPS do Easypanel; o cookie de sessão sai com `Secure` automaticamente (o proxy envia `X-Forwarded-Proto: https`).

## Volumes

A partir da entrega de código, o app precisa de **um volume persistente para os workspaces** das missões (arquivos escritos pelos agentes, cache da branch base, `.zip`/`.patch` gerados e a base dos projetos novos):

1. No serviço `app`, aba **Mounts** → **Add Volume**.
2. Nome: `agenthub-workspaces`. **Mount path: `/data/workspaces`**.
3. Salve e faça o deploy.

A imagem já cria `/data/workspaces` com dono `nextjs` (uid 1001) e define `WORKSPACE_ROOT=/data/workspaces`. Sem o volume, os workspaces somem a cada deploy: diffs, commits e testes continuam no banco, mas a árvore de arquivos, o preview e os downloads deixam de funcionar para as entregas antigas.

O resto dos dados fica no Postgres (volume gerenciado pelo próprio serviço do Easypanel).

## Execução de testes e build

O executor de comandos roda **apenas** os comandos cadastrados no repositório (tela **Repositórios**), comparados de forma exata, **sem shell**, com timeout (`WORKSPACE_EXEC_TIMEOUT_MS`, padrão 120 s), limite de 200 KB de saída e **ambiente limpo** (só `PATH`, `HOME` temporário e `CI=1`: `DATABASE_URL`, `GITHUB_TOKEN`, chaves de IA e senhas não chegam ao código dos agentes). Nada vem do texto da missão.

Mesmo assim, ele fica **desligado por padrão** (`WORKSPACE_EXEC_ENABLED=false`), porque o comando roda no mesmo container e com o mesmo usuário do AgentHub: um código malicioso poderia, por exemplo, ler variáveis de outros processos do container em `/proc`. Com ele desligado, os comandos aparecem como “não executado” e o merge exige o seu aceite explícito do risco (os checks do GitHub Actions continuam aparecendo no PR).

Para ligar com isolamento de verdade, rode os testes num serviço separado (um container “runner” sem segredos, sem acesso ao banco e com rede restrita) ou deixe a execução no GitHub Actions do repositório. Só use `WORKSPACE_EXEC_ENABLED=true` neste container se confiar no código e entender esse risco.

## Segurança: Rex (Red Team) e Bia (Blue Team)

### Atualizando uma instalação existente
A migration `20261223090000_security` cria as tabelas de segurança no próximo deploy (só acrescenta). Para os agentes **Rex** e **Bia** aparecerem no escritório e no organograma, rode o seed uma vez: `RUN_SEED=true` + deploy (e depois volte para `false`), ou `node prisma/seed.mjs` no **Console**.

### Alvos direcionados e relatório em PDF (migration `20261224090000_security_targets`)

A migration só **acrescenta** e roda sozinha no próximo deploy:

- **Tabelas novas:** empresa, histórico de DNS, auditoria de alvos e relatórios PDF.
- **Colunas novas** em alvos, execuções, achados e agendas.

**Migração dos alvos existentes, sem perda:**

- Cada alvo antigo (ex.: `https://financas.azespo.com.br/`) vira um alvo do tipo **URL completa** no mesmo projeto. Protocolo, host, porta e caminho são extraídos da URL. Quem cadastrou vira o responsável.
- A autorização fica **pendente de confirmação**, porque o cadastro antigo não guardava quem autorizou nem a validade. Até você registrá-la em **Segurança → Alvos**, o teste dinâmico desse alvo fica bloqueado e só a parte de código roda.
- As agendas do projeto passam a apontar para esse alvo.
- Execuções e achados antigos de DAST ficam ligados a ele, com host, porta e fase.
- Fica uma entrada "alvo migrado" na auditoria.

**PDF:** gerado no servidor com `pdf-lib`, sem Chrome nem dependência do sistema. Cada versão fica no Postgres (tabela `SecurityReport`) com SHA-256. Não é preciso volume novo.

**Credencial de teste (opcional, para o teste autenticado):**

- Crie no serviço uma variável `SECURITY_CRED_<NOME>` com o valor no formato `Header: valor`, por exemplo um header `Authorization` com um token de **teste**.
- No alvo, informe só o nome `SECURITY_CRED_<NOME>`.
- O valor nunca é gravado no banco, no log, na tela ou no relatório.
- Use uma conta de teste com o mínimo de permissão.

### Variáveis novas (todas opcionais)

```env
# Agendador dos testes regulares (fuso America/Sao_Paulo). Padrão: ligado.
SECURITY_SCHEDULER_ENABLED=true
# De quanto em quanto tempo ele confere se há teste vencido (ms, mín. 15000). Padrão 60000.
SECURITY_SCHEDULER_INTERVAL_MS=60000
# false = não tenta rodar Gitleaks/Semgrep/OSV-Scanner/Trivy/Hadolint/Checkov (só as verificações embutidas).
SECURITY_EXTERNAL_TOOLS=true
# Timeout por ferramenta externa (ms, máx. 900000). Padrão 180000.
SECURITY_TOOL_TIMEOUT_MS=180000
# Regras do Semgrep (padrão p/default; exige rede para baixar o pacote de regras).
SEMGREP_RULES=p/default
# true = consulta a base pública OSV.dev (só nomes e versões das dependências saem do servidor). Padrão: desligado.
SECURITY_OSV_API=false
```

### Onde roda (serviço e volume)
- **Padrão: dentro do serviço `app`.** O agendador sobe junto com o servidor (`src/instrumentation.ts`) e usa o mesmo volume `/data/workspaces` (a cópia temporária de cada varredura fica em `/data/workspaces/security/<id>` e é apagada no fim). Com várias réplicas, só uma roda o agendador por vez (trava com prazo no banco) e cada agenda também é travada antes de rodar, então duas réplicas nunca executam o mesmo teste.
- **Opcional: serviço `worker` separado** (recomendado se você instalar as ferramentas externas, que pesam CPU/memória):
  1. **+ Service → App**, nome `worker`, mesmo repositório e mesmo `Dockerfile` (ou a imagem estendida abaixo), **sem domínio**.
  2. Mesmas variáveis do `app` (`DATABASE_URL`, provedor de IA, `GITHUB_TOKEN` se usar), com `SECURITY_SCHEDULER_ENABLED=true` e `RUN_SEED=false`.
  3. No serviço `app`, defina `SECURITY_SCHEDULER_ENABLED=false` (os botões "Rodar agora" continuam rodando no `app`).
  4. **Mounts**: monte o mesmo diretório nos dois serviços em `/data/workspaces` (use um *Bind Mount* com o mesmo caminho do host, ex.: `/etc/easypanel/projects/agenthub/workspaces`, porque volumes nomeados não são compartilhados entre serviços).
  5. Defina limites de **CPU/memória** do `worker` na aba **Resources** (ex.: 1 vCPU, 1 GB).

### Ferramentas abertas (opcionais)
Sem nada instalado, o portão roda as **verificações embutidas** (segredos, SAST com CWE e prompt injection, dependências sem versão fixa/sem lockfile, SBOM CycloneDX, licenças, Dockerfile/compose/GitHub Actions e o DAST direcionado do AgentHub nos alvos com autorização válida) e o relatório lista cada ferramenta externa como **"não instalada"**. Para ativá-las, estenda a imagem (ex.: num `Dockerfile.security` usado pelo `worker`):

```dockerfile
FROM <imagem do app>
USER root
RUN apk add --no-cache python3 py3-pip curl \
 && pip install --no-cache-dir --break-system-packages semgrep checkov \
 && curl -sSfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh | sh -s -- -b /usr/local/bin \
 && curl -sSfL -o /usr/local/bin/hadolint https://github.com/hadolint/hadolint/releases/latest/download/hadolint-Linux-x86_64 && chmod +x /usr/local/bin/hadolint
# gitleaks e osv-scanner: baixe o binário da página de releases de cada projeto (Linux x64) para /usr/local/bin
USER nextjs
```

Confira as versões e os checksums nas páginas oficiais antes de usar. O OWASP ZAP (varredura ativa) não está integrado nesta versão: o teste semanal roda a checagem rápida do AgentHub no alvo da agenda (DNS, TLS, headers, cookies, `/.env` e `/.git` expostos, CORS), só leitura e sem payload de ataque, e o relatório diz isso.

### Isolamento
- As ferramentas rodam sem shell, com **ambiente limpo** (nenhuma variável do AgentHub: nada de `DATABASE_URL`, `GITHUB_TOKEN` ou chaves de IA), numa pasta própria da varredura, com timeout e limite de saída.
- O teste dinâmico só acessa alvos de **Segurança → Alvos** com **autorização válida**. Ele fica dentro do escopo (caminho base, incluídos/excluídos, subdomínios) e dos limites (req/s, concorrência, janela, duração), usa só `GET` e sondas mínimas e nunca acessa sites de terceiros.
- **Rede e redirecionamento:**
  - o DNS é resolvido uma vez e a conexão fica presa ao IP validado;
  - redirecionamento para outro domínio é registrado e **não** seguido;
  - metadados de nuvem, loopback e faixas reservadas são sempre bloqueados;
  - rede privada só com alvo **Interno** confirmado por um administrador.
- Cada execução fica registrada no histórico e na auditoria do alvo, e pode ser interrompida.
- Evidências são sempre mascaradas; o Rex usa provas de conceito seguras (ex.: `alert(document.domain)`), sem exfiltrar nada.
- Rex e Bia usam a IA só para análise, triagem e relatório, dentro do limite de custo da missão; o conteúdo do repositório é tratado como **não confiável** (tentativas de prompt injection viram achado).

## Servidor MCP (Muse)

O endpoint é `https://agenthub.seudominio.com/mcp` (Streamable HTTP). Nada novo para instalar: a migration `20261231090000_mcp_access` (chaves, auditoria e idempotência) roda sozinha no start.

1. Garanta `APP_URL` (ou `NEXT_PUBLIC_APP_URL`) com o domínio público em HTTPS: só esse Host é aceito no `/mcp` (proteção contra DNS rebinding). Outros domínios vão em `MCP_ALLOWED_HOSTS`.
2. O proxy do Easypanel já termina o TLS e repassa `X-Forwarded-Proto: https`; requisição HTTP fora do loopback é recusada. Não use `MCP_ALLOW_HTTP` em produção.
3. Entre como administrador → **Acesso MCP** → **Nova chave** com escopo **Leitura**. Copie a chave do diálogo (aparece uma vez) e cole direto no campo de token do Muse. Ela não vai no Environment do Easypanel, no repositório nem em chat.
4. Variáveis opcionais (sem valores secretos):

```env
MCP_ALLOWED_HOSTS=
MCP_ALLOWED_ORIGINS=
MCP_RATE_LIMIT_PER_MIN=60
MCP_MAX_BODY_BYTES=262144
MCP_TOOL_TIMEOUT_MS=20000
MCP_ALLOW_HTTP=false
```

O limite por chave é contado no banco: com mais de uma réplica, vale para todas juntas (se o banco falhar, cada processo cai para o próprio limite, nunca fica sem). A revogação vale na hora em todas (a chave é conferida no banco a cada requisição).

## Vários hosts (réplicas)

Mais de uma réplica do `app` (ou outro serviço com a mesma imagem) divide as missões sozinha: todas usam o **mesmo `DATABASE_URL`** e pegam da fila comum. A migration `20261231100000_worker_queue` roda no start.

1. **Volume comum:** monte o mesmo diretório em `/data/workspaces` em todas as réplicas (*Bind Mount* com o mesmo caminho do host, ex.: `/etc/easypanel/projects/agenthub/workspaces`; volume nomeado não é compartilhado). Sem isso, missão de código só roda no host que a criou e espera por ele na fila.
2. **Mesma chave de cifra:** `SETTINGS_ENCRYPTION_KEY` igual em todas (senão uma réplica não lê as chaves salvas pela outra).
3. **Nomes:** `WORKER_NAME=app-1`, `app-2`… (opcional) para reconhecer cada host em **Workers e fila**.
4. **Capacidade:** `MISSION_WORKER_CONCURRENCY` (padrão 3) por réplica. Uma réplica só de interface usa `MISSION_WORKER_ENABLED=false`.
5. **Nada para desligar:** watchdog, agendador de segurança e fila de reanálise rodam em uma réplica por vez (trava com prazo no banco). `SECURITY_SCHEDULER_ENABLED=false` continua valendo se você quiser tirar o agendador de uma réplica.

```env
MISSION_WORKER_ENABLED=true
MISSION_WORKER_CONCURRENCY=3
MISSION_QUEUE_POLL_MS=5000
MISSION_AUTO_RECOVERIES=2
WORKER_NAME=
```

Se uma réplica cair no meio de uma missão, depois de `MISSION_STALL_MINUTES` (padrão 3) a missão volta para a fila e outra continua de onde parou (até `MISSION_AUTO_RECOVERIES` vezes; depois pausa e espera você). Relógios diferentes entre hosts não atrapalham: os sinais de vida usam o relógio do PostgreSQL.

## Backups
Configure backups do serviço Postgres na aba **Backups** do Easypanel (destino S3-compatível).

## Solução de problemas

| Sintoma | Causa provável |
|---|---|
| Container reinicia em loop com `DATABASE_URL não está definida` | variável ausente no serviço `app` |
| `P1013: invalid port number` ou `[db-url] ERRO` no log | `DATABASE_URL` malformada. O log `[db-url]` diz o motivo: senha com `/ # ? @ :` (troque por uma senha alfanumérica ou codifique: `/`→`%2F`, `#`→`%23`, `?`→`%3F`, `@`→`%40`, `:`→`%3A`), aspas no valor, textos de exemplo (`USUARIO`, `SENHA`) ou dois `?` nos parâmetros |
| `P1001: Can't reach database server` | host errado (use o host interno) ou Postgres ainda subindo; redeploy |
| Telas vazias / organograma sem agentes | seed não rodou: `RUN_SEED=true` + deploy, ou `node prisma/seed.mjs` no console |
| 502 no domínio | porta do domínio diferente de `3000` |
| Faixa amarela "Nenhuma chave gratuita configurada" | nenhuma chave em Provedores de IA nem no ambiente: o AgentHub fica em simulação |
| Missão "aguardando cota gratuita" | todos os provedores gratuitos do agente responderam 429; ela retoma sozinha no horário mostrado. Para acelerar, configure outro provedor |
| Aprovação "Provedor de IA recusou a chave" | chave inválida/revogada ou modelo inexistente (401/403/404): corrija em Provedores de IA e aprove |
| ✗ ao lado de um modelo em Provedores de IA | o provedor não oferece mais esse nome de modelo (conferido ao iniciar e ao salvar a chave): troque em Modelos por provedor |
| Log `[ia] perfil mock; ... nenhum` ao iniciar | nenhuma chave gratuita (normal antes de colar as chaves) |
| Chaves salvas "sumiram" depois de um deploy | `SETTINGS_ENCRYPTION_KEY` mudou ou o volume `/data/workspaces` não é persistente: cole as chaves de novo |
| Não consigo entrar / log `[seed] ATENÇÃO: nenhum usuário cadastrado` | admin não foi criado: defina `ADMIN_EMAIL` e `ADMIN_PASSWORD` e rode o seed (veja "Atualizando uma instalação da v0.1") |
| Log `[seed] admin: ADMIN_PASSWORD fraca` | senha com menos de 10 caracteres ou sem letras e números |
| "Muitas tentativas de login" | 5 senhas erradas em 15 min (por e-mail ou por IP); espere o tempo indicado |
| MCP responde 403 "Host não permitido" | `APP_URL`/`NEXT_PUBLIC_APP_URL` vazio ou com outro domínio: ajuste, ou inclua o host em `MCP_ALLOWED_HOSTS` |
| MCP responde 401 | chave ausente, digitada errada, revogada ou expirada (veja a auditoria em Acesso MCP); a chave vai em `Authorization: Bearer`, nunca na URL |
| MCP responde 429 | passou de `MCP_RATE_LIMIT_PER_MIN` requisições por minuto nessa chave; espere o `Retry-After` |
| Missão "Na fila" que não começa | nenhuma réplica com o worker ligado está viva, todas estão cheias, ou (missão de código) os arquivos estão só no host que a criou: veja **Workers e fila** e monte o mesmo volume em `/data/workspaces` em todas |
| Missão "Interrompida… as retomadas automáticas já foram usadas" | o host caiu mais vezes que `MISSION_AUTO_RECOVERIES` nessa missão: confira os logs da réplica e clique em Retomar |
| Esqueci a senha do admin | ainda não há tela de redefinição: no Console, defina outro `ADMIN_EMAIL` + `ADMIN_PASSWORD` e rode `node prisma/seed.mjs` para criar um novo administrador |
