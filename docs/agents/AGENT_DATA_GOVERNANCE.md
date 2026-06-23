# Roomix — Agent Data Governance (retenção, privacidade, LGPD)

> Política de dados `agent_*`. **Nada é apagado automaticamente.** O mecanismo de
> retenção/expurgo (`server/agents/retention.ts`) é **dry-run/desligado por padrão**;
> aprovações e logs de auditoria são **protegidos** (nunca expurgados aqui).

## Mecanismo

- `server/agents/retention.ts` — política + `planAgentDataRetention` (somente leitura, calcula o que SERIA apagado) + `executeAgentDataRetention` (só apaga com `apply:true` **e** categoria `enabled` **e** não `protected`). DB-agnóstico via `AgentRetentionStore` injetável (testável sem banco).
- `scripts/agent-data-retention.ts` — CLI **dry-run**; recusa `--apply` enquanto não houver store DB wired + `ROOMIX_AGENT_RETENTION_ENABLED=true`.
- `scripts/agent-retention-smoke.ts` — testes: dry-run não apaga; categorias desligadas não apagam; protegidas nunca apagam; habilitadas apagam só linhas vencidas; auditoria registrada.
- Auditoria: cada dry-run (`agent_retention_dry_run`) e expurgo (`agent_retention_purge`) é auditável, **sem PII/segredos** no metadata.

## Classificação por categoria

| Categoria | Tabela | Dados pessoais? | Auditar | Acesso | Retenção (default) | Expurgo | Anonimização |
|---|---|---|---|---|---|---|---|
| operational_log | `agent_runs` | minimizado | sim | superadmin | 180d (off) | por idade, opt-in | n/a (sem PII bruta) |
| message | `agent_messages` | minimizado (iniciais/máscara) | sim | superadmin | 90d (off) | por idade, opt-in | PII minimizada na escrita |
| tool_call | `agent_tool_calls` | minimizado | sim | superadmin | 180d (off) | por idade, opt-in | inputs/outputs sanitizados |
| audit_log | `agent_audit_logs` | minimizado | **obrigatório** | superadmin | **manter** | **protegido** | — |
| approval | `approval_requests` | possível (payload) | **obrigatório** | superadmin | **manter** | **protegido** | minimizar payload na origem |
| recommendation | `agent_recommendations` | minimizado | sim | superadmin | manter (valor de negócio) | opt-in | — |
| memory | — | nenhum | — | — | — | sem tabela (stateless por request) |
| metric | — | nenhum | sim | superadmin | — | sem tabela dedicada |
| error | — | minimizado | sim | superadmin | — | capturado em tool_call/audit |
| trace | — | nenhum | sim | superadmin | — | ids em metadata (requestId/traceId) |

> Defaults de retenção são **sugestões**, não aconselhamento jurídico. Ajustar conforme avaliação LGPD do operador.

## Minimização de PII (já aplicada na escrita)

Antes de persistir, o conteúdo passa por `redactAgentSensitiveData` / `sanitizeAuditDetails` (`server/agents/safety.ts`, `server/security.ts`): remove/máscara de password/token/secret/cookie/cpf/cnpj/card/webhook/api-key/document/authorization; emails/telefones mascarados; PII de hóspede reduzida a iniciais; CPF como booleano mascarado. O Tool Gateway nunca registra segredos/PII no audit de decisão.

## Exclusão por titular / tenant / hotel (base)

`deleteOlderThan(table, cutoff)` é o primitivo de expurgo. Para exclusão por tenant/hotel/usuário (LGPD — direito de eliminação), um `AgentRetentionStore` DB-backed deve oferecer um filtro de escopo equivalente, reutilizando o scoping `tenant_id`/`organization_id`/`property_id` já presente nas tabelas `agent_*`. Os artefatos obrigatórios (audit/approval) permanecem protegidos e seguem a política de retenção legal, não o expurgo do agente.

## Ativar (passos do operador)

1. Definir janelas/`enabled` por categoria na política (ou via wrapper de config).
2. Wire um `AgentRetentionStore` DB-backed (SQLite/Postgres) — não incluído nesta fase.
3. `ROOMIX_AGENT_RETENTION_ENABLED=true`.
4. Rodar `tsx scripts/agent-data-retention.ts` (dry-run) e revisar o plano; depois `--apply`.

Migrações: não são necessárias nesta fase (expurgo usa `created_at`/colunas existentes; `deleted_at` já existe em conversations/recommendations). Qualquer alteração de schema futura deve ser **reversível**.

## Riscos / limitações

- `approval_requests.payload_json` pode conter parâmetros sensíveis — minimizar na origem (proposer) e manter protegido.
- Sem store DB wired, o expurgo é apenas planejado (seguro por construção).
- Retenção legal vs. operacional: audit/approval seguem retenção de compliance, fora do expurgo do agente.
