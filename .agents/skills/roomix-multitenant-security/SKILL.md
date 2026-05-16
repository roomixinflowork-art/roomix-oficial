---
name: roomix-multitenant-security
description: Regras de isolamento por tenant, conta, propriedade e usuario na Roomix.
---

# roomix-multitenant-security

## Quando usar
- Endpoints, repositories, tools, agentes, relatórios ou integracoes com dados de tenant.

## Regras obrigatorias
- Validar sessao.
- Validar acesso a propertyId no backend.
- Filtrar queries por tenant_id e property_id quando aplicavel.
- Nao aceitar tenantId/accountId do cliente como autoridade.

## Checklist
- [ ] Usuario A nao acessa propriedade B.
- [ ] SUPER_ADMIN_ROOMIX auditado.
- [ ] Dados sensiveis mascarados.
- [ ] Logs incluem escopo, sem secrets.

## Exemplos Roomix
- getPropertyOverview deve chamar stores com AuthContext.
- getTenantIsolationReport e apenas admin interno.

