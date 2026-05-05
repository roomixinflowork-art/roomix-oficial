# Roomix Direct - Motor 1 Classico

Template publicavel do Roomix Direct usado pelo SaaS em preview interno.

O build principal do Roomix compila este template para:

```text
dist/booking-engine/templates/motor-1-classico
```

Em producao/staging, `server.ts` injeta a configuracao de preview no HTML compilado e bloqueia acoes de reserva/checkout enquanto o template nao estiver publicado.

Para testar isolado:

```bash
npm install
npm run dev
```
