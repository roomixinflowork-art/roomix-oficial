# Roomix Console — Billing Integration Contract

**Programa 006 (Roomix Billing & Payments) — Trilha H (fechamento).**
**Domínio A apenas (assinatura Roomix). NUNCA referencia Domínio B (caixa/reservas/estoque dos hotéis).**

> **STATUS DESTE DOCUMENTO:** contrato de integração para o app **Roomix Console standalone**.
> O app Console **NÃO está neste checkout** — ele é um repositório separado. Este documento descreve
> os contratos **reais já implementados e montados** no backend Roomix (servidor de produção)
> e lista os arquivos de UI que o repo Console precisa **portar como dependência externa**.
>
> Tudo aqui foi extraído da implementação real:
> - `server/billing/http/registerBillingRoutes.ts`
> - `server/billing/billingReadModels.ts`
> - `server/billing/stripe/http/registerStripeBillingRoutes.ts`
> - `server/billing/btg/http/registerBtgRoutes.ts`
> - `server/billing/stripe/http/executionAuthorization.ts`
> - `server/billing/stripe/http/registerStripeSandboxExecutionRoutes.ts`
> - `server.ts` (bloco I6, montagem cirúrgica ~linha 2138)
> - `src/components/billing/console/**` (UI pronta + `billingConsoleApi.ts`)

---

## 1. Base URL / API

As rotas de billing são montadas **FORA do prefixo `/api`**. Elas vivem diretamente em:

- `**/billing/***` — rotas SaaS (tenant-scoped).
- `**/internal/billing/***` — rotas Console (SUPER_ADMIN_ROOMIX) + status/ações dos providers.

Confirmado em `server.ts` (bloco I6): cada registrador anexa seus **próprios middlewares
escopados** (`express.json` por rota; `express.raw` p/ webhooks), portanto o `express.json()`
global **não afeta** nenhuma destas rotas. Os webhooks (`/webhooks/stripe`, `/webhooks/btg`) são
registrados **ANTES** do JSON global para preservar o corpo bruto.

### Base URL no Console

O Console standalone deve apontar o `billingConsoleApi.ts` para o host do backend Roomix
(produção: `https://roomix.com.br`; staging conforme ambiente). As rotas são **relativas à raiz**
do host, não a `/api`. Exemplos de URL absoluta:

```
GET  https://roomix.com.br/billing/summary
GET  https://roomix.com.br/internal/billing/operations
GET  https://roomix.com.br/internal/billing/stripe/status
```

> **Ajuste de base URL no Console:** o `billingConsoleApi.ts` portado usa caminhos **relativos**
> (`/billing/...`, `/internal/billing/...`) com `fetch(..., { credentials: "include" })`.
> Se o Console for servido em **outra origem** que não o backend Roomix, prefixe todos os
> `PATHS` com a base absoluta do backend (`const BASE = import.meta.env.VITE_ROOMIX_API_BASE`)
> e mantenha `credentials: "include"` + CORS/cookie de sessão cross-site corretamente
> configurado no servidor (ver §11).

### Autenticação

- **Cookie de sessão httpOnly.** O cliente envia `credentials: "include"`; o servidor resolve
  `req.security: AuthContext` pelo middleware confiável (`authenticatePersistentRequired`) a partir
  do cookie de sessão. **O front NUNCA transporta role/actor/tenant** — tudo vem de `req.security`.
- **RBAC revalidado na entrada de cada rota** pelos *authorizers* injetados
  (`superadminAuthorizer` para Console; `defaultTenantAuthorizer` para SaaS).
- **401** dispara, no cliente, o evento global `roomix:auth-required`
  (re-autenticação). **403** = autenticado mas sem `SUPER_ADMIN_ROOMIX`.

`AuthContext` (forma relevante, de `server/security.ts`):

```ts
interface AuthContext {
  actorUserId: string;       // id lógico do ator (sem PII)
  tenantId: string;          // escopo de tenant — usado no isolamento dos read-models SaaS
  organizationId: string;
  securityRole: SecurityRole; // 'SUPER_ADMIN_ROOMIX' habilita o Console
  permissions: Permission[];
  // ...
}
```

---

## 2. Endpoints

### 2.1 Console (RBAC: `SUPER_ADMIN_ROOMIX`)

Estas são as rotas que o **Console** consome. Todas exigem `securityRole === 'SUPER_ADMIN_ROOMIX'`
via `superadminAuthorizer`; sem isso => `SecurityError(403, 'EXECUTION_FORBIDDEN')`.

| Método | Path | RBAC | Query / params | Paginação | Origem |
|---|---|---|---|---|---|
| `GET`  | `/internal/billing/operations` | SUPER_ADMIN_ROOMIX | `?limit` (1–200, default 100) | `limit` only | `registerBillingRoutes` |
| `GET`  | `/internal/billing/divergences` | SUPER_ADMIN_ROOMIX | `?limit` (1–200, default 100) | `limit` only | `registerBillingRoutes` |
| `POST` | `/internal/billing/reconcile` | SUPER_ADMIN_ROOMIX | body `{ targets?: [], allowRemoteFetch?: bool }` | — | `registerBillingRoutes` |
| `GET`  | `/internal/billing/stripe/status` | SUPER_ADMIN_ROOMIX | — | — | `registerStripeBillingRoutes` |
| `POST` | `/internal/billing/stripe/checkout-session` | SUPER_ADMIN_ROOMIX | body `{ billingAccountId, externalCustomerId, planCode }` | — | `registerStripeBillingRoutes` |
| `POST` | `/internal/billing/stripe/customer-portal` | SUPER_ADMIN_ROOMIX | body `{ externalCustomerId, tenantId }` | — | `registerStripeBillingRoutes` |
| `POST` | `/internal/billing/stripe/reconcile` | SUPER_ADMIN_ROOMIX | body `{ targets?: [], allowRemoteFetch?: bool }` | — | `registerStripeBillingRoutes` |
| `POST` | `/internal/billing/stripe/sandbox/operations/:operationId/execute` | SUPER_ADMIN_ROOMIX | body `{ mode?: 'dry_run' }` | — | `registerStripeSandboxExecutionRoutes` |
| `GET`  | `/internal/billing/btg/status` | SUPER_ADMIN_ROOMIX | — | — | `registerBtgRoutes` |
| `GET`  | `/internal/billing/btg/connect` | SUPER_ADMIN_ROOMIX | `?tenantId` (opcional; senão usa `req.security.tenantId`) | — | `registerBtgRoutes` |
| `POST` | `/internal/billing/btg/disconnect` | SUPER_ADMIN_ROOMIX | body `{ tenantId? }` | — | `registerBtgRoutes` |
| `POST` | `/internal/billing/btg/pix/invoices/:invoiceId` | SUPER_ADMIN_ROOMIX | body `{}` | — | `registerBtgRoutes` (capability OFF → 409) |
| `POST` | `/internal/billing/btg/payment-links/:invoiceId` | SUPER_ADMIN_ROOMIX | body `{}` | — | `registerBtgRoutes` (capability OFF → 409) |

> **As rotas que o `billingConsoleApi.ts` consome hoje** são: `operations`, `divergences`,
> `reconcile`, `stripe/status`, `btg/status`, `btg/connect`. As demais Console (checkout-session,
> customer-portal, disconnect, pix, payment-links, sandbox execute) estão montadas e disponíveis
> para extensão da UI do Console.

#### Rotas auxiliares (não-RBAC) relacionadas
| Método | Path | Auth | Origem |
|---|---|---|---|
| `GET`  | `/internal/billing/btg/callback` | **público** (sem authMiddleware) — segurança pelo `state` single-use PKCE | `registerBtgRoutes` |
| `POST` | `/webhooks/stripe` | assinatura Stripe sobre corpo bruto | `registerStripeBillingRoutes` |
| `POST` | `/webhooks/btg` | HMAC-SHA256 (header `X-BTG-Signature`) sobre corpo bruto | `registerBtgRoutes` |

### 2.2 SaaS (tenant-scoped — `req.security` do tenant)

O **tenant** (cliente Roomix) consome estas; o Console **não** as usa (por desenho,
`SUPER_ADMIN_ROOMIX` usa o `/internal/billing/*`). O isolamento é garantido pelo read-model:
TODA query SaaS filtra por `context.tenantId`. Documentadas aqui porque compartilham os mesmos
read models e o mesmo `billingConsoleApi.ts`.

| Método | Path | RBAC | Query / params | Paginação |
|---|---|---|---|---|
| `GET`  | `/billing/summary` | tenant autenticado | — | — |
| `GET`  | `/billing/invoices` | tenant autenticado | `?status` (enum), `?limit` (1–200, default 50), `?offset` (0–100000, default 0) | `limit`/`offset` |
| `GET`  | `/billing/invoices/:invoiceId` | tenant autenticado | path `invoiceId` | — |
| `GET`  | `/billing/subscription` | tenant autenticado | — | — |
| `POST` | `/billing/invoices/:invoiceId/payments/checkout` | tenant autenticado | body `{}` (nada do body é usado; gated+approval) | — |
| `POST` | `/billing/invoices/:invoiceId/payments/pix` | tenant autenticado | body `{}` → 409 `awaiting_btg_enablement` | — |
| `POST` | `/billing/invoices/:invoiceId/payments/link` | tenant autenticado | body `{}` → 409 `awaiting_btg_enablement` | — |

**Regras de paginação (read-model, `billingReadModels.ts`):**
- `limit` é arredondado e *clampado* a **`[1, 200]`** (default 50 nas faturas, 100 em ops/divergências).
- `offset` é arredondado e *clampado* a **`[0, 100000]`** (default 0).
- `status` fora do enum é **descartado** (vira "sem filtro"). Enum válido:
  `draft | open | paid | overdue | cancelled | void`.

---

## 3. Read models (payloads exatos, já sanitizados/mascarados)

Todos READ-ONLY. Nenhuma rota muta estado comercial. IDs externos chegam **mascarados**.

### 3.1 `GET /billing/summary` → `{ ok, summary }`

`summary: BillingSummaryView`:

```ts
{
  tenantId: string;
  currency: string;               // ex.: "BRL"
  metrics: {
    faturado: number;             // faturas emitidas (open|paid|overdue) no período
    recebido: number;             // SÓ liquidado com evidência (status=paid + paidAt)
    emAberto: number;             // emitida + não paga + não vencida
    vencidos: number;             // emitida + não paga + vencida
    currency: string;
  };
  mrr: number;                    // via billingMetrics (subs active|past_due). past_due NÃO sai do MRR
  invoiceCounts: {
    total: number;
    paid: number;
    open: number;                 // open + draft
    overdue: number;
    cancelled: number;            // cancelled + void
  };
}
```

### 3.2 `GET /billing/invoices` → `{ ok, invoices, limit, offset, total }`

`invoices: InvoiceListItemView[]`:

```ts
{
  id: string;
  invoiceNumber: string;
  planName: string;
  billingCycle: "monthly" | "annual";
  amount: number;
  currency: string;               // default "BRL"
  status: "draft"|"open"|"paid"|"overdue"|"cancelled"|"void";
  issuedAt: string | null;        // ISO-8601
  dueAt: string | null;
  paidAt: string | null;
  provider: string | null;        // gateway_provider
  hasSettlementEvidence: boolean; // status==='paid' && paidAt presente. NUNCA inferido de redirect
}
```

`limit`, `offset`, `total` no envelope (paginação efetiva já sanitizada pelo servidor).

### 3.3 `GET /billing/invoices/:invoiceId` → `{ ok, invoice }`

`invoice: InvoiceDetailView` (estende `InvoiceListItemView` +):

```ts
{
  // ...todos os campos de InvoiceListItemView, mais:
  tenantId: string;
  organizationId: string;
  propertyId: string;
  subscriptionId: string | null;
  lines: Array<{
    id: string;
    kind: string;
    description: string;
    quantity: number;
    unitAmount: number;
    amount: number;
    currency: string;
  }>;
  externalRefs: Array<{
    provider: string;
    environment: string;
    externalObjectType: string;
    externalObjectId: string;     // MASCARADO no servidor, ex.: "cus_…AB12" — nunca o id cru
  }>;
  createdAt: string;              // ISO
  updatedAt: string;              // ISO
}
```

404 `BILLING_INVOICE_NOT_FOUND` se a fatura não for do tenant (nunca distingue "não existe"
de "de outro tenant" — não vaza existência).

### 3.4 `GET /billing/subscription` → `{ ok, subscription }`

`subscription: SubscriptionView | null`:

```ts
{
  id: string;
  status: string;                 // lowercase
  planCode: string | null;
  planName: string | null;
  monthlyAmount: number;
  currency: string;               // default "BRL"
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  countsForMrr: boolean;          // status ∈ { active, past_due }
}
```

### 3.5 `GET /internal/billing/operations` → `{ ok, operations }`

`operations: OperationView[]`:

```ts
{
  id: string;
  provider: string;
  environment: string;
  operationType: string;
  state: string;
  attempt: number;
  correlationId: string | null;
  createdAt: string;              // ISO
  updatedAt: string;              // ISO
}
```

### 3.6 `GET /internal/billing/divergences` → `{ ok, divergences }`

`divergences: DivergenceView[]` (apenas estados de falha/recovery:
`external_failed_retryable`, `external_failed_final`, `persistence_recovery_required`):

```ts
{
  operationId: string;
  provider: string;
  environment: string;
  operationType: string;
  state: string;
  attempt: number;
  sanitizedError: string | null;  // já sanitizado na origem
  updatedAt: string;              // ISO
}
```

### 3.7 `POST /internal/billing/reconcile` → relatório sanitizado

```ts
{
  ok: true;
  provider: string;
  environment: string;
  comparedInternal: number;
  comparedExternal: number;
  inSync: boolean;
  divergences: unknown[];         // lista de divergências detectadas (sanitizada)
  generatedAt: string;            // ISO
}
```

Read-only / detect-only. Sem rede por padrão (`allowRemoteFetch=false`).

### 3.8 `GET /internal/billing/stripe/status` → status sanitizado

```ts
{
  ok: true;
  provider: "stripe";
  connected: boolean;             // isStripeSandboxReady(config)
  mode: string;                   // config.mode (ex.: "sandbox"/"live")
  checkoutEnabled: boolean;
  portalEnabled: boolean;
  writes: boolean;                // external writes liberados?
}
```

Só booleans/flags **não-segredo**. A config nunca expõe `sk_`/`whsec_`. Nunca chama a Stripe.

### 3.9 `GET /internal/billing/btg/status` → capabilities sanitizadas

```ts
{
  ok: true;
  provider: "btg";
  connected: boolean;
  mode: string;
  detail?: string;
  capabilities: Array<{ key?; enabled?; status?; detail? }> | Record<string, unknown>;
}
```

Capability-detection. Nenhum segredo/token. Pix/payment-link permanecem
`awaiting_btg_enablement` enquanto a capacidade está OFF.

---

## 4. Roles / permissões

- **`SUPER_ADMIN_ROOMIX`** é o único papel que acessa `/internal/billing/*` (Console).
  Verificado por `superadminAuthorizer` (`server/billing/stripe/http/executionAuthorization.ts`):
  sem `req.security` confiável OU `securityRole !== 'SUPER_ADMIN_ROOMIX'` ⇒
  `SecurityError(403, 'EXECUTION_FORBIDDEN')` (mensagem sanitizada, sem eco de quem tentou).
- Rotas SaaS (`/billing/*`) exigem apenas **tenant autenticado** (`defaultTenantAuthorizer`:
  `req.security` com `tenantId` não-vazio; senão `401 BILLING_AUTH_REQUIRED`). O isolamento por
  tenant é garantido pelo read-model (toda query filtra `context.tenantId`).
- O front **não reimplementa RBAC**. Ele apenas chama a rota e trata 401/403 de forma sanitizada
  (estado "Acesso restrito"). Service principals (`isServicePrincipal`) carregam `permissions: []`
  e são rejeitados por desenho.

---

## 5. Métricas, statuses, divergências, provider status, reconciliação

### Métricas financeiras (fonte única `billingMetrics`)
- **Faturado** = faturas emitidas (`open|paid|overdue`) no período.
- **Recebido** = SÓ liquidado **com evidência** (`status=paid` + `paidAt`). Nunca inferido de
  redirect/checkout.
- **Em aberto** = emitida + não paga + não vencida.
- **Vencidos** = emitida + não paga + vencida.
- **MRR** = assinaturas `active | past_due` (atraso **não** remove do MRR).

### Statuses de fatura (enum)
`draft | open | paid | overdue | cancelled | void`. `hasSettlementEvidence` só é `true` com
`status='paid'` **e** `paidAt` presente.

### Divergências
Operações de provisionamento em estado de falha/recovery
(`external_failed_retryable | external_failed_final | persistence_recovery_required`).

### Provider status (capabilities)
- **Stripe:** `connected`, `mode`, `checkoutEnabled`, `portalEnabled`, `writes`.
- **BTG:** `connected`, `mode`, `detail`, `capabilities[]` (capability-detection). Pix/link
  pendentes ⇒ `awaiting_btg_enablement`.

### Reconciliação
`POST /internal/billing/reconcile` (read-only/detect-only; `allowRemoteFetch=false` default) →
`{ comparedInternal, comparedExternal, inSync, divergences[], generatedAt }`.

---

## 6. Ações administrativas + approvals + auditoria

**O Console apenas DISPARA a ação; o backend VALIDA, exige approval e audita.** Nenhum
actor/approval/secret vem do body.

- **Checkout (`POST /internal/billing/stripe/checkout-session`)**: `billingAccountId`/
  `externalCustomerId`/`planCode` vêm do body, mas **actor vem de `req.security`** e a **aprovação
  humana é resolvida no servidor** (`resolveApproval`). Sem aprovação resolvida, o serviço lança
  `APPROVAL_REQUIRED` (sanitizado) e **zero** chamada à Stripe. Cliente NUNCA marca `paid`.
- **Customer portal / reconcile**: mesma porta RBAC; reconcile é detect-only sem rede por padrão.
- **Execução controlada sandbox (`.../sandbox/operations/:operationId/execute`)**: pipeline
  `auth → RBAC → contrato estrito ({ mode?: 'dry_run' }) → carrega/valida operação persistida →
  auditoria de INTENÇÃO fail-closed → dry-run → resposta sanitizada`. **DRY-RUN only**: não chama
  Stripe, não avança estado. A auditoria persistente de intenção é **obrigatória** (fail-closed)
  via `recordPersistentAuditLog`.
- **BTG connect/disconnect**: OAuth PKCE com `state` single-use; `disconnect` limpa tokens; ambos
  auditados (`billing.btg.oauth.connected/disconnected`) sem token/segredo.
- **Webhooks**: assinatura validada sobre **bytes exatos** (Stripe `constructEvent`; BTG
  HMAC-SHA256 + dedup por `billing_external_events`). Capability-gated: BTG reconhece (200) e marca
  `ignored` enquanto OFF; nunca marca `paid`.

Resposta de checkout é **sanitizada** (só `url` + `sessionId` [+ `planCode` na rota interna]).

---

## 7. Formato de erro sanitizado

Todas as rotas respondem o **mesmo envelope** sanitizado em falha:

```json
{ "ok": false, "error": "<CODE>" }
```

Sem stack, sem PII, sem segredo, sem payload. Status HTTP coerente (espelha `SecurityError`):

| Status | Significado | Códigos típicos |
|---|---|---|
| `400` | contrato/body inválido ou pré-condição/gate | `REQUEST_BODY_INVALID`, `REQUEST_FIELD_FORBIDDEN`, `INVOICE_ID_REQUIRED`, `TENANT_ID_REQUIRED`, `TENANT_REQUIRED`, códigos de serviço gated (`APPROVAL_REQUIRED`, `SIGNATURE_INVALID`, etc.) |
| `401` | não autenticado | `BILLING_AUTH_REQUIRED` (SaaS) — front dispara `roomix:auth-required` |
| `403` | autenticado, sem `SUPER_ADMIN_ROOMIX` | `EXECUTION_FORBIDDEN` |
| `404` | recurso não pertence ao tenant / não resolúvel | `BILLING_INVOICE_NOT_FOUND` |
| `409` | capacidade BTG ainda OFF / gate duro | `awaiting_btg_enablement` (com `capability` no body em algumas rotas), `DryRunGateError.code` |
| `413` | payload acima do limite | `REQUEST_BODY_INVALID` (`type === 'entity.too.large'`) |
| `503` | contexto não montado | `CHECKOUT_UNAVAILABLE`, `RECONCILE_UNAVAILABLE` |
| `500` | erro inesperado | `BILLING_HTTP_FAILED`, `BILLING_ROUTE_FAILED`, `BTG_ROUTE_FAILED`, `EXECUTION_FAILED` |

O cliente Console (`billingConsoleApi.ts`) normaliza isso em `BillingConsoleApiError { status, code }`,
com `isForbidden` (401/403) e `isUnavailable` (404/501/503). Falha de rede ⇒ `code: "NETWORK_ERROR"`,
`status: 0`. Webhooks retornam `200` mesmo em evento desconhecido (idempotência; não retempestar).

---

## 8. Exemplos sintéticos (dados fictícios, sem PII)

### 8.1 `GET /billing/summary`
**Response 200:**
```json
{
  "ok": true,
  "summary": {
    "tenantId": "tnt_demo01",
    "currency": "BRL",
    "metrics": { "faturado": 4970.00, "recebido": 3980.00, "emAberto": 990.00, "vencidos": 0, "currency": "BRL" },
    "mrr": 990.00,
    "invoiceCounts": { "total": 5, "paid": 4, "open": 1, "overdue": 0, "cancelled": 0 }
  }
}
```

### 8.2 `GET /billing/invoices?status=open&limit=20&offset=0`
**Response 200:**
```json
{
  "ok": true,
  "invoices": [
    {
      "id": "inv_0001", "invoiceNumber": "RMX-2026-0001", "planName": "Roomix Pro",
      "billingCycle": "monthly", "amount": 990.00, "currency": "BRL", "status": "open",
      "issuedAt": "2026-06-01T00:00:00.000Z", "dueAt": "2026-06-10T00:00:00.000Z",
      "paidAt": null, "provider": "stripe", "hasSettlementEvidence": false
    }
  ],
  "limit": 20, "offset": 0, "total": 1
}
```

### 8.3 `GET /billing/invoices/inv_0001`
**Response 200:**
```json
{
  "ok": true,
  "invoice": {
    "id": "inv_0001", "invoiceNumber": "RMX-2026-0001", "planName": "Roomix Pro",
    "billingCycle": "monthly", "amount": 990.00, "currency": "BRL", "status": "open",
    "issuedAt": "2026-06-01T00:00:00.000Z", "dueAt": "2026-06-10T00:00:00.000Z",
    "paidAt": null, "provider": "stripe", "hasSettlementEvidence": false,
    "tenantId": "tnt_demo01", "organizationId": "org_demo01", "propertyId": "prop_demo01",
    "subscriptionId": "sub_demo01",
    "lines": [
      { "id": "ln_01", "kind": "subscription", "description": "Assinatura mensal Pro",
        "quantity": 1, "unitAmount": 990.00, "amount": 990.00, "currency": "BRL" }
    ],
    "externalRefs": [
      { "provider": "stripe", "environment": "sandbox", "externalObjectType": "customer", "externalObjectId": "cus_…AB12" }
    ],
    "createdAt": "2026-06-01T00:00:00.000Z", "updatedAt": "2026-06-01T00:00:00.000Z"
  }
}
```
**Response 404 (fatura de outro tenant ou inexistente):**
```json
{ "ok": false, "error": "BILLING_INVOICE_NOT_FOUND" }
```

### 8.4 `GET /internal/billing/operations?limit=50`
**Response 200:**
```json
{
  "ok": true,
  "operations": [
    { "id": "op_01", "provider": "stripe", "environment": "sandbox", "operationType": "subscription.sync",
      "state": "succeeded", "attempt": 1, "correlationId": "corr_abc",
      "createdAt": "2026-06-20T12:00:00.000Z", "updatedAt": "2026-06-20T12:00:05.000Z" }
  ]
}
```

### 8.5 `GET /internal/billing/divergences`
**Response 200:**
```json
{
  "ok": true,
  "divergences": [
    { "operationId": "op_07", "provider": "stripe", "environment": "sandbox",
      "operationType": "invoice.reconcile", "state": "external_failed_retryable", "attempt": 2,
      "sanitizedError": "UPSTREAM_TIMEOUT", "updatedAt": "2026-06-21T09:30:00.000Z" }
  ]
}
```

### 8.6 `POST /internal/billing/reconcile`
**Request body:**
```json
{ "targets": [], "allowRemoteFetch": false }
```
**Response 200:**
```json
{
  "ok": true, "provider": "stripe", "environment": "sandbox",
  "comparedInternal": 12, "comparedExternal": 12, "inSync": true,
  "divergences": [], "generatedAt": "2026-06-21T10:00:00.000Z"
}
```

### 8.7 `GET /internal/billing/stripe/status`
**Response 200:**
```json
{ "ok": true, "provider": "stripe", "connected": true, "mode": "sandbox",
  "checkoutEnabled": false, "portalEnabled": false, "writes": false }
```

### 8.8 `GET /internal/billing/btg/status`
**Response 200:**
```json
{ "ok": true, "provider": "btg", "connected": false, "mode": "sandbox",
  "detail": "awaiting_btg_enablement",
  "capabilities": [ { "key": "pix_dynamic", "enabled": false, "status": "awaiting_btg_enablement" },
                    { "key": "payment_link", "enabled": false, "status": "awaiting_btg_enablement" } ] }
```

### 8.9 `GET /internal/billing/btg/connect`
**Response 200:**
```json
{ "ok": true,
  "authorizationUrl": "https://idp.example.com/oauth/authorize?client_id=public_id&code_challenge=...&state=opaque_state",
  "state": "opaque_state" }
```

### 8.10 Erro 403 (sem `SUPER_ADMIN_ROOMIX`) em qualquer `/internal/billing/*`
```json
{ "ok": false, "error": "EXECUTION_FORBIDDEN" }
```

---

## 9. Checklist de montagem no repositório Roomix Console

1. **Portar a pasta de UI** `src/components/billing/console/**` (ver §10) para o repo Console,
   preservando os imports relativos entre os arquivos.
2. **Conferir/ajustar a base URL** no `billingConsoleApi.ts`:
   - Mantém `credentials: "include"` (cookie de sessão httpOnly).
   - Se o Console roda em outra origem que não o backend Roomix, prefixar os `PATHS` com
     `VITE_ROOMIX_API_BASE` (host absoluto do backend).
3. **Garantir dependências de UI** no Console: `react`, `lucide-react` (ícones
   `Banknote/FileText/PlugZap/CheckCircle2/...`) e o sistema de classes Tailwind/tokens
   (`bg-surface-muted`, `text-text-main`, `border-border-subtle`, `custom-scrollbar`).
   Se o Console não usa os mesmos tokens, mapear/ajustar as classes.
4. **Cookie de sessão cross-site**: garantir que o login do Console produza o mesmo cookie
   httpOnly que o backend resolve em `req.security` com `securityRole = SUPER_ADMIN_ROOMIX`, e
   configurar CORS + `SameSite`/`Secure` no servidor para a origem do Console (ver §11).
5. **Tratar `roomix:auth-required`**: o Console deve escutar esse `CustomEvent` (disparado em 401)
   e redirecionar ao login.
6. **Montar o componente**: importar `BillingConsole` de `billing/console` e renderizá-lo num ponto
   da navegação do Console (props: `initialTab?`, `onTabChange?`, `showToast?`).
7. **Não portar segredo nenhum**: as rotas `/status` só devolvem flags; refs externas já chegam
   mascaradas. O front nunca exibe/transporta `sk_`/`whsec_`/`client_secret`/token.
8. **Smoke manual**: com sessão `SUPER_ADMIN_ROOMIX`, validar Dashboard (summary), Faturas
   (list/detail), Providers (stripe/btg status + reconcile + iniciar OAuth BTG).

---

## 10. Arquivos a portar — DEPENDÊNCIA EXTERNA DE REPOSITÓRIO

> **IMPORTANTE:** o app **Roomix Console é um repositório separado e NÃO está neste checkout.**
> A UI de billing já está pronta neste repo (backend Roomix) sob `src/components/billing/console/**`
> e precisa ser **copiada/portada** para o repo Console. Isto é **dependência externa de
> repositório**, **NÃO** uma "fase futura de backend" — o backend já está implementado e montado
> (server.ts bloco I6). O que falta é apenas **levar estes arquivos de UI ao repo do Console** e
> apontar a base URL.

Arquivos exatos a portar (todos sob `src/components/billing/console/`):

| Arquivo | Papel |
|---|---|
| `billingConsoleApi.ts` | **Cliente fetch tipado** (todas as chamadas + tipos das respostas + `PATHS`). **Ajustar a base URL aqui.** |
| `billingConsoleShared.tsx` | Componentes/utilitários compartilhados de UI (`Badge`, `ErrorState`, `LoadingState`, `formatDate`, etc.). |
| `BillingDashboard.tsx` | Aba **Painel** — consome `getSummary` (métricas Faturado/Recebido/Em aberto/Vencidos + MRR + counts). |
| `BillingInvoices.tsx` | Aba **Faturas** — `listInvoices`/`getInvoice` (lista paginada + detalhe com linhas e refs mascaradas). |
| `BillingProviders.tsx` | Aba **Providers** — `getStripeStatus`/`getBtgStatus` + `reconcile` + `startBtgOAuth`. |
| `BillingConsoleContainer.tsx` | Container com as 3 abas (`BillingConsole`, default export + tipos `BillingConsoleProps`/`BillingConsoleTab`). |
| `index.ts` | Ponto de montagem único — re-exporta componentes, tipos, `billingConsoleApi`, `BillingConsoleApiError`. |

**Dependências de pacote no Console:** `react`, `lucide-react`, e o toolchain Tailwind/tokens de
design equivalente (ver checklist §9 item 3).

**Ponto de entrada recomendado:** importar `BillingConsole` (ou `default`) de
`billing/console/index.ts` e montar onde o Console organizar a navegação interna.

---

## 11. Notas de servidor (já implementadas neste repo — referência)

- **Montagem (server.ts, bloco I6 ~linha 2138):** `registerStripeBillingRoutes`,
  `registerBillingRoutes`, `registerStripeSandboxExecutionRoutes`, `registerBtgRoutes` — todos com
  `authMiddleware: authenticatePersistentRequired` e `express.json` escopado por rota; webhooks com
  `express.raw` ANTES do JSON global. Rotas em `/billing/*` e `/internal/billing/*` (**fora de
  `/api`**).
- **Providers desabilitados por padrão**: sem flags/approval, os serviços recusam (código
  sanitizado) e **zero** chamada externa ocorre.
- **CSRF**: `csrfProtection` bloqueia POST com `Origin` fora da allowlist; webhooks
  server-to-server (sem `Origin`) passam. **Para o Console cross-origin**, a origem do Console
  precisa estar na allowlist de CORS/CSRF do servidor e o cookie de sessão precisa de
  `SameSite=None; Secure` (ou domínio compartilhado).
- **Tenant isolation**: read-models SaaS filtram TODA query por `context.tenantId`; um tenant nunca
  vê dados de outro nem rotas Console.
