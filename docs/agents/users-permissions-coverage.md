# Roomix Agent: Users & Permissions Coverage

## Objetivo

Adicionar leitura read-only de usuarios e permissoes por propriedade para o Roomix Agent, Agent Center e module coverage. A cobertura existe para diagnostico operacional e auditoria de acesso, sem alterar usuarios, permissoes, convites, senhas ou comunicacoes.

## Fontes Reais

- `users`: identidade, nome, e-mail, `security_role`, status e versao de sessao.
- `user_property_access`: vinculo entre usuario, tenant, conta, propriedade, role e `permissions_json`.
- `AuthContext`: tenant, organizacao, propriedades permitidas, role e permissoes da sessao.
- `authStore.assertUserPropertyAccess`: controle obrigatorio antes de qualquer leitura por `propertyId`.
- `permissionsForRole`: resumo das permissoes efetivas por role quando `permissions_json` nao traz override.

## Contrato da Tool

`getPropertyUsersPermissionsHealth(propertyId)` retorna:

- status: `configured`, `partially_configured`, `missing` ou `unavailable`;
- contagem de usuarios e usuarios ativos;
- roles agregadas;
- riscos e recomendacoes;
- evidencias seguras;
- `accessEntries` apenas para `SUPER_ADMIN_ROOMIX`, com e-mail mascarado.

Usuarios comuns recebem apenas agregados, sem lista nominal e sem e-mails. A tool nunca retorna `password_hash`, tokens, cookies, secrets, hashes ou `permissions_json` bruto.

## Seguranca

- A propriedade e validada no backend antes da leitura.
- Queries sempre filtram `tenant_id`, `organization_id`, `property_id` e `deleted_at`.
- `roomix_client_assistant` nao tem acesso a essa tool.
- `roomix_property_ops_analyst` pode usar a tool para propriedade autorizada.
- `roomix_security_auditor` pode usar a tool apenas como `SUPER_ADMIN_ROOMIX` e quando houver `propertyId`.
- Recomendacoes internas sao criadas apenas para `SUPER_ADMIN_ROOMIX` e deduplicadas pela store de recomendacoes.

## Como Testar

```bash
npm run lint
npm run build:app
npm run agent:security:gate
npm run agent:security:gate:self-test
node_modules/tsx/dist/cli.mjs scripts/agent-users-permissions-smoke.ts
```

No Windows com runtime Node v24 do Codex, use:

```bash
C:\Users\ADM\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe node_modules\tsx\dist\cli.mjs scripts\agent-users-permissions-smoke.ts
```

## Limites Atuais

- Nao ha historico dedicado de alteracoes de permissoes por usuario.
- Nao ha drill-down visual de cada permissao efetiva no Agent Center.
- E-mails ficam mascarados mesmo para superadmin dentro dos agentes, por padrao conservador.
