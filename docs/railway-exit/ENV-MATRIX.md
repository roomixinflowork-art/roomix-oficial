# Matriz de variáveis de ambiente

> FASE 0 — 2026-06-11. **Apenas NOMES** (valores nunca foram lidos/registrados). Inventário extraído por varredura de `process.env`/`import.meta.env` nos 4 repos. O conjunto realmente SETADO em cada serviço Railway é lacuna de painel (RISKS P0 #2) — o diff "setadas vs lidas" é entregável do Gate 1.
>
> Legenda de escopo: **F** = frontend pública (entra no bundle; só URLs/flags públicas), **B** = backend privada, **S** = secret (marcar Sensitive no destino), **D** = database, **build** = consumida no build.

## Ambientes-alvo (a formalizar no Gate 1)

| Ambiente | Frontend | Backend | Banco |
|---|---|---|---|
| local | Vite dev | tsx local | SQLite (SaaS/CM dev) ou Postgres local |
| preview | Vercel preview | host de preview / serverless POC | Supabase homolog (🔒 quando autorizado) |
| staging/homolog | Vercel ou VPS (decisão) | VPS atual ou host novo | Supabase homolog |
| production | Vercel | host always-on (Opção A) | Supabase production (🔒) |

Regras: split runtime (:6543, pgbouncer) vs migration (:5432) para Postgres; secrets nunca no repo; `VITE_*` são build-time e públicas por definição.

## 1. Roomix SaaS

### Database (D)
`DATABASE_URL`, `DATABASE_URL_MIGRATION` (novo, branch deploy), `ROOMIX_DATABASE_PROVIDER`, `ROOMIX_DATABASE_MODE`, `ROOMIX_DATABASE_POOL_MAX`, `ROOMIX_DATABASE_IDLE_TIMEOUT_MS`, `ROOMIX_DATABASE_CONNECTION_TIMEOUT_MS`, `ROOMIX_DATABASE_SSL`, `ROOMIX_DATABASE_SSL_REJECT_UNAUTHORIZED`, `ROOMIX_DATABASE_SSL_CA` (novos, branch deploy), `PGSSLMODE` (só scripts de backup). Legado Railway a aposentar: `DATABASE_PUBLIC_URL`, `POSTGRES_URL` (lidos em scripts de QA).

### Secrets (S)
`JWT_SECRET` / `ROOMIX_AUTH_SECRET`, `ROOMIX_AUTH_DEFAULT_PASSWORD_HASH`, `ROOMIX_SEED_DEFAULT_PASSWORD_HASH`, `ROOMIX_AUTH_SUPER_ADMIN_PASSWORD_HASH`, `ROOMIX_FIELD_ENCRYPTION_KEY`, `PAYMENT_TOKEN_ENCRYPTION_KEY`, `CHANNEL_MANAGER_SERVICE_TOKEN`, `CHANNEL_MANAGER_WEBHOOK_SECRET`, `MERCADO_PAGO_CLIENT_SECRET`, `MERCADO_PAGO_WEBHOOK_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `INFINITEPAY_ACCESS_TOKEN`, `EMAIL_API_KEY`, `RESEND_API_KEY`, `POSTMARK_API_KEY`, `SENDGRID_API_KEY`, `SMTP_PASS`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CLAUDE_API_KEY`, `GEMINI_API_KEY`, `MINIMAX_API_KEY`, `ROOMIX_OPENAI_API_KEY`, `ROOMIX_ANTHROPIC_API_KEY`, `ROOMIX_GEMINI_API_KEY`, `ROOMIX_MINIMAX_API_KEY`, `JARVIS_OPERATOR_TOKEN`, `ROOMIX_AGENT_SERVICE_TOKEN`. Legado morto: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (placeholders sem uso — limpar).

> Críticas no cutover (verbatim): `PAYMENT_TOKEN_ENCRYPTION_KEY`, `ROOMIX_FIELD_ENCRYPTION_KEY`, `ROOMIX_AUTH_SECRET`/`JWT_SECRET`.

### Frontend públicas (F, build-time)
`VITE_API_BASE_URL`, `VITE_PLATFORM_CONSOLE_URL` (escopo duplo: também lida no backend p/ CORS — precisa existir nos DOIS lugares), `VITE_NEW_MAP_DISABLED`, `VITE_NEW_MAP_ENABLED`.

### Backend privadas (B) — principais grupos
- **Servidor/URLs**: `PORT`, `API_PORT`, `NODE_ENV`, `APP_URL`, `FRONTEND_ORIGIN`, `APP_PUBLIC_URL`, `ROOMIX_PUBLIC_URL` (precedência `ROOMIX_PUBLIC_URL > APP_PUBLIC_URL > FRONTEND_ORIGIN > APP_URL`), `EXTRA_ALLOWED_ORIGINS`.
- **Auth/segurança**: `AUTH_SESSION_TTL_SECONDS`, `ROOMIX_AUTH_LOCKOUT_*` (3), `ROOMIX_PASSWORD_MIN_LENGTH`, `ROOMIX_MFA_REQUIRED`, `ROOMIX_LOGIN_RATE_LIMIT_*` (2), `ROOMIX_SENSITIVE_RATE_LIMIT_*` (2), `ROOMIX_JSON_BODY_LIMIT`, `ROOMIX_MAX_UPLOAD_BYTES`, `ROOMIX_AUTH_SUPER_ADMIN_EMAIL`.
- **Tenancy/defaults**: `ROOMIX_DEFAULT_TENANT_ID`, `ROOMIX_DEFAULT_ORGANIZATION_ID`, `ROOMIX_DEFAULT_WORKSPACE_ID`, `ROOMIX_DEFAULT_PROPERTY_ID`, `ROOMIX_TENANT_ID`, `ROOMIX_ORGANIZATION_ID`, `ROOMIX_WORKSPACE_ID`, `ROOMIX_AUTH_OWNER_PROPERTY_IDS`, `ROOMIX_AUTH_RECEPTION_PROPERTY_IDS`, `ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS`, `ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS`, `ROOMIX_PAYMENT_GATEWAYS_ENABLED_PROPERTY_IDS`, `ROOMIX_DIRECT_ADVANCED_INTEGRATIONS_ENABLED_PROPERTY_IDS`. ⚠️ worker de comunicação cai para defaults de QA se `ROOMIX_DEFAULT_*` faltarem.
- **Channel Manager**: `CHANNEL_MANAGER_MODE`, `CHANNEL_MANAGER_BASE_URL`, `CHANNEL_MANAGER_TIMEOUT_MS`, `CHANNEL_MANAGER_ADVANCED_PANEL_URL`, `CHANNEL_MANAGER_OUTBOX_WORKER_*` (6), `CHANNEL_MANAGER_INBOUND_ENABLED`, `CHANNEL_MANAGER_INBOUND_MODE`, `CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS`.
- **Comunicação/e-mail**: `COMMUNICATION_AUTOMATION_WORKER_*` (3), `COMMUNICATION_AUTOMATION_LOOKAHEAD_HOURS`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `ROOMIX_EMAIL_PROVIDER`, `ROOMIX_EMAIL_REAL_SEND`, `ROOMIX_ALLOW_STAGING_REAL_EMAIL`.
- **Pagamentos**: `MERCADO_PAGO_CLIENT_ID`, `MERCADO_PAGO_REDIRECT_URI` (re-registrar no painel MP no cutover), `PAYMENT_GATEWAY_REAL_CONNECT_ENABLED`, `INFINITEPAY_API_BASE_URL`.
- **Agents/LLM**: `ROOMIX_AGENT_LLM_*` (4), `ROOMIX_AGENT_BRAIN_MODE`, `ROOMIX_AGENT_MAX_*` (3), `OPENAI_MODEL`, `ANTHROPIC_MODEL`, `GEMINI_MODEL`, `MINIMAX_MODEL`, `ROOMIX_*_MODEL` (4), `JARVIS_RUNTIME_BASE_URL`, `ROOMIX_AGENT_ID`, `ROOMIX_AGENT_TENANT_ID`, `ROOMIX_AGENT_ORGANIZATION_ID`, `ROOMIX_AGENT_WORKSPACE_ID`.
- **Misc/gates**: `ROOMIX_CEP_PROVIDER_MOCK`, `ROOMIX_ALLOW_RATES_MOCK_FALLBACK`, `ROOMIX_SERVERLESS` (novo, branch deploy).
- **Guards Railway (aposentar na P7)**: `RAILWAY_ENVIRONMENT`, `RAILWAY_SERVICE_ID` (apenas LIDAS como trava em db-roles-smoke).
- **QA/smokes (não vão para produção)**: `E2E_*` (6+), `ROOMIX_E2E_*` (3), `ROOMIX_STAGING_*` (5), `FNRH_QA_*` (4), `FNRH_STAGING_APP_URL`, `ROOMIX_QA_RESET_CONFIRM`, `ROOMIX_DB_ROLES_CONFIRM`, `ROOMIX_RLS_SHADOW_CONFIRM`, `ROOMIX_DRP_*` (5), `ROOMIX_LGPD_SMOKE_PROVIDER`, `ROOMIX_BASE`, `E2E_SUPERADMIN_PASSWORD` (S), `ROOMIX_STAGING_QA_PASSWORD` (S), `FNRH_QA_PASSWORD` (S).
- **Build/CI**: `DISABLE_HMR`, `STAGING_HOST_PORT`; GitHub Secrets do CI VPS: `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY`, `STAGING_PATH`, `STAGING_ENV_FILE` (S — permanecem enquanto a VPS existir).

## 2. Roomix Platform Console

| Var | Escopo | Nota |
|---|---|---|
| `VITE_ROOMIX_API_BASE` | F/build | **obrigatória no build de produção** (build falha sem ela — vite.config.ts:20); na Vercel: Build Env Vars de Production E Preview |
| `VITE_PLATFORM_CONSOLE_ENV` | F/build | label "Produção" vs "Homologação segura" |
| `VITE_PLATFORM_CONSOLE_DEMO_DATA` | F/build | mocks; build-smoke valida ausência em prod |
| `PORT` | build | só pelo script `start` (vite preview) — Vercel ignora |

## 3. Roomix Channel Manager

- **D**: `DATABASE_URL` (Prisma; sqlite dev / postgres deploy).
- **S**: `ROOMIX_INTERNAL_SERVICE_TOKEN`/`ROOMIX_SERVICE_TOKEN`, `OMNICS_INTERNAL_SERVICE_TOKEN`, `ROOMIX_WEBHOOK_SIGNING_SECRET`/`OMNICS_WEBHOOK_SIGNING_SECRET`, `ROOMIX_WHATSAPP_WEBHOOK_SECRET`, `INFINITEPAY_WEBHOOK_SECRET`, `MERCADO_PAGO_WEBHOOK_SECRET`, `PAYMENT_TOKEN_ENCRYPTION_KEY`, `CREDENTIAL_ENCRYPTION_KEY`/`ROOMIX_CREDENTIAL_ENCRYPTION_KEY`, `MERCADO_PAGO_CLIENT_ID`/`_CLIENT_SECRET`/`_REDIRECT_URI`, `ROOMIX_AGENT_LLM_API_KEY` + chaves LLM, `ROOMIX_BOOTSTRAP_ADMIN_EMAIL`/`_NAME`/`_PASSWORD`, `JWT_SECRET`. ⚠️ guard de boot recusa secrets default em ambiente real — preservar.
- **F**: `VITE_API_BASE_URL`.
- **B (grupos)**: servidor (`PORT`/`API_PORT`, `NODE_ENV`, `FRONTEND_ORIGIN` — CORS single-origin; multi-domínio Vercel vai exigir ajuste —, `ROOMIX_SAAS_ORIGIN`, `APP_PUBLIC_URL`, `CHANNEL_MANAGER_PUBLIC_URL`); modo/gates fail-closed (`CHANNEL_MANAGER_MODE`, `CHANNEL_MANAGER_PROVIDER_MODE` default simulator, `ROOMIX_CONNECTOR_ENVIRONMENT`, `DRY_RUN`, `KILL_SWITCH`, `<CANAL>_ENABLED` default false, `BOOKING_REAL_*`/`ROMIX_BOOKING_REAL_*` default false, kill-switches por ambiente, `BOOKING_*` limites/guards, `<CANAL>_*_SYNC_*`); workers (`OUTBOX_WORKER_ENABLED` default false + bloqueado em production, `OUTBOX_WORKER_INTERVAL_MS`); auth-hook (`CM_AUTH_HOOK_MODE` — ⚠️ default log-only, flipar p/ enforce no ambiente novo); agents/LLM (`ROOMIX_AGENT_BRAIN_MODE` default heuristic + budgets); comunicação (`ROOMIX_COMMUNICATION_PROVIDER`, `ROOMIX_WHATSAPP_*` — dry-run default true, `EMAIL_*`); ops (`SEED_DEMO_DATA`, `CONFIRM_PRODUCTION_CLEANUP`+`EXECUTE_CLEANUP`+`CLEANUP_ACTOR`, painéis `OMNICS_*`/`ROOMIX_ADVANCED_PANEL_*`, `ROOMIX_DEBUG`).

## 4. Jarvis / roomix-agents

- **S**: `ROOMIX_AGENT_SERVICE_TOKEN`, `ROOMIX_CM_SERVICE_TOKEN`, `JARVIS_OPERATOR_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`.
- **B**: `PORT`, `ROOMIX_API_BASE` (default localhost — seguro), `ROOMIX_AGENT_ID`, `ROOMIX_ENV`, `ROOMIX_RPC_TIMEOUT`, `JARVIS_AUTONOMOUS_LOOP_ENABLED` (default false), `JARVIS_LOOP_INTERVAL_SECONDS`, `JARVIS_LLM_ENABLED` (default false), `JARVIS_LLM_PROVIDER`/`_MODEL`/`_TIMEOUT`/`_MAX_TOKENS`, `ROOMIX_CM_API_BASE`/`_TENANT_ID`/`_WORKSPACE_ID`/`_PROPERTY_ID`, `ROOMIX_CONSOLE_BASE`, `ROOMIX_OPERATIONAL_SNAPSHOT_PATH`/`_HISTORY_PATH`/`_HISTORY_LIMIT`, `JARVIS_BRIEFING_*` (4).

## Pendências desta matriz (Gate 1)

1. 🧑 Export dos NOMES setados por serviço×projeto no painel Railway → diff vs esta lista (detecta envs órfãs que o código não lê e envs lidas que faltam).
2. Atribuir cada var aos 4 ambientes (local/preview/staging/prod) com dono e criticidade.
3. Documentar formas de URL Supabase no `.env.example` (já iniciado no branch deploy).
4. Aposentadorias: `DATABASE_PUBLIC_URL`, `POSTGRES_URL`, `RAILWAY_*`, `STRIPE_*` placeholders.
