# Roadmap do AgentHub

## Fase 1 (concluída): fundação
- Modelo de dados completo, equipe inicial (seed idempotente), orquestrador com plano, paralelismo, revisão, aprovações e limites.
- `MockProvider` e ferramentas simuladas; telas do MVP; Docker + Easypanel; testes do fluxo e das regras.

## Fase 1.5 (concluída): acesso e experiência
- Login com sessão em cookie `httpOnly`, hash scrypt, limite de tentativas e rotas protegidas; admin inicial por variáveis de ambiente.
- Componentes de formulário próprios (Select, DatePicker pt-BR, DropdownMenu, Checkbox/RadioCard) e filtros no quadro de tarefas.
- Escritório virtual em pixel art (`/escritorio`) com o estado derivado dos dados reais.

Próximos passos desta frente: gestão de usuários pela interface (convites, papéis, troca/redefinição de senha), limpeza periódica de sessões expiradas e de `LoginAttempt` antigos, SSE no lugar do polling do escritório e sons/emotes opcionais.

## Fase 2: IA de verdade e execução robusta
1. **Provedor Anthropic real** (`AnthropicProvider.complete`), com contagem de tokens e custo reais e prompt caching do system prompt por agente. Depois OpenAI e modelos locais (API compatível com OpenAI).
2. **Fila de jobs persistente** (ex.: pg-boss sobre o próprio Postgres) no lugar da execução em processo: sobrevive a restarts, permite workers separados e recupera tarefas `IN_PROGRESS` órfãs.
3. **Streaming de progresso** (SSE) no lugar do polling, com mensagens `PROGRESS` durante a execução.

## Fase 3: ferramentas reais com segurança
- Pesquisa web real (Leo), sandbox de código isolado (Kai), análise de planilhas/CSV (Mia).
- Ferramentas sensíveis reais (e-mail, publicação) com aprovação obrigatória e trilha de auditoria do que foi efetivamente executado.
- Upload de arquivos por missão: volume persistente no Easypanel ou storage S3-compatível.

## Fase 4: corporação configurável
- CRUD de agentes, departamentos e permissões pela interface (sem editar o seed).
- Modelo por agente (ex.: Atlas num modelo mais forte, Leo num mais barato) e orçamento por agente/departamento.
- Memória corporativa consultável (busca semântica/pgvector) e usada nos prompts.
- Novos departamentos: Design, Comunicação, Financeiro, Suporte.

## Fase 5: operação
- Métricas de custo por missão, agente e modelo; alertas.
- Prazos com lembretes e escalonamento automático.
- Templates de missão e missões recorrentes (agendadas).
