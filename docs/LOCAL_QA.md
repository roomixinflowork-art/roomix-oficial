# Roomix Local QA

Este guia padroniza a validacao local da Roomix quando o objetivo e testar o app com backend real, sem fallback mock enganoso.

## Porta canonica para QA local

Use uma unica instancia para app e API. Para QA local, prefira `http://localhost:3010`.

PowerShell:

```powershell
$env:PORT="3010"
$env:API_PORT="3010"
$env:DISABLE_HMR="true"
npm run dev
```

O frontend usa chamadas relativas para `/api`, entao app e API devem estar no mesmo host/porta. Nao rode uma SPA antiga em outra porta enquanto valida mapa, tarifas, reservas ou inventario.

## Verificar portas abertas

```powershell
Get-NetTCPConnection -LocalPort 3000,3010 -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,State,OwningProcess

Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like '*server.ts*' -or $_.CommandLine -like '*tsx*' } |
  Select-Object ProcessId,CommandLine
```

Se houver uma instancia antiga em `3000`, pare somente o processo de desenvolvimento que voce reconhece:

```powershell
Stop-Process -Id <PID>
```

Nao use `3000` para QA se houver duvida sobre qual versao esta rodando.

## Health check da API

```powershell
Invoke-RestMethod http://localhost:3010/api/health
```

Resposta esperada:

```json
{
  "ok": true,
  "status": "ok",
  "mode": "development",
  "databaseProvider": "sqlite",
  "timestamp": "..."
}
```

Rotas `/api` inexistentes devem retornar JSON, nunca `index.html`:

```powershell
Invoke-WebRequest http://localhost:3010/api/does-not-exist-roomix-smoke -UseBasicParsing
```

Com sessao valida, o retorno esperado e `404` com `API_ROUTE_NOT_FOUND`. Sem sessao, o servidor pode responder `401` antes de revelar detalhes da rota, mas ainda deve responder JSON.

## PostgreSQL local

O `docker-compose.postgres.yml` expoe PostgreSQL em `127.0.0.1:5433`.

```powershell
docker compose -f docker-compose.postgres.yml up -d
$env:ROOMIX_DATABASE_PROVIDER="postgres"
$env:DATABASE_URL="postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix"
npm run db:postgres:test
```

## Validar Mapa de Reservas com backend real

1. Abra `http://localhost:3010`.
2. Abra `Mapa de Reservas`.
3. Confirme o indicador `Dados da propriedade ativa`.
4. Navegue para julho de 2026 e confirme tarifas reais como `R$ 320,00`.
5. Confirme que datas sem tarifa aparecem como `Sem tarifa`.
6. Selecione multiplas noites no mapa e valide check-in/check-out/noites no modal.
7. Navegue para setembro de 2026 e selecione menos noites que o minimo para ver o aviso de minimo.
8. Abra uma reserva parcial, confirme que aparece `Cobrar saldo`; depois de pagar, deve aparecer `Pago`.
9. Apos check-in, a acao principal deve virar `Ver estadia`.

## Backend real vs mock local

- `Dados da propriedade ativa`: a tela esta lendo backend real.
- `Mock local escopado` ou `Mock local`: fallback local de dev/QA.
- Se qualquer endpoint `/api` responder HTML, trate como erro de ambiente. Nao valide produto nessa sessao.
- Erros `401`, `403`, `404`, `409` e respostas HTML/JSON invalido nao devem ativar fallback mock.

