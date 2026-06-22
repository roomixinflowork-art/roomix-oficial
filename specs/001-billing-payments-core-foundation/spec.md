# Spec: Billing & Payments Core Foundation — Roomix Subscription Billing

> Feature `001`. Hierarquia: [Constituição](../../.specify/memory/constitution.md)
> → **esta spec** → [plan](./plan.md) → [tasks](./tasks.md) → [analysis](./analysis.md).
> Baseada na [auditoria](./audit.md). **Esta etapa NÃO implementa provedor algum,
> NÃO ativa cobrança real e NÃO faz deploy.**

## Objetivo

Estabelecer a **fundação** do domínio interno de **cobrança das assinaturas do
Roomix** (Domínio A — a Inflowork recebe), de forma que faturas, planos, MRR e
status de cliente tenham **fonte de verdade no Roomix**, sejam visualizáveis no
Console (interno) e no SaaS (cliente), e fiquem **prontos** para integração
futura com Stripe e BTG por **adaptadores** — mantendo **separação absoluta** dos
gateways que os hotéis conectam para receber dinheiro de hóspedes (Domínio B).

**Usuários:** operador interno (Console, `SUPER_ADMIN_ROOMIX`/`FINANCE`) e o
cliente-dono (SaaS, `TENANT_OWNER`). **Sucesso:** um domínio de billing coeso,
auditável, testado e seguro, sem mistura de domínios e sem nenhum efeito
financeiro real, pronto para a Fase A da implementação.

## Escopo (in)

- Domínio interno de cobrança das assinaturas Roomix (planos, assinaturas,
  faturas, linhas de fatura, MRR, inadimplência) — modelagem e fonte de verdade.
- Visualização de faturas e pagamentos no **Console** (somente leitura, métricas
  consistentes).
- Visualização de plano, faturas e histórico no **Roomix SaaS** (cliente).
- Preparação de **adaptadores** (interfaces/portas) para Stripe e BTG —
  **sem credenciais reais, sem chamadas reais**.
- Registro das ações sensíveis no catálogo de **aprovação humana** já existente
  (`approval_requests`).

## Fora de escopo (não fazer nesta feature)

- Processar pagamentos de **hóspedes** ou qualquer dinheiro de **terceiros**.
- Integrar **Mercado Pago** ou **Infinite Pay** (são Domínio B — dos hotéis).
- Ativar cobrança real, emitir faturas reais, disparar e-mails reais.
- Alterar preços/planos em produção; alterar dados reais de clientes.
- **Deploy.** **Migrations destrutivas.** Credenciais reais de Stripe/BTG.

## Regras de negócio

1. **Faturado** = faturas **emitidas** no período (independe de pagamento).
2. **Recebido** = pagamentos **efetivamente liquidados** (evidência de evento/
   conciliação — Constituição Art. III).
3. **Em aberto** = faturas emitidas, **ainda não vencidas** e **não pagas**.
4. **Vencidos** = faturas **vencidas** e **não pagas**.
5. **MRR** = receita recorrente contratada **ativa**. Inadimplência **não**
   remove automaticamente o cliente do MRR.
6. Uma **assinatura mensal** e um **plano anual parcelado** são **contratos
   distintos** (modelagem separada).
7. Uma fatura **nunca** é marcada como paga por mera **tentativa** ou
   **redirecionamento** — só por evento confiável/conciliação.
8. **Eventos de pagamento são idempotentes** (reprocessar não duplica efeito).
9. Toda **ação financeira sensível** (alterar plano/gateway, emitir fatura
   manual, cancelar, reembolsar, baixa manual) gera **ApprovalRequest + AuditLog**.
10. Domínio A e Domínio B **nunca** compartilham tabela/conta/métrica.

## Critérios de aceitação (mensuráveis)

- **CA-1 (separação):** nenhuma métrica/tela do Domínio A inclui valores de
  `payment_records`/`payment_gateway_connections` (B); teste prova que somar A e
  B é impossível pela modelagem (sem FK/JOIN cruzado).
- **CA-2 (fonte de verdade):** dado um invoice sem evento de liquidação,
  `Recebido` não o conta; marcar `paid` exige evento/conciliação registrada.
- **CA-3 (métricas):** Faturado/Recebido/Em aberto/Vencidos calculados pela
  definição acima batem entre Console (`/console/overview`) e SaaS (`/billing/*`)
  para os mesmos dados (teste de consistência).
- **CA-4 (idempotência):** processar o mesmo `PaymentEvent`/webhook duas vezes
  produz o mesmo estado (teste de replay).
- **CA-5 (permissões):** leitura de billing exige permissão adequada
  (`FINANCE`/`SUPER_ADMIN_ROOMIX` no Console; `TENANT_OWNER` no SaaS, escopo
  próprio); acesso indevido → 403; tenant nunca vê billing de outro tenant.
- **CA-6 (sem gateway):** com **nenhum** provedor conectado, todas as telas
  funcionam em modo leitura, sem erro e sem inferir pagamento; ações de cobrança
  permanecem desabilitadas/gated.
- **CA-7 (aprovação):** ações sensíveis não executam sem `approval_requests`
  `approved` + audit; self-approval bloqueado.
- **CA-8 (estados de fatura):** transições válidas
  `draft→open→(paid|overdue|cancelled|void)` testadas; transições inválidas
  rejeitadas.
- **CA-9 (segurança):** nenhuma chave de provedor no frontend; nenhum dado bruto
  de cartão; tokens só criptografados; nenhum segredo em logs/respostas.

## Stack & estrutura (resumo — ver [audit.md](./audit.md))

- Backend Express/TS, Postgres (prod) / SQLite (dev), SQL cru via repositórios,
  RBAC + permissões, `approval_requests` + `audit_logs` existentes.
- Novos artefatos vivem em: `server/db/migrations/{postgres,sqlite}/` (DDL),
  `server/db/*Repository.ts` (acesso), `server.ts`/rotas (endpoints),
  `src/` (telas SaaS), Console em repo próprio. Adaptadores de provedor em
  `server/billing/providers/*` (portas/interfaces, sem credenciais).

## Comandos

```
Lint/typecheck:  npx tsc --noEmit
Build:           npm run build && npm run build:server
Testes (smoke):  npm test           # security + console + approvals + booking
Billing (futuro):npm run billing:test
```

## Estratégia de testes

- Smokes TS contra DB real (SQLite temporário) — padrão do projeto.
- Cobertura mínima obrigatória: cálculo das 5 métricas, idempotência de evento,
  separação de domínios, gating de aprovação, estados de fatura, permissões.

## Fronteiras (Boundaries)

- **Sempre:** rodar `tsc`+smokes antes de commit; tenant-scoping em toda query;
  registrar ação sensível em audit; usar `approval_requests` para mutação crítica.
- **Perguntar antes:** mudança de schema (migration), adicionar dependência,
  alterar definição de métrica, qualquer coisa que toque Domínio B.
- **Nunca:** commitar segredo; chave de provedor no frontend; armazenar cartão;
  marcar `paid` sem evidência; misturar Domínio A e B; deploy/migration
  destrutiva sem spec aprovada.

## Critérios de sucesso desta etapa

Constituição + auditoria + spec + plano + tarefas + análise entregues e
consistentes; árvore Git limpa (só arquivos de doc novos); nenhum provedor
integrado; próxima ação = iniciar **somente a Fase A**.

## Decisões Pendentes (FASE 4 — clarify)

> Adotada hipótese segura e reversível; impacto marcado; nada irreversível sem
> evidência no código.

- **DP-1 — Ambiente de produção:** auditoria mostra CI Docker/VPS, mas o produto
  publicado roda **Vercel + Supabase**. **Hipótese:** alvo = serverless+Supabase
  (sem worker always-on; dunning/conciliação via cron Vercel/queue). *Reversível.*
- **DP-2 — Banco/ORM efetivos:** Postgres (Supabase) em prod, SQLite em dev, SQL
  cru. **Hipótese:** manter o padrão (sem introduzir ORM). *Reversível.*
- **DP-3 — Stripe pré-existente:** **nenhum** cliente/assinatura/webhook Stripe no
  código. **Hipótese:** Stripe será novo (Domínio A), via adaptador. *Reversível.*
- **DP-4 — CNPJ recebedor oficial da assinatura:** não há no código. **Hipótese:**
  um `BillingAccount` recebedor único da Inflowork; confirmar CNPJ/entidade na
  Fase B. *Bloqueia ativação real — não a fundação.*
- **DP-5 — Tenant interno único × múltiplas entidades jurídicas:** indefinido.
  **Hipótese:** modelar `BillingAccount` permitindo 1..N entidades recebedoras,
  começando com 1. *Reversível.*
- **DP-6 — Carência/suspensão/cancelamento:** regras finais não definidas.
  **Hipótese:** documentar estados (`past_due`, `suspended`, `cancelled`) sem
  automação de corte nesta etapa; MRR mantém cliente inadimplente. *Reversível.*
- **DP-7 — Relação `subscriptions` × `billing_invoices` (Risco R1):** sem FK hoje.
  **Hipótese:** introduzir `subscription_id` em invoice + conceito de "fatura
  corrente" na Fase A (não-destrutivo, aditivo). *Reversível.*

## Open Questions

Ver Decisões Pendentes. Resolver DP-4/DP-5/DP-6 com o dono antes da **Fase B**
(integração Stripe). A Fase A não depende delas.
