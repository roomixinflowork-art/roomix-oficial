# Roomix Security Gates

## Objetivo

O Security Gate impede regressões em rotas, repositories, services e tools de agentes que manipulam dados sensíveis da Roomix. Ele é uma verificação local/CI read-only: não altera dados de produção e não executa ações de produto.

## Como Rodar

```bash
npm run agent:security:gate
```

Para validar o próprio gate com fixtures sintéticas:

```bash
npm run agent:security:gate:self-test
```

O relatório JSON é gravado em:

```text
tmp/agent-security-gate-report.json
```

## O Que O Gate Verifica

- Rotas `/api` sem autenticação confirmada.
- Rotas com `propertyId` sem validação de acesso por propriedade.
- Endpoints internos/admin sem guard `SUPER_ADMIN_ROOMIX`.
- Rotas de pagamento, reserva, hóspede, canal, FNRH, quarto/unidade, usuário ou permissão sem guard de escopo/permissão evidente.
- Repositories que consultam, atualizam ou removem por ID direto sem escopo `tenant_id`, `property_id`, `organization_id` ou controle equivalente.
- Tools de agentes não registradas na matriz de permissões.
- Agent chat aceitando `readOnly` do frontend em vez de forçar read-only no backend.
- Provider LLM sem sanitização central de contexto.
- Secrets, tokens, hashes ou envs sensíveis no frontend.
- Respostas backend que podem expor campos sensíveis.
- Erros retornando stack trace ou mensagem crua ao frontend.

IDs monitorados incluem `accountId`, `propertyId`, `tenantId`, `organizationId`, `userId`, `reservationId`, `guestId`, `roomId`, `roomTypeId`, `paymentId`, `channelId` e `integrationId`.

## Severidades

- `critical`: falha que pode permitir acesso sem auth, quebra de tenant isolation, exposição de segredo ou tool sem matriz de permissão.
- `high`: padrão perigoso que deve bloquear CI até correção ou justificativa explícita.
- `medium`: ponto que exige revisão humana, mas não bloqueia por padrão.
- `low` e `info`: visibilidade operacional.

O status final é `FAIL` quando há achados ativos `critical` ou `high`.

## Como Corrigir Findings

- Use guards existentes, como `requireDbPropertyAccess`, `assertUserPropertyAccess`, `assertUserAccountAccess`, `requireDbPermission`, `requireSuperadmin` ou `requirePlatformSuperadmin`.
- Nunca confie em `role`, `accountId` ou `propertyId` vindos do frontend.
- Filtre queries por `tenant_id` e `property_id` quando o dado for escopado por propriedade.
- Registre novas agent tools na matriz de permissões antes de expor no orquestrador.
- Sanitizar contexto LLM com `buildSafeLlmInput` e `redactAgentSensitiveData`.
- Retorne flags ou resumos públicos em vez de tokens, secrets, hashes, cookies ou payloads brutos.

## Allowlist

A allowlist fica em:

```text
scripts/security-gate-allowlist.json
```

Cada item deve ser específico e conter:

- `id`
- `arquivo`
- `motivo`
- `controleCompensatorio`
- `data`
- `owner`

Não use wildcard nem exceções amplas. A allowlist mantém visibilidade no relatório e não deve ser usada para mascarar risco real.

## Integração No CI

Adicione o comando ao pipeline depois de instalar dependências e antes do build/deploy:

```bash
npm run agent:security:gate
```

O comando retorna exit code diferente de zero quando o status é `FAIL`.

## Agent Center

O Agent Center lê `tmp/agent-security-gate-report.json` e mostra o último status em um card read-only. A tela não executa o gate; ela apenas exibe o relatório gerado localmente ou no CI.

## Limitações

- A análise é estática e conservadora; controles indiretos podem exigir ajuste de heurística ou allowlist específica.
- O gate não substitui testes de isolamento multi-tenant, smoke tests ou revisão humana.
- O scanner prioriza padrões acionáveis e pode não entender todos os fluxos dinâmicos.

