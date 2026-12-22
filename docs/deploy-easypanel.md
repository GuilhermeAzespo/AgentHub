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
LLM_PROVIDER=mock
MOCK_LATENCY_MS=600
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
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
- Chaves de API e senhas só entram aqui, nunca no repositório.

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
[seed] ok: 7 departamentos, 7 agentes, 10 ferramentas.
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
| Faixa vermelha "Provedor de IA mal configurado" | `LLM_PROVIDER` real sem a chave correspondente |
| Não consigo entrar / log `[seed] ATENÇÃO: nenhum usuário cadastrado` | admin não foi criado: defina `ADMIN_EMAIL` e `ADMIN_PASSWORD` e rode o seed (veja "Atualizando uma instalação da v0.1") |
| Log `[seed] admin: ADMIN_PASSWORD fraca` | senha com menos de 10 caracteres ou sem letras e números |
| "Muitas tentativas de login" | 5 senhas erradas em 15 min (por e-mail ou por IP); espere o tempo indicado |
| Esqueci a senha do admin | ainda não há tela de redefinição: no Console, defina outro `ADMIN_EMAIL` + `ADMIN_PASSWORD` e rode `node prisma/seed.mjs` para criar um novo administrador |
