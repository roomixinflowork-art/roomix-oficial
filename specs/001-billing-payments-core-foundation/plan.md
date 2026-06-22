# Plano Técnico — Billing & Payments Core Foundation

> FASE 5 do Spec Kit. Deriva de [spec.md](./spec.md) e [audit.md](./audit.md).
> Estratégia **incremental e gated**: cada fase tem checkpoint de verificação e
> revisão humana. **Nenhuma credencial real** até a Fase B; **nada destrutivo**.

## Princípios do plano

- Aditivo e reversível (migrations só `ADD`/`CREATE … IF NOT EXISTS`).
- Domínio A isolado do Domínio B em todas as fases.
- Toda mutação financeira passa por `approval_requests` (já existente).
- Alvo de produção = **Vercel serverless + Supabase** (DP-1): dunning/conciliação
  via **cron Vercel** ou drain idempotente, não worker always-on.

## Fase A — Fundação de domínio (SEM pagamento real) ← próxima ação

Objetivo: normalizar o domínio de cobrança da assinatura, testar e instrumentar,
sem nenhum provedor.

- **A1 (banco):** consolidar a fonte de verdade — `BillingAccount` (recebível
  Inflowork, DP-4/DP-5), `subscription_id` em `billing_invoices` (resolve R1),
  `InvoiceLine` (quebra plano+add-ons). Migrations **aditivas** postgres+sqlite.
- **A2 (domínio):** repositório/serviço de billing com cálculo **único** das 5
  métricas (Faturado/Recebido/Em aberto/Vencidos/MRR) conforme regras; remover
  divergência Console×SaaS (R2) usando o mesmo serviço.
- **A3 (estados):** máquina de estados de `billing_invoices`
  (`draft→open→paid|overdue|cancelled|void`) com transições validadas.
- **A4 (aprovação):** registrar as ações sensíveis de billing no catálogo do
  `approvalDispatcher` como **deferred** (não executam ainda) + audit.
- **A5 (adaptadores):** definir **portas** `SubscriptionProvider`/`InvoiceProvider`
  /`PaymentEventSink` (interfaces TS) + um provider **`noop`/`manual`** (sem rede).
- **A6 (observabilidade):** métricas/logs auditáveis de billing; sem segredos.
- **A7 (testes):** smokes de métricas, idempotência, separação de domínio,
  estados, permissões, "sem gateway".
- **A8 (telas leitura):** garantir Console e SaaS lendo do serviço único (sem
  novas ações de escrita).

**Checkpoint A:** `tsc`+smokes verdes; CA-1..CA-9 cobertos; árvore limpa; revisão
humana. Nenhuma rede a provedor.

## Fase B — Stripe (assinatura, leitura) — exige aprovação + DP-4/5

- Adaptador Stripe atrás da porta de A5; **somente leitura** de assinatura/fatura/
  pagamento; **webhooks idempotentes** (tabela `PaymentEvent`/`WebhookEvent` do
  Domínio A, separada de B); nenhuma mudança de cobrança sem `approval_requests`.
- Chaves só em env do backend; verificação de assinatura de webhook.
- **Checkpoint B:** replay de webhook = mesmo estado; nenhuma escrita sem aprovação.

## Fase C — BTG Pix dinâmico

- Geração de fatura mensal (Domínio A); QR Code + Pix copia-e-cola; **conciliação**
  (PaymentReconciliation = fonte de "recebido"); idempotência.
- **Checkpoint C:** fatura só vira `paid` por evento/conciliação (CA-2).

## Fase D — BTG Pix Automático

- Consentimento; agendamento; retentativas (idempotentes); auditoria completa.
- **Checkpoint D:** retentativa não duplica cobrança; trilha auditável.

## Fase E — Recuperação de inadimplência

- Links de pagamento; notificações; automações **controladas** (gated/aprovação).
- **Checkpoint E:** nenhuma automação dispara sem regra documentada + permissão.

## Paralelizável vs sequencial

| Pode paralelizar | Deve ser sequencial |
|---|---|
| A1(db) ∥ A5(portas) ∥ A6(obs) | A2 depois de A1; A3 depois de A2 |
| Telas (A8) ∥ testes (A7) | B só depois do Checkpoint A + DP-4/5 |
| Postgres ∥ sqlite migrations | C/D/E em ordem (dependem de B) |

## Riscos & mitigação

- **R1 (duplicidade):** A1 introduz `subscription_id` + "fatura corrente" (aditivo).
- **R2 (Console×SaaS):** A2 unifica o cálculo num serviço.
- **R3 (paid sem evidência):** A3+C bloqueiam `paid` sem evento.
- **R5 (serverless):** dunning/conciliação via cron Vercel + drain idempotente.
- **Domínio cruzado:** revisão de cada PR contra Constituição Art. I.
