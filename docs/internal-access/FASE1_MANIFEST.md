# Manifesto da Fase 1 - internal access foundation

Data: 2026-06-23

Worktree limpo: `C:\Users\ADM\Documents\roomix-internal-access-foundation`

Branch: `fix/internal-access-foundation`

Base: `54fa0d7cfa027dd51b24b9bc1322dcddc2ff9d68`

## Propriedade das alteracoes

Arquivos alterados cirurgicamente:

- `server/security.ts`: adiciona `AccountType`, normalizacao e decisao de
  entitlement comercial separada de RBAC; tambem declara metadados opcionais
  de service principal ja consumidos por caminhos de aprovacao existentes.
- `server/db/authRepository.ts`: carrega `account_type` nos caminhos reais de
  autenticacao SQLite/Postgres.
- `src/App.tsx`: consome flags de entitlement vindas do backend para liberar
  modulos SaaS nao-internos a principals internos, sem expor modulos do Console.
- `package.json`: registra scripts `platform:ensure-owner` e
  `internal-access:test`.

Arquivos novos da fundacao:

- `server/db/migrations/postgres/043_account_type_internal_principals.sql`
- `server/db/migrations/sqlite/044_account_type_internal_principals.sql`
- `scripts/platform-ensure-owner.ts`
- `scripts/internal-access-entitlement-smoke.ts`
- `docs/internal-access/ARQUITETURA-ACESSO-INTERNO.md`
- `docs/internal-access/FASE1_MANIFEST.md`

## Owner canonico

Consulta read-only no Supabase vinculado confirmou:

- `infloworkdigital@gmail.com`: existe, ativo, `SUPER_ADMIN_ROOMIX`, usuario
  `user-roomix-superadmin-001`, com login recente e vinculo de propriedade.
- `infoworkdigital@gmail.com`: sem registro em `users`.

Portanto, a conta canonica para bootstrap idempotente e
`infloworkdigital@gmail.com`.

## Excluidos do commit

Nao pertencem a esta Fase 1:

- billing, Stripe, BTG ou precificacao;
- Roomix Sales;
- Channel Manager, salvo referencias pre-existentes nao tocadas;
- agent loops;
- polimento operacional de notificacoes;
- UI de gestao de funcionarios internos;
- endpoints de revogacao/suspensao/reativacao;
- Playwright E2E.

## Comparacao com worktree sujo original

O worktree original `C:\Users\ADM\Documents\remix_-roomix-v6.7.1-github-v1.0`
continua preservado e possui WIP amplo fora deste escopo. Este worktree limpo
reconstruiu somente os arquivos e hunks listados acima.

## Gate de lint

`npm run lint` foi executado neste worktree limpo. Os erros de principalidade
em `AuthContext` foram corrigidos dentro de `server/security.ts`. O blocker
remanescente esta em `src/components/billing/saas/InvoicesArea.tsx`, arquivo de
billing explicitamente excluido do escopo desta Fase 1. Nenhum hunk de billing
foi incluido neste commit.
