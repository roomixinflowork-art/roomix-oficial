# Gates de migração — saída do Railway

> Trabalho em camadas: commits pequenos, revisão entre etapas, escopos não misturados. Cada gate fecha com working tree limpa, testes do escopo, secret scan e relatório. **Ações marcadas 🔒 exigem autorização humana explícita.**

## Visão geral

| Gate | Branch sugerida | Objetivo | Toca produção? |
|---|---|---|---|
| 0 | `gate-railway-exit-0-inventory` | Auditoria read-only + inventário (este gate) | Não |
| 1 | `gate-railway-exit-1-vercel-supabase-prep` | Matriz de envs, planos de migração/deploy/cutover, fechamento de lacunas de painel | Não |
| 2 | `gate-railway-exit-2-remove-railway-deps` | Remover/neutralizar dependências Railway que não esperam banco/domínio | Não |
| 3 | `gate-railway-exit-3-supabase-dry-run` | 🔒 Supabase homolog: migrations formais, seed seguro, isolation, smokes | Não (homolog) |
| 4 | `gate-railway-exit-4-vercel-previews` | Previews Vercel por app, sem cutover | Não |
| 5 | `gate-railway-exit-5-production-cutover` | 🔒 Cutover controlado com rollback | **Sim** |
| 6 | `gate-railway-exit-6-decommission` | 🔒 Desligar/remover Railway | Sim (pós-validação) |

## Gate 0 — Inventário (CONCLUÍDO)

- Entregas: os 7 docs deste diretório; branch docs-only baseada em `inflow/main`.
- Saída: inventário completo de código; lacunas de plano de controle identificadas e delegadas ao Gate 1.

## Gate 1 — Preparação Vercel/Supabase (sem produção)

Critérios de entrada: Gate 0 revisado; decisões P0 de RISKS encaminhadas.

1. Fechar as **lacunas de painel** (humano logado; read-only): export de envs por serviço (`railway variables` — sem colar valores em arquivo versionado), enumeração de serviços/DBs/volumes/crons/log-drains dos projetos `triumphant-quietude` e `sparkling-comfort`, gatilhos de deploy por serviço, aba de backups dos dois Postgres, painel Mercado Pago (webhooks/OAuth), zona DNS completa.
2. Matriz de ambientes (local/preview/staging/production) por app — base: ENV-MATRIX.md.
3. Docs: `SUPABASE-MIGRATION-PLAN.md`, `VERCEL-DEPLOYMENT-PLAN.md`, `CUTOVER-AND-ROLLBACK-PLAN.md`.
4. 🔒 Criação de projeto Supabase homolog só com autorização (um projeto Supabase com RLS on já existe, per memória do projeto — confirmar se é o destino).

Proibições: sem migração de dados, sem DNS, sem deploy de produção, sem deletar Railway.

## Gate 2 — Remoção de dependências Railway no código

Pré-condição: nada aqui pode quebrar o deploy Railway vivo (que continua sendo o rollback até P7).

1. Itens `remover-agora` de CLEANUP-CANDIDATES.md (cosméticos/sem efeito runtime).
2. Atualizar docs/comentários que tratam Railway como futuro; URLs default `*.up.railway.app` passam a exigir env explícita OU apontar para o novo staging (decidir no gate).
3. CM: renomear `schema.railway.prisma`/scripts `railway:*` para nomes neutros **somente junto com a validação de todos os consumidores** (railway:build/start ainda são usados pelo deploy legado — se o Railway do CM ainda receber deploy manual, manter aliases até P6).
4. Envs genéricas: garantir `DATABASE_URL`/`DATABASE_URL_MIGRATION`/`APP_PUBLIC_URL` etc. (já encaminhado no branch `deploy/vercel-supabase-preview`).
5. **NÃO remover**: `railway.json` (3 repos), `nixpacks.toml`, `.railwayignore`, guards anti-Railway, runbooks Railway ativos — tudo isso só na P7/Gate 6.

Testes: tsc, build, testes unitários/API do escopo, secret scan, `git diff --check`. (Atenção à date-bomb conhecida da suíte desde 2026-06-10 — validar "regressões" contra baseline pristine.)

## Gate 3 — Supabase dry-run/homolog 🔒

1. Migrations formais (runner com advisory lock; URL de sessão :5432).
2. 🔒 Rodar migrations em homolog; validar schema; seed mínimo seguro.
3. Testar: conexão/pool (TLS), isolation tenant/property, auth/session, reservas/tarifas, CM **sem canal real** (simulator; safe_execute=0), FNRH sem produção, billing sem cobrança real.
4. CM: baseline `prisma migrate` criada e validada em homolog.
5. Documentar problemas. Proibições: sem `db push` em produção, sem dado real, sem tocar produção/Railway.

## Gate 4 — Vercel previews por app

1. **Console**: corrigir/pushar rewrites para o host vivo; validar domínio e remover resquícios Railway user-facing.
2. **SaaS**: preview da SPA (vercel.json estilo Console) + backend de preview apontando para Supabase homolog; se Opção B for testada, completar as lacunas do scaffold (crons, includeFiles, fallback SPA, rawBody).
3. **Channel Manager**: preview Vercel-compatible; `CHANNEL_MANAGER_PROVIDER_MODE=simulator` (safe_execute=0); REAL_PILOT fail-closed; 🔒 conectar Supabase homolog quando autorizado.
4. **Jarvis**: validar proposta de host always-on (não-Vercel); **não ativar loop/autopilot**.
5. Validações: login, sessão, health checks, reservas, tarifas, motor direto, console superadmin, CM UI, OTA status sem canal real, logs sem secrets, **network sem chamadas Railway**.

## Gate 5 — Cutover controlado 🔒

Pré-requisitos duros (todos verificados antes do go): preview validado; Supabase production pronto; migration formal validada; **backup/export Railway validado** (PITR hoje NÃO confirmado — ver RISKS); plano de rollback escrito; TTL DNS baixado 24-48h antes; health checks e smokes prontos; janela definida; **Postgres autoritativo pinado**; chaves criptográficas conferidas verbatim (validar decrypt de um token real antes do flip).

Sequência (resumo; detalhe vai no CUTOVER-AND-ROLLBACK-PLAN do Gate 1): congelar escritas → export Railway → import Supabase → validações (row counts, decrypt) → trocar envs → deploy Vercel/host → smoke em hostname temporário → 🔒 flip DNS → smokes → monitorar → rollback disponível por período definido. **Não apagar nada do Railway neste gate.** Coordenar SaaS↔CM (outbox/inbound quebram silenciosamente se um lado migrar antes). Re-registrar `MERCADO_PAGO_REDIRECT_URI`/webhooks no painel MP. Atualizar `EXTRA_ALLOWED_ORIGINS`/origins.

## Gate 6 — Decommission Railway 🔒

Só após soak period validado: confirmar tráfego zero, DNS fora, Supabase estável, backups, logs limpos → remover envs/configs Railway do código (itens `manter-legado-temporario` de CLEANUP-CANDIDATES.md), arquivar docs Railway, deletar serviços e (🔒 separadamente) bancos Railway, atualizar README/runbooks/memória. Considerar **rotação de secrets** pós-estabilização (vars plaintext do Railway podem ter vazado) — nunca durante o cutover.

## Checklist permanente (fim de cada gate)

git status limpo · sem temp/log/dump · sem .env/token/DATABASE_URL · sem script auxiliar esquecido · sem doc contradizendo Vercel+Supabase · sem Railway-first novo · branch/commits claros · relatório entregue.
