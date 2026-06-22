# Análise de Consistência (pré-implementação) — Controlled Execution Wiring

> FASE 5. Valida o alinhamento entre [Constituição](../../.specify/memory/constitution.md)
> · specs 001–004 · ADR-001..007 · [spec 005](./spec.md) · [ADR-008](./adr-008-execution-endpoint-and-dry-run.md)
> · `plan` · `tasks` · `billingProvisioningOperationsRepository` · padrão de auth
> (`req.security`/`SUPER_ADMIN_ROOMIX`/`SecurityError`) — **antes** de implementar.

## FASE 0 — mapa de auth/RBAC/erro (não reinventar)

| Conceito | Onde (existente) | Uso na B.4 |
|---|---|---|
| Contexto autenticado | `req.security: AuthContext` (`buildAuthContext`, server.ts:1397) | actor confiável do handler |
| Admin | `securityRole === 'SUPER_ADMIN_ROOMIX'` (server.ts:1512) | `ExecutionAuthorizer` default |
| Erro HTTP | `SecurityError(status, code)` | erros tipados → JSON sanitizado |
| Operação persistida | `billing_provisioning_operations` + repo (B.3) | fonte de verdade; carregada por `getById` |
| Estado pronto | `ready_for_external_execution` (ADR-007) | único estado executável |
| Auditoria | `recordPersistentAuditLog` + `sanitizeAuditDetails` | intenção fail-closed |
| Autoridade da aprovação | `approvalResolver` (B.3) | **mantida** (B.4 não re-resolve) |

## Confirmações exigidas (FASE 5)

| Verificação | Veredito | Onde |
|---|---|---|
| **Nenhuma** aprovação vem do request | ✅ | parser estrito; operação é fonte de verdade; CA-B4-1/3 |
| **Nenhum** actor vem do request | ✅ | `req.security`; CA-B4-2; DP-B4-4 |
| **Nenhuma** idempotency key vem do request | ✅ | usa só a persistida; CA-B4-1/3 |
| Operação persistida = fonte de verdade | ✅ | `getById`; validação no banco; CA-B4-3 |
| Actor passa por RBAC confiável | ✅ | `superadminAuthorizer` reusa convenção; CA-B4-2 |
| Operação só pode ser **dry-run** | ✅ | `mode='dry_run'` único permitido; CA-B4-5 |
| **Nenhuma** chamada Stripe | ✅ | dry-run sem SDK/fetch; guard no smoke; CA-B4-5 |
| Auditoria persistente **fail-closed** | ✅ | antes do dry-run; bloqueia em falha; CA-B4-4 |
| Dry-run **não** parece execução | ✅ | `executed:false`; estado fica `ready_…`; CA-B4-5 |
| **Sem** alteração de plano/MRR/acesso/invoice | ✅ | dry-run read-only; CA-B4-5 |
| Domínio B **não** referenciado | ✅ | CA-B4-7; grep de segregação |
| `server.ts` **intocado** | ✅ | registrador isolado; montagem futura (B.5); DP-B4-1 |
| **Nenhum** segredo/PII/payload em response/log/audit | ✅ | sanitização; CA-B4-6 |

## Rastreabilidade (constituição → feature 005)

- **Art. II (segurança)** → actor confiável; auditoria sanitizada fail-closed; sem PII/segredo.
- **Art. III (fonte de verdade)** → operação persistida + aprovação da B.3 mantidas; nada do body.
- **Art. IV (aprovação humana)** → RBAC do operador na entrada + autoridade da B.3 (DP-B4-7/13).
- **Art. V (qualidade)** → testes 1..28; erros tipados; isolado/testável.
- **Art. VI (higiene)** → B4-23; sem migration; sem commit/deploy.

## Riscos residuais

- **Montagem real do endpoint** em `server.ts` (acima do `express.json()` global) +
  habilitar **uma** execução: **B.5**, após consolidar o WIP de `server.ts` + revisão humana.
- **`getById` no store** é a única edição de código fora dos módulos novos — **aditiva**
  (leitura) sobre arquivo da B.3 (untracked), sem schema/migration.

## Conclusão

Consistente. **Pode implementar a Fase B.4** (dry-run-only, sem Stripe, sem montar em
`server.ts`), com **revisão humana no Checkpoint B4** + consolidação do WIP de `server.ts`
antes de uma futura **Fase B.5** de wiring real em staging.
