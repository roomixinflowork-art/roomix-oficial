# Railway Exit — Programa de saída do Railway (Vercel + Supabase)

> **Status:** FASE 0 concluída (auditoria read-only). Nenhum código funcional alterado, nenhum arquivo removido, nenhum deploy, nenhum toque em banco/DNS/produção.
> **Data da auditoria:** 2026-06-11
> **Branch:** `gate-railway-exit-0-inventory` (base: `inflow/main` @ `7492800`)

## Decisão estratégica

A Roomix abandona o Railway totalmente. Destino oficial:

- **Vercel** — frontends, previews, domínios e deploys compatíveis.
- **Supabase/Postgres** — bancos.
- Arquitetura deployment-agnostic; nada novo Railway-first; nenhuma dependência nova de Railway.

Todo arquivo/schema/config/doc que referencia Railway é **legado temporário** até remoção/migração completa. Regra de ouro: Railway sai, mas **produção não pode quebrar** — cada passo é verificável e reversível até o cutover final, e ações sensíveis (cutover, DNS, banco real, deploy, desligamento) exigem autorização humana explícita.

## Escopo auditado (FASE 0)

| Sistema | Repo GitHub | Checkout local auditado |
|---|---|---|
| Roomix SaaS (PMS, motor direto, reservas, tarifas, pagamentos, FNRH, billing, auth) | `inflowcompany/roomix` | `remix_-roomix-v6.7.1-github-v1.0` (working tree com WIP) |
| Roomix Platform Console | `inflowcompany/roomixconsole_plataform` | `roomix-platform-console` |
| Roomix Channel Manager | `inflowcompany/roomixchannelmanager` | `Protótipo Romix Channel Manager Premium` |
| Jarvis Runtime / Agents | `inflowcompany/roomix-agents` | `roomix-agents` |
| (relacionado) branch de deploy do SaaS | `inflowcompany/roomix` @ `deploy/vercel-supabase-preview` | `roomix-vercel-deploy` |

Complementos: varredura transversal de domínios/DNS/CI-CD nos 4 repos, snapshot DNS read-only desta máquina, e crítica de completude (lacunas que só o painel Railway/terceiros respondem).

## Documentos deste diretório

| Documento | Conteúdo |
|---|---|
| [RAILWAY-DEPENDENCY-INVENTORY.md](RAILWAY-DEPENDENCY-INVENTORY.md) | Inventário completo: cada referência Railway por repo, com arquivo:linha e classificação |
| [TARGET-ARCHITECTURE-VERCEL-SUPABASE.md](TARGET-ARCHITECTURE-VERCEL-SUPABASE.md) | Arquitetura-alvo por app, opções (A/B/C), o que já está pronto e o que falta |
| [MIGRATION-GATES.md](MIGRATION-GATES.md) | Gates 0–6 com critérios de entrada/saída e pontos de autorização humana |
| [RISKS-AND-BLOCKERS.md](RISKS-AND-BLOCKERS.md) | Bloqueadores P0, riscos consolidados e lacunas que exigem painel Railway/terceiros |
| [ENV-MATRIX.md](ENV-MATRIX.md) | Matriz de variáveis de ambiente por app e escopo (apenas NOMES, nunca valores) |
| [CLEANUP-CANDIDATES.md](CLEANUP-CANDIDATES.md) | O que pode ser removido agora, o que espera o decommission, o que é atualizado no cutover |

## Conclusões-chave da FASE 0

1. **O acoplamento Railway em CÓDIGO é pequeno e bem delimitado**: 1 `railway.json` por app (SaaS, CM, Agents — o Console não tem nenhum), scripts `railway:*` + `schema.railway.prisma` no CM (que é na prática o schema Postgres genérico), `nixpacks.toml` no Agents, 3 URLs default `*.up.railway.app` hardcoded em smokes do SaaS e 4 guards anti-Railway em scripts. O grosso das ~150 ocorrências no SaaS é **documentação operacional** (runbooks ativos).
2. **Nenhum CI faz deploy para Railway** — o deploy Railway é via integração Git/manual no dashboard. O único CI de deploy existente (SaaS `staging-deploy.yml`) vai para uma **VPS própria** (staging.roomix.com.br), não para o Railway.
3. **Trabalho de migração já começou**: branch `deploy/vercel-supabase-preview` (= `chore/supabase-readiness` + `chore/vercel-poc` + `vercel.json`) já tem pool singleton com TLS, `DATABASE_URL_MIGRATION`, advisory lock em migrations e scaffold serverless. Há lacunas conhecidas (sem crons p/ workers, sem includeFiles do booking-engine, sem fallback SPA).
4. **Console já está na Vercel.** O domínio vivo é `plataformroomixconsole.com` (sem .br, IP Vercel 76.76.21.21); os hosts `.com.br`/`console.roomix.com.br` documentados são **NXDOMAIN**. O `vercel.json` publicado roteia todos os hosts (inclusive previews) para a API de produção; o fix local não-pushed (`72dede7`) apontaria o domínio vivo para staging — corrigido em `18ff633` (branch `fix/review-findings`, push pendente de autorização). Ver RISKS §Urgências.
5. **Backends não rodam em Vercel Functions as-is** (SaaS Express, CM Fastify, Jarvis daemon Python). A recomendação vigente do plano é a **Opção A/C**: SPAs na Vercel + Postgres no Supabase + backends em host Node always-on (sem Railway), com serverless como evolução opcional.
6. **As decisões bloqueantes são de plano de controle, não de código**: qual Postgres Railway é autoritativo (`Postgres` vs `Postgres-JM-Z`), export das envs reais do painel, validação de backup/PITR, gatilhos de deploy reais por serviço, e estado do projeto `sparkling-comfort`. Ver RISKS-AND-BLOCKERS §Lacunas.

## Metodologia e limitações

- Auditoria **read-only** executada por varredura multi-agente (7 varreduras paralelas + crítica de completude) sobre os checkouts locais, mais snapshot DNS público desta máquina. Nenhum acesso a painel Railway/Vercel/Supabase/Mercado Pago foi usado — o que vive só nesses painéis está marcado como lacuna em RISKS-AND-BLOCKERS.
- Ruflo/Huflow **não estava disponível** nesta sessão (nenhuma ferramenta MCP `ruflo` registrada); a auditoria seguiu o fluxo spec→plan→review com orquestração multi-agente nativa.
- Valores de secrets **nunca** foram lidos/registrados — apenas nomes de variáveis.

## Próximo gate

**Gate 1 — `gate-railway-exit-1-vercel-supabase-prep`**: matriz de ambientes formal, fechamento das lacunas de painel (com o humano logado), e os 3 docs de plano (SUPABASE-MIGRATION-PLAN, VERCEL-DEPLOYMENT-PLAN, CUTOVER-AND-ROLLBACK-PLAN). Antes disso, recomenda-se resolver os 2 itens urgentes independentes da migração (ver RISKS §Urgências fora do escopo Railway): rewrites do Console e conflito de numeração de migrations no WIP.
