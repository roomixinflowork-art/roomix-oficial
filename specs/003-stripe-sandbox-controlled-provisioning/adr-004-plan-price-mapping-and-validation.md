# ADR-004 — Mapeamento Plan → Price (esperados declarados) e validação sandbox

- **Status:** Aceito (Fase B.2)
- **Data:** 2026-06-21
- **Relacionado:** [spec 003](./spec.md) · [ADR-002](../002-stripe-sandbox-subscription-sync/adr-002-stripe-mapping-and-no-raw-payload.md) · Constituição Art. III

## Contexto

A Fase B.2 precisa associar **planos Roomix** a **Stripe Price IDs sandbox** e
**validar** essa associação (moeda, valor, intervalo) — sem criar Products/Prices
automaticamente e sem que o Stripe sobrescreva a verdade comercial.

**Achado estrutural:** a tabela `plans` (migration 001) **não tem preço** — só
`code`, `name`, `limits_json`. Não há, no Domínio A, uma fonte canônica de
moeda/valor/intervalo por plano. Logo, a validação não pode "comparar contra o
preço do plano" porque ele não existe no schema.

## Decisão

### D1 — Esperados declarados no mapeamento (não inferidos)

Estender `billing_plan_price_map` (migration **aditiva**, colunas **nullable**) com
os **valores esperados declarados pelo operador**:
`expected_currency`, `expected_unit_amount_cents`, `expected_interval`
(`month`/`year`), `last_validated_at`, `validation_status`
(`pending`/`valid`/`divergent`/`missing`/`livemode_rejected`), `validation_note`.

O operador **declara** o que espera ("plano `starter` → `price_…`, BRL 9900/mês") e
a validação confere o Stripe Price contra **esses esperados**. O Roomix continua a
fonte de verdade comercial (o esperado é decisão humana aprovada), e o Stripe é
conferido contra ela — **nunca** o contrário.

### D2 — Validação do Price sandbox (opt-in remoto)

`stripePriceValidation`: dado um Price ID, confere **existência**, **`livemode=false`**
(rejeita Price live), e **moeda/valor/intervalo** contra os esperados. Resultado:
`valid` | `divergent` (registra a divergência, **sem** sobrescrever local) |
`missing` | `livemode_rejected`. Offline por padrão (pura sobre um objeto Price
injetado); a busca remota só ocorre sob as flags de smoke (ADR-005).

### D3 — Unicidade e integridade

- **Um Price ativo** por `(plan_code, provider, environment)` — garantido pelo
  `UNIQUE(plan_code, provider, environment)` já existente (um registro por
  plano/ambiente). Trocar o Price = `UPDATE` + audit; **desativar** = `active=false`.
- **Mesmo Price em planos incompatíveis** é rejeitado pela camada de validação
  (um `external_price_id` não pode estar ativo para dois `plan_code` com esperados
  conflitantes no mesmo ambiente) — verificação no repositório/serviço, auditável.
- **Audit obrigatório** em criar/alterar/desativar/exclusão lógica do mapeamento
  (via `audit_logs`/`recordPersistentAudit`), sem PII.

### D4 — Nada de Products/Prices automáticos

O Roomix **não cria** Products nem Prices na Stripe (DP-B2-4). O Price é criado pelo
operador no Dashboard/CLI do sandbox `roomix-prelaunch`; o Roomix só **mapeia** e
**valida** o `price_…` informado.

## Consequências

- **Reversível:** colunas nullable aditivas; mapa dropável; core do Domínio A
  intocado. Rollback = migration que dropa as colunas/registros (sem dado comercial).
- **Auditável:** divergências e mutações ficam em `audit_logs` sem expor segredo/PII.
- **Testável offline:** a validação é pura sobre um objeto Price injetado (fixture);
  a rede só entra no smoke remoto opt-in.
- **Custo:** o operador precisa declarar os esperados (decisão humana) — intencional
  (a verdade comercial é humana, não inferida do Stripe).

## Alternativas rejeitadas

- **Inferir o preço do plano a partir do Stripe** → inverte a fonte de verdade
  (Art. III); o Stripe passaria a ditar o comercial. Rejeitado.
- **Adicionar preço à tabela `plans`** → mudança maior no core do Domínio A, fora do
  escopo aditivo/reversível desta fase; pode ser feito numa fase futura de catálogo.
- **Criar Products/Prices via API** → viola DP-B2-4; acopla o catálogo comercial ao
  provedor. Rejeitado.
