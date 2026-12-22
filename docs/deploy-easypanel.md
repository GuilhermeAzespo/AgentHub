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
```

- Use a Internal Connection URL do passo 2 e acrescente `?schema=public`.
- `RUN_SEED=true` **apenas no primeiro deploy** (ver passo 7).
- Chaves de API só entram aqui, nunca no repositório.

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
[entrypoint] Iniciando AgentHub em 0.0.0.0:3000
```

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

## Volumes

Na v0.1 **nenhum volume é necessário** para o app: todos os dados ficam no Postgres, cujo volume é gerenciado pelo próprio serviço do Easypanel. Quando o upload de arquivos for implementado (roadmap, fase 3), crie em **Mounts** um volume, por exemplo `agenthub-uploads`, montado em `/app/data/uploads` e com permissão de escrita para o usuário `nextjs` (uid 1001), ou use um storage S3-compatível.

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
