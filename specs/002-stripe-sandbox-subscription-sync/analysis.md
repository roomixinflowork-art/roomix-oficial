# Análise de Consistência (pré-implementação) — Stripe Sandbox Subscription Sync

> FASE 5. Valida o alinhamento entre [Constituição](../../.specify/memory/constitution.md)
> · [spec 001](../001-billing-payments-core-foundation/spec.md) · [ADR-001](../001-billing-payments-core-foundation/adr-001-subscription-invoice-link.md)
> · [spec 002](./spec.md) · [ADR-002](./adr-002-stripe-mapping-and-no-raw-payload.md)
> · [plan](./plan.md) · [tasks](./tasks.md) · `invoiceState` · aprovação humana ·
> segregação de domínios — **antes** de implementar.

## Confirmações exigidas

| Verificação | Veredito | Onde |
|---|---|---|
| Stripe restrito ao **Domínio A** | ✅ | spec §Escopo; plan B1.2 "escopo Domínio A"; CA-B7 |
| **Nenhuma** tabela de pagamento de hotel usada | ✅ | ADR-002 (proibido reusar `payment_webhook_events`); plan "zero ref Domínio B"; teste de segregação |
| **Nenhuma ação live** | ✅ | spec §Fora de escopo; config falha c/ sk_live/livemode; CA-B1 |
| **Nenhuma chave no frontend** | ✅ | plan B1.1 (nunca no bundle/frontend); Art. II.2 |
| Todo **efeito externo idempotente** | ✅ | plan B1.3 (idempotency key em escrita); B1.4 (dedup inbound) |
| Todo **evento inbound deduplicado** | ✅ | spec Regra 7; plan B1.4; CA-B3 |
| **`paid` exige evidência** | ✅ | spec Regras 4/5; plan B1.4; `invoiceState.assertPaidEvidence` (Fase A) |
| Toda **ação sensível com audit** | ✅ | spec Regra 9; aprovação Fase A (`approval_requests` + `audit_logs`) |
| Fluxo **reversível e seguro** pré-lançamento | ✅ | migrations aditivas; `STRIPE_ENABLED=false`; escrita gated |

## Rastreabilidade (constituição → feature 002)

- Art. I (separação) → ADR-002 D1/D2 (refs genéricas, sem Domínio B); CA-B7.
- Art. II (segurança) → no-raw-payload (ADR-002); sem chave no frontend; sandbox-only.
- Art. III (fonte de verdade) → spec Regras 1/2/4/5; `invoiceState`.
- Art. IV (aprovação) → escrita sandbox gated (Fase A approval); B1-18.
- Art. V (qualidade) → tasks B1-19..B1-21 (testes); tipagem forte.
- Art. VI (higiene) → B1-25.

## Riscos residuais

- DP-B2/B4/B6 bloqueiam **ativação live** (não a fundação sandbox).
- Wiring do webhook em `server.ts` (raw-body antes do JSON middleware) fica
  **documentado** (não editado amplo) — bloqueio registrado por proteção do WIP.

## Conclusão

Consistente. **Pode implementar a Fase B.1** (sandbox-only, gated), com revisão
humana no **Checkpoint B1** antes de qualquer teste remoto Stripe ou checkout/portal.
