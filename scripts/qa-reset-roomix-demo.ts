import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import dotenv from "dotenv";
import {
  closePostgresPool,
  getDatabaseProvider,
  getDatabaseUrl,
  maskDatabaseUrl,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "../server/db/database.ts";
import { runMigrations, runPostgresMigrations } from "../server/db/migrate.ts";

dotenv.config();

export const QA_RESET_TENANT_ID = "tenant-roomix-qa";
export const QA_RESET_PROPERTIES = {
  demo: "prop-qa-demo-geral",
  empty: "prop-qa-vazia",
  operational: "prop-qa-operacional",
} as const;

const QA_RESET_ORGANIZATIONS = {
  demo: "org-roomix-qa-demo-geral",
  empty: "org-roomix-qa-vazia",
  operational: "org-roomix-qa-operacional",
} as const;

const QA_RESET_USERS = {
  superadmin: "user-roomix-superadmin-staging",
  ownerDemo: "user-roomix-owner-demo",
  ownerEmpty: "user-roomix-owner-vazia",
  ownerOperational: "user-roomix-owner-operacional",
  viewerDemo: "user-roomix-viewer-demo",
} as const;

const QA_RESET_USER_EMAILS = [
  "superadmin@roomix.test",
  "owner.demo@roomix.test",
  "owner.vazia@roomix.test",
  "owner.operacional@roomix.test",
  "viewer.demo@roomix.test",
];

const now = () => new Date().toISOString();

const isoDate = (daysFromToday: number) => {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + daysFromToday);
  return date.toISOString().slice(0, 10);
};

const makeScryptHash = (password: string) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
};

const getQaPasswordHash = () =>
  process.env.ROOMIX_SEED_DEFAULT_PASSWORD_HASH ||
  process.env.ROOMIX_AUTH_SUPER_ADMIN_PASSWORD_HASH ||
  process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH ||
  makeScryptHash(crypto.randomBytes(32).toString("base64url"));

const assertQaResetSafety = (provider: DatabaseProvider, databaseUrl: string) => {
  if (process.env.ROOMIX_QA_RESET_CONFIRM !== "true") {
    throw new Error("Refusing QA reset without ROOMIX_QA_RESET_CONFIRM=true.");
  }
  const nodeEnv = (process.env.NODE_ENV || "development").toLowerCase();
  if (["production", "staging"].includes(nodeEnv)) {
    throw new Error(`Refusing QA reset in NODE_ENV=${nodeEnv}.`);
  }
  const loweredUrl = databaseUrl.toLowerCase();
  if (/prod|production|staging/.test(loweredUrl)) {
    throw new Error(`Refusing QA reset against non-local-looking DATABASE_URL=${maskDatabaseUrl(databaseUrl)}.`);
  }
  if (provider === "postgres") {
    const parsed = new URL(databaseUrl);
    if (!["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
      throw new Error(`Refusing QA reset against remote PostgreSQL host ${parsed.hostname}.`);
    }
  }
};

type QaSqlClient = {
  provider: DatabaseProvider;
  run(sql: string, params?: unknown[]): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  tableExists(tableName: string): Promise<boolean>;
};

type PostgresQueryable = Pick<RoomixPostgresPool, "query">;

const toPostgresSql = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

const createSqliteClient = (db: RoomixDatabase): QaSqlClient => ({
  provider: "sqlite",
  async run(sql, params = []) {
    db.prepare(sql).run(...(params as never[]));
  },
  async all<T>(sql, params = []) {
    return db.prepare(sql).all(...(params as never[])) as T[];
  },
  async tableExists(tableName) {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(tableName) as { name?: string } | undefined;
    return Boolean(row?.name);
  },
});

const createPostgresClient = (pool: PostgresQueryable): QaSqlClient => ({
  provider: "postgres",
  async run(sql, params = []) {
    await pool.query(toPostgresSql(sql), params);
  },
  async all<T>(sql, params = []) {
    const result = await pool.query(toPostgresSql(sql), params);
    return result.rows as T[];
  },
  async tableExists(tableName) {
    const result = await pool.query("SELECT to_regclass($1) AS name", [tableName]);
    return Boolean(result.rows[0]?.name);
  },
});

const placeholders = (items: readonly unknown[]) => items.map(() => "?").join(", ");

const deleteByProperty = async (client: QaSqlClient, table: string, propertyIds: string[]) => {
  if (!(await client.tableExists(table))) return;
  try {
    await client.run(`DELETE FROM ${table} WHERE property_id IN (${placeholders(propertyIds)})`, propertyIds);
  } catch (error) {
    throw new Error(`delete ${table} by property failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const deleteByIds = async (client: QaSqlClient, table: string, column: string, ids: string[]) => {
  if (!(await client.tableExists(table))) return;
  try {
    await client.run(`DELETE FROM ${table} WHERE ${column} IN (${placeholders(ids)})`, ids);
  } catch (error) {
    throw new Error(`delete ${table}.${column} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const upsert = async (client: QaSqlClient, sql: string, params: unknown[]) => {
  await client.run(sql, params);
};

const ensureBookingEngineSettingsTable = async (client: QaSqlClient) => {
  await client.run(`
    CREATE TABLE IF NOT EXISTS booking_engine_settings (
      property_id TEXT PRIMARY KEY,
      settings_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
};

const resetQaNamespace = async (client: QaSqlClient) => {
  const propertyIds = Object.values(QA_RESET_PROPERTIES);
  const organizationIds = Object.values(QA_RESET_ORGANIZATIONS);
  const userIds = Object.values(QA_RESET_USERS).filter((id) => id !== QA_RESET_USERS.superadmin);

  await ensureBookingEngineSettingsTable(client);

  if (await client.tableExists("payment_webhook_events")) {
    await client.run(
      `DELETE FROM payment_webhook_events
       WHERE property_id IN (${placeholders(propertyIds)})
          OR payment_record_id IN (
            SELECT id FROM payment_records WHERE property_id IN (${placeholders(propertyIds)})
          )`,
      [...propertyIds, ...propertyIds],
    );
  }

  if (await client.tableExists("rate_weekday_prices")) {
    await client.run(
      `DELETE FROM rate_weekday_prices
       WHERE rate_application_id LIKE 'rate-app-qa-clean-%'`,
    );
  }
  await deleteByIds(client, "rate_application_rooms", "rate_application_id", [
    "rate-app-qa-clean-demo-standard",
    "rate-app-qa-clean-demo-suite",
    "rate-app-qa-clean-operacional-standard",
  ]);
  await deleteByIds(client, "rate_application_room_types", "rate_application_id", [
    "rate-app-qa-clean-demo-standard",
    "rate-app-qa-clean-demo-suite",
    "rate-app-qa-clean-operacional-standard",
  ]);

  const propertyTables = [
    "payment_records",
    "payment_gateway_connections",
    "housekeeping_tasks",
    "channel_manager_outbox_events",
    "booking_engine_settings",
    "rate_calendar_overrides",
    "rate_exceptions",
    "rate_restrictions",
    "seasons",
    "rate_applications",
    "rate_templates",
    "reservations",
    "guests",
    "rooms",
    "room_types",
    "feature_flags",
    "audit_logs",
  ];
  for (const table of propertyTables) {
    await deleteByProperty(client, table, propertyIds);
  }

  await deleteByIds(client, "subscriptions", "organization_id", organizationIds);
  await deleteByProperty(client, "user_property_access", propertyIds);
  await deleteByIds(client, "auth_sessions", "user_id", userIds);
  await deleteByIds(client, "users", "id", userIds);
  await deleteByIds(client, "properties", "id", propertyIds);
  await deleteByIds(client, "organizations", "id", organizationIds);
};

const seedPlans = async (client: QaSqlClient) => {
  const plans = [
    ["plan-starter", "starter", "Starter", { properties: 1, modules: ["core"] }],
    ["plan-growth", "growth", "Growth", { properties: 1, modules: ["core", "housekeeping", "messages", "inventory"] }],
    ["plan-evolution", "evolution", "Evolution", { properties: 3, modules: ["core", "inventory", "rates", "reports", "payment_gateways"] }],
    ["plan-enterprise", "enterprise", "Enterprise", { properties: "custom", modules: ["all"], channelManager: true, paymentGateways: true }],
  ];
  for (const [id, code, name, limits] of plans) {
    await upsert(
      client,
      `INSERT INTO plans (id, code, name, limits_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, limits_json = excluded.limits_json, updated_at = excluded.updated_at`,
      [id, code, name, JSON.stringify(limits), now(), now()],
    );
  }
};

const seedCore = async (client: QaSqlClient) => {
  const passwordHash = getQaPasswordHash();
  await upsert(
    client,
    `INSERT INTO tenants (id, name, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at`,
    [QA_RESET_TENANT_ID, "Roomix QA Tenant", "active", now(), now()],
  );
  await seedPlans(client);

  const organizations = [
    [QA_RESET_ORGANIZATIONS.demo, "Roomix QA Demo Geral", "enterprise", QA_RESET_USERS.ownerDemo],
    [QA_RESET_ORGANIZATIONS.empty, "Roomix QA Vazia", "starter", QA_RESET_USERS.ownerEmpty],
    [QA_RESET_ORGANIZATIONS.operational, "Roomix QA Operacional", "evolution", QA_RESET_USERS.ownerOperational],
  ];
  for (const [id, name, planCode, ownerUserId] of organizations) {
    await upsert(
      client,
      `INSERT INTO organizations (id, tenant_id, name, owner_user_id, plan_code, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner_user_id = excluded.owner_user_id,
         plan_code = excluded.plan_code, status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_RESET_TENANT_ID, name, ownerUserId, planCode, "active", now(), now()],
    );
  }

  const properties = [
    [QA_RESET_PROPERTIES.demo, QA_RESET_ORGANIZATIONS.demo, "Roomix Demo Geral", "QA-DEMO-GERAL"],
    [QA_RESET_PROPERTIES.empty, QA_RESET_ORGANIZATIONS.empty, "Pousada QA Vazia", "QA-VAZIA"],
    [QA_RESET_PROPERTIES.operational, QA_RESET_ORGANIZATIONS.operational, "Hotel QA Operacional", "QA-OPERACIONAL"],
  ];
  for (const [id, organizationId, name, code] of properties) {
    await upsert(
      client,
      `INSERT INTO properties (id, tenant_id, organization_id, workspace_id, name, code, status, timezone, currency, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET organization_id = excluded.organization_id, workspace_id = excluded.workspace_id,
         name = excluded.name, code = excluded.code, status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_RESET_TENANT_ID, organizationId, `ws-${id}`, name, code, "active", "America/Sao_Paulo", "BRL", now(), now()],
    );
  }

  const users = [
    [QA_RESET_USERS.superadmin, "superadmin@roomix.test", "Superadmin Interno", "SUPER_ADMIN_ROOMIX"],
    [QA_RESET_USERS.ownerDemo, "owner.demo@roomix.test", "Owner Demo Geral", "TENANT_OWNER"],
    [QA_RESET_USERS.ownerEmpty, "owner.vazia@roomix.test", "Owner Pousada QA Vazia", "TENANT_OWNER"],
    [QA_RESET_USERS.ownerOperational, "owner.operacional@roomix.test", "Owner Hotel QA Operacional", "TENANT_OWNER"],
    [QA_RESET_USERS.viewerDemo, "viewer.demo@roomix.test", "Viewer Demo Geral", "VIEWER"],
  ];
  for (const [id, email, name, role] of users) {
    await upsert(
      client,
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, email) DO UPDATE SET id = excluded.id, name = excluded.name,
         password_hash = excluded.password_hash, security_role = excluded.security_role,
         status = excluded.status, session_version = users.session_version + 1, updated_at = excluded.updated_at`,
      [id, QA_RESET_TENANT_ID, email, name, passwordHash, role, "active", 1, now(), now()],
    );
  }

  const accessRows = [
    ["access-qa-clean-super-demo", QA_RESET_PROPERTIES.demo, QA_RESET_USERS.superadmin, "SUPER_ADMIN_ROOMIX"],
    ["access-qa-clean-super-vazia", QA_RESET_PROPERTIES.empty, QA_RESET_USERS.superadmin, "SUPER_ADMIN_ROOMIX"],
    ["access-qa-clean-super-operacional", QA_RESET_PROPERTIES.operational, QA_RESET_USERS.superadmin, "SUPER_ADMIN_ROOMIX"],
    ["access-qa-clean-owner-demo", QA_RESET_PROPERTIES.demo, QA_RESET_USERS.ownerDemo, "TENANT_OWNER"],
    ["access-qa-clean-owner-vazia", QA_RESET_PROPERTIES.empty, QA_RESET_USERS.ownerEmpty, "TENANT_OWNER"],
    ["access-qa-clean-owner-operacional", QA_RESET_PROPERTIES.operational, QA_RESET_USERS.ownerOperational, "TENANT_OWNER"],
    ["access-qa-clean-viewer-demo", QA_RESET_PROPERTIES.demo, QA_RESET_USERS.viewerDemo, "VIEWER"],
  ];
  for (const [id, propertyId, userId, role] of accessRows) {
    const organizationId =
      propertyId === QA_RESET_PROPERTIES.demo
        ? QA_RESET_ORGANIZATIONS.demo
        : propertyId === QA_RESET_PROPERTIES.empty
          ? QA_RESET_ORGANIZATIONS.empty
          : QA_RESET_ORGANIZATIONS.operational;
    await upsert(
      client,
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, property_id) DO UPDATE SET role = excluded.role, permissions_json = excluded.permissions_json,
         status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, userId, role, "[]", "active", now(), now()],
    );
  }

  const subscriptions = [
    ["sub-qa-clean-demo", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "plan-enterprise"],
    ["sub-qa-clean-vazia", QA_RESET_ORGANIZATIONS.empty, QA_RESET_PROPERTIES.empty, "plan-starter"],
    ["sub-qa-clean-operacional", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "plan-evolution"],
  ];
  for (const [id, organizationId, propertyId, planId] of subscriptions) {
    await upsert(
      client,
      `INSERT INTO subscriptions (id, tenant_id, organization_id, property_id, plan_id, status, current_period_start, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET plan_id = excluded.plan_id, status = excluded.status, updated_at = excluded.updated_at`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, planId, "trial", now(), now(), now()],
    );
  }
};

const seedFeatureFlags = async (client: QaSqlClient) => {
  const rows = [
    ["feature-qa-clean-demo-channel", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "channel_manager", true, { source: "qa-reset", dryRun: true }],
    ["feature-qa-clean-demo-housekeeping", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "housekeeping", true, { source: "qa-reset" }],
    ["feature-qa-clean-demo-payments", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "payment_gateways_enabled", true, { source: "qa-reset", mode: "mock" }],
    ["feature-qa-clean-operacional-payments", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "payment_gateways_enabled", true, { source: "qa-reset", mode: "mock" }],
  ];
  for (const [id, organizationId, propertyId, flagKey, enabled, value] of rows) {
    await upsert(
      client,
      `INSERT INTO feature_flags (id, tenant_id, organization_id, property_id, flag_key, enabled, value_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, organization_id, property_id, flag_key) DO UPDATE SET
         enabled = excluded.enabled, value_json = excluded.value_json, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, flagKey, enabled ? 1 : 0, JSON.stringify(value), now(), now()],
    );
  }
};

const seedInventory = async (client: QaSqlClient) => {
  const roomTypes = [
    ["rt-qa-clean-demo-standard", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Apartamento Demo Standard", "Categoria operacional para validar isolamento Demo.", 2, 1, 3, 2],
    ["rt-qa-clean-demo-suite", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Suite Demo Vista", "Suite premium da Roomix Demo Geral.", 2, 2, 4, 2],
    ["rt-qa-clean-operacional-standard", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "Quarto Operacional Standard", "Categoria isolada do Hotel QA Operacional.", 2, 1, 3, 2],
  ];
  for (const [id, organizationId, propertyId, name, description, adults, children, maxOccupancy, baseOccupancy] of roomTypes) {
    await upsert(
      client,
      `INSERT INTO room_types (id, tenant_id, organization_id, property_id, name, description, capacity_adults, capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, capacity_adults = excluded.capacity_adults,
         capacity_children = excluded.capacity_children, max_occupancy = excluded.max_occupancy, base_occupancy = excluded.base_occupancy,
         status = excluded.status, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, name, description, adults, children, maxOccupancy, baseOccupancy, "active", now(), now()],
    );
  }

  const rooms = [
    ["room-qa-clean-demo-101", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "rt-qa-clean-demo-standard", "101", "Demo 101", "1", "active", "clean"],
    ["room-qa-clean-demo-102", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "rt-qa-clean-demo-standard", "102", "Demo 102", "1", "active", "dirty"],
    ["room-qa-clean-demo-201", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "rt-qa-clean-demo-suite", "201", "Suite Demo 201", "2", "active", "clean"],
    ["room-qa-clean-operacional-301", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "rt-qa-clean-operacional-standard", "301", "Operacional 301", "3", "active", "clean"],
    ["room-qa-clean-operacional-302", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "rt-qa-clean-operacional-standard", "302", "Operacional 302", "3", "active", "clean"],
  ];
  for (const [id, organizationId, propertyId, roomTypeId, number, name, floor, status, housekeepingStatus] of rooms) {
    await upsert(
      client,
      `INSERT INTO rooms (id, tenant_id, organization_id, property_id, room_type_id, number, name, floor, status, housekeeping_status, maintenance_status, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET room_type_id = excluded.room_type_id, number = excluded.number, name = excluded.name, floor = excluded.floor,
         status = excluded.status, housekeeping_status = excluded.housekeeping_status, maintenance_status = excluded.maintenance_status,
         is_active = excluded.is_active, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, roomTypeId, number, name, floor, status, housekeepingStatus, "ok", 1, now(), now()],
    );
  }
};

const seedRates = async (client: QaSqlClient) => {
  const templates = [
    ["rate-template-qa-clean-demo-standard", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Demo Flexivel", "Tarifa Demo Geral isolada.", 420],
    ["rate-template-qa-clean-demo-suite", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Demo Suite Premium", "Tarifa premium Demo Geral.", 690],
    ["rate-template-qa-clean-operacional-standard", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "Operacional Flexivel", "Tarifa isolada Hotel QA Operacional.", 360],
  ];
  for (const [id, organizationId, propertyId, name, description, baseAmount] of templates) {
    await upsert(
      client,
      `INSERT INTO rate_templates (id, tenant_id, organization_id, property_id, name, description, base_amount, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, base_amount = excluded.base_amount,
         currency = excluded.currency, status = excluded.status, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, name, description, baseAmount, "BRL", "active", now(), now()],
    );
  }

  const applications = [
    ["rate-app-qa-clean-demo-standard", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "rate-template-qa-clean-demo-standard", "rt-qa-clean-demo-standard", 420],
    ["rate-app-qa-clean-demo-suite", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "rate-template-qa-clean-demo-suite", "rt-qa-clean-demo-suite", 690],
    ["rate-app-qa-clean-operacional-standard", QA_RESET_ORGANIZATIONS.operational, QA_RESET_PROPERTIES.operational, "rate-template-qa-clean-operacional-standard", "rt-qa-clean-operacional-standard", 360],
  ];
  for (const [id, organizationId, propertyId, templateId, roomTypeId, defaultPrice] of applications) {
    await upsert(
      client,
      `INSERT INTO rate_applications (
        id, tenant_id, organization_id, property_id, rate_template_id, source_type,
        start_date, end_date, scope_type, default_price, preserve_exceptions, replace_existing,
        apply_only_empty_dates, include_min_nights, include_restrictions, created_by_user_id,
        created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET rate_template_id = excluded.rate_template_id, start_date = excluded.start_date,
         end_date = excluded.end_date, default_price = excluded.default_price, updated_at = excluded.updated_at, deleted_at = NULL`,
      [
        id,
        QA_RESET_TENANT_ID,
        organizationId,
        propertyId,
        templateId,
        "template",
        isoDate(20),
        isoDate(120),
        "room_type",
        defaultPrice,
        1,
        1,
        0,
        1,
        1,
        QA_RESET_USERS.superadmin,
        now(),
        now(),
      ],
    );
    await upsert(
      client,
      `INSERT INTO rate_application_room_types (rate_application_id, room_type_id)
       VALUES (?, ?)
       ON CONFLICT(rate_application_id, room_type_id) DO NOTHING`,
      [id, roomTypeId],
    );
    for (let weekday = 0; weekday <= 6; weekday += 1) {
      const amount = Number(defaultPrice) + (weekday === 5 || weekday === 6 ? 60 : 0);
      await upsert(
        client,
        `INSERT INTO rate_weekday_prices (id, rate_application_id, weekday, amount, enabled)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(rate_application_id, weekday) DO UPDATE SET amount = excluded.amount, enabled = excluded.enabled`,
        [`rwp-${id}-${weekday}`, id, weekday, amount, 1],
      );
    }
  }
};

const seedReservationsAndHousekeeping = async (client: QaSqlClient) => {
  const guests = [
    ["guest-qa-clean-demo-ana", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Ana Demo QA", "ana.demo.qa@example.test", "+5511999000001"],
    ["guest-qa-clean-demo-bruno", QA_RESET_ORGANIZATIONS.demo, QA_RESET_PROPERTIES.demo, "Bruno Demo QA", "bruno.demo.qa@example.test", "+5511999000002"],
  ];
  for (const [id, organizationId, propertyId, fullName, email, phone] of guests) {
    await upsert(
      client,
      `INSERT INTO guests (id, tenant_id, organization_id, property_id, full_name, email, phone, country, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET full_name = excluded.full_name, email = excluded.email, phone = excluded.phone,
         country = excluded.country, status = excluded.status, updated_at = excluded.updated_at, deleted_at = NULL`,
      [id, QA_RESET_TENANT_ID, organizationId, propertyId, fullName, email, phone, "BR", "active", now(), now()],
    );
  }

  const reservations = [
    [
      "res-qa-clean-demo-001",
      "guest-qa-clean-demo-ana",
      "room-qa-clean-demo-101",
      "rt-qa-clean-demo-standard",
      "QADEMO-001",
      isoDate(30),
      isoDate(33),
      "confirmed",
      "roomix_direct",
      2,
      0,
      1320,
      0,
    ],
    [
      "res-qa-clean-demo-002",
      "guest-qa-clean-demo-bruno",
      "room-qa-clean-demo-201",
      "rt-qa-clean-demo-suite",
      "QADEMO-002",
      isoDate(45),
      isoDate(48),
      "pending",
      "booking",
      2,
      1,
      2250,
      0,
    ],
  ];
  for (const [id, guestId, roomId, roomTypeId, code, checkIn, checkOut, status, source, adults, children, totalAmount, paidAmount] of reservations) {
    await upsert(
      client,
      `INSERT INTO reservations (
        id, tenant_id, organization_id, property_id, guest_id, room_id, room_type_id,
        reservation_code, check_in_date, check_out_date, status, source, adults, children,
        total_amount, paid_amount, notes, created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET guest_id = excluded.guest_id, room_id = excluded.room_id, room_type_id = excluded.room_type_id,
         reservation_code = excluded.reservation_code, check_in_date = excluded.check_in_date, check_out_date = excluded.check_out_date,
         status = excluded.status, source = excluded.source, adults = excluded.adults, children = excluded.children,
         total_amount = excluded.total_amount, paid_amount = excluded.paid_amount, updated_at = excluded.updated_at, deleted_at = NULL`,
      [
        id,
        QA_RESET_TENANT_ID,
        QA_RESET_ORGANIZATIONS.demo,
        QA_RESET_PROPERTIES.demo,
        guestId,
        roomId,
        roomTypeId,
        code,
        checkIn,
        checkOut,
        status,
        source,
        adults,
        children,
        totalAmount,
        paidAmount,
        "Reserva QA deterministica para teste de isolamento.",
        now(),
        now(),
      ],
    );
  }

  await upsert(
    client,
    `INSERT INTO housekeeping_tasks (
      id, tenant_id, organization_id, property_id, room_id, reservation_id, type, status, priority,
      title, description, guest_name, created_from, metadata, created_at, updated_at
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, priority = excluded.priority, title = excluded.title,
       description = excluded.description, metadata = excluded.metadata, updated_at = excluded.updated_at, deleted_at = NULL`,
    [
      "hk-qa-clean-demo-room-102",
      QA_RESET_TENANT_ID,
      QA_RESET_ORGANIZATIONS.demo,
      QA_RESET_PROPERTIES.demo,
      "room-qa-clean-demo-102",
      null,
      "housekeeping_cleaning",
      "pending",
      "normal",
      "Limpeza QA Demo 102",
      "Pendencia criada pelo reset QA local para validar Governanca.",
      null,
      "qa_reset",
      JSON.stringify({ source: "qa-reset-roomix-demo" }),
      now(),
      now(),
    ],
  );
};

const seedPaymentAndDirectSettings = async (client: QaSqlClient) => {
  await upsert(
    client,
    `INSERT INTO payment_gateway_connections (
      id, tenant_id, organization_id, property_id, provider, status, mode, display_name,
      external_account_id, provider_metadata_json, last_connected_at, created_at, updated_at
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(property_id, provider) DO UPDATE SET status = excluded.status, mode = excluded.mode,
       display_name = excluded.display_name, external_account_id = excluded.external_account_id,
       provider_metadata_json = excluded.provider_metadata_json, last_connected_at = excluded.last_connected_at,
       updated_at = excluded.updated_at`,
    [
      "pgc-qa-clean-demo-mp",
      QA_RESET_TENANT_ID,
      QA_RESET_ORGANIZATIONS.demo,
      QA_RESET_PROPERTIES.demo,
      "mercado_pago",
      "connected",
      "sandbox",
      "Mercado Pago QA Mock",
      "qa-demo-mp-mock",
      JSON.stringify({ source: "qa-reset", mock: true }),
      now(),
      now(),
      now(),
    ],
  );

  const demoSettings = {
    propertyId: QA_RESET_PROPERTIES.demo,
    appearance: {
      selectedTemplate: "motor-1-classico",
      logoUrl: "",
      colors: {
        primary: "#111827",
        secondary: "#2563eb",
        accent: "#d97706",
        background: "#f8fafc",
        text: "#111827",
      },
    },
    content: {
      commercialName: "Roomix Demo Geral",
      slogan: "Ambiente completo para QA operacional",
      shortDescription: "Propriedade Enterprise com inventario, tarifas, reservas e governanca.",
      fullDescription: "Seed deterministico para validar isolamento entre contas sem dados herdados.",
      locationDisplay: "Sao Paulo, SP",
      contactEmail: "demo.qa@roomix.test",
      contactPhone: "+5511999000000",
      footerText: "Roomix Demo Geral - QA local",
    },
    roomsDisplay: {
      rooms: [
        {
          roomTypeId: "rt-qa-clean-demo-standard",
          publicName: "Apartamento Demo Standard",
          publicDescription: "Categoria real da Demo Geral.",
          enabled: true,
          displayOrder: 1,
          photos: [],
        },
        {
          roomTypeId: "rt-qa-clean-demo-suite",
          publicName: "Suite Demo Vista",
          publicDescription: "Suite premium real da Demo Geral.",
          enabled: true,
          displayOrder: 2,
          photos: [],
        },
      ],
    },
    gallery: {
      images: [
        {
          id: "gallery-qa-demo-cover",
          section: "banner",
          url: "",
          altText: "Banner QA Demo Geral",
          isCover: true,
        },
      ],
    },
    paymentConfig: {
      manualMethods: ["pix", "bank_transfer"],
      depositPercentage: 30,
      paymentDueHours: 24,
      instructions: "Pagamento QA em modo seguro/mock.",
    },
    publicationStatus: "draft",
    publicationBlockedReason: "Publicacao real segue bloqueada no QA.",
  };
  const operationalSettings = {
    propertyId: QA_RESET_PROPERTIES.operational,
    content: {
      commercialName: "Hotel QA Operacional",
      shortDescription: "Hotel Evolution isolado para testes operacionais.",
    },
    publicationStatus: "draft",
    publicationBlockedReason: "Publicacao real segue bloqueada no QA.",
  };

  for (const [propertyId, settings] of [
    [QA_RESET_PROPERTIES.demo, demoSettings],
    [QA_RESET_PROPERTIES.operational, operationalSettings],
  ] as const) {
    await upsert(
      client,
      `INSERT INTO booking_engine_settings (property_id, settings_json, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(property_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`,
      [propertyId, JSON.stringify(settings), now(), now()],
    );
  }
};

const seedAuditMarker = async (client: QaSqlClient) => {
  await upsert(
    client,
    `INSERT INTO audit_logs (
      id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
      action, entity_type, entity_id, severity, metadata_json, created_at
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `audit-qa-reset-${Date.now()}`,
      QA_RESET_TENANT_ID,
      QA_RESET_ORGANIZATIONS.demo,
      QA_RESET_PROPERTIES.demo,
      QA_RESET_USERS.superadmin,
      "SUPER_ADMIN_ROOMIX",
      "qa_reset_roomix_demo",
      "qa_reset_roomix_demo",
      "qa_environment",
      "roomix-clean-qa",
      "info",
      JSON.stringify({
        properties: QA_RESET_PROPERTIES,
        safe: true,
        note: "Reset local/dev com flag explicita.",
      }),
      now(),
    ],
  );
};

export const runQaReset = async (client: QaSqlClient) => {
  const steps: Array<[string, () => Promise<void>]> = [
    ["reset namespace", () => resetQaNamespace(client)],
    ["seed core", () => seedCore(client)],
    ["seed feature flags", () => seedFeatureFlags(client)],
    ["seed inventory", () => seedInventory(client)],
    ["seed rates", () => seedRates(client)],
    ["seed reservations and housekeeping", () => seedReservationsAndHousekeeping(client)],
    ["seed payments and Roomix Direct settings", () => seedPaymentAndDirectSettings(client)],
    ["seed audit marker", () => seedAuditMarker(client)],
  ];
  for (const [label, step] of steps) {
    try {
      await step();
    } catch (error) {
      throw new Error(`QA reset failed during ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
};

const runSqliteQaReset = async () => {
  const db = openRoomixDatabase();
  try {
    runMigrations(db);
    db.exec("BEGIN;");
    try {
      await runQaReset(createSqliteClient(db));
      db.exec("COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }
  } finally {
    db.close();
  }
};

const runPostgresQaReset = async () => {
  const pool = openPostgresPool();
  try {
    await runPostgresMigrations(pool);
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await runQaReset(createPostgresClient(connection));
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  } finally {
    await closePostgresPool(pool);
  }
};

export const runConfiguredQaReset = async () => {
  const databaseUrl = getDatabaseUrl();
  const provider = getDatabaseProvider(process.env, databaseUrl);
  assertQaResetSafety(provider, databaseUrl);
  if (provider === "postgres") {
    await runPostgresQaReset();
  } else {
    await runSqliteQaReset();
  }
  return {
    provider,
    databaseUrl,
  };
};

const main = async () => {
  const result = await runConfiguredQaReset();
  console.log(
    JSON.stringify(
      {
        ok: true,
        provider: result.provider,
        databaseUrl: maskDatabaseUrl(result.databaseUrl),
        tenantId: QA_RESET_TENANT_ID,
        properties: QA_RESET_PROPERTIES,
        users: QA_RESET_USER_EMAILS,
      },
      null,
      2,
    ),
  );
};

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main().catch((error) => {
    console.error(`[qa:reset] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
