# Roomix Security Auditor

## Objetivo

O `roomix_security_auditor` e um agente interno read-only para mapear riscos de seguranca, autorizacao e isolamento multi-tenant na Roomix. Ele ajuda a revisar endpoints, stores, tools de agente, logs, LLM context, pagamentos, FNRH, channel manager e uso de IDs sensiveis.

Ele nao executa correcoes, nao altera dados de producao, nao envia mensagens e nao deve expor secrets.

## Escopo

- Rotas `/api` e middleware de autenticacao/autorizacao.
- Uso de `tenantId`, `organizationId`, `accountId`, `propertyId`, `reservationId`, `guestId`, `roomId`, `roomTypeId`, `paymentId` e `userId`.
- Repositories/stores com `AuthContext`, `tenant_id` e `property_id`.
- Agent Orchestrator, agent tools, provider LLM e auditoria.
- Integracoes de canal/channel manager.
- Check-in/FNRH e dados documentais.
- Pagamentos, webhooks e gateways.
- Migrations e pontos inconclusivos de RLS/policies.

## Permissoes

- Acesso permitido apenas para `SUPER_ADMIN_ROOMIX`.
- Tool permitida: `getTenantIsolationReport`.
- Nao pode usar tools operacionais de cliente.
- Nao pode escrever em producao.
- Cliente/usuario sem permissao deve receber erro seguro e tentativa auditada.

## Tool

`getTenantIsolationReport(scope)` retorna:

- `overallRisk`: `low`, `medium`, `high` ou `critical`.
- `surfaceAreas`: superficies sensiveis mapeadas.
- `findings`: achados com severidade, evidencia curta, impacto, recomendacao e cobertura de teste.
- `positiveControls`: controles confirmados por leitura estatica/teste.
- `testsRecommended`: testes que ainda devem existir.
- `testsAdded`: smokes encontrados no projeto.

O relatorio e conservador: ponto inconclusivo nao deve ser vendido como seguro.

## Severidades

- `critical`: exposicao ou bypass provavel de tenant/auth/admin.
- `high`: rota/tool sensivel sem guard evidente ou risco forte de IDOR.
- `medium`: escopo vindo do cliente, permissao inconclusiva ou teste ausente em superficie sensivel.
- `low`: melhoria de hardening ou cobertura.
- `info`: contexto util sem risco imediato.

## Como Rodar

Use Node >= 22 por causa de `node:sqlite`.

```bash
npm run lint
npm run build:app
node node_modules/tsx/dist/cli.mjs scripts/agent-orchestrator-smoke.ts
node node_modules/tsx/dist/cli.mjs scripts/agent-security-smoke.ts
```

Se o Node do PATH for v20, use o runtime empacotado do Codex/Roomix:

```powershell
& 'C:\Users\ADM\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' 'node_modules\tsx\dist\cli.mjs' 'scripts\agent-security-smoke.ts'
```

## Limites Atuais

- O scan e estatico e nao substitui review manual.
- RLS/policies podem aparecer como inconclusivos quando a protecao e app-layer.
- Alguns blocos de rota grandes podem exigir revisao humana para confirmar middleware.
- O agente nao prova ausencia de IDOR em todos os endpoints por `reservationId`, `guestId` ou `paymentId`; os smokes cobrem os fluxos principais de agente.

## Proximos Passos

- Adicionar check de CI para novas rotas `/api/properties/:propertyId` sem guard.
- Expandir smokes por entidade: reservas, hospedes, pagamentos, FNRH e channel manager.
- Adicionar store read-only de matriz de usuarios/permissoes para auditoria.
- Exigir security auditor antes de habilitar qualquer tool de escrita com human approval.
