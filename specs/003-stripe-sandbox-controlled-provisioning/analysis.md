# Análise de Consistência (pré-implementação) — Controlled Provisioning & Reconciliation

> FASE 5. Valida o alinhamento entre [Constituição](../../.specify/memory/constitution.md)
> · [spec 001](../001-billing-payments-core-foundation/spec.md) · [spec 002](../002-stripe-sandbox-subscription-sync/spec.md)
> · ADR-001/002/003 · [spec 003](./spec.md) · [ADR-004](./adr-004-plan-price-mapping-and-validation.md)
> · [ADR-005](./adr-005-controlled-provisioning-and-remote-smoke-gating.md) · `plan` · `tasks`
> — **antes** de implementar.

## Confirmações exigidas (FASE 5)

| Verificação | Veredito | Onde |
|---|---|---|
| Dependência Stripe **versão exata** | ✅ | `package.json` `"stripe":"22.2.2"`; lock root range `22.2.2`; CA-B2-1 |
| Stripe continua **sandbox-only** | ✅ | spec §Decisão de ambiente; `stripeConfig` (≠sandbox falha); CA-B2-1 |
| **Nenhuma chave live** aceita | ✅ | `stripeConfig` rejeita `sk_live`/livemode; CA-B2-1/CA-B2-3 |
| **Nenhuma escrita externa automática** | ✅ | regra 3; provisioning nunca em boot/migration/seed/teste; CA-B2-4/5 |
| Qualquer escrita exige **approval + flags** | ✅ | regra 4; `stripeProvider` gates + `HumanApprovalProof`; ADR-005 |
| Price IDs **validados como sandbox** | ✅ | ADR-004 (existência + livemode=false + moeda/valor/intervalo); CA-B2-3 |
| Planos Roomix **não** sobrescritos pelo Stripe | ✅ | regra 1; reconciliação detect-only; CA-B2-8 |
| Domínio A **não** toca Domínio B | ✅ | CA-B2-11; grep de segregação no smoke |
| Criação de Customer **não** cria cobrança | ✅ | provider só cria customer/subscription; sem charge; CA-B2-7 |
| Criação de Subscription **não** marca Invoice paid | ✅ | regra 6; baixa só via `invoice.paid`+evidência (B.1); CA-B2-7 |
| Reconciliação **não** muda acesso/preço/plano/MRR | ✅ | regra 7/8; CA-B2-8 |
| Remote smoke **não** roda sem opt-in | ✅ | ADR-005; flags+ACK+label; bloqueio seguro; CA-B2-9 |
| **Nenhum** segredo/payload bruto em log/DB | ✅ | ADR-002 (no-raw-payload) mantido; metadata mínima; CA-B2-10 |
| Wiring real do webhook **permanece pendente** (honesto) | ✅ | DP-B2-6; ADR-003; CA-B2-12 |

## Rastreabilidade (constituição → feature 003)

- **Art. I (separação A×B)** → CA-B2-11; reconciliação detect-only não cruza domínios.
- **Art. II (segurança financeira)** → no-raw-payload (ADR-002); metadata sintética
  mínima; segredo nunca logado; `.env` intocado.
- **Art. III (fonte de verdade)** → regras 1/2/6/7; provisioning não muta estado
  comercial; baixa só por evidência (`invoiceState`).
- **Art. IV (aprovação humana)** → regra 4; `HumanApprovalProof` + `approval_requests`
  (Fase A); ADR-005.
- **Art. V (qualidade)** → tasks B2-24..26 (testes); tipagem forte; idempotência.
- **Art. VI (higiene)** → B2-29; migrations aditivas; sem commit/deploy.

## Riscos residuais

- **Identidade de sandbox** (`roomix-prelaunch`): `sk_test` prova não-live mas não
  identifica o sandbox; mitigado por label + ACK + runbook (ADR-005). Verificação
  programática de conta = melhoria futura.
- **Falha parcial no provisioning** (Customer criado, Subscription não): estado
  claro + retry idempotente (mesma key) + ref persistida só após resposta.
- **Wiring real do webhook**: permanece **documentado/pendente** por proteção do
  WIP de `server.ts` (não apresentado como concluído).

## Conclusão

Consistente. **Pode implementar a Fase B.2** (sandbox-only, gated, detect-only),
com **revisão humana no Checkpoint B2** antes de integrar wiring real do webhook,
ativar endpoint de staging ou desenvolver checkout/portal.
