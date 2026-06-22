# ADR-002 — Mapeamento Roomix↔Stripe e ausência de corpo bruto

- **Status:** Aceito (Fase B.1)
- **Data:** 2026-06-20
- **Relacionado:** [spec 002](./spec.md) · [ADR-001](../001-billing-payments-core-foundation/adr-001-subscription-invoice-link.md) · Constituição Art. II/III

## Contexto

A Fase B.1 sincroniza o Stripe (sandbox) com o Domínio A sem cobrança real. Duas
decisões estruturais: (1) **como** mapear entidades Roomix ↔ objetos Stripe, e
(2) **o que** persistir de um evento de webhook.

## Decisão 1 — Mapeamento genérico por referência externa

Em vez de colunas Stripe-específicas em `billing_accounts`/`subscriptions`/
`billing_invoices`, usar uma tabela **genérica** `billing_external_refs`:
`(provider, environment, internal_type, internal_id, external_object_type,
external_object_id)`, única por `(provider, environment, external_object_type,
external_object_id)`.

**Motivo:** serve futuros provedores (BTG) sem reabrir o schema do Domínio A; é
aditiva e reversível; mantém o core da Fase A intocado. O mapa
`plano Roomix → Stripe Price ID` fica em `billing_plan_price_map`, **explícito,
auditável e restrito a `environment='sandbox'`** (DP-B6) — nunca hardcoded.

## Decisão 2 — Não persistir corpo bruto do webhook

Persistimos apenas um **envelope sanitizado** em `billing_external_events`:
`provider, environment, external_event_id, type, received_at, processing_state,
external_ref_min, payload_hash (sha256), sanitized_error`. **O corpo bruto NÃO é
gravado em banco nem em log.**

**Motivo (Constituição Art. II):** o corpo do evento pode conter e-mail, nome,
endereço, último-4-dígitos, metadata e tokens — dado pessoal/sensível que o Roomix
não precisa custodiar. O `payload_hash` garante dedup/integridade sem reter o
conteúdo. A verificação de assinatura usa o corpo bruto **em memória** apenas
durante a validação e é descartado. Isso reduz superfície de vazamento e
compliance (LGPD) sem perder idempotência (dedup por `external_event_id`).

## Consequências

- Reversível: tabelas novas dropáveis; nada do Domínio A/B alterado.
- Idempotência preservada (dedup por `external_event_id`; `payload_hash` p/
  detectar reentrega divergente).
- Auditável: eventos `unresolved`/`failed` revisáveis sem expor PII.
- Custo: para depurar um evento, consulta-se o dashboard Stripe (sandbox) pelo
  `external_event_id` — aceitável, pois não retemos PII de terceiros.

## Alternativas rejeitadas

- Colunas Stripe em cada tabela do Domínio A: acopla ao provedor; menos reversível.
- Persistir corpo bruto "para depuração": viola Art. II; cria passivo de PII.
- Reusar `payment_webhook_events` (Domínio B): **proibido** (mistura de domínios).
