# Arquitetura-alvo: Vercel + Supabase (sem Railway)

> FASE 0 — 2026-06-11. Consolida o assessment já existente (`docs/VERCEL_SUPABASE_MIGRATION_PLAN.md`, WIP untracked) com os achados desta auditoria. Nenhuma decisão aqui é final — as decisões bloqueantes estão em RISKS-AND-BLOCKERS.

## Princípios

1. **Vercel** para tudo que é frontend/SPA, previews e domínios compatíveis.
2. **Supabase/Postgres** para todos os bancos (runtime via transaction pooler :6543; migrations via sessão :5432).
3. Backends que não cabem em serverless **não são forçados** — vão para host Node/Python always-on **que não seja Railway** (a escolha do host é decisão humana; o código fica deployment-agnostic).
4. Nada novo Railway-first; nenhum atalho temporário sem gate de remoção.

## Estado atual → alvo, por sistema

| Sistema | Hoje | Alvo | Caminho |
|---|---|---|---|
| SaaS — SPA (Vite, `dist/`) | servida pelo próprio Express no Railway | **Vercel** (estático + rewrite `/api` → backend) | padrão já provado pelo Console |
| SaaS — backend (Express ~10.7k LOC) | Railway `roomix-oficial` (NIXPACKS, tsx) | **host Node always-on não-Railway** (Opção A/C); serverless (Opção B) só como evolução opcional | bloqueadores B: listen, tsx+imports `.ts`, 2 workers setInterval, rawBody/HMAC, templates em disco, rate-limiter em memória |
| SaaS — banco | Railway Postgres (`Postgres` — **pin a confirmar**) | **Supabase Postgres** | dump→restore em janela congelada; código Supabase-ready já existe no branch `deploy/vercel-supabase-preview` |
| Console — SPA | **já na Vercel** (`plataformroomixconsole.com`, IP 76.76.21.21) | permanece; corrigir rewrites/host (ver RISKS §Urgências) | sem backend próprio; proxy `/api` → SaaS |
| Channel Manager — app (Fastify+Prisma) | Railway `roomix-channel-manager` (deploy manual, desconectado do GitHub) | SPA → Vercel; API Fastify → host always-on não-Railway; banco → **Supabase** (projeto/schema próprio) | `schema.railway.prisma` é o schema Postgres canônico — reaproveitar e renomear; criar **baseline prisma migrate** (hoje é `db push`, sem histórico) |
| Channel Manager — banco | Railway `Postgres-JM-Z` | Supabase (projeto ou schema separado do SaaS — decisão humana) | safe_execute/REAL_PILOT permanecem fail-closed; **sem ativar canal real** |
| Jarvis / Agents | Railway `jarvis-runtime` (daemon Python stdlib, IPv6 private networking) | **host always-on não-Railway** (é daemon: serve_forever + thread autopilot + estado in-memory) OU re-arquitetura (cron externo + `run_once()` stateless + estado externo) | Vercel serverless é tecnicamente inadequado para o formato atual — não forçar; proposta de host exige aprovação humana |
| Staging SaaS | VPS própria (`staging.roomix.com.br`, Traefik/docker compose, CI GitHub Actions) | decisão humana: manter VPS ou substituir por Vercel previews + Supabase branch | independente do Railway — não bloqueia a saída |

## Conectividade entre sistemas (pós-Railway)

Hoje a malha interna usa a rede privada `*.railway.internal` (SaaS→Jarvis confirmado; CM provável). No alvo:

- SaaS ↔ Channel Manager: HTTPS público com `CHANNEL_MANAGER_BASE_URL` + `CHANNEL_MANAGER_SERVICE_TOKEN` + `CHANNEL_MANAGER_WEBHOOK_SECRET` (já é o contrato atual; só muda a URL). Cutover precisa ser **coordenado dos dois lados** — modo mock retorna sucesso sintético, o que mascara quebra silenciosa.
- SaaS → Jarvis: `JARVIS_RUNTIME_BASE_URL` passa de host privado para URL pública do novo host (endpoint `/instruct` já é token-guarded; exposição pública é viável, mas é decisão humana).
- Console → SaaS: rewrites Vercel `/api/*` (cookies first-party) — manter.

## Banco de dados — estratégia Supabase

- **SaaS**: schema portável as-is (sem extensions exóticas; composite FKs aceitas). Código necessário já pronto no branch `deploy/vercel-supabase-preview`: pool singleton com TLS (`ROOMIX_DATABASE_SSL*`), split `DATABASE_URL` (runtime :6543 pgbouncer) vs `DATABASE_URL_MIGRATION` (:5432), `pg_advisory_lock` no runner. Migrations passam a rodar como **job CI serializado**, nunca no startup nem em request handler. RLS permanece OFF no cutover (plano RLS evolui depois contra Supabase).
- **Channel Manager**: adotar `prisma migrate` com baseline ANTES de dado real (hoje só `db push`); renomear `schema.railway.prisma` → schema Postgres neutro; decidir projeto Supabase próprio vs schema separado.
- **Nunca `db push` em produção. Nenhum dado real migra sem autorização explícita.**
- Chaves criptográficas (`PAYMENT_TOKEN_ENCRYPTION_KEY`, `ROOMIX_FIELD_ENCRYPTION_KEY`, `ROOMIX_AUTH_SECRET`/`JWT_SECRET`) migram **verbatim**; rotação só após cutover estável.

## Workers e jobs (sem Railway)

| Worker | Hoje | Alvo (Opção A) | Alvo (se serverless) |
|---|---|---|---|
| Outbox CM (SaaS) | setInterval in-process | igual, no host always-on | Vercel Cron → endpoint de drain (já existem `scripts/channel-manager-outbox-drain.ts` e status API) |
| Automações de comunicação (SaaS) | setInterval in-process | igual | Vercel Cron → drain (`communication:automations:drain`) |
| `expire-manual-payments` | manual (cron externo? confirmar no painel) | cron do host/CI agendado | Vercel Cron |
| Outbox worker (CM) | setInterval, default off, bloqueado em production | igual | idem padrão drain |
| Autopilot Jarvis | thread daemon, default off | igual no novo host | cron externo + run_once stateless (re-arquitetura) |

Sob `ROOMIX_SERVERLESS=1` os workers do SaaS **não sobem** e o `vercel.json` atual **não define `crons`** — um preview Vercel tratado como ambiente real deixaria outbox/automações paradas. Lacuna registrada.

## Vercel — o que falta no scaffold atual (`deploy/vercel-supabase-preview`)

1. `crons` para os dois drains (se Opção B/preview funcional).
2. `functions.includeFiles` + rota para `dist/booking-engine/**` e paths via `import.meta.url` (templates lidos em disco).
3. Rewrite de fallback SPA → `index.html` (deep-links 404 hoje).
4. Validação do raw-body/HMAC de webhooks sob serverless.
5. Pin de Node 22; envs de build (`VITE_*`).
6. Console: corrigir hosts dos rewrites para o domínio vivo (`plataformroomixconsole.com`) e pushar os commits — ver RISKS §Urgências.

## Domínios (alvo)

| Domínio | Hoje (DNS real 2026-06-11) | Alvo |
|---|---|---|
| `roomix.com.br` | A 69.46.46.98 (provedor a confirmar) | Vercel (SPA) com `/api` → backend novo |
| `managerroomix.com.br` | A 69.46.46.29 | idem padrão (SPA Vercel + API no host novo) |
| `plataformroomixconsole.com` | A 76.76.21.21 (**Vercel — já no alvo**) | manter; alinhar rewrites |
| `plataformroomixconsole.com.br` / `console.roomix.com.br` | NXDOMAIN | decisão humana: registrar/apontar ou remover dos configs |
| `staging.roomix.com.br` | A 72.61.132.101 (VPS) | decisão humana (VPS vs previews) |

Nenhuma mudança DNS sem autorização explícita; plano de cutover/rollback é doc da FASE 1.

## CI/CD (alvo)

- GitHub → Vercel por integração Git (Console já; SaaS SPA e CM SPA a criar) com previews seguros.
- Migrations Supabase como job CI serializado (advisory lock), nunca no boot.
- Hoje **3 dos 4 repos não têm CI nenhum** e o CI do SaaS não roda testes — oportunidade de instalar gates mínimos (tsc/build/smokes) durante a migração, por app.
- Remoção do "deploy Railway" é remoção de integração no painel (não há workflow Railway no Git).
