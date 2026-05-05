# Roomix — Railway Staging Deploy

> Documento de referência para deploy staging do Roomix SaaS no Railway.
> Não é produção real. Não ativar OTAs, gateways de pagamento ou Channel Manager real.

## Execucao atual - 2026-05-05

- Branch usada nesta preparacao: `staging`.
- Remote verificado: `origin https://github.com/roomixinflowork-art/roomix-oficial.git`.
- Railway CLI autorizada localmente como conta de staging.
- Projeto Railway vinculado: `triumphant-quietude` (staging operacional).
- App service: `roomix-oficial`.
- PostgreSQL Railway: provisionado e conectado ao app service via `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
- URL staging Railway: `https://roomix-oficial-production.up.railway.app`.
- Deploy conectado ao GitHub na branch `staging`.
- Variavel real do Channel Manager confirmada no codigo: `CHANNEL_MANAGER_BASE_URL`. `CHANNEL_MANAGER_API_BASE_URL` nao e usada.
- Channel Manager mantido em modo seguro: `CHANNEL_MANAGER_MODE=mock`, sem URL real de OTA/CM e sem chamadas a Booking, Airbnb, Expedia ou Hostelworld.
- Gateways reais mantidos desativados: variaveis Mercado Pago, InfinitePay e webhook real vazias/desativadas.
- `db:migrate` roda no startup Railway antes de `npm run start`.
- `db:seed` foi executado apenas com dados QA para validar login e fluxo staging. Nao foi rodado `qa:reset`.
- Roomix Direct agora tem persistencia `booking_engine_settings` compativel com PostgreSQL e migration dedicada.

## Validacoes desta sessao

- `npm run db:migrate`: passou localmente, aplicando `015_booking_engine_settings.sql` em SQLite local.
- `npm run db:test`: passou.
- `npm run security:test`: passou.
- `npm run agents:test`: passou.
- `npm run channel-manager:outbox:test`: passou.
- `npm run i18n:audit`: passou com checklist existente de chaves/hardcoded strings.
- `npm run lint`: passou.
- `npm run build`: passou, incluindo template `motor-1-classico`.
- `git diff --check`: passou.
- `npm run db:postgres:test`: skipped localmente porque `ROOMIX_DATABASE_PROVIDER=postgres` nao estava configurado no shell local.
- `/api/health` em staging: 200 OK, provider `postgres`, `channelMode=mock`.
- Login QA superadmin validado em staging com senha temporaria gerada localmente e nao documentada.
- `/api/auth/me` validado em staging para `superadmin@roomix.test`.
- Roomix Direct preview validado em staging: `/booking-engine/preview/prop-qa-alpha?template=motor-1-classico` retornou 200 e HTML com `ROOMIX_DIRECT_PREVIEW_CONFIG`.
- Disponibilidade Direct validada em staging: `/api/properties/prop-qa-alpha/roomix-direct/availability` retornou 200 com 2 tipos de quarto QA.
- Mapa validado em staging via rota SPA `/?view=map`, retornando HTML da app.
- Logs Railway recentes foram conferidos sem imprimir secrets nesta documentacao; nenhum valor sensivel foi encontrado.
- Variaveis antigas de Channel Manager real (`CHANNEL_MANAGER_BASE_URL`, `CHANNEL_MANAGER_SERVICE_TOKEN`, `CHANNEL_MANAGER_WEBHOOK_SECRET`) removidas do app service; o runtime fica com `CHANNEL_MANAGER_MODE=mock` e outbox worker desativado.
- Deploy Railway validado apos limpeza de variaveis: migration `014_booking_engine_settings.sql` aplicada, app rodando com `PORT` injetado pelo Railway.

## Arquitetura do Deploy

```
┌──────────────────────────────────────────────┐
│              Railway Project                 │
│           "Roomix Staging"                   │
│                                              │
│  ┌────────────────────┐  ┌────────────────┐  │
│  │   App Service       │  │  PostgreSQL    │  │
│  │   (Nixpacks)        │─▶│  (Railway)     │  │
│  │                     │  │                │  │
│  │  npm run build      │  │  DATABASE_URL  │  │
│  │  npm run db:migrate │  │  (auto-ref)    │  │
│  │  npm run start      │  │                │  │
│  └────────────────────┘  └────────────────┘  │
│                                              │
│  URL: https://<app>.up.railway.app           │
└──────────────────────────────────────────────┘
```

- **Tipo:** Fullstack monolítico (Express + React SPA)
- **Builder:** Nixpacks (detecta Node.js via package.json + .nvmrc)
- **Node:** 22 (definido em `.nvmrc` e `engines.node`)
- **Build:** `npm ci && npm run build` (Vite compila SPA para `dist/`)
- **Start:** `npm run db:migrate && npm run start` (tsx server.ts)
- **Porta:** Railway injeta `PORT`; server.ts lê via `process.env.PORT`
- **Banco:** PostgreSQL Railway (referência `${{Postgres.DATABASE_URL}}`)

## Serviços Railway

| Serviço | Tipo | Fonte |
|---------|------|-------|
| Roomix App | App Service (Nixpacks) | GitHub `roomixinflowork-art/roomix-oficial` branch `staging` |
| Roomix Postgres | PostgreSQL Plugin | Railway managed |

## Dominios planejados

Nao aplicar DNS neste passo.

- `roomix.com.br`: dominio do Roomix SaaS principal.
- `managerroomix.com.br`: dominio do Roomix Channel Manager.
- Enquanto o Channel Manager staging nao estiver pronto, o SaaS deve continuar com `CHANNEL_MANAGER_MODE=mock`.
- Depois que o Channel Manager estiver online e validado, configurar no SaaS:

```env
CHANNEL_MANAGER_MODE=api
CHANNEL_MANAGER_BASE_URL=https://managerroomix.com.br
```

Os tokens/segredos compartilhados do Channel Manager devem ser configurados apenas no painel/CLI do Railway, nunca em commit.

## Passo a Passo — Criação no Railway

### 1. Criar Projeto

1. Abrir [railway.com/new](https://railway.com/new)
2. Criar projeto **"Roomix Staging"**

### 2. Adicionar PostgreSQL

1. No projeto, clicar **"+ New"** → **"Database"** → **"PostgreSQL"**
2. Railway provisionará automaticamente as variáveis internas:
   - `DATABASE_URL`
   - `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`

### 3. Criar App Service

1. No projeto, clicar **"+ New"** → **"GitHub Repo"**
2. Selecionar repositório `roomixinflowork-art/roomix`
3. Branch: `staging`
4. Railway detectará `railway.json` automaticamente

### 4. Configurar Variáveis do App Service

No painel do App Service → **"Variables"** → **"Raw Editor"**, colar:

```env
# Runtime
NODE_ENV=production

# Database (referência ao serviço Postgres do Railway)
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=${{Postgres.DATABASE_URL}}

# Auth secrets (gerar valores fortes, nunca reutilizar)
ROOMIX_AUTH_SECRET=<gerar: node -e "console.log(require('crypto').randomBytes(48).toString('base64'))">
JWT_SECRET=<gerar: node -e "console.log(require('crypto').randomBytes(48).toString('base64'))">
AUTH_SESSION_TTL_SECONDS=28800

# Super admin QA (gerar hash: npm run auth:hash -- "senha-temporaria-qa")
ROOMIX_AUTH_SUPER_ADMIN_EMAIL=superadmin@roomix.test
ROOMIX_AUTH_SUPER_ADMIN_PASSWORD_HASH=<hash scrypt gerado>
ROOMIX_SEED_DEFAULT_PASSWORD_HASH=<hash scrypt gerado>

# QA users
ROOMIX_AUTH_QA_MARYNA_EMAIL=maryna.qa@roomix.test
ROOMIX_AUTH_OWNER_EMAIL=owner@roomix.test
ROOMIX_AUTH_RECEPTION_EMAIL=reception@roomix.test
ROOMIX_AUTH_HOUSEKEEPING_EMAIL=housekeeping@roomix.test
ROOMIX_AUTH_OWNER_PROPERTY_IDS=prop-qa-alpha
ROOMIX_AUTH_RECEPTION_PROPERTY_IDS=prop-qa-alpha
ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS=prop-qa-alpha

# Tenant/org defaults
ROOMIX_DEFAULT_TENANT_ID=tenant-roomix-qa
ROOMIX_DEFAULT_ORGANIZATION_ID=org-roomix-qa
ROOMIX_DEFAULT_WORKSPACE_ID=ws-roomix-qa

# URLs (atualizar após primeiro deploy para usar URL real Railway)
APP_URL=https://<app>.up.railway.app
FRONTEND_ORIGIN=https://<app>.up.railway.app
VITE_API_BASE_URL=/api

# Channel Manager — MODO MOCK para staging
CHANNEL_MANAGER_MODE=mock
CHANNEL_MANAGER_OUTBOX_WORKER_ENABLED=false

# Nao configurar URL real do Channel Manager neste primeiro deploy.
# A variavel reconhecida pelo codigo e CHANNEL_MANAGER_BASE_URL.
# Deixe CHANNEL_MANAGER_BASE_URL, CHANNEL_MANAGER_SERVICE_TOKEN e
# CHANNEL_MANAGER_WEBHOOK_SECRET vazias ate existir um CM staging seguro.

# Security hardening
ROOMIX_LOGIN_RATE_LIMIT_WINDOW_MS=900000
ROOMIX_LOGIN_RATE_LIMIT_MAX=8
ROOMIX_SENSITIVE_RATE_LIMIT_WINDOW_MS=60000
ROOMIX_SENSITIVE_RATE_LIMIT_MAX=120
ROOMIX_JSON_BODY_LIMIT=1mb
ROOMIX_MAX_UPLOAD_BYTES=10485760

# Encryption (gerar: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
ROOMIX_FIELD_ENCRYPTION_KEY=<gerar 64 hex chars>
PAYMENT_TOKEN_ENCRYPTION_KEY=<gerar 64 hex chars>

# Channel Manager mock scoping
ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS=prop-qa-alpha

# Payment gateways — DESATIVADOS em staging
MERCADO_PAGO_CLIENT_ID=
MERCADO_PAGO_CLIENT_SECRET=
INFINITEPAY_API_BASE_URL=
PAYMENT_WEBHOOK_SECRET=
```

> **IMPORTANTE:** Após o primeiro deploy, copiar a URL real gerada pelo Railway e
> atualizar `APP_URL`, `FRONTEND_ORIGIN`, e `VITE_API_BASE_URL` com o valor correto.

### 5. Remover PORT fixo

Railway injeta `PORT` automaticamente. **NÃO** definir `PORT=3000` manualmente.
O server.ts já lê `process.env.PORT` (linha 894).

### 6. Deploy

Após configurar variáveis, clicar **"Deploy"** no App Service ou fazer push para branch `staging`.

## Comandos de Migration/Seed

### Migrations

O `railway.json` roda `npm run db:migrate` automaticamente antes do `npm run start`.

Para rodar manualmente no Railway:

```bash
# Via Railway CLI (se instalado)
railway run npm run db:migrate
```

### Seed QA

Rodar seed QA após primeiro deploy:

```bash
railway run npm run db:seed
```

O seed cria **apenas dados QA**:

| Entidade | IDs |
|----------|-----|
| Tenant | `tenant-roomix-qa` |
| Organizações | `org-roomix-qa` (Growth), `org-roomix-starter-qa` (Starter) |
| Propriedades | `prop-qa-alpha`, `prop-qa-beta`, `prop-qa-starter` |
| Usuários | `superadmin@roomix.test`, `maryna.qa@roomix.test`, `owner@roomix.test`, `reception@roomix.test`, `housekeeping@roomix.test` + admin/viewer QA |
| Quartos | 101, 102 (Alpha), 201 (Alpha Family), 301/302 (Beta), 101 (Starter) |
| Reservas | 3 reservas QA ficticias |
| Tarifas | Templates e calendário QA |

> Nenhum dado real é criado. Todos emails @roomix.test.

## Validação Pós-Deploy

### Checklist

```bash
# 1. Healthcheck
curl https://<app>.up.railway.app/api/health

# 2. Login superadmin QA
curl -X POST https://<app>.up.railway.app/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"superadmin@roomix.test","password":"<senha-qa>"}'

# 3. Verificar sessão
curl https://<app>.up.railway.app/api/auth/me \
  -H "Cookie: <cookie do login>"

# 4. Verificar banco PostgreSQL nos logs
# - logs devem mostrar "Roomix database provider: postgres"
# - NÃO deve aparecer "sqlite"
```

### O que validar

- [ ] `/api/health` retorna 200
- [ ] Login superadmin QA funciona
- [ ] `/api/auth/me` retorna dados corretos
- [ ] Banco conectado em PostgreSQL (não SQLite)
- [ ] Roomix Direct básico não quebra
- [ ] Mapa de quartos carrega
- [ ] Logs Railway NÃO contêm:
  - DATABASE_URL completa
  - Auth secret
  - Tokens
  - Cookies
  - Senhas
- [ ] OTA real NÃO foi chamada
- [ ] Gateway real NÃO foi chamado

## Rollback

### Opção 1: Re-deploy commit anterior

No painel Railway → App Service → Deployments → selecionar deploy anterior → "Redeploy"

### Opção 2: Git revert

```bash
git revert HEAD
git push origin staging
```

Railway auto-deploya o novo commit na branch `staging`.

### Opção 3: Parar o serviço

No painel Railway → App Service → Settings → "Remove Service" (remove apenas o serviço, não o PostgreSQL).

## O que NÃO está ativo

| Item | Status Staging |
|------|---------------|
| OTA Booking.com | ❌ Desativado |
| OTA Airbnb | ❌ Desativado |
| OTA Expedia | ❌ Desativado |
| Mercado Pago real | ❌ Desativado |
| InfinitePay real | ❌ Desativado |
| Webhook pagamento real | ❌ Desativado |
| Channel Manager real | ❌ Mock only |
| Outbox Worker | ❌ Desativado |
| Motor público real | ❌ Preview only |
| Dados clientes reais | ❌ Apenas QA |

## Riscos Conhecidos

1. **tsx em runtime**: O server roda via `tsx server.ts` (TypeScript transpilado on-the-fly). Para produção real, considerar pré-compilar com `tsc` ou `esbuild`. Para staging é aceitável.

2. **server.ts monolítico**: O arquivo tem ~4500 linhas. Para produção, considerar modularizar. Para staging não impacta.

3. **Motor Roomix Direct**: O template `motor-1-classico` e compilado por `npm run build` para `dist/booking-engine/templates/motor-1-classico`. O preview em producao injeta a configuracao dinamica no HTML compilado e bloqueia acoes de reserva/checkout ate publicacao real. Validar apos deploy.

4. **Memória**: Railway free/hobby tiers têm limites. Monitorar uso após seed completo.

5. **SSL/TLS**: Railway provê HTTPS automaticamente na URL `.up.railway.app`.

## Variáveis que NÃO devem ter valores reais

- `MERCADO_PAGO_CLIENT_ID` / `MERCADO_PAGO_CLIENT_SECRET`
- `INFINITEPAY_API_BASE_URL` (produção)
- `PAYMENT_WEBHOOK_SECRET` (produção)
- `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`
- Service tokens de produção
- Credenciais de OTAs reais

## Referências

- [railway.json Schema](https://docs.railway.com/reference/config-as-code)
- [Railway PostgreSQL](https://docs.railway.com/databases/postgresql)
- [Railway Variables](https://docs.railway.com/guides/variables)
- `docs/POSTGRESQL.md` — PostgreSQL local/dev
- `docs/SECURITY.md` — Base de segurança
- `docs/STAGING.md` — Deploy VPS/Docker (alternativo)
