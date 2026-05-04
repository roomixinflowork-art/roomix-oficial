# Roomix PostgreSQL Local QA

Use este roteiro para validar o Roomix SaaS contra PostgreSQL local antes de abrir um branch grande ou testar fluxos mais sensiveis.

## Subir PostgreSQL local

O projeto usa `docker-compose.postgres.yml` com:

- finalidade: desenvolvimento e QA local, sem uso em staging/producao;
- servico: `postgres`
- imagem: `postgres:16-alpine`
- porta local: `127.0.0.1:5433`
- porta do container: `5432`
- database: `roomix`
- usuario: `roomix_app`
- senha local: `roomix_local_dev_password`
- volume persistente: `roomix-postgres-dev-data`

A senha acima e uma credencial descartavel de ambiente local. Ela pode ser versionada junto com o compose porque nao e segredo real e nao deve ser reaproveitada fora da maquina de desenvolvimento/QA.

```bash
docker compose -f docker-compose.postgres.yml up -d
```

Verifique se subiu:

```bash
docker compose -f docker-compose.postgres.yml ps
docker compose -f docker-compose.postgres.yml exec -T postgres pg_isready -U roomix_app -d roomix
```

No Windows/PowerShell, a porta tambem pode ser checada com:

```powershell
Test-NetConnection -ComputerName 127.0.0.1 -Port 5433
```

## Variaveis locais

Use esta configuracao apenas para QA local:

```bash
ROOMIX_DATABASE_PROVIDER=postgres
DATABASE_URL=postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix
```

Em PowerShell:

```powershell
$env:ROOMIX_DATABASE_PROVIDER="postgres"
$env:DATABASE_URL="postgresql://roomix_app:roomix_local_dev_password@127.0.0.1:5433/roomix"
```

## Validacao PostgreSQL

Com as variaveis acima:

```bash
npm run db:migrate
npm run db:seed
npm run db:postgres:test
```

Passou quando:

- `db:migrate` informa provider `postgres` e nao falha.
- `db:seed` informa que o tenant QA foi criado/atualizado.
- `db:postgres:test` termina com `PostgreSQL readiness checks passed`.

## Comandos principais

Depois de validar o PostgreSQL, rode a bateria principal:

```bash
npm run db:test
npm run security:test
npm run agents:test
npm run channel-manager:outbox:test
npm run i18n:audit
npm run lint
npm run build
git diff --check
```

Observacao: `npm run db:test` cria um banco SQLite temporario por design para validar isolamento e seguranca do provider. A validacao real de PostgreSQL fica em `npm run db:postgres:test`.

## Parar o container

Para parar sem apagar o volume:

```bash
docker compose -f docker-compose.postgres.yml down
```

## Resetar o volume local

Use somente quando quiser apagar o banco local de QA:

```bash
docker compose -f docker-compose.postgres.yml down -v
docker compose -f docker-compose.postgres.yml up -d
```

Depois rode novamente:

```bash
npm run db:migrate
npm run db:seed
npm run db:postgres:test
```

## SQLite local vs PostgreSQL local vs PostgreSQL producao

SQLite local:

- bom para desenvolvimento rapido e smokes isolados;
- usa `DATABASE_URL=file:...`;
- alguns testes criam SQLite temporario automaticamente;
- nao e o alvo final para concorrencia forte de PMS.

PostgreSQL local:

- bom para validar migrations, seed e repositorios provider-aware;
- roda em Docker na porta `5433`;
- usa credenciais locais descartaveis;
- nao deve conter dados reais de cliente.

PostgreSQL producao:

- deve usar credenciais secretas, nunca commitadas;
- deve ter backup, restore testado e menor privilegio;
- deve ser a fonte duravel para dados operacionais reais;
- deve ser configurado fora do compose local.
