import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const isTruthy = (value: string | undefined) =>
  ["1", "true", "yes", "y"].includes((value || "").trim().toLowerCase());

const isDryRun = () => process.argv.includes("--dry-run") || isTruthy(process.env.ROOMIX_DRP_DRY_RUN);

const maskDatabaseUrl = (databaseUrl: string) => {
  try {
    const parsed = new URL(databaseUrl);
    const databaseName = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.protocol}//***:***@***${databaseName}`;
  } catch {
    return databaseUrl.replace(/:.+@/, ":***@").replace(/@[^/:]+/, "@***");
  }
};

const sanitizeText = (text: string) =>
  text
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, "postgresql://***:***@***/***")
    .replace(/(DATABASE(?:_PUBLIC)?_URL=)[^\s]+/gi, "$1***")
    .replace(/(PGPASSWORD=)[^\s]+/gi, "$1***")
    .replace(/(password=)[^\s]+/gi, "$1***");

const printErrorAndExit = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(sanitizeText(message));
  process.exitCode = 1;
};

const requirePostgresUrl = (databaseUrl: string | undefined) => {
  if (!databaseUrl?.trim()) throw new Error("DATABASE_URL must be set to a PostgreSQL URL.");
  if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("DATABASE_URL must start with postgres:// or postgresql://.");
  }
  return new URL(databaseUrl);
};

const isLocalDatabaseHost = (hostname: string) =>
  ["localhost", "127.0.0.1", "::1"].includes(hostname.toLowerCase());

const quoteIdent = (identifier: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(identifier)) {
    throw new Error(`Unsafe SQL identifier: ${identifier}`);
  }
  return `"${identifier.replace(/"/g, '""')}"`;
};

type CriticalTable = {
  name: string;
  area: string;
  expectedColumns?: string[];
};

const criticalTables: CriticalTable[] = [
  { area: "scope", name: "tenants" },
  { area: "scope", name: "organizations", expectedColumns: ["tenant_id"] },
  { area: "scope", name: "properties", expectedColumns: ["tenant_id", "organization_id"] },
  { area: "auth", name: "users", expectedColumns: ["tenant_id"] },
  { area: "auth", name: "user_property_access", expectedColumns: ["tenant_id", "property_id", "user_id"] },
  { area: "auth", name: "auth_sessions", expectedColumns: ["tenant_id", "user_id", "session_hash"] },
  { area: "audit", name: "audit_logs", expectedColumns: ["tenant_id", "actor_user_id"] },
  { area: "inventory", name: "room_types", expectedColumns: ["tenant_id", "property_id"] },
  { area: "inventory", name: "rooms", expectedColumns: ["tenant_id", "property_id", "room_type_id"] },
  { area: "inventory", name: "room_beds", expectedColumns: ["tenant_id", "property_id", "room_id"] },
  { area: "reservations", name: "guests", expectedColumns: ["tenant_id", "property_id"] },
  { area: "reservations", name: "reservations", expectedColumns: ["tenant_id", "property_id"] },
  { area: "rates", name: "rate_templates", expectedColumns: ["tenant_id", "property_id"] },
  { area: "rates", name: "rate_calendar_overrides", expectedColumns: ["tenant_id", "property_id"] },
  { area: "billing", name: "plans" },
  { area: "billing", name: "subscriptions", expectedColumns: ["tenant_id", "organization_id", "property_id"] },
  { area: "billing", name: "billing_invoices", expectedColumns: ["tenant_id", "organization_id", "property_id"] },
  { area: "payments", name: "payment_gateway_connections", expectedColumns: ["tenant_id", "property_id"] },
  { area: "payments", name: "payment_records", expectedColumns: ["tenant_id", "property_id"] },
  { area: "payments", name: "payment_webhook_events", expectedColumns: ["property_id", "payment_record_id"] },
  { area: "fnrh", name: "fnrh_property_settings", expectedColumns: ["tenant_id", "property_id"] },
  { area: "fnrh", name: "fnrh_reservation_status", expectedColumns: ["tenant_id", "property_id"] },
  { area: "fnrh", name: "fnrh_submission_logs", expectedColumns: ["tenant_id", "property_id"] },
  { area: "communication", name: "communication_events", expectedColumns: ["tenant_id", "property_id"] },
  { area: "communication", name: "communication_templates", expectedColumns: ["tenant_id", "property_id"] },
  { area: "communication", name: "communication_automation_rules", expectedColumns: ["tenant_id", "property_id"] },
  { area: "communication", name: "communication_notifications", expectedColumns: ["tenant_id", "property_id"] },
  { area: "communication", name: "communication_outbox", expectedColumns: ["tenant_id", "property_id"] },
  { area: "channel-manager", name: "channel_manager_outbox_events", expectedColumns: ["tenant_id", "property_id"] },
];

const expectedMigrations = () => {
  const migrationDir = path.join(repoRoot, "server", "db", "migrations", "postgres");
  return fs
    .readdirSync(migrationDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
};

const run = async () => {
  if (isDryRun()) {
    console.log("[db:restore:validate] mode=dry-run");
    console.log(`[db:restore:validate] expected_migrations=${expectedMigrations().length}`);
    console.log(`[db:restore:validate] critical_tables=${criticalTables.length}`);
    console.log("[db:restore:validate] no database connection opened.");
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  const parsed = requirePostgresUrl(databaseUrl);
  const isLocal = isLocalDatabaseHost(parsed.hostname);
  const confirmed = isTruthy(process.env.ROOMIX_DRP_VALIDATE_CONFIRM);

  if (!isLocal && !confirmed) {
    throw new Error(
      "Refusing remote restore validation without ROOMIX_DRP_VALIDATE_CONFIRM=true.",
    );
  }

  if (process.env.NODE_ENV === "production" && !isTruthy(process.env.ROOMIX_DRP_ALLOW_PRODUCTION_VALIDATE)) {
    throw new Error(
      "Refusing restore validation with NODE_ENV=production without ROOMIX_DRP_ALLOW_PRODUCTION_VALIDATE=true.",
    );
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 10_000,
  });

  const missingTables: string[] = [];
  const missingColumns: string[] = [];

  try {
    await pool.query("SET statement_timeout = '15000'");
    await pool.query("SELECT 1");

    const migrationResult = await pool.query<{ version: string }>(
      "SELECT version FROM schema_migrations ORDER BY version ASC",
    );
    const applied = migrationResult.rows.map((row) => row.version);
    const expected = expectedMigrations();
    const missingMigrations = expected.filter((migration) => !applied.includes(migration));

    console.log("[db:restore:validate] mode=execute");
    console.log(`[db:restore:validate] database=${maskDatabaseUrl(databaseUrl || "")}`);
    console.log(`[db:restore:validate] migrations_applied=${applied.length}`);
    console.log(`[db:restore:validate] migrations_expected=${expected.length}`);
    console.log(`[db:restore:validate] migrations_missing=${missingMigrations.length}`);
    if (applied.length > 0) {
      console.log(`[db:restore:validate] latest_migration=${applied[applied.length - 1]}`);
    }

    for (const table of criticalTables) {
      const exists = await pool.query<{ table_name: string | null }>(
        "SELECT to_regclass($1) AS table_name",
        [`public.${table.name}`],
      );

      if (!exists.rows[0]?.table_name) {
        missingTables.push(`${table.area}:${table.name}`);
        continue;
      }

      const countResult = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::bigint AS count FROM ${quoteIdent(table.name)}`,
      );
      console.log(`[db:restore:validate] table=${table.name} area=${table.area} rows=${countResult.rows[0].count}`);

      if (table.expectedColumns?.length) {
        const columnsResult = await pool.query<{ column_name: string }>(
          `SELECT column_name
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = $1`,
          [table.name],
        );
        const columns = new Set(columnsResult.rows.map((row) => row.column_name));
        for (const expectedColumn of table.expectedColumns) {
          if (!columns.has(expectedColumn)) {
            missingColumns.push(`${table.name}.${expectedColumn}`);
          }
        }
      }
    }

    console.log(`[db:restore:validate] tables_missing=${missingTables.length}`);
    console.log(`[db:restore:validate] scoped_columns_missing=${missingColumns.length}`);
    console.log("[db:restore:validate] sensitive_output=metadata_only");

    if (missingMigrations.length || missingTables.length || missingColumns.length) {
      throw new Error(
        [
          "Restore validation failed.",
          `missing_migrations=${missingMigrations.join(",") || "none"}`,
          `missing_tables=${missingTables.join(",") || "none"}`,
          `missing_columns=${missingColumns.join(",") || "none"}`,
        ].join(" "),
      );
    }

    console.log("[db:restore:validate] status=pass");
  } finally {
    await pool.end();
  }
};

run().catch(printErrorAndExit);
