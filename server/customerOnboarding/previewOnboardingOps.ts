import crypto from "node:crypto";
import type { Pool, PoolClient } from "pg";

export const CUSTOMER_ONBOARDING_APP_MIGRATION = "044_customer_account_onboarding.sql";
export const CUSTOMER_ONBOARDING_SUPABASE_VERSION = "20260624114119";

const POSTGRES_MIGRATION_LOCK_KEY = 462048190;
const ONBOARDING_TABLES = [
  "customer_activation_invites",
  "customer_contract_discounts",
  "customer_contract_items",
  "customer_contracts",
  "customer_onboarding_operations",
  "subscription_items",
] as const;
const MIGRATION_TABLES = [
  ...ONBOARDING_TABLES,
  "billing_accounts",
  "invoice_lines",
] as const;
const PREREQUISITE_TABLES = [
  "billing_invoices",
  "organizations",
  "properties",
  "subscriptions",
  "tenants",
  "user_property_access",
  "users",
] as const;
const PREREQUISITE_COLUMNS = [
  { tableName: "users", columnName: "account_type" },
] as const;
const MIGRATION_COLUMNS = [
  ...PREREQUISITE_COLUMNS,
  { tableName: "subscriptions", columnName: "billing_account_id" },
  { tableName: "billing_invoices", columnName: "subscription_id" },
] as const;

type Queryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

type MigrationStateInput = {
  appLedgerApplied: boolean;
  supabaseLedgerApplied: boolean;
  existingOnboardingTables: string[];
};

export class PreviewOnboardingOperationError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 409,
  ) {
    super(code);
  }
}

const fingerprint = (value: string) =>
  crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);

export const buildPreviewDatabaseFingerprint = (databaseUrl: string) => {
  const parsed = new URL(databaseUrl);
  const username = decodeURIComponent(parsed.username);
  const projectIdentity = username.includes(".")
    ? username.split(".").at(-1) || username
    : parsed.hostname.split(".")[0] || username;

  return {
    databaseName: parsed.pathname.replace(/^\//, ""),
    projectFingerprint: fingerprint(projectIdentity),
    endpointFingerprint: fingerprint(
      `${parsed.hostname}:${parsed.port || "5432"}/${parsed.pathname.replace(/^\//, "")}`,
    ),
    databaseUrlFingerprint: fingerprint(databaseUrl),
  };
};

export const assertPreviewOnboardingOperation = (
  env: NodeJS.ProcessEnv,
  presentedSecret: string,
) => {
  if (env.VERCEL_ENV !== "preview") {
    throw new PreviewOnboardingOperationError("PREVIEW_ENVIRONMENT_REQUIRED", 404);
  }

  const configuredSecret = String(env.ROOMIX_PREVIEW_ONBOARDING_SECRET || "");
  const candidate = String(presentedSecret || "");
  if (!configuredSecret || configuredSecret.length !== candidate.length) {
    throw new PreviewOnboardingOperationError("PREVIEW_OPERATION_UNAUTHORIZED", 401);
  }
  if (
    !crypto.timingSafeEqual(
      Buffer.from(configuredSecret, "utf8"),
      Buffer.from(candidate, "utf8"),
    )
  ) {
    throw new PreviewOnboardingOperationError("PREVIEW_OPERATION_UNAUTHORIZED", 401);
  }
};

export const classifyOnboardingMigrationState = ({
  appLedgerApplied,
  supabaseLedgerApplied,
  existingOnboardingTables,
}: MigrationStateInput): "pending" | "applied" => {
  const allTablesExist = MIGRATION_TABLES.every((table) =>
    existingOnboardingTables.includes(table),
  );
  const anyTableExists = existingOnboardingTables.length > 0;

  if (appLedgerApplied && supabaseLedgerApplied && allTablesExist) return "applied";
  if (!appLedgerApplied && !supabaseLedgerApplied && !anyTableExists) return "pending";
  throw new PreviewOnboardingOperationError("ONBOARDING_MIGRATION_PARTIAL_STATE");
};

export const hasBtgCredential = (env: NodeJS.ProcessEnv) =>
  Object.keys(env).some(
    (key) =>
      /^(BTG_|ROOMIX_BTG_)/.test(key) &&
      !/ENABLED$/.test(key) &&
      Boolean(env[key]),
  );

const queryRows = async <Row extends Record<string, unknown>>(
  queryable: Queryable,
  sql: string,
  params: unknown[] = [],
) => (await queryable.query<Row>(sql, params)).rows;

const readMigrationState = async (queryable: Queryable) => {
  const appMigrations = await queryRows<{ version: string }>(
    queryable,
    "SELECT version FROM public.schema_migrations ORDER BY version ASC",
  );
  const supabaseMigrations = await queryRows<{ version: string; name: string }>(
    queryable,
    "SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version ASC",
  );
  const tables = await queryRows<{ table_name: string }>(
    queryable,
    `
      SELECT relation.relname AS table_name
        FROM pg_class relation
        JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
       WHERE namespace.nspname = 'public'
         AND relation.relkind = 'r'
         AND relation.relname = ANY($1::text[])
       ORDER BY relation.relname
    `,
    [[...MIGRATION_TABLES, ...PREREQUISITE_TABLES]],
  );
  const existingTables = tables.map((row) => row.table_name);
  const existingOnboardingTables = existingTables.filter((table) =>
    MIGRATION_TABLES.includes(table as (typeof MIGRATION_TABLES)[number]),
  );
  const columns = await queryRows<{ table_name: string; column_name: string }>(
    queryable,
    `
      SELECT table_name, column_name
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (table_name, column_name) IN (
           SELECT * FROM unnest($1::text[], $2::text[])
         )
       ORDER BY table_name, column_name
    `,
    [
      MIGRATION_COLUMNS.map((column) => column.tableName),
      MIGRATION_COLUMNS.map((column) => column.columnName),
    ],
  );
  const existingColumns = columns.map(
    (column) => `${column.table_name}.${column.column_name}`,
  );

  const appLedgerApplied = appMigrations.some(
    (migration) => migration.version === CUSTOMER_ONBOARDING_APP_MIGRATION,
  );
  const supabaseLedgerApplied = supabaseMigrations.some(
    (migration) => migration.version === CUSTOMER_ONBOARDING_SUPABASE_VERSION,
  );

  return {
    appMigrations: appMigrations.map((migration) => migration.version),
    supabaseMigrations,
    existingTables,
    existingColumns,
    existingOnboardingTables,
    prerequisiteTablesMissing: PREREQUISITE_TABLES.filter(
      (table) => !existingTables.includes(table),
    ),
    prerequisiteColumnsMissing: PREREQUISITE_COLUMNS.filter(
      (column) => !existingColumns.includes(`${column.tableName}.${column.columnName}`),
    ).map((column) => `${column.tableName}.${column.columnName}`),
    appLedgerApplied,
    supabaseLedgerApplied,
    state: classifyOnboardingMigrationState({
      appLedgerApplied,
      supabaseLedgerApplied,
      existingOnboardingTables,
    }),
  };
};

export const inspectPreviewOnboardingReadiness = async (
  pool: Pool,
  env: NodeJS.ProcessEnv,
) => {
  if (env.VERCEL_ENV !== "preview") {
    throw new PreviewOnboardingOperationError("PREVIEW_ENVIRONMENT_REQUIRED", 404);
  }
  const databaseUrl = String(env.DATABASE_URL || "");
  if (!databaseUrl) {
    throw new PreviewOnboardingOperationError("PREVIEW_DATABASE_URL_REQUIRED", 503);
  }

  const [role] = await queryRows<{
    database_name: string;
    current_user: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
  }>(
    pool,
    `
      SELECT current_database() AS database_name,
             current_user AS current_user,
             role.rolsuper,
             role.rolbypassrls,
             role.rolcreaterole,
             role.rolcreatedb
        FROM pg_roles role
       WHERE role.rolname = current_user
    `,
  );
  const migration = await readMigrationState(pool);
  const schemaTables = await queryRows<{
    table_name: string;
    rls_enabled: boolean;
    force_rls: boolean;
    policy_count: number;
  }>(
    pool,
    `
      SELECT relation.relname AS table_name,
             relation.relrowsecurity AS rls_enabled,
             relation.relforcerowsecurity AS force_rls,
             count(policy.policyname)::int AS policy_count
        FROM pg_class relation
        JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
        LEFT JOIN pg_policies policy
          ON policy.schemaname = namespace.nspname
         AND policy.tablename = relation.relname
       WHERE namespace.nspname = 'public'
         AND relation.relkind = 'r'
         AND relation.relname = ANY($1::text[])
       GROUP BY relation.relname, relation.relrowsecurity, relation.relforcerowsecurity
       ORDER BY relation.relname
    `,
    [[...MIGRATION_TABLES]],
  );
  const constraints = await queryRows<{
    table_name: string;
    constraint_name: string;
    constraint_type: string;
  }>(
    pool,
    `
      SELECT table_name, constraint_name, constraint_type
        FROM information_schema.table_constraints
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE', 'CHECK')
       ORDER BY table_name, constraint_type, constraint_name
    `,
    [[...MIGRATION_TABLES]],
  );
  const indexes = await queryRows<{ table_name: string; index_name: string }>(
    pool,
    `
      SELECT tablename AS table_name, indexname AS index_name
        FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = ANY($1::text[])
       ORDER BY tablename, indexname
    `,
    [[...MIGRATION_TABLES]],
  );

  return {
    environment: "preview",
    runtime: {
      vercelEnvironment: env.VERCEL_ENV || "local",
      nodeEnvironment: env.NODE_ENV || "development",
      databaseProvider: env.ROOMIX_DATABASE_PROVIDER || "unconfigured",
    },
    database: buildPreviewDatabaseFingerprint(databaseUrl),
    role: {
      fingerprint: fingerprint(role.current_user),
      databaseName: role.database_name,
      isSuperuser: role.rolsuper,
      bypassesRls: role.rolbypassrls,
      canCreateRole: role.rolcreaterole,
      canCreateDatabase: role.rolcreatedb,
    },
    migration,
    schema: {
      tables: schemaTables,
      constraints,
      indexes,
    },
    configuration: {
      databaseSslPresent: Boolean(env.ROOMIX_DATABASE_SSL),
      fieldEncryptionKeyPresent: Boolean(env.ROOMIX_FIELD_ENCRYPTION_KEY),
      customerActivationSecretPresent: Boolean(env.ROOMIX_CUSTOMER_ACTIVATION_SECRET),
      saasUrlPresent: Boolean(env.ROOMIX_SAAS_URL),
      stripeEnabled: env.ROOMIX_STRIPE_ENABLED === "true",
      stripeCredentialPresent: Boolean(env.STRIPE_SECRET_KEY),
      stripeCredentialIsTest:
        Boolean(env.STRIPE_SECRET_KEY) && String(env.STRIPE_SECRET_KEY).startsWith("sk_test_"),
      btgEnabled: env.ROOMIX_BTG_ENABLED === "true",
      btgCredentialPresent: hasBtgCredential(env),
      mercadoPagoEnabled: env.ROOMIX_MERCADOPAGO_ENABLED === "true",
      mercadoPagoCredentialPresent: Object.keys(env).some(
        (key) => /^MERCADO_PAGO_/.test(key) && Boolean(env[key]),
      ),
    },
  };
};

export const applyPreviewOnboardingMigration = async (
  pool: Pool,
  env: NodeJS.ProcessEnv,
  presentedSecret: string,
  migrationSql: string,
) => {
  assertPreviewOnboardingOperation(env, presentedSecret);
  if (!migrationSql.trim()) {
    throw new PreviewOnboardingOperationError("ONBOARDING_MIGRATION_SQL_REQUIRED", 500);
  }

  const before = await inspectPreviewOnboardingReadiness(pool, env);
  if (before.migration.state === "applied") {
    return {
      applied: false,
      migrationSqlFingerprint: fingerprint(migrationSql),
      readiness: before,
    };
  }
  if (
    before.migration.prerequisiteTablesMissing.length > 0 ||
    before.migration.prerequisiteColumnsMissing.length > 0
  ) {
    throw new PreviewOnboardingOperationError("ONBOARDING_MIGRATION_PREREQUISITES_MISSING");
  }

  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [POSTGRES_MIGRATION_LOCK_KEY]);
    const lockedState = await readMigrationState(client);
    if (lockedState.state === "pending") {
      await client.query("BEGIN");
      try {
        await client.query(migrationSql);
        await client.query(
          "INSERT INTO public.schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
          [CUSTOMER_ONBOARDING_APP_MIGRATION],
        );
        await client.query(
          `
            INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
            VALUES ($1, $2, $3::text[])
            ON CONFLICT (version) DO NOTHING
          `,
          [
            CUSTOMER_ONBOARDING_SUPABASE_VERSION,
            CUSTOMER_ONBOARDING_APP_MIGRATION.replace(/\.sql$/, ""),
            [migrationSql],
          ],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [POSTGRES_MIGRATION_LOCK_KEY]);
    } finally {
      client.release();
    }
  }

  return {
    applied: true,
    migrationSqlFingerprint: fingerprint(migrationSql),
    readiness: await inspectPreviewOnboardingReadiness(pool, env),
  };
};
