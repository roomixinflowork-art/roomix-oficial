# Análise de Consistência (pré-implementação) — Approval & Audit Boundary

> FASE 5. Valida o alinhamento entre [Constituição](../../.specify/memory/constitution.md)
> · specs 001/002/003 · ADR-001..005 · [spec 004](./spec.md) · [ADR-006](./adr-006-trusted-approval-resolution.md)
> · [ADR-007](./adr-007-provisioning-operations-and-mandatory-audit.md) · `plan` · `tasks`
> · `approvalRequestsRepository` · `recordPersistentAuditLog` — **antes** de implementar.

## FASE 0 — mapa do modelo existente (não reinventar)

| Conceito | Onde (existente) | Uso na B.3 |
|---|---|---|
| Pedido de aprovação | `approval_requests.id` | `approvalRequestId` do comando |
| Status aprovado | `status='approved'` | gate do resolver |
| Ator aprovador | `decided_by_actor` | auditoria |
| Ator solicitante | `proposed_by_actor` | `requestedBy` / binding |
| Ação aprovada | `action_type` | binding `operationType→actionType` |
| Entidade/escopo | `target_entity_type/id` + `property_id`/`tenant_id` | binding billing account/subscription |
| Payload + hash | `payload_json` + `payload_hash` (canônico) | carrega provider/env/idempotencyKey; anti-tamper |
| Expiração | `expires_at` (+ auto-expira pendentes) | gate do resolver |
| Consumo/reuso | `execution_status` (`none/executing/executed/failed`) + `markExecutionStarted` (só de `none/failed`) | + `billing_provisioning_operations` por idempotency key |
| Auditoria persistente | `recordPersistentAuditLog` + `sanitizeAuditDetails` | audit obrigatório fail-closed |
| Correlação | idempotency key determinística (`buildIdempotencyKey`) | chave da operação |

## Confirmações exigidas (FASE 5)

| Verificação | Veredito | Onde |
|---|---|---|
| Aprovação **não** confiada ao caller | ✅ | resolver usa `getById` da fonte persistida; ADR-006 |
| `approvalRequestId` validado contra fonte persistente | ✅ | B3.2; CA-B3-1 |
| Approval ligada ao **comando exato** | ✅ | actionType+entity+provider+env+idempotency key + payloadHash; CA-B3-2 |
| Approval **não** reutilizável p/ entidade/ação diferente | ✅ | B3.2/B3.3; CA-B3-2/3; regra 5/7 |
| **Retry idempotente** da mesma ação possível | ✅ | UNIQUE idempotency key; regra 6; CA-B3-3 |
| Auditoria persistente **antes** da futura escrita | ✅ | B3.4; regra 8 |
| Falha da auditoria inicial **bloqueia** | ✅ | fail-closed; regra 10; CA-B3-4 |
| Recuperação pós-sucesso externo idempotente | ✅ | `persistence_recovery_required`; regra 11; CA-B3-5 |
| **Nenhuma** chamada Stripe | ✅ | fronteira para em `ready`; CA-B3-6; smoke prova 0 chamadas |
| Domínio A × B separados | ✅ | zero ref Domínio B; CA-B3-7 |
| **Nenhuma** alteração comercial automática | ✅ | regra 12; não toca plano/MRR/acesso/paid |
| `server.ts` intocado | ✅ | módulos novos; só importa tipos/helpers |
| **Nenhum** segredo/PII/payload em log/DB | ✅ | `sanitizeAuditDetails`; comando sanitizado |

## Rastreabilidade (constituição → feature 004)

- **Art. II (segurança)** → auditoria persistente sanitizada; sem PII/segredo; fail-closed.
- **Art. III (fonte de verdade)** → nenhuma decisão comercial do Stripe; resolver confiável.
- **Art. IV (aprovação humana)** → validação na fonte persistida + binding ao comando.
- **Art. V (qualidade)** → testes 1..22; idempotência; erros tipados.
- **Art. VI (higiene)** → B3-25; migrations aditivas; sem commit/deploy.

## Riscos residuais

- **Sem estado `revoked` nativo** em `approval_requests` → tratado como `status!='approved'`
  + operação `cancelled`. Estado dedicado fica para fase futura, se necessário.
- **`recordPersistentAuditLog` é síncrono/SQLite** → na B.3 a auditoria é **injetável**
  (a fronteira é DB-agnóstica); o wiring futuro (B.4) liga ao helper do provider ativo.
- **Wiring real do endpoint/provider** → permanece **pendente** (B.4), sem duplicar
  regra de aprovação/auditoria.

## Conclusão

Consistente. **Pode implementar a Fase B.3** (sem chamada Stripe, fronteira que para em
`ready_for_external_execution`), com **revisão humana no Checkpoint B3** antes de uma
futura Fase B.4 de wiring controlado em staging.
