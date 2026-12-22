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
```

- Use a Internal Connection URL do passo 2 e acrescente `?schema=public`.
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

Na v0.2 **nenhum volume é necessário** para o app: todos os dados ficam no Postgres, cujo volume é gerenciado pelo próprio serviço do Easypanel. Quando o upload de arquivos for implementado (roadmap, fase 3), crie em **Mounts** um volume, por exemplo `agenthub-uploads`, montado em `/app/data/uploads` e com permissão de escrita para o usuário `nextjs` (uid 1001), ou use um storage S3-compatível.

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
