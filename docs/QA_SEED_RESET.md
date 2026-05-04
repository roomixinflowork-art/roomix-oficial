# Roomix QA Seed Reset

Este procedimento cria um ambiente local deterministico para validar isolamento entre contas/propriedades sem tocar em dados reais.

## Escopo de seguranca

O reset so executa quando `ROOMIX_QA_RESET_CONFIRM=true`.

O script bloqueia:

- `NODE_ENV=production` ou `NODE_ENV=staging`;
- `DATABASE_URL` contendo `prod`, `production` ou `staging`;
- PostgreSQL fora de `127.0.0.1`, `localhost` ou `::1`.

Ele remove e recria apenas dados do namespace QA:

- tenant `tenant-roomix-qa`;
- propriedades `prop-qa-demo-geral`, `prop-qa-vazia`, `prop-qa-operacional`;
- organizacoes e usuarios QA associados.

## Rodar com SQLite local

PowerShell:

```powershell
$env:ROOMIX_QA_RESET_CONFIRM="true"
npm run qa:reset
```

## Rodar com PostgreSQL local

Suba o banco local:

```powershell
docker compose -f docker-compose.postgres.yml up -d
```

Execute:

```powershell
$env:ROOMIX_DATABASE_PROVIDER="postgres"
$env:DATABASE_URL="postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix"
$env:ROOMIX_QA_RESET_CONFIRM="true"
npm run qa:reset
```

## Contas criadas

Use a senha local definida em `ROOMIX_AUTH_SUPER_ADMIN_PASSWORD` ou o hash de seed local equivalente.

- `superadmin@roomix.test`: acessa todas as propriedades QA com auditoria.
- `owner.demo@roomix.test`: acessa apenas Roomix Demo Geral.
- `owner.vazia@roomix.test`: acessa apenas Pousada QA Vazia.
- `owner.operacional@roomix.test`: acessa apenas Hotel QA Operacional.
- `viewer.demo@roomix.test`: leitura apenas em Roomix Demo Geral.

## Propriedades criadas

### Roomix Demo Geral

- Plano Enterprise.
- Inventario com tipos e unidades.
- Tarifas configuradas.
- Reservas deterministicas.
- Roomix Direct configurado em draft.
- Governanca com uma pendencia.
- Pagamentos em modo seguro/mock.
- Channel Manager apenas mock/dry-run.

### Pousada QA Vazia

- Plano Starter.
- Sem quartos.
- Sem tarifas.
- Sem reservas.
- Sem Roomix Direct preconfigurado.
- Esperado em Tarifas: estado vazio orientando cadastrar tipos de quarto.

### Hotel QA Operacional

- Plano Evolution.
- Inventario e tarifas configurados.
- Sem reservas antigas.
- Isolado da Demo Geral.

## Limpar estado frontend local de QA

No navegador local/dev, antes de validar flicker:

```js
localStorage.removeItem("roomix.activePropertyId");
localStorage.removeItem("roomix.activeWorkspaceId");
localStorage.removeItem("roomix.activeOrganizationId");
localStorage.removeItem("roomix.selectedNetworkPropertyIds");
```

Se houver suspeita de cache antigo somente no ambiente local de QA, use:

```js
Object.keys(localStorage)
  .filter((key) => key.startsWith("roomix."))
  .forEach((key) => localStorage.removeItem(key));
```

Nao use essa limpeza como mecanismo de produto em producao.

## Teste visual do flicker

1. Entre como `superadmin@roomix.test`.
2. Selecione `Roomix Demo Geral`.
3. Abra `Tarifas e Disponibilidade` e confirme tarifas da Demo.
4. Troque para `Pousada QA Vazia`.
5. Abra `Tarifas e Disponibilidade`.
6. Confirme que nenhuma tarifa/quarto da Demo aparece, nem momentaneamente.
7. O esperado e loader seguro ou estado vazio.
8. Troque para `Hotel QA Operacional`.
9. Confirme que aparecem apenas quartos/tarifas do Hotel QA Operacional.
10. Repita com refresh.

## Smoke automatizado

```powershell
npm run qa:reset:test
```

O smoke valida:

- reset idempotente;
- propriedade vazia sem dados herdados;
- Demo, Vazia e Operacional com dados esperados;
- owners sem acesso cruzado;
- superadmin com acesso as tres propriedades.
