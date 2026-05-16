---
name: security-and-hardening
description: Revisa autenticacao, autorizacao, entrada, secrets e OWASP antes de shipar.
---

# security-and-hardening

## Quando usar
- Qualquer endpoint, query, auth, integracao, log, upload ou dado sensivel.

## Regras obrigatorias
- Validar sessao e permissao no backend.
- Nao confiar em accountId/propertyId vindo do cliente.
- Nunca enviar secrets para frontend, logs ou LLM.

## Checklist
- [ ] Auth obrigatoria.
- [ ] Autorizacao por tenant/propriedade.
- [ ] Input limitado e sanitizado.
- [ ] Logs sem PII/secrets.
- [ ] Rate limit quando aplicavel.

## Exemplos Roomix
- /api/agent/chat forca readOnly true no backend.
- getTenantIsolationReport apenas SUPER_ADMIN_ROOMIX.

