# Roomix Staging / QA Deploy

Este documento prepara o ambiente `staging.roomix.com.br` ou `qa.roomix.com.br` para testes de QA.

O objetivo deste ambiente nao e producao final. Ele existe para a Marina acessar por navegador, testar o Roomix e registrar bugs sem precisar clonar o projeto ou rodar comandos locais.

## Arquitetura atual

- Aplicacao monolitica Node.js:
  - `server.ts` roda Express.
  - Em desenvolvimento, Express usa middleware do Vite.
  - Em producao/staging, Express serve o `dist/` gerado por `npm run build`.
- API atual:
  - rotas `/api/*` no mesmo processo Express.
  - healthcheck em `/api/health`.
- Banco de dados:
  - nenhum banco server-side esta em uso neste momento.
  - dados de produto/mock ainda vivem no frontend/localStorage ou em memoria no backend.
  - `DATABASE_URL` existe apenas como placeholder futuro.
- Channel Manager:
  - manter `CHANNEL_MANAGER_MODE=mock` em QA, salvo se houver ambiente staging seguro do Channel Manager.

## Branch staging

Crie e publique a branch de staging no repositorio GitHub:

```bash
git checkout -b staging
git push -u origin staging
```

Depois disso, qualquer push ou merge na branch `staging` aciona `.github/workflows/staging-deploy.yml`.

## Se o projeto veio de ZIP

Este projeto pode ter sido extraido de um ZIP e nao ter `.git` nem `origin`.

Nesse caso, e seguro preparar Git localmente, mas o push depende do repositorio real:

```bash
git init
git checkout -b staging
git add .
git commit -m "Prepare staging environment and QA workflow"
git remote add origin URL_REAL_DO_REPOSITORIO
git push -u origin staging
```

Use apenas a URL real do repositorio Roomix. Nao use URL ficticia.

Depois do push, abra um Pull Request com:

- Titulo: `Prepare staging environment and QA workflow`
- Base: branch principal do repositorio
- Head: `staging`

Um texto sugerido de PR esta em `docs/PULL_REQUEST_STAGING.md`.

## DNS

Escolha um subdominio de teste:

- `staging.roomix.com.br`, ou
- `qa.roomix.com.br`

Crie no DNS:

- Registro `A` apontando para o IPv4 da VPS, ou
- Registro `CNAME` apontando para o host da VPS, se o provedor exigir.

Nao altere `roomix.com.br` enquanto este ambiente for apenas QA/staging.

## VPS

Instale na VPS:

- Git
- Docker Engine
- Docker Compose plugin
- Caddy ou Nginx

Exemplo Ubuntu:

```bash
sudo apt update
sudo apt install -y git ca-certificates curl
```

Instale Docker seguindo a documentacao oficial do Docker para sua distribuicao.

## Clone inicial na VPS

Na primeira configuracao, clone o repositorio na pasta definida por `STAGING_PATH`.

Exemplo:

```bash
sudo mkdir -p /opt/roomix-staging
sudo chown -R $USER:$USER /opt/roomix-staging
git clone git@github.com:ORG/REPO.git /opt/roomix-staging
cd /opt/roomix-staging
git checkout staging
```

Substitua `ORG/REPO` pelo repositorio real do Roomix.

## Variaveis de ambiente

Crie `.env` na VPS com base em `.env.example`.

Exemplo seguro para QA:

```bash
NODE_ENV=production
API_PORT=3000
PORT=3000
STAGING_HOST_PORT=3000
APP_URL=https://staging.roomix.com.br
FRONTEND_ORIGIN=https://staging.roomix.com.br
VITE_API_BASE_URL=/api
CHANNEL_MANAGER_MODE=mock
CHANNEL_MANAGER_BASE_URL=https://channel-manager-staging.example.invalid
CHANNEL_MANAGER_ADVANCED_PANEL_URL=https://channel-manager-panel-staging.example.invalid
CHANNEL_MANAGER_SERVICE_TOKEN=replace-on-vps-only
CHANNEL_MANAGER_WEBHOOK_SECRET=replace-on-vps-only
CHANNEL_MANAGER_TIMEOUT_MS=10000
DATABASE_URL=
JWT_SECRET=replace-with-random-staging-secret
ROOMIX_AUTH_SECRET=replace-with-random-staging-auth-secret
AUTH_SESSION_TTL_SECONDS=28800
ROOMIX_AUTH_DEFAULT_PASSWORD_HASH=scrypt:replace-with-generated-hash
ROOMIX_AUTH_SUPER_ADMIN_EMAIL=superadmin@roomix.test
ROOMIX_AUTH_QA_MARYNA_EMAIL=maryna.qa@roomix.test
ROOMIX_AUTH_OWNER_EMAIL=owner@roomix.test
ROOMIX_AUTH_RECEPTION_EMAIL=reception@roomix.test
ROOMIX_AUTH_HOUSEKEEPING_EMAIL=housekeeping@roomix.test
ROOMIX_AUTH_OWNER_PROPERTY_IDS=prop-01
ROOMIX_AUTH_RECEPTION_PROPERTY_IDS=prop-01
ROOMIX_AUTH_HOUSEKEEPING_PROPERTY_IDS=prop-01
ROOMIX_DEFAULT_TENANT_ID=tenant-roomix-demo
ROOMIX_DEFAULT_ORGANIZATION_ID=org-roomix-demo
ROOMIX_DEFAULT_WORKSPACE_ID=ws-roomix-demo
ROOMIX_LOGIN_RATE_LIMIT_WINDOW_MS=900000
ROOMIX_LOGIN_RATE_LIMIT_MAX=8
ROOMIX_SENSITIVE_RATE_LIMIT_WINDOW_MS=60000
ROOMIX_SENSITIVE_RATE_LIMIT_MAX=120
ROOMIX_JSON_BODY_LIMIT=1mb
ROOMIX_MAX_UPLOAD_BYTES=10485760
ROOMIX_CHANNEL_MANAGER_CONFIGURED_PROPERTY_IDS=prop-01
STRIPE_SECRET_KEY=
STRIPE_WEBHOOK_SECRET=
```

Nunca commite `.env`.

## Autenticacao minima de QA

O staging usa autenticacao minima no backend Express:

- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`

A sessao e gravada em cookie httpOnly assinado. As senhas nao devem ficar em texto puro: gere hashes scrypt e coloque apenas os hashes no `STAGING_ENV_FILE` ou no `.env` da VPS.

Gerar hash de senha temporaria:

```bash
npm run auth:hash -- "senha-temporaria-forte"
```

Use o resultado em:

```bash
ROOMIX_AUTH_DEFAULT_PASSWORD_HASH=scrypt:...
```

Ou configure hashes separados por perfil:

```bash
ROOMIX_AUTH_SUPER_ADMIN_PASSWORD_HASH=scrypt:...
ROOMIX_AUTH_QA_MARYNA_PASSWORD_HASH=scrypt:...
ROOMIX_AUTH_OWNER_PASSWORD_HASH=scrypt:...
ROOMIX_AUTH_RECEPTION_PASSWORD_HASH=scrypt:...
ROOMIX_AUTH_HOUSEKEEPING_PASSWORD_HASH=scrypt:...
```

Usuarios padrao de QA:

- `superadmin@roomix.test` / SUPER_ADMIN
- `maryna.qa@roomix.test` / QA
- `owner@roomix.test` / OWNER
- `reception@roomix.test` / RECEPTION
- `housekeeping@roomix.test` / HOUSEKEEPING

Compartilhe as senhas temporarias com a Maryna por canal seguro. Nao registre senhas reais em README, Issues, commits ou prints.

## Reverse proxy recomendado: Caddy

Caddy e o caminho mais simples porque emite HTTPS automaticamente.

Exemplo `/etc/caddy/Caddyfile`:

```caddyfile
staging.roomix.com.br {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000
}
```

Depois:

```bash
sudo systemctl reload caddy
```

Se usar `qa.roomix.com.br`, troque o host no Caddyfile e em `APP_URL`/`FRONTEND_ORIGIN`.

## Deploy manual

Na VPS:

```bash
cd /opt/roomix-staging
git fetch origin staging
git checkout staging
git reset --hard origin/staging
docker compose build
docker compose up -d --remove-orphans
docker compose ps
```

Verifique:

```bash
curl http://127.0.0.1:3000/api/health
```

## Deploy automatico via GitHub Actions

Workflow: `.github/workflows/staging-deploy.yml`

Trigger:

- push na branch `staging`

Validacoes:

- `npm ci`
- `npm run i18n:audit`
- `npm run lint`
- `npm run build`

Deploy:

- SSH na VPS.
- envia bundle do projeto via SCP.
- envia `staging.env` gerado a partir de `STAGING_ENV_FILE`.
- extrai a release no `STAGING_PATH`.
- copia `staging.env` para `.env`.
- `docker compose build`.
- `docker compose up -d --remove-orphans`.
- `docker compose ps`.
- healthcheck com retry em `/api/health`.

## GitHub Secrets necessarios

Configure em GitHub repository settings:

- `STAGING_HOST`: IP ou host da VPS.
- `STAGING_USER`: usuario SSH da VPS.
- `STAGING_SSH_KEY`: chave privada SSH autorizada na VPS.
- `STAGING_PATH`: pasta do projeto na VPS, por exemplo `/opt/roomix-staging`.
- `STAGING_ENV_FILE`: opcional, conteudo completo do `.env` de staging.

Se `STAGING_ENV_FILE` nao for configurado, o `.env` deve existir manualmente na VPS.

## Logs e operacao

```bash
cd /opt/roomix-staging
docker compose ps
docker compose logs -f roomix
docker compose restart roomix
docker compose down
docker compose up -d
```

## Validacao de seguranca

Antes de publicar uma mudanca sensivel em staging, rode localmente:

```bash
npm run security:test
npm run lint
npm run build
```

A base de seguranca esta documentada em `docs/SECURITY.md`. Ela cobre isolamento por propriedade, RBAC, rate limit, auditoria sanitizada e protecao de uploads/documentos.

## Rollback basico

Na VPS:

```bash
cd /opt/roomix-staging
git log --oneline -10
git reset --hard COMMIT_ANTERIOR
docker compose build
docker compose up -d --remove-orphans
```

Alternativa recomendada: reverta a branch `staging` no GitHub e deixe o workflow redeployar.

## Seeds e dados falsos

Nao existe comando de seed server-side completo hoje. O app possui dados mock no frontend/localStorage para prototipo e usuarios de QA por variaveis de ambiente.

Para QA, use apenas dados falsos:

- Hotel Teste Roomix
- Quarto 101
- Quarto 102
- Reserva Teste
- Hospede Teste
- Canal Booking Teste
- Canal Airbnb Teste

Quando backend persistente for adicionado, criar um script de seed separado e idempotente, por exemplo `npm run seed:qa`, consumindo hashes/senhas temporarias via variaveis de ambiente.

## Itens ainda manuais

- Apontar DNS do subdominio para a VPS.
- Configurar Caddy/Nginx na VPS.
- Configurar GitHub Secrets.
- Garantir que a VPS tenha acesso ao repositorio GitHub.
- Definir se o subdominio oficial sera `staging.roomix.com.br` ou `qa.roomix.com.br`.
