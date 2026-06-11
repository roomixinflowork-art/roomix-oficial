# Riscos e bloqueadores — saída do Railway

> FASE 0 — 2026-06-11. P0 = bloqueia qualquer dump/cutover; P1 = quebra silenciosa no cutover; P2 = completa o inventário. Itens "🧑 painel" só são verificáveis com acesso humano ao dashboard Railway/DNS/terceiros — nada disso foi acessado nesta auditoria.

## Urgências independentes da migração (recomendado resolver já, fora deste programa)

1. **Console: fix de rewrites não-pushed apontava produção para staging — CORRIGIDO localmente em 2026-06-11 (push pendente de autorização).** Fatos verificados: o domínio vivo do Console é `plataformroomixconsole.com` (+`www`, A 76.76.21.21, Vercel); `plataformroomixconsole.com.br` e `console.roomix.com.br` são **NXDOMAIN**. O `vercel.json` publicado em `origin/main` (d2c12e7) roteia `/api` de **todos** os hosts para a API de **produção** (`roomix.com.br`) — ou seja, produção hoje está correta, mas **previews também batem na API de produção** (risco residual). O fix local `72dede7` (branch `fix/review-findings`, não-pushed) introduzia fallback→staging condicionando produção apenas aos dois hosts NXDOMAIN — se deployado como estava, o domínio vivo cairia no fallback e serviria dados de staging em produção. Commit `18ff633` adiciona as regras para `plataformroomixconsole.com`/`www` mantendo os hosts futuros e o fallback de previews→staging; build-smoke passou. Pendências: push + PR autorizados pelo humano; `VITE_ROOMIX_API_BASE` precisa existir nas Build Env Vars do projeto Vercel (build falha sem ela).
2. **Conflito de numeração de migrations no WIP do SaaS.** `inflow/main` já tem `postgres/034_approval_requests.sql` + `sqlite/035_approval_requests.sql`; o WIP local (untracked, branch `feature/roomix-direct-trust-metadata`) insere `034_owner_access_and_notifications` (pg) / `035` (sqlite) e renumera approval_requests para `035`/`036` byte-idênticas às do main. Merge ingênuo = migration duplicada sob dois filenames + `schema_migrations` divergente entre ambientes. Renumerar o WIP antes do merge; obrigatório resolver **antes de qualquer dump→restore**.

## P0 — Bloqueadores de decisão humana

| # | Bloqueador | Evidência | Como destravar |
|---|---|---|---|
| 1 | **Postgres autoritativo não pinado** (`Postgres` vs `Postgres-JM-Z`; pode existir um 3º) | docs/POSTGRES_RLS_PLAN.md:535-540; three-platform runbook:234 (CM usa JM-Z) | 🧑 painel: enumerar DBs, resolver `${{Postgres.DATABASE_URL}}` de cada serviço, cruzar `count(*)` de tabelas-chave |
| 2 | **Envs reais só existem no painel Railway** (inventariamos ~164 nomes lidos pelo código; o conjunto SETADO e o drift são desconhecidos) | template ref vive no dashboard | 🧑 painel: `railway variables --json` por serviço × projeto; diff setadas vs lidas |
| 3 | **Backup/PITR do Railway NÃO confirmado** | docs/BACKUP_AND_DRP.md:61 | 🧑 painel: aba backups + pg_dump de teste restaurado. Pré-requisito absoluto do Gate 5 |
| 4 | **Chaves criptográficas devem migrar verbatim** (`PAYMENT_TOKEN_ENCRYPTION_KEY`, `ROOMIX_FIELD_ENCRYPTION_KEY`, `ROOMIX_AUTH_SECRET`/`JWT_SECRET`) — perda = tokens de pagamento indecriptáveis para sempre | código de criptografia do SaaS | export seguro no cutover + teste de decrypt antes do flip; rotação só pós-estabilização |
| 5 | **Gatilhos de deploy reais por serviço** — doc afirma auto-deploy Railway da branch `staging` do SaaS (RAILWAY_STAGING_DEPLOY.md:288) E o GitHub Actions deploya a mesma branch para a VPS → possível deploy duplo; CM dito desconectado; Agents dito auto-build | docs contraditórias | 🧑 painel: conexão GitHub↔Railway por serviço + commit rodando em cada um |
| 6 | **Topologia/decisões**: Opção A vs B vs C; destino do staging VPS; host do Jarvis; projeto Supabase do CM; TLS estrito vs `rejectUnauthorized:false`; domínio canônico do Console (`.com` vivo vs `.com.br` documentado) | §2 do plano WIP + esta auditoria | decisão humana registrada no Gate 1 |

## P1 — Quebras silenciosas no cutover

- **Webhooks externos**: `notification_url` do Mercado Pago deriva de `APP_URL` (server/paymentProviders.ts:198) e o OAuth redirect (`MERCADO_PAGO_REDIRECT_URI`) é registrado no painel MP — 🧑 verificar painel Mercado Pago e re-registrar no cutover. OTAs: hipótese de nenhum callback registrado (CM em simulator), mas o pacote "partner activation" sugere confirmar.
- **SaaS↔CM coordenação**: modo mock do client retorna sucesso sintético com apenas warn — se um lado migrar antes do outro, outbox/inbound quebram **sem erro visível**. Cutover dos dois lados coordenado + smoke real.
- **Defaults `*.up.railway.app` em smokes** (staging-intake, fnrh-staging-qa-user): pós-decommission apontam para host morto silenciosamente — trocar por env obrigatória no Gate 2/5.
- **Links de e-mail e CORS**: precedência `ROOMIX_PUBLIC_URL > APP_PUBLIC_URL > FRONTEND_ORIGIN > APP_URL` monta links de convite/reset; `EXTRA_ALLOWED_ORIGINS` precisa dos domínios novos; primeiro item da allowlist vira fallback do ACAO.
- **E-mail**: `EMAIL_FROM no-reply@roomix.com.br` exigirá SPF/DKIM na zona (TXT/MX hoje aparentemente vazios) quando provider real for ligado.
- **DNS**: TTLs atuais 300-600s (bom); zona completa/registrar desconhecidos — 🧑 painel DNS. Ponto-de-não-retorno do rollback: primeiras escritas no Supabase.
- **Workers desligados em serverless**: `ROOMIX_SERVERLESS=1` não sobe outbox/automações e o vercel.json não tem `crons` — um preview tratado como real paralisaria mensagens/automações.
- **Worker de comunicação com defaults de QA**: contexto system cai para `tenant-roomix-qa`/`prop-qa-alpha` se `ROOMIX_DEFAULT_*` faltarem no host novo — risco de escopo errado.
- **Migrations no startCommand sem lock** (estado atual em produção Railway): redeploy/scale concorrente pode rodar migrations em paralelo; destino: job CI serializado + advisory lock (código já pronto no branch deploy).

## P2 — Lacunas restantes do inventário (🧑 painel, salvo indicação)

| # | Lacuna | Hipótese a confirmar |
|---|---|---|
| 1 | Crons configurados no dashboard (railway.json não tem `cronSchedule`) | nenhum (todo background é setInterval in-process); `expire-manual-payments` pode ter cron externo |
| 2 | Volumes/storage Railway | nenhum volume montado (app não grava uploads em disco) — mas CM usa SQLite em dev; um SQLite acidental em prod não seria capturado pelo dump Postgres |
| 3 | Log drains / alertas / webhooks de deploy do próprio Railway | observabilidade = logs nativos + healthcheck (zero APM no código — verificado) |
| 4 | TCP proxy público dos Postgres (necessário p/ pg_dump externo) | não documentado em lugar nenhum |
| 5 | Serviço `roomixconsole_plataform` no Railway ainda existe? (runbook diz Railway; realidade é Vercel) | deploy órfão fantasma a desligar |
| 6 | Projeto `sparkling-comfort` — o que roda lá, com quais envs/DBs | citado 1x no plano WIP; nunca enumerado |
| 7 | Billing/plano Railway e prazos | define o deadline real do decommission e a viabilidade do rollback prolongado |

## Riscos operacionais e de repositório

- **Remote `origin` errado nos checkouts do SaaS**: aponta para `roomixinflowork-art/roomix-oficial` (placeholder, ~84 commits atrás). Canônico é `inflow` (= `inflowcompany/roomix`). PRs/automações contra `origin/main` miram o repo errado. Considerar remover/renomear remotes.
- **CM congelado em commit antigo no Railway** (desconectado do GitHub): correções de segurança só chegam por deploy manual — janela de drift cresce até a migração. Não reconectar (mudaria postura de deploy sem gate).
- **Doc drift no roomix-agents**: `deploy/railway/README.md` diz "NOT APPLIED", mas o git history prova deploy real com private networking — decisões baseadas nessa doc seriam erradas.
- **3 dos 4 repos sem CI nenhum** (Console, CM, Agents) e o CI do SaaS não roda testes e só dispara em `staging` (main sem gate).
- **`CM_AUTH_HOOK_MODE` default `log-only`** (fail-open por design, fase H0) — flipar para `enforce` no ambiente novo desde o dia 1.
- **`.env` local do CM com possíveis secrets reais** (Mercado Pago/payment encryption; gitignored, valores não inspecionados) — confirmar e planejar rotação.
- **Hardening menor do CI staging**: secret de env gravado chmod 644 no runner + `StrictHostKeyChecking=no` (staging-deploy.yml, vps-diagnostics.yml).
- **Suíte de testes com date-bomb conhecida desde 2026-06-10** e asserts CRLF-frágeis — falhas de smoke pós-migração precisam ser comparadas com baseline pristine antes de serem atribuídas à migração.
- **Plano de migração untracked** (`docs/VERCEL_SUPABASE_MIGRATION_PLAN.md` só no working tree) — commitar em branch própria para não se perder.
- **Console `origin/homolog` divergente** (features + serving standalone) — consolidar antes do modelo Vercel definitivo.
- **Fallback rewrite do Console** manda QUALQUER host não listado (incl. previews `*.vercel.app`) para a API de staging — se a VPS de staging sair, previews quebram silenciosamente.
