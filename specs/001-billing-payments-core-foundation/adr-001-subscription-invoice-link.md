# ADR-001 — Relação `subscription` ↔ `billing_invoice`

- **Status:** Aceito (Fase A)
- **Data:** 2026-06-20
- **Contexto da feature:** [spec.md](./spec.md) · [plan.md](./plan.md) · Risco R1 / Decisão DP-7 da [audit.md](./audit.md)

## Contexto

O mapeamento do schema confirmou que **hoje NÃO existe relação formal** entre
`subscriptions` e `billing_invoices`: nenhuma FK, nenhuma coluna de ligação. As
duas tabelas só se relacionam pelo escopo comum `(tenant_id, organization_id,
property_id)`. O `billingRepository` lê `subscriptions` para o plano/período mas
não vincula a fatura à assinatura que a originou.

Conceitualmente (regra do produto):
- `subscription` = o **contrato recorrente/comercial** do cliente.
- `billing_invoice` = uma **obrigação de cobrança específica** (valor, período,
  vencimento e status próprios).
- Uma `subscription` gera **várias** `billing_invoices` ao longo do tempo.
- Uma `billing_invoice` deve ter **origem rastreável**.

Sem essa rastreabilidade, há ambiguidade de "qual contrato/versão foi cobrada"
(Risco R1).

## Decisão

Adotar a abordagem **mais reversível e compatível** com o schema atual:

1. Adicionar coluna **`billing_invoices.subscription_id TEXT` nullable** —
   referência lógica à `subscriptions(id)`, **sem constraint FK dura** (máxima
   reversibilidade e compatibilidade Postgres/SQLite, evitando as limitações de
   `ALTER TABLE ... ADD COLUMN ... REFERENCES` no SQLite).
2. Adicionar **`billing_accounts`** (entidade recebível da assinatura Roomix —
   Domínio A) + **`subscriptions.billing_account_id` nullable**.
3. Adicionar **`invoice_lines`** para o snapshot da quebra do valor (plano +
   add-ons + ajustes).

**Sem backfill. Sem alterar nenhum registro existente.** As faturas atuais
permanecem com `subscription_id = NULL` até que um processo futuro de emissão
(Fase B+), gated por aprovação, faça o vínculo explícito.

## Consequências

- **Reversível:** reverter = uma migration aditiva que `DROP`a as colunas/tabelas
  novas; nenhum dado de produção foi tocado.
- **Aditivo:** consumidores atuais ignoram as colunas novas; comportamento atual
  inalterado.
- **Rastreabilidade futura:** a emissão de fatura passará a gravar
  `subscription_id`; relatórios podem então atribuir cada cobrança ao contrato.
- **Contratos distintos preservados:** mensal recorrente × anual parcelado
  continuam distintos via `billing_cycle` na fatura — esta decisão não os mistura.

## Alternativas consideradas (rejeitadas)

- **FK dura `REFERENCES subscriptions(id)`:** menos reversível; `ALTER ADD COLUMN
  ... REFERENCES` é frágil no SQLite; tenderia a exigir backfill. Rejeitada nesta
  fase (pode ser endurecida depois, quando o vínculo estiver populado).
- **Tabela de junção `subscription_invoices`:** overkill para uma relação 1→N
  simples; adiciona complexidade sem ganho na Fase A.
- **Manter sem relação:** perde a rastreabilidade exigida (Risco R1).
