# Roomix Audit Logs

## Objetivo

Os eventos críticos de auditoria da Roomix são persistidos em `audit_logs` para não dependerem apenas de memória do processo. O array em memória de `server/security.ts` continua existindo como cache/debug compatível com fluxos antigos, mas não é a fonte principal para diagnóstico operacional.

## Escopo Persistente

Eventos críticos gravados no banco incluem:

- autenticação: login, logout, sessão expirada, sessão revogada e requisição não autenticada;
- autorização: 401/403 relevantes, permissão negada e propriedade fora do escopo;
- acesso superadmin a diagnósticos e áreas internas;
- Roomix Direct: criação de reserva operacional e bloqueios de disponibilidade;
- Governança: criação, reutilização, atualização e conclusão de tarefas de limpeza;
- Reservas: check-in, check-out, confirmação manual de pagamento e expiração por falta de pagamento;
- pagamentos: bloqueio por plano, cobrança, webhook e diagnóstico;
- outbox PMS -> Channel Manager: leitura, retry manual e dead-letter.

## Campos

`audit_logs` mantém:

- `tenant_id`, `organization_id` e `property_id`;
- `actor_user_id` e `actor_role`;
- `event_type`, `action`, `entity_type` e `entity_id`;
- `severity`;
- `metadata_json` sanitizado;
- `ip`, `user_agent` e `created_at`.

## Sanitização

Metadados passam por sanitização recursiva, inclusive em objetos dentro de arrays. Chaves sensíveis são mascaradas antes de persistir, incluindo:

- `password`, `secret`, `token`, `access_token`, `refresh_token`;
- `authorization`, `cookie`, `session`, `service_token`;
- `webhook`, `api_key`, `credential`;
- documentos pessoais como `cpf`, `cnpj`, `rg` e `passport`;
- dados de cartão como `pan`, `cvv`, `credit` e `card`.

## Consulta em QA

Endpoints técnicos:

- `GET /api/security/audit`
- `GET /api/properties/:propertyId/audit-logs`
- `GET /api/payments/diagnostics/:propertyId/audit-logs`

Essas rotas exigem sessão válida, permissão de auditoria e `SUPER_ADMIN_ROOMIX`. A leitura por propriedade filtra por `property_id` e não retorna logs de outra propriedade.

Filtros simples disponíveis em `/api/properties/:propertyId/audit-logs`:

- `limit`
- `eventType`
- `severity`

## Memória vs Persistência

O buffer em memória (`auditEvents[]`) continua limitado e serve apenas para compatibilidade/debug local. Em produção ou multi-instância, os diagnósticos devem ler `audit_logs`.

## Riscos Restantes

- Ainda não há tela grande dedicada para busca avançada de auditoria.
- Retenção/arquivamento de longo prazo deve ser definida antes de produção.
- Alertas proativos sobre severidade alta podem ser adicionados em etapa futura.
