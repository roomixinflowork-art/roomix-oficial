# BTG Empresas API — Contrato Real (TRILHA A / Programa 006)

> **REGRA DE VERDADE ABSOLUTA.** Este documento contém apenas o que a documentação
> oficial `developers.empresas.btgpactual.com` realmente documenta. Tudo que **não**
> está documentado está marcado explicitamente como **`NÃO DOCUMENTADO — verificar`**.
> Cada fato cita a URL de origem. Não invente endpoint, payload, scope, header ou evento
> a partir deste documento — onde estiver "não documentado", confirme com a doc oficial
> e/ou credencial de sandbox antes de implementar.
>
> Extraído via WebFetch das páginas oficiais `.md` (LLM-friendly) em 2026-06-22.

---

## 0. Índice de fontes consultadas

| # | Página | URL |
|---|--------|-----|
| 1 | Authorization Code | https://developers.empresas.btgpactual.com/docs/authorization-code.md |
| 2 | Authorization Code com PKCE | https://developers.empresas.btgpactual.com/docs/authorization-code-com-pkce.md |
| 3 | Refresh Token | https://developers.empresas.btgpactual.com/docs/refresh-token.md |
| 4 | Escopos | https://developers.empresas.btgpactual.com/docs/escopos.md |
| 5 | Sandbox | https://developers.empresas.btgpactual.com/docs/sandbox.md |
| 6 | Webhooks | https://developers.empresas.btgpactual.com/docs/utilize-webhooks-para-receber-atualizações-sobre-produtos-conectados.md |
| 7 | Pix cobrança dinâmico (guia) | https://developers.empresas.btgpactual.com/docs/pix-cobranca.md |
| 8 | Link de pagamento (guia) | https://developers.empresas.btgpactual.com/docs/link-de-pagamento-1.md |
| 9 | Criar cobrança (ref) | https://developers.empresas.btgpactual.com/reference/post_companies-companyid-pix-cash-in-instant-collections.md |
| 10 | Listar cobranças (ref) | https://developers.empresas.btgpactual.com/reference/get_companies-companyid-pix-cash-in-instant-collections.md |
| 11 | Criar QR Code / location (ref) | https://developers.empresas.btgpactual.com/reference/post_companies-companyid-pix-cash-in-locations.md |
| 12 | Listar QR Codes / locations (ref) | https://developers.empresas.btgpactual.com/reference/getlocations.md |
| 13 | Criar payment link (ref) | https://developers.empresas.btgpactual.com/reference/post_companyid-banking-payment-link.md |
| 14 | Listar payment links (ref) | https://developers.empresas.btgpactual.com/reference/get_companyid-banking-payment-link.md |
| 15 | Atualizar payment link (ref) | https://developers.empresas.btgpactual.com/reference/put_companyid-banking-payment-link-paymentlinkid.md |
| 16 | Cancelar payment link (ref) | https://developers.empresas.btgpactual.com/reference/delete_companyid-banking-payment-link-paymentlinkid.md |

---

## 1. Base URLs

### 1.1 Servidor de autenticação (BTG Id)

| Ambiente | Host | Fonte |
|----------|------|-------|
| Produção | `id.btgpactual.com` | Fonte 1, 2, 3 |
| Sandbox | `https://id.sandbox.btgpactual.com` | Fonte 5 |

Os endpoints OAuth (`/oauth2/authorize`, `/oauth2/token`) residem neste host — **não** no host de API. (Fontes 1, 2, 3)

### 1.2 Servidor de API

| Ambiente | Base URL | Fonte |
|----------|----------|-------|
| Produção | `https://api.empresas.btgpactual.com` | Fontes 11, 13, 14, 15, 16 |
| Produção (com versão) | `https://api.empresas.btgpactual.com/v1` | Fontes 10, 11 |
| Sandbox | `https://api.sandbox.empresas.btgpactual.com` | Fontes 11, 13, 14, 15, 16 |
| Sandbox (com versão) | `https://api.sandbox.empresas.btgpactual.com/v1` | Fontes 10, 11 |

> **Nota de fidelidade — prefixo `/v1`.** As refs de **Pix** (Fontes 10, 11) declaram explicitamente o
> servidor com sufixo `/v1` (ex.: `https://api.empresas.btgpactual.com/v1`). As refs de **payment-link**
> (Fontes 13–16) declaram o servidor **sem** `/v1`. O path completo do payment-link começa em
> `/{companyId}/banking/payment-link`. Se há ou não um prefixo de versão global para banking:
> **`NÃO DOCUMENTADO — verificar`** (confirmar montagem do path no sandbox).
>
> **Recomendação de config.** Tornar ambos configuráveis: `BTG_AUTH_BASE_URL` (default produção
> `https://id.btgpactual.com`) e `BTG_API_BASE_URL` (default produção `https://api.empresas.btgpactual.com`),
> trocando para os hosts `*.sandbox.*` em ambiente de teste.

---

## 2. OAuth — Authorization Code (+ PKCE) e Refresh Token

### 2.1 Endpoints (ambos os fluxos)

| Operação | Método + Path | Host | Fonte |
|----------|---------------|------|-------|
| Authorization | `GET /oauth2/authorize` | `id.btgpactual.com` | Fontes 1, 2 |
| Token (troca + refresh) | `POST /oauth2/token` | `id.btgpactual.com` | Fontes 1, 2, 3 |

### 2.2 Request de autorização (`/oauth2/authorize`)

Parâmetros de query (Fontes 1, 2):

| Parâmetro | Authorization Code | + PKCE | Valor / Observação |
|-----------|--------------------|--------|--------------------|
| `client_id` | obrigatório | obrigatório | identificador da aplicação |
| `response_type` | obrigatório | obrigatório | `code` |
| `redirect_uri` | obrigatório | obrigatório | URL de callback |
| `scope` | obrigatório | obrigatório | scopes separados por espaço (ex. documentado no PKCE: `"apps email openid profile webhooks"`) |
| `prompt` | aparece no exemplo (`prompt=login`) | — | Fonte 1 |
| `code_challenge` | — | obrigatório | valor do desafio PKCE (Fonte 2) |
| `code_challenge_method` | — | obrigatório | `S256` (SHA-256, explicitamente documentado; método `plain` não é mencionado) (Fonte 2) |
| `state` | **`NÃO DOCUMENTADO — verificar`** se é exigido/aceito | idem | Fonte 1 não documenta `state`. **Recomendação:** enviar `state` (CSRF) mesmo assim — é padrão OAuth2. |

**Resposta de autorização (redirect):**
`Location: {redirect_uri}?code={authorization_code}&iss=https%3A%2F%2Fid.btgpactual.com`
(HTTP `302 Found`). (Fontes 1, 2)

### 2.3 Troca do code por token (`POST /oauth2/token`)

**Headers (Authorization Code clássico — Fonte 1):**
- `Content-type: application/x-www-form-urlencoded`
- `Authorization: Basic <base64(client_id:client_secret)>`

**Body (form-urlencoded) — Authorization Code clássico (Fonte 1):**
- `grant_type=authorization_code`
- `code={authorization_code}`
- `redirect_uri={redirect_uri}`

**Body — fluxo PKCE (Fonte 2):**
- `grant_type=authorization_code`
- `client_id={client_id}`
- `code={authorization_code}`
- `redirect_uri={redirect_uri}` (deve coincidir com o usado na autorização)
- `code_verifier={code_verifier}` (verifier PKCE original)

> **Autenticação do client no PKCE:** **`NÃO DOCUMENTADO — verificar`**. A Fonte 2 mostra `client_id`
> no body mas **não** documenta explicitamente se usa `Authorization: Basic` (client confidencial) ou se
> é client público sem secret. A Fonte 1 (sem PKCE) usa **Basic auth**. **Recomendação:** para client
> confidencial server-side (caso do Roomix), usar **Basic auth** como na Fonte 1 e ainda assim enviar o
> `code_verifier`.
>
> **Derivação do `code_verifier`/`code_challenge`:** **`NÃO DOCUMENTADO — verificar`** (Fonte 2 não
> especifica comprimento/charset; aplicar o padrão RFC 7636: 43–128 chars, `challenge = BASE64URL(SHA256(verifier))`).

### 2.4 Refresh Token (`POST /oauth2/token`) — Fonte 3

**Headers:**
- `Content-type: application/x-www-form-urlencoded`
- `Authorization: Basic <base64(client_id:client_secret)>` (HTTP Basic, documentado)

**Body (form-urlencoded):**
- `grant_type=refresh_token`
- `refresh_token={refresh_token}`
- `scope` — **`NÃO DOCUMENTADO — verificar`** (não consta nos exemplos de request)

### 2.5 Resposta de token (todos os fluxos)

JSON com os campos (Fontes 1, 2, 3):

```json
{
  "access_token": "[JWT]",
  "refresh_token": "[valor]",
  "id_token": "[JWT]",
  "scope": "[escopos autorizados]",
  "token_type": "Bearer",
  "expires_in": 86400
}
```

| Campo | Valor documentado | Fonte |
|-------|-------------------|-------|
| `token_type` | sempre `Bearer` | 1, 2, 3 |
| `expires_in` | `86400` segundos (24 h) para o access token | 1, 2, 3 |
| `refresh_token` | **duração de 10 dias**, renovada a cada uso (`"terá sua duração renovada"`); um novo refresh_token é retornado | 3 |
| invalidação | o access token antigo é invalidado dentro da janela de 24 h ao renovar | 3 |

**Uso do access token nas chamadas de API:** `Authorization: Bearer {access_token}` (header Bearer padrão — confirmado de forma genérica pela doc de API; o detalhe explícito por endpoint frequentemente aparece como "não documentado" nas refs).

**Não documentado (OAuth):** formato das respostas de erro do token endpoint; endpoint de revogação;
condições exatas de expiração/revogação do refresh token; presença do `state`. (Fontes 1, 2, 3)

---

## 3. Escopos (OAuth scopes)

### 3.1 Regras gerais documentadas (Fonte 4)

- O escopo **`openid`** é **obrigatório** para efetivamente todos os serviços da API de banking.
- Sufixo **`.readonly`** concede apenas os métodos de **leitura e listagem** de um recurso.
- Formato dos scopes de recurso: **`empresas.btgpactual.com/[recurso]`**, gerando uma claim que
  concede acesso a um dado recurso em uma dada empresa (a claim carrega o CNPJ).

### 3.2 Scopes EXATOS confirmados nas refs

| Produto | Scope exato (string completa) | Fonte |
|---------|-------------------------------|-------|
| Pix cobrança — criar cobrança | `openid empresas.btgpactual.com/pix-cash-in` | Fonte 9 |
| Pix cobrança — listar cobranças | `openid empresas.btgpactual.com/pix-cash-in` **ou** `openid empresas.btgpactual.com/pix-cash-in.readonly` | Fonte 10 |
| Pix — criar location/QR | `openid empresas.btgpactual.com/pix-cash-in` | Fonte 11 |
| Pix — listar locations/QR | `openid empresas.btgpactual.com/pix-cash-in` **ou** `openid empresas.btgpactual.com/pix-cash-in.readonly` | Fonte 12 |
| Webhooks (escopo de assinatura) | `webhooks` aparece no exemplo de `scope` do fluxo PKCE (`"apps email openid profile webhooks"`) | Fonte 2 |

> **Conclusão Pix:** o scope-base de Pix cobrança/cash-in é **`empresas.btgpactual.com/pix-cash-in`**
> (com `.readonly` para leitura), sempre acompanhado de `openid`. Confirmado em 4 refs distintas.

### 3.3 Scope de Payment Link — **`NÃO DOCUMENTADO — verificar`**

As 4 refs de payment-link (Fontes 13–16) **não documentam** o scope OAuth exigido ("OAuth scope: Not
documented" em todas). O guia (Fonte 8) também não cita. Por **inferência do padrão** documentado na
Fonte 4 (`empresas.btgpactual.com/[recurso]`) e do path `/{companyId}/banking/payment-link`, o scope
**provavelmente** segue o formato `empresas.btgpactual.com/banking/...` ou similar — **mas isto NÃO
está documentado**. **Verificar** no Developer Area / console de aplicativos
(`https://app.empresas.btgpactual.com/aplicativos`) ou criando o app no sandbox e lendo a claim
retornada no token.

---

## 4. Pix — Cobrança Dinâmica (pix-cash-in)

Prefixo de servidor declarado nas refs Pix: `…/v1` (Fontes 10, 11). Scope: ver §3.2.

### 4.1 Criar cobrança — Fonte 9

- **Método + path:** `POST /companies/{companyId}/pix-cash-in/instant-collections`
- **Scope:** `openid empresas.btgpactual.com/pix-cash-in`
- **`companyId`:** CNPJ da empresa.

**Request body (`PostInstantCollections`):**

| Campo | Tipo | Obrig. | Observação |
|-------|------|--------|------------|
| `pixKey` | string | sim | chave Pix recebedora |
| `amount` | object | sim | `{ original: number, allowCustomerChangeValue: boolean }` |
| `locationId` | string | não | referência a um QR/location já criado |
| `expiresIn` | number | não | expiração em **segundos**, default `86400` |
| `displayText` | string | não | texto de exibição/descrição |
| `payer` | object | não | devedor: `{ name, taxId }` |
| `tags` | object | não | metadados key:value para identificação/correlação (também enviados no payload de webhook — ver §6) |

**Response (201 Created — `PostInstantCollectionResponse`):**

| Campo | Observação |
|-------|------------|
| `id` | identificador único da cobrança |
| `txId` | identificador da transação (txid) |
| `status` | status da cobrança (ex. `ACTIVE`) |
| `pixKey` | chave Pix associada |
| `amount` | objeto de valor |
| `emv` | **código copia-e-cola** (payload Pix Copia e Cola). Conforme Fonte 7: `emv` representa, segundo a especificação do BCB, o código do pix copia e cola |
| `location` | metadados do QR; `location.url` aponta para a imagem do QR code |

**Como obter copia-e-cola e QR (Fontes 7, 9):**
- **Copia-e-cola:** campo `emv` na resposta da cobrança.
- **Imagem do QR:** `location.url` (URL da imagem; ver também §4.3 onde a location retorna `url` e `image` base64).

### 4.2 Listar cobranças (conciliação) — Fonte 10

- **Método + path:** `GET /companies/{companyId}/pix-cash-in/instant-collections`
- **Scope:** `openid empresas.btgpactual.com/pix-cash-in` ou `…/pix-cash-in.readonly`

**Query params:**

| Param | Tipo | Obrig. | Observação |
|-------|------|--------|------------|
| `locationId` | string | não | filtro por location |
| `initialDate` | string | não | data inicial (`2024-10-23`) |
| `finalDate` | string | não | data final (`2024-10-24`) |
| `onlyActive` | boolean | não | mostrar apenas cobranças ativas |

**Response (200) — `data[]` de cobranças:**

```json
{
  "data": [{
    "id": "uuid",
    "txId": "string",
    "taxId": 0,
    "status": "PAID",
    "displayText": "string",
    "pixKey": "uuid",
    "paymentInfo": {
      "endToEndId": "string",
      "paymentDate": "ISO-8601",
      "paidAmount": 0
    },
    "amount": { "value": 0, "allowCustomerChangeValue": true },
    "location": { }
  }]
}
```

Campos-chave para conciliação: `txId`, `status` (ex. `PAID`), `paymentInfo.endToEndId`,
`paymentInfo.paymentDate`, `paymentInfo.paidAmount`.

> **Lacunas (Fonte 10):** **sem** parâmetros de paginação documentados (limit/offset/page);
> **sem** endpoint de get-by-id para status de uma única cobrança (**`NÃO DOCUMENTADO — verificar`**);
> a listagem **não** retorna `emv`/QR (apenas `location` com URL); sem dados completos do pagador.

### 4.3 Criar QR Code / location — Fonte 11

- **Método + path:** `POST /companies/{companyId}/pix-cash-in/locations`
- **Scope:** `openid empresas.btgpactual.com/pix-cash-in`
- **Content-Type:** `application/json`

**Request body:**

| Campo | Tipo | Obrig. | Exemplo |
|-------|------|--------|---------|
| `type` | string | sim | `"cob"` |
| `description` | string | não | `"descrição de exemplo"` |

**Response (201):**

| Campo | Observação |
|-------|------------|
| `id` | UUID da location (ex. `b226b648-9410-42d3-88f3-497c23608a3d`) |
| `type` | ecoa o tipo (`cob`) |
| `taxId` | CNPJ da empresa |
| `url` | URL da imagem do QR code |
| `description` | descrição opcional |
| `image` | bytes do QR em **base64** |

> A location **não** retorna `txid`, `status`, `emv` nem copia-e-cola (Fonte 11) — esses vêm da
> cobrança (§4.1). O copia-e-cola (`emv`) é da **cobrança**, não da location.

### 4.4 Listar QR Codes / locations — Fonte 12

- **Método + path:** `GET /companies/{companyId}/pix-cash-in/locations`
- **Scope:** `openid empresas.btgpactual.com/pix-cash-in` ou `…/pix-cash-in.readonly`

**Response (200):**

```json
{ "data": [ { "id": "uuid", "type": "cob", "taxId": "CNPJ", "url": "https://.../qrcode/..." } ] }
```

Sem `txid`/`emv`/`status` na location; sem query params de filtro/paginação documentados.

---

## 5. Link de Pagamento (banking/payment-link)

Servidor declarado nas refs **sem** `/v1` (ver §1.2 e nota de fidelidade). Path inicia em `/{companyId}`.
**Scope: `NÃO DOCUMENTADO — verificar`** (ver §3.3) — todas as 4 refs marcam OAuth scope como não documentado.

### 5.1 Criar payment link — Fonte 13

- **Método + path:** `POST /{companyId}/banking/payment-link`
- **Content-Type:** `application/json`
- **`companyId`:** CNPJ (ex. `1234124210002`)

**Request body (`CreatePaymentLinkRequest`):**

| Campo | Obrig. | Observação |
|-------|--------|------------|
| `name` | sim | nome do link |
| `amount` | sim | valor numérico (ex. `100`) |
| `account` | sim | `{ number, branch }` |
| `paymentMethods` | sim | array de `["BANKSLIP", "IMMEDIATE_QRCODE"]` |
| `type` | sim | `"SINGLE"` ou `"MULTIPLE"` |
| `description` | não | texto |
| `notifications` | não | `{ deliveryMediums: ["Email","Sms","Push"], email, phone }` |
| `schedule` | não | `{ startAt, endAt }` (timestamps) |

> **`NÃO DOCUMENTADO`:** campos de expiração/vencimento dedicados (`dueDate`), `payer`/`items` —
> não constam no `CreatePaymentLinkRequest` (a janela de validade parece ser expressa via `schedule.endAt`).

**Response (201 — `PaymentLinkResponse`):**

| Campo | Observação |
|-------|------------|
| `paymentLnkId` | UUID identificador **(grafia literal da doc: `paymentLnkId`, sem o "i" — verificar no sandbox se é typo da doc ou o nome real do campo)** |
| `name`, `amount`, `description`, `type` | ecoam o request |
| `status` | um de `["ACTIVE", "INACTIVE", "EXPIRED", "CANCELED", "PAID"]` |
| `linkUrl` | URL gerada (ex. `link-uat.btgpactual.com/JK9GbsH49HEi69S`) |
| `payee` | `{ name, email, personType, phoneNumber, taxId }` |
| `paymentMethods`, `notifications`, `schedule` | ecoam o request |
| `createdAt`, `updatedAt` | timestamp formato `"2024-07-18 19:05:57"` |

**Erros documentados:** 400 `InvalidInputError`, 422 `UnprocessableEntityError`, 500 `InternalServerError`
(corpo com campos `brn` e `name`).

### 5.2 Listar payment links — Fonte 14

- **Método + path:** `GET /{companyId}/banking/payment-link`

**Query params:**

| Param | Obrig. | Observação |
|-------|--------|------------|
| `pageSize` | sim | paginação |
| `pageNumber` | sim | paginação |
| `minCreatedAt` / `maxCreatedAt` | não | faixa de criação |
| `minStartAt` / `maxStartAt` | não | faixa de agendamento |
| `minEndAt` / `maxEndAt` | não | faixa de agendamento |
| `minAmount` / `maxAmount` | não | faixa de valor |
| `status` | não | `ACTIVE, INACTIVE, EXPIRED, CANCELED, PAID` |
| `type` | não | `SINGLE` ou `MULTIPLE` |
| `name` | não | filtro por nome |

**Response (200):** array de objetos com os mesmos campos do `PaymentLinkResponse`
(`paymentLnkId`, `name`, `amount`, `status`, `linkUrl`, `type`, `createdAt`, `updatedAt`,
`schedule`, `paymentMethods`, `payee`). Útil para **conciliação** via filtro `status=PAID`.

### 5.3 Atualizar payment link — Fonte 15

- **Método + path:** `PUT /{companyId}/banking/payment-link/{paymentLinkId}`
- **`paymentLinkId`** (ex. `97c8ac0a-89cb-4bbe-842b-d4e79a685c39`)
- **Content-Type:** `application/json`

**Request body (`EditPaymentLinkRequest`, todos opcionais):**
`name`, `amount`, `description`, `paymentMethods` (`BANKSLIP`/`IMMEDIATE_QRCODE`),
`notifications` (`{ deliveryMediums:["Email","Sms","Push"], email, phone }`), `schedule` (`{ startAt, endAt }`).

**Response (200):** `PaymentLinkResponse` (mesmos campos da criação).
**Erros:** 400, 403, 404, 409, 422, 500.

### 5.4 Cancelar payment link — Fonte 16

- **Método + path:** `DELETE /{companyId}/banking/payment-link/{paymentLinkId}`
- **Response:** **`204 No Content`**, body vazio.
- **Erros:** 400, 403, 404, 422, 500 (corpo com `brn`, `name`).

---

## 6. Webhooks — Fonte 6

### 6.1 Entrega

- **Método de entrega:** `POST` para o seu endpoint (HTTPS obrigatório, sem portas customizadas).
- **Timeout:** 10 segundos para responder.
- **Resposta esperada:** `200` = sucesso. `4XX`/`5XX` entram em protocolo de retry.
- **Retry:** após resposta não-2XX, **4 tentativas adicionais** a intervalos de **5 minutos**. O status
  da tentativa final fica registrado no dashboard de gestão de webhooks para reprocessamento manual.

### 6.2 Autenticação / validação (mecanismo OFICIAL)

- **`Authorization: Bearer <webhook_secret>`** — o token Bearer enviado **é o seu webhook secret**
  (ex. na doc: `Authorization: Bearer ba143409-d498-4ac4-a6ae-b97d44a19e3f`). A validação é por
  **comparação desse secret** (token estático configurado).
- **`x-correlation-id`** — header de correlação; o valor **permanece constante entre retries** (use para
  idempotência/deduplicação).
- **Não há assinatura HMAC** nem outra validação criptográfica documentada (**`NÃO DOCUMENTADO`** =
  inexistente na doc; validar exclusivamente pelo Bearer secret + HTTPS).

### 6.3 Formato do payload

```json
{
  "webhookId": "uuid",
  "event": "string",
  "data": { /* objeto específico do evento */ }
}
```

Campos mínimos para correlação: `webhookId`, `event`, `data`. Além disso, **`tags`** (key:value definidas
na criação da cobrança/recurso) são propagadas no payload do evento para facilitar correlação com a entidade
de origem (Fontes 6, 9 e busca oficial).

### 6.4 Eventos documentados

| Evento | Significado | Fonte |
|--------|-------------|-------|
| `transactions.debit` | notificação de débito em conta (payload com `accountId`, `date`, `creditDebitIndicator`, `amount`, `currency`, `transactionId`) | 6 |

> **Catálogo completo de eventos: `NÃO DOCUMENTADO — verificar`.** A página de webhooks só exemplifica
> **`transactions.debit`**. **Não há**, nas páginas LLM-friendly consultadas, nome de evento documentado
> para **confirmação de pagamento Pix cobrança** (ex. hipotético `pix-cash-in.*` / `instant-collection.*`)
> nem para **payment-link pago** (ex. hipotético `payment-link.paid`). **Esses nomes precisam ser
> confirmados** no Developer Area (catálogo de eventos por produto ao criar a assinatura de webhook).

### 6.5 Regra de consentimento (importante)

Seu endpoint **só receberá eventos referentes aos escopos de produto** que foram incluídos no fluxo de
geração de token da sua aplicação. Ou seja: para receber eventos de Pix cobrança, o token precisa ter sido
gerado com o scope `empresas.btgpactual.com/pix-cash-in`; para payment-link, com o scope correspondente
(ver §3.3). (Fonte 6 + confirmação da busca oficial.)

### 6.6 Limitação de sandbox

O sandbox **não** é apropriado para teste de webhooks (Fonte 5: "Not appropriate for: Webhook testing").
Testar webhooks exige ambiente conectado/produção.

---

## 7. Consulta / Conciliação (reconciliação)

| Produto | Endpoint de status/listagem | Campos de conciliação | Fonte |
|---------|------------------------------|------------------------|-------|
| Pix cobrança | `GET /companies/{companyId}/pix-cash-in/instant-collections` (filtros `initialDate`/`finalDate`/`onlyActive`/`locationId`) | `txId`, `status` (`PAID`), `paymentInfo.endToEndId`, `paymentInfo.paymentDate`, `paymentInfo.paidAmount` | 10 |
| Pix location/QR | `GET /companies/{companyId}/pix-cash-in/locations` | `id`, `type`, `url` | 12 |
| Payment link | `GET /{companyId}/banking/payment-link` (filtros `status`, faixas de data/valor, `pageSize`/`pageNumber`) | `paymentLnkId`, `status` (`PAID`/`CANCELED`/`EXPIRED`), `amount`, `linkUrl` | 14 |

**Estratégia de conciliação recomendada (dado o que está documentado):**
- **Pix:** não há get-by-id documentado nem paginação → conciliar via **listagem por janela de data**
  (`initialDate`/`finalDate`) filtrando `status=PAID` e correlacionando por `txId`/`tags`.
- **Payment link:** conciliar via **listagem paginada** com `status=PAID` e faixa de datas; correlacionar
  por `paymentLnkId`.
- Webhooks complementam (push) quando o evento de pagamento existir e estiver assinado; enquanto o nome do
  evento de pagamento não estiver confirmado (§6.4), a **fonte de verdade prática é o polling de listagem**.

---

## 8. Notas de fidelidade — documentado vs. a verificar

### 8.1 Documentado e confiável (citar direto)

- OAuth: endpoints `GET /oauth2/authorize` e `POST /oauth2/token` em `id.btgpactual.com`;
  `response_type=code`; troca com `grant_type=authorization_code`; refresh com `grant_type=refresh_token`;
  **Basic auth** (`Authorization: Basic base64(client_id:client_secret)`);
  `Content-type: application/x-www-form-urlencoded`; `token_type: Bearer`; access `expires_in=86400`;
  refresh com **10 dias** renováveis; PKCE com `code_challenge_method=S256` + `code_verifier`. (Fontes 1, 2, 3)
- Base URLs sandbox (`id.sandbox.btgpactual.com`, `api.sandbox.empresas.btgpactual.com`) e produção
  (`id.btgpactual.com`, `api.empresas.btgpactual.com`). (Fontes 1–3, 5, 11)
- Pix: scope `empresas.btgpactual.com/pix-cash-in` (+`.readonly`); paths de criar/listar cobrança,
  criar/listar location; campos de request/response incl. `emv` (copia-e-cola), `location.url`/`image`
  (QR), `txId`, `status`, `paymentInfo.*`. (Fontes 9–12)
- Payment link: paths POST/GET/PUT/DELETE em `/{companyId}/banking/payment-link[/{paymentLinkId}]`;
  campos `paymentLnkId`, `status` enum, `linkUrl`, `schedule`, `paymentMethods`, `type`; DELETE → `204`.
  (Fontes 13–16)
- Webhooks: entrega POST, auth por **Bearer = webhook secret**, header `x-correlation-id` estável,
  payload `{webhookId, event, data}` + `tags`, retry 4× a cada 5 min, timeout 10 s, regra de
  consentimento por scope. Evento `transactions.debit` documentado. (Fontes 5, 6)

### 8.2 NÃO DOCUMENTADO — verificar antes de implementar

1. **Scope OAuth do payment-link** — ausente em todas as 4 refs e no guia (§3.3). Verificar no console de
   aplicativos / claim do token de sandbox.
2. **Autenticação do client no fluxo PKCE** (Basic vs client público) e requisitos de geração do
   `code_verifier` (§2.3).
3. **Parâmetro `state`** no `/authorize` — não documentado; enviar mesmo assim (boa prática CSRF) (§2.2).
4. **`scope` no request de refresh** — não documentado (§2.4).
5. **Prefixo `/v1`** — presente nas refs Pix, ausente nas refs payment-link; confirmar montagem real do
   path banking (§1.2).
6. **Nomes de eventos de webhook** para confirmação de **pagamento Pix** e **payment-link pago** — não
   documentados; só `transactions.debit` consta (§6.4). Confirmar catálogo no Developer Area.
7. **Get-by-id de cobrança Pix** e **paginação da listagem Pix** — não documentados (§4.2). Usar listagem
   por janela de data.
8. **Grafia do campo `paymentLnkId`** (sem "i") — verificar se é o nome literal do campo ou erro da doc (§5.1).
9. **Formatos de resposta de erro do token endpoint** e **endpoint de revogação** OAuth (§2.5).
10. **Headers obrigatórios explícitos** (`Authorization: Bearer`) por endpoint de API — marcados como "não
    documentados" nas refs, embora seja o padrão Bearer; confirmar no sandbox.
11. **Webhooks no sandbox** não são testáveis (§6.6) — testar push apenas em ambiente conectado.

### 8.3 Decisões de implementação ancoradas no que NÃO está documentado

Estas duas lacunas têm impacto direto na lógica de "aplicar pago"; o código adota
o comportamento **fail-safe** abaixo e NÃO finge que a doc resolve a questão:

**(a) Nomes dos eventos de webhook de pagamento (Pix cobrança / payment-link pago) — NÃO DOCUMENTADOS (§6.4).**
Como os nomes desses eventos não constam na doc oficial, **a autoridade do pagamento é a
CONCILIAÇÃO/polling** das listagens com `status=PAID` (`GET …/instant-collections` e
`GET …/banking/payment-link`), correlacionando por `txId`/`paymentLnkId` (§7). Em consequência,
o caminho de **aplicar-pago-no-webhook fica DESABILITADO por padrão**: o registrador de rotas
(`registerBtgRoutes`) **não auto-configura** os conectores `resolveLocalInvoice`/`applyInvoicePaid`
do webhook — eles só ligam por **injeção explícita** do caller. Esse caminho é **provisório** até a
confirmação do catálogo de eventos por produto no Developer Area; sem ele, o webhook apenas
**reconhece** (200, dedup por `x-correlation-id`) e a baixa real vem da conciliação. (A
auto-configuração liga, sim, Pix/payment-link/conciliação — que são gated por flag + writes +
approval — mas **nunca** o webhook-apply.)

**(b) Unidade de `paymentInfo.paidAmount` (reais vs. centavos) — A CONFIRMAR no sandbox (§4.2).**
A doc lista `paymentInfo.paidAmount` como número, mas **não especifica a unidade** (reais com
decimais vs. centavos inteiros). O código trata `paidAmount` como **reais** (mesma unidade de
`billing_invoices.amount`) e converte para centavos antes de comparar. O comportamento é
**fail-safe por construção**: se a unidade real divergir (ex.: o BTG mandar centavos onde o
código espera reais), o valor liquidado **não baterá** com o valor interno e o aplicador lança
`InvoiceAmountMismatchError` (tolerância 0) — registrando **divergência sem auto-fix**, **nunca**
marcando `paid` de forma falsa. Confirmar a unidade no sandbox antes de afrouxar qualquer
tolerância.
