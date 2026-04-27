# Roomix

SaaS privado para gestao de propriedades, reservas, canais e automacoes hoteleiras.

## Aviso de confidencialidade

Este e um projeto privado e comercial. Todos os direitos reservados. E proibida a reproducao, distribuicao ou uso deste codigo sem autorizacao expressa.

## Requisitos locais

- Node.js 22 recomendado para staging/CI
- npm

## Scripts reais do projeto

```bash
npm install        # instala dependencias localmente
npm ci             # instalacao reproduzivel quando package-lock.json existir
npm run dev        # roda Express + Vite em desenvolvimento
npm run start      # roda Express; em NODE_ENV=production serve dist/
npm run build      # gera dist/ com Vite
npm run lint       # typecheck via tsc --noEmit
npm run i18n:audit # auditoria simples de chaves/traducoes
```

Nao existe script de seed ou migration server-side neste momento.

## Configuracao local

1. Instale as dependencias:

```bash
npm install
```

2. Configure o ambiente:

```bash
cp .env.example .env
```

Preencha apenas valores locais ou de staging. Nunca commite `.env`.

3. Rode o servidor:

```bash
npm run dev
```

O app fica em:

```text
http://localhost:3000
```

## Staging / QA

Documentacao principal:

- [docs/STAGING.md](docs/STAGING.md)
- [docs/QA.md](docs/QA.md)

Resumo:

- A branch `staging` dispara o workflow `.github/workflows/staging-deploy.yml`.
- O workflow roda `i18n:audit`, `lint` e `build`.
- O deploy na VPS acontece via SSH e Docker Compose.
- O subdominio recomendado e `staging.roomix.com.br` ou `qa.roomix.com.br`.

## Docker local/staging

```bash
cp .env.example .env
docker compose build
docker compose up -d
docker compose ps
```

Healthcheck:

```bash
curl http://127.0.0.1:3000/api/health
```

## Banco de dados

O projeto atual ainda nao usa banco server-side. `DATABASE_URL` esta documentado como placeholder futuro. Dados de produto do prototipo ainda vivem em mock/localStorage no frontend ou em memoria no backend.

## Seguranca

- Nunca commite credenciais reais, tokens, chaves privadas, dumps ou bancos locais.
- `.env` e arquivos sensiveis estao no `.gitignore`.
- Use `.env.example` apenas com valores ficticios.
- `CHANNEL_MANAGER_SERVICE_TOKEN`, `JWT_SECRET`, `STRIPE_SECRET_KEY` e similares devem existir apenas em secrets/ambiente da VPS.
