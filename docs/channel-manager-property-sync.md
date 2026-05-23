# SaaS → Channel Manager — Property Sync (this side of the contract)

Como o ROOMIX SaaS provisiona propriedades no ROOMIX Channel Manager.
Companion document do contrato lado-Channel-Manager:
`docs/roomix-saas-property-sync-contract.md` no repo do Channel Manager.

> ⚠️ **server-only.** O service token nunca sai do backend. O frontend chama
> `/api/properties/...` (mesma origem) e o servidor SaaS é quem assina e envia
> a requisição ao Channel Manager.

---

## Configuração

Em `.env` (ou no secret manager de produção):

```bash
# Onde está o Channel Manager
CHANNEL_MANAGER_BASE_URL=https://managerroomix.com.br
CHANNEL_MANAGER_SERVICE_TOKEN=<token compartilhado com o serviço Channel Manager>
CHANNEL_MANAGER_MODE=api          # "mock" em dev/staging local; "api" em prod
CHANNEL_MANAGER_TIMEOUT_MS=10000
```

`CHANNEL_MANAGER_MODE=mock` faz o cliente devolver respostas locais sem chamar
nada externo — útil para dev / E2E sem dependência de rede.

---

## Quando a sincronização acontece

| Evento SaaS | Endpoint Channel Manager chamado | Quem dispara | Status |
|-------------|----------------------------------|-------------|--------|
| `POST /api/properties` (criar propriedade) | `POST /api/internal/roomix/properties/provision` | server.ts | **fire-and-forget**: SaaS-side write não é bloqueada por falha CM; audit log captura o resultado |
| `PATCH /api/properties/:propertyId` (editar propriedade) | `POST /api/internal/roomix/properties/provision` (re-upsert idempotente) | server.ts | Idem |
| Operador clica "Reenviar ao Channel Manager" | Idem | `POST /api/properties/:propertyId/channel-manager/resync` (SUPER_ADMIN_ROOMIX) | Erros são surface-ados com `502 + CHANNEL_MANAGER_<status>` |
| Reserva direct nasce | `POST /api/internal/roomix/direct-reservations/created` | reservation flow | Via outbox worker |
| Reserva direct cancelada | `POST /api/internal/roomix/direct-reservations/cancelled` | reservation flow | Via outbox worker |
| Bloqueio/liberação de availability | `POST /api/roomix/events` | availability flow | Via outbox worker |

---

## Headers obrigatórios em cada chamada

Implementados em `server/channelManagerClient.ts` → `configuredHeaders()`:

```ts
{
  "x-roomix-service-token":  process.env.CHANNEL_MANAGER_SERVICE_TOKEN,
  "x-roomix-tenant-id":      <tenantId da propriedade>,
  "x-roomix-workspace-id":   <externalWorkspaceId>,
  "x-roomix-actor-id":       "roomix-saas",
  "x-roomix-permissions":    "view,request_channel,direct_reservation,sync_event,pricing_rules,preflight,test_connection,agent_run",
}
```

O **frontend jamais** envia esses headers — tudo passa por endpoints SaaS
autenticados por sessão.

---

## Erros

`server/channelManagerClient.ts` converte falhas axios em strings estáveis:

```
CHANNEL_MANAGER_401   → token rejeitado pelo Channel Manager
CHANNEL_MANAGER_403   → tenant/workspace mismatch
CHANNEL_MANAGER_404   → propriedade não existe (ainda) no CM
CHANNEL_MANAGER_5xx   → Channel Manager indisponível
CHANNEL_MANAGER_UNAVAILABLE  → erro de rede/timeout
```

Essas strings são **redigidas**: nunca contêm token, hostname privado, ou
payload sensível. Pode ser exibido para o operador sem expor dado interno.

---

## Tela de propriedade — botão e badge

Service:

```ts
// src/services/inventoryApiService.ts
inventoryApiService.resyncToChannelManager(propertyId): Promise<{
  ok: boolean;
  channelManagerResync: { status: "synced" | "failed"; at: string };
  error?: string;
  externalPropertyId?: string;
}>
```

Uso recomendado na UI:

```tsx
<button
  onClick={async () => {
    const result = await inventoryApiService.resyncToChannelManager(propertyId);
    if (result.ok) toast("Propriedade reenviada ao Channel Manager", "success");
    else toast(`Falha ao reenviar: ${result.error || "erro"}`, "error");
  }}
  // somente para SUPER_ADMIN
  hidden={!isSuperAdmin}
>
  Reenviar ao Channel Manager
</button>
```

O backend valida `requireSuperadmin("channel_manager_resync")`. Sessão
insuficiente recebe 403 + audit log `channel_manager_resync_denied`.

---

## Auditoria

Todo dispatch gera entrada em `audit_log`:

| `action` | Quando |
|----------|--------|
| `property_created` | criação ok com provisioning CM |
| `property_created_with_delayed_provisioning` | criação ok mas CM falhou |
| `property_branding_updated` | PATCH ok (lado SaaS) |
| `property_channel_manager_resync` | resync automático após PATCH (com `cmResyncStatus`) |
| `channel_manager_resync` | resync manual ok |
| `channel_manager_resync_failed` | resync manual falhou (com `cmError`) |

Metadata captura `cmResyncStatus`, `cmError` e `trigger` (`patch_property` ou
`manual_resync_button`) — nunca a senha, token, ou payload completo da
propriedade.

---

## Testes

Smoke: `npm run channel-manager:intake:test` cobre o fluxo de intake.

Smoke novo: `npx tsx scripts/channel-manager-resync-smoke.ts` cobre:
- Headers obrigatórios presentes em `provisionProperty`
- Resposta não contém o service token
- 5xx vira `CHANNEL_MANAGER_503` (redacted)
- 403 vira `CHANNEL_MANAGER_403` (tenant mismatch surfaced as stable code)

---

## Não-objetivos (intencionais)

- ❌ SaaS **não** cria propriedade direto no Channel Manager — só usa o
  contrato `provisionProperty`, que faz upsert idempotente.
- ❌ Channel Manager **não** cria propriedade autonomamente.
- ❌ Frontend SaaS **nunca** chama o Channel Manager diretamente.
- ❌ Service token **nunca** trafega pelo browser, nem aparece em logs ou
  responses.
- ❌ Falha no Channel Manager **não bloqueia** a escrita SaaS-side (delayed
  provisioning é uma condição operacional aceitável que o operador resolve
  pelo botão de resync).

---

## Próximos passos

- Adicionar tela admin "Channel Manager Sync" no painel SaaS exibindo todas as
  propriedades com `provisioningStatus !== "provisioned"` + botão de bulk
  resync. Não implementado nesta fase.
- Webhook reverso (Channel Manager → SaaS) para sinalizar mudanças de status
  de canal — está no roadmap do Channel Manager (`ROOMIX_WEBHOOK_SIGNING_SECRET`).
