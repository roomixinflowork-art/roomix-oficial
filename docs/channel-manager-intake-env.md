# ROOMIX Channel Manager Intake Env

Configure o SaaS com variáveis server-side. O service token nunca deve ser exposto em bundle frontend, logs públicos, páginas HTML ou respostas de API.

```env
CHANNEL_MANAGER_MODE=mock
CHANNEL_MANAGER_BASE_URL=http://127.0.0.1:3333
CHANNEL_MANAGER_SERVICE_TOKEN=<server-only-token>
CHANNEL_MANAGER_TIMEOUT_MS=10000
CHANNEL_MANAGER_ADVANCED_PANEL_URL=http://localhost:5173
```

## Modos

`CHANNEL_MANAGER_MODE=mock`

- Usa mocks fiéis ao contrato real dentro do backend do SaaS.
- Simula intakes, metadata de credenciais, listings, extração de IDs, sugestões de mapeamento, mensagens, OTP, agent runs, agent tasks e Agent Brain.
- Indicado para QA local sem Channel Manager rodando.

`CHANNEL_MANAGER_MODE=api`

- Usa o ROOMIX Channel Manager real em `CHANNEL_MANAGER_BASE_URL`.
- Para o ambiente local validado, use `http://127.0.0.1:3333`.
- O painel avançado pode ser aberto em `CHANNEL_MANAGER_ADVANCED_PANEL_URL`, normalmente `http://localhost:5173`.

## Timeout

`CHANNEL_MANAGER_TIMEOUT_MS` controla o timeout das chamadas backend-to-backend. O padrão é `10000`.

## Alternar o modo

1. Ajustar `CHANNEL_MANAGER_MODE`.
2. Confirmar `CHANNEL_MANAGER_BASE_URL`.
3. Definir `CHANNEL_MANAGER_SERVICE_TOKEN` no ambiente do servidor.
4. Reiniciar o backend do SaaS.
5. Rodar `npm run channel-manager:intake:test` para validar contrato de headers.

Valores suportados:

- `disabled`: estado seguro de Produção enquanto a integração externa não estiver aprovada; sem mock e sem rede.
- `mock`: desenvolvimento e testes locais apenas.
- `api`: bridge real; exige credenciais corretas e homologação concluída antes da ativação.

## Feature Gate por Plano/Propriedade

O acesso ao Channel Manager no SaaS e validado no backend por propriedade. A inclusao pode vir de:

- feature flag `channel_manager`, `channel_manager_included`, `roomix_channel_manager` ou `roomix.channel_manager`;
- limites do plano/assinatura, incluindo `channelManager: true` ou `channelConnectionLimit > 0`;
- `ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS` para propriedades configuradas localmente;
- `SUPER_ADMIN_ROOMIX`, que sempre pode operar para suporte interno.

Se a propriedade nao tiver o recurso contratado, o resumo retorna `status: "not_included"` e as rotas de intake/agentes retornam `403 CHANNEL_MANAGER_NOT_INCLUDED`.
