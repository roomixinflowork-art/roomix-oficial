import { Client } from "pg";

const expectedProjectRef = process.argv
  .find((argument) => argument.startsWith("--expected-project-ref="))
  ?.slice("--expected-project-ref=".length)
  .trim();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required.");
}

const parsedDatabaseUrl = new URL(databaseUrl);
const client = new Client({
  connectionString: databaseUrl,
  ssl: { rejectUnauthorized: false },
});

const targetTables = [
  "billing_accounts",
  "customer_activation_invites",
  "customer_contract_discounts",
  "customer_contract_items",
  "customer_contracts",
  "customer_onboarding_operations",
  "invoices",
  "organizations",
  "properties",
  "subscription_items",
  "subscriptions",
  "tenants",
  "user_property_access",
  "users",
];

const queryRows = async <Row extends Record<string, unknown>>(sql: string) =>
  (await client.query<Row>(sql)).rows;

await client.connect();

try {
  const [role] = await queryRows<{
    database_name: string;
    current_user: string;
    session_user: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreaterole: boolean;
    rolcreatedb: boolean;
  }>(`
    SELECT current_database() AS database_name,
           current_user AS current_user,
           session_user AS session_user,
           role.rolsuper,
           role.rolbypassrls,
           role.rolcreaterole,
           role.rolcreatedb
      FROM pg_roles role
     WHERE role.rolname = current_user
  `);

  const appMigrations = await queryRows<{ version: string }>(`
    SELECT version
      FROM public.schema_migrations
     ORDER BY version ASC
  `).catch(() => []);

  const supabaseMigrations = await queryRows<{ version: string; name: string }>(`
    SELECT version, name
      FROM supabase_migrations.schema_migrations
     ORDER BY version ASC
  `).catch(() => []);

  const [duplicateEmailResult] = await queryRows<{ duplicate_groups: number }>(`
    SELECT count(*)::int AS duplicate_groups
      FROM (
        SELECT lower(email)
          FROM public.users
         WHERE deleted_at IS NULL
         GROUP BY lower(email)
        HAVING count(*) > 1
      ) duplicates
  `);

  const [contractTable] = await queryRows<{ exists: boolean }>(`
    SELECT to_regclass('public.customer_contracts') IS NOT NULL AS exists
  `);

  let duplicateDocumentGroups: number | null = null;
  if (contractTable.exists) {
    const [duplicateDocumentResult] = await queryRows<{ duplicate_groups: number }>(`
      SELECT count(*)::int AS duplicate_groups
        FROM (
          SELECT document_normalized
            FROM public.customer_contracts
           WHERE deleted_at IS NULL
             AND document_normalized IS NOT NULL
             AND status IN ('draft', 'active', 'review_required')
           GROUP BY document_normalized
          HAVING count(*) > 1
        ) duplicates
    `);
    duplicateDocumentGroups = duplicateDocumentResult.duplicate_groups;
  }

  const quotedTables = targetTables.map((table) => `'${table}'`).join(", ");
  const tables = await queryRows<{
    table_name: string;
    rls_enabled: boolean;
    force_rls: boolean;
    owner: string;
    policy_count: number;
  }>(`
    SELECT relation.relname AS table_name,
           relation.relrowsecurity AS rls_enabled,
           relation.relforcerowsecurity AS force_rls,
           pg_get_userbyid(relation.relowner) AS owner,
           count(policy.policyname)::int AS policy_count
      FROM pg_class relation
      JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      LEFT JOIN pg_policies policy
        ON policy.schemaname = namespace.nspname
       AND policy.tablename = relation.relname
     WHERE namespace.nspname = 'public'
       AND relation.relkind = 'r'
       AND relation.relname IN (${quotedTables})
     GROUP BY relation.relname, relation.relrowsecurity, relation.relforcerowsecurity, relation.relowner
     ORDER BY relation.relname
  `);

  const policies = await queryRows<{
    tablename: string;
    policyname: string;
    cmd: string;
    roles: string[];
  }>(`
    SELECT tablename, policyname, cmd, roles
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN (${quotedTables})
     ORDER BY tablename, policyname
  `);

  const constraints = await queryRows<{
    table_name: string;
    constraint_name: string;
    constraint_type: string;
  }>(`
    SELECT table_name, constraint_name, constraint_type
      FROM information_schema.table_constraints
     WHERE table_schema = 'public'
       AND table_name IN (${quotedTables})
       AND constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE', 'CHECK')
     ORDER BY table_name, constraint_type, constraint_name
  `);

  const indexes = await queryRows<{ table_name: string; index_name: string }>(`
    SELECT tablename AS table_name, indexname AS index_name
      FROM pg_indexes
     WHERE schemaname = 'public'
       AND tablename IN (${quotedTables})
     ORDER BY tablename, indexname
  `);

  const result = {
    target: {
      environment: "preview",
      hostname: parsedDatabaseUrl.hostname,
      port: parsedDatabaseUrl.port || "5432",
      database: parsedDatabaseUrl.pathname.replace(/^\//, ""),
      matchesExpectedSupabaseProjectRef: expectedProjectRef
        ? databaseUrl.includes(expectedProjectRef)
        : null,
    },
    role,
    histories: {
      app: appMigrations.map((migration) => migration.version),
      supabase: supabaseMigrations,
    },
    preflight: {
      duplicateActiveEmailGroups: duplicateEmailResult.duplicate_groups,
      customerContractsExists: contractTable.exists,
      duplicateActiveDocumentGroups: duplicateDocumentGroups,
    },
    schema: {
      tables,
      policies,
      constraints,
      indexes,
    },
  };

  console.log(JSON.stringify(result, null, 2));

  if (expectedProjectRef && !result.target.matchesExpectedSupabaseProjectRef) {
    process.exitCode = 2;
  }
  if (duplicateEmailResult.duplicate_groups > 0 || (duplicateDocumentGroups ?? 0) > 0) {
    process.exitCode = 3;
  }
} finally {
  await client.end();
}
