# Acesso interno Roomix - fundacao de identidade e entitlement

Status: Fase 1 isolada. Esta fundacao nao encerra a entrega integral: Console
de usuarios internos, revogacao efetiva de sessoes e Playwright E2E continuam
como Fase 2.

## Decisao

O acesso interno nao deve depender de e-mail hardcoded em runtime. A decisao de
isencao de bloqueios comerciais passa a usar uma dimensao persistente e
ortogonal ao RBAC:

| account_type | Quem e | Gates comerciais |
|---|---|---|
| `CUSTOMER` | Cliente pagante e seus usuarios | aplicam |
| `DEMO` | Conta de demonstracao | aplicam |
| `EMPLOYEE` | Funcionario interno Roomix | isento |
| `SUPER_ADMIN` | Operador interno Roomix | isento |
| `OWNER` | Proprietario da plataforma Roomix | isento |

`security_role` continua respondendo "o que o usuario pode fazer". `account_type`
responde "quem o usuario e" para entitlement comercial.

## Entregue na Fase 1

- `server/security.ts`: `AccountType`, `normalizeAccountType`,
  `resolveEntitlement`, `accountType`/`entitlement` no principal e flags seguras
  em `safeAuthUser`.
- `server/db/authRepository.ts`: leitura de `account_type` nos caminhos reais de
  usuario em SQLite e Postgres.
- `server/db/migrations/postgres/043_account_type_internal_principals.sql` e
  `server/db/migrations/sqlite/044_account_type_internal_principals.sql`:
  coluna `account_type`, CHECK constraint, backfill de operadores internos e
  convergencia idempotente do owner canonico.
- `scripts/platform-ensure-owner.ts`: rotina idempotente e auditada para garantir
  `security_role=SUPER_ADMIN_ROOMIX` e `account_type=OWNER` sem tocar senha,
  token ou credencial existente.
- `scripts/internal-access-entitlement-smoke.ts`: smoke de entitlement, migracao
  SQLite, constraint e leitura real pelo auth store.
- `src/App.tsx`: consumo das flags vindas de `/api/auth/me` para remover
  bloqueio comercial de principals internos, mantendo clientes comuns gated.

## Owner canonico

A rotina e a migration usam `infloworkdigital@gmail.com` como bootstrap de dados.
Isso nao e regra de autorizacao em runtime.

Confirmacao read-only realizada em 2026-06-23 no banco Supabase vinculado:

- `infloworkdigital@gmail.com` existe como usuario ativo
  `user-roomix-superadmin-001`, `security_role=SUPER_ADMIN_ROOMIX`, com
  `last_login_at` recente e vinculo a propriedade
  `prop-44935376-4607-42f9-bf35-28b1fdafe2dd`.
- `infoworkdigital@gmail.com` nao possui registro correspondente em `users`.

A identidade canonica validada para bootstrap e:

- `infloworkdigital@gmail.com`

As grafias verificadas foram:

- `infoworkdigital@gmail.com`
- `infloworkdigital@gmail.com`

Nao criar segunda identidade owner. Se a conta canonica ja existir, preservar
`password_hash`, tokens, sessoes historicas e credenciais.

## Limites da Fase 1

- Nao cria funcionarios internos.
- Nao implementa suspensao, reativacao ou revogacao real.
- Nao garante invalidacao imediata de sessoes antigas apos mudanca de papel.
- Nao toca Roomix Sales, billing, Stripe, BTG ou Channel Manager.
- Nao substitui Playwright E2E.

## Validacao esperada

Executar no worktree limpo:

```bash
npm run internal-access:test
npm run auth:hardening:test
npm run security:test
npm run platform:console:test
npm run lint
npm run build:app
git diff --check
```

`platform:ensure-owner` deve ser executado apenas contra o banco alvo depois da
confirmacao da identidade owner canonica.
