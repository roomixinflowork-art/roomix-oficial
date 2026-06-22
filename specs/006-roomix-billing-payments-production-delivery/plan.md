# Plano Mestre — Production Delivery (006)

> FASE 3. Deriva de [spec.md](./spec.md). Execução **incremental e verificada** (cada
> incremento: código real + gated + testado). Coordenação Ruflo; execução por subagentes
> nativos (créditos da sessão). **Sem commit/push/deploy.** Domínio A; Domínio B inviolável.

## Princípio de sequenciamento (reduzir risco)

Ordenar do **mais seguro (arquivos novos)** ao **mais sensível (protegidos `server.ts`/
`src/App.tsx`)**. Os protegidos só são tocados **depois** dos serviços existirem e
**com leitura+mapa+edição cirúrgica+verificação**.

## Incrementos (ordem de execução)

| # | Incremento | Toca protegido? | Entrega |
|---|---|---|---|
| **I0** | Spec/plan/tasks/analysis 006 | não | roteiro (este) |
| **I1** | Stripe prod **services** (novos) | não | config estendida; checkout-session service; customer-portal service; reconciliation service; price-map admin (Product→Price); smoke |
| **I2** | Stripe prod **webhook handler** prod (estende B.1.1) + **route registrars** (isolados) | não | eventos §9.5; registradores de `/webhooks/stripe`, `/internal/billing/stripe/*`; smoke Express isolado |
| **I3** | **BTG** domínio: config gated + token cripto + OAuth (Authorization Code/PKCE) + capability-detection (Pix/link/webhook/reconc) | não | `server/billing/btg/**`; migrations BTG; OAuth real contra config; adaptadores capability-gated; smoke |
| **I4** | **Scheduler** fatura mensal idempotente + outbox + provider selection | não | `server/billing/scheduler/**`; smoke |
| **I5** | **Billing read-models + rotas billing gerais** (summary/invoices/subscription/payments) registradores | não | registradores isolados; smoke |
| **I6** | **server.ts wiring cirúrgico** (raw body webhooks antes do JSON global + montar registradores) | **SIM** (cirúrgico) | mapeamento de hunks → plano de inserção mínimo → edição → tsc/build |
| **I7** | **Console UI** (dashboard/faturas/providers) | **SIM** `App.tsx`/componentes | `src/components/billing/**` + wiring cirúrgico |
| **I8** | **SaaS UI** (plano/faturas/Pix/checkout/portal) | **SIM** `App.tsx`/componentes | `src/components/billing/**` + wiring cirúrgico |
| **I9** | **Verificação adversarial** (segredo/PII/A×B/idempotência/webhook/auth) + activation-doc + relatório | não | smokes finais; `docs/roomix-billing-provider-activation.md`; relatório único |

## Dependências

- I1 → I2 (webhook usa price-map/refs); I1 → I5 (read-models usam serviços).
- I2,I3,I5 → **I6** (server.ts monta o que esses produziram).
- I1,I3 → I4 (scheduler seleciona provider/cria cobrança).
- I6 → I7,I8 (UI consome rotas montadas — ou usa contratos enquanto I6 finaliza).
- Tudo → I9.

## Protocolo dos arquivos protegidos (§5)

`server.ts` / `server/security.ts` / `src/App.tsx`: (1) subagente de leitura mapeia os
hunks pré-existentes; (2) plano de inserção mínimo; (3) coordenador confere ausência de
conflito; (4) edição cirúrgica que **não remove/reescreve** WIP; (5) `tsc`/build validam;
(6) **sem `ts-ignore`**; (7) o erro pré-existente `src/App.tsx(28675,25)` só é corrigido se
puder ser cirúrgico sem apagar WIP (senão, isolado e diferenciado do resultado).

## Execução paralela vs sequencial

| Paralelo (donos distintos) | Sequencial |
|---|---|
| I1 (T2) ∥ I3 (T3) ∥ migrations (T1) | I2 depois de I1 |
| I4 (T5) ∥ I5 após I1 | I6 depois de I2/I3/I5 |
| I7 ∥ I8 (componentes distintos) após I6 | I9 por último |

**Regra:** nenhum subagente edita o mesmo arquivo ao mesmo tempo; `server.ts`/`App.tsx`
editados por **um** subagente por vez, sob o protocolo acima.

## Verificação por incremento

Cada incremento fecha com: `tsc` (0 erros novos), smoke do incremento + smokes anteriores
verdes, migrations em SQLite temp (se houver), grep de segregação A×B + segredo/PII,
revisão adversarial quando sensível. **Providers seguem desabilitados por padrão.**

## Riscos & mitigação

- **Inventar BTG** → capability-detection; zero endpoint sem doc oficial (input humano).
- **Quebrar WIP protegido** → protocolo §5; edição cirúrgica + verificação; um editor por vez.
- **Vazar segredo/mover dinheiro** → gated por flags + approval; live writes off por padrão.
- **Custo de créditos** → coordenador faz o barato; subagentes só p/ trilhas paralelas reais.
