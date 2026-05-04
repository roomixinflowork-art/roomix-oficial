import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import {
  openRoomixDatabase,
  type RoomixDatabase,
} from "../server/db/database.ts";
import {
  QA_RESET_PROPERTIES,
  QA_RESET_TENANT_ID,
  runConfiguredQaReset,
} from "./qa-reset-roomix-demo.ts";

dotenv.config();

type CountRow = { count: number };
type AccessRow = { property_id: string; role: string };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const queryCount = (db: RoomixDatabase, sql: string, params: unknown[] = []) => {
  const row = db.prepare(sql).get(...(params as never[])) as CountRow | undefined;
  return Number(row?.count || 0);
};

const getUserAccess = (db: RoomixDatabase, email: string) =>
  db
    .prepare(
      `SELECT upa.property_id, upa.role
       FROM user_property_access upa
       JOIN users u ON u.id = upa.user_id
       WHERE u.tenant_id = ? AND lower(u.email) = lower(?) AND upa.deleted_at IS NULL
       ORDER BY upa.property_id`,
    )
    .all(QA_RESET_TENANT_ID, email) as AccessRow[];

const assertPropertyCounts = (db: RoomixDatabase) => {
  const demo = QA_RESET_PROPERTIES.demo;
  const empty = QA_RESET_PROPERTIES.empty;
  const operational = QA_RESET_PROPERTIES.operational;

  assert(queryCount(db, "SELECT count(*) AS count FROM room_types WHERE property_id = ? AND deleted_at IS NULL", [demo]) >= 2, "Demo deve ter tipos de quarto.");
  assert(queryCount(db, "SELECT count(*) AS count FROM rooms WHERE property_id = ? AND deleted_at IS NULL", [demo]) >= 3, "Demo deve ter unidades.");
  assert(queryCount(db, "SELECT count(*) AS count FROM rate_templates WHERE property_id = ? AND deleted_at IS NULL", [demo]) >= 2, "Demo deve ter tarifas.");
  assert(queryCount(db, "SELECT count(*) AS count FROM reservations WHERE property_id = ? AND deleted_at IS NULL", [demo]) >= 2, "Demo deve ter reservas.");
  assert(queryCount(db, "SELECT count(*) AS count FROM housekeeping_tasks WHERE property_id = ? AND deleted_at IS NULL", [demo]) >= 1, "Demo deve ter governanca.");
  assert(queryCount(db, "SELECT count(*) AS count FROM payment_gateway_connections WHERE property_id = ?", [demo]) >= 1, "Demo deve ter gateway mock seguro.");
  assert(queryCount(db, "SELECT count(*) AS count FROM booking_engine_settings WHERE property_id = ?", [demo]) === 1, "Demo deve ter Roomix Direct configurado.");

  for (const table of ["room_types", "rooms", "rate_templates", "rate_applications", "reservations"]) {
    assert(queryCount(db, `SELECT count(*) AS count FROM ${table} WHERE property_id = ? AND deleted_at IS NULL`, [empty]) === 0, `Pousada QA Vazia nao deve ter ${table}.`);
  }
  assert(queryCount(db, "SELECT count(*) AS count FROM booking_engine_settings WHERE property_id = ?", [empty]) === 0, "Pousada QA Vazia nao deve ter Roomix Direct preconfigurado.");

  assert(queryCount(db, "SELECT count(*) AS count FROM room_types WHERE property_id = ? AND deleted_at IS NULL", [operational]) >= 1, "Operacional deve ter tipo de quarto.");
  assert(queryCount(db, "SELECT count(*) AS count FROM rooms WHERE property_id = ? AND deleted_at IS NULL", [operational]) >= 2, "Operacional deve ter unidades.");
  assert(queryCount(db, "SELECT count(*) AS count FROM rate_templates WHERE property_id = ? AND deleted_at IS NULL", [operational]) >= 1, "Operacional deve ter tarifa.");
  assert(queryCount(db, "SELECT count(*) AS count FROM reservations WHERE property_id = ? AND deleted_at IS NULL", [operational]) === 0, "Operacional nao deve herdar reservas.");
};

const assertAccess = (db: RoomixDatabase) => {
  const superadmin = getUserAccess(db, "superadmin@roomix.test");
  assert(superadmin.length === 3, "Superadmin deve acessar as tres propriedades QA.");
  assert(superadmin.every((row) => row.role === "SUPER_ADMIN_ROOMIX"), "Superadmin deve manter role interna.");

  const ownerDemo = getUserAccess(db, "owner.demo@roomix.test");
  assert(ownerDemo.length === 1 && ownerDemo[0]?.property_id === QA_RESET_PROPERTIES.demo, "Owner Demo nao pode acessar Pousada Vazia/Operacional.");

  const ownerEmpty = getUserAccess(db, "owner.vazia@roomix.test");
  assert(ownerEmpty.length === 1 && ownerEmpty[0]?.property_id === QA_RESET_PROPERTIES.empty, "Owner Vazia nao pode acessar Demo/Operacional.");

  const ownerOperational = getUserAccess(db, "owner.operacional@roomix.test");
  assert(ownerOperational.length === 1 && ownerOperational[0]?.property_id === QA_RESET_PROPERTIES.operational, "Owner Operacional nao pode acessar Demo/Vazia.");

  const viewerDemo = getUserAccess(db, "viewer.demo@roomix.test");
  assert(viewerDemo.length === 1 && viewerDemo[0]?.property_id === QA_RESET_PROPERTIES.demo && viewerDemo[0]?.role === "VIEWER", "Viewer Demo deve ler apenas Demo.");
};

const snapshot = (db: RoomixDatabase) => ({
  demoRooms: queryCount(db, "SELECT count(*) AS count FROM rooms WHERE property_id = ? AND deleted_at IS NULL", [QA_RESET_PROPERTIES.demo]),
  emptyRooms: queryCount(db, "SELECT count(*) AS count FROM rooms WHERE property_id = ? AND deleted_at IS NULL", [QA_RESET_PROPERTIES.empty]),
  operationalReservations: queryCount(db, "SELECT count(*) AS count FROM reservations WHERE property_id = ? AND deleted_at IS NULL", [QA_RESET_PROPERTIES.operational]),
  qaUsers: queryCount(db, "SELECT count(*) AS count FROM users WHERE tenant_id = ? AND email LIKE '%@roomix.test' AND deleted_at IS NULL", [QA_RESET_TENANT_ID]),
});

const main = async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-qa-reset-"));
  const databasePath = path.join(tempDir, "roomix.sqlite");
  const previousEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ROOMIX_DATABASE_PROVIDER: process.env.ROOMIX_DATABASE_PROVIDER,
    DATABASE_URL: process.env.DATABASE_URL,
    ROOMIX_QA_RESET_CONFIRM: process.env.ROOMIX_QA_RESET_CONFIRM,
  };

  process.env.NODE_ENV = "test";
  process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
  process.env.DATABASE_URL = `file:${databasePath}`;
  process.env.ROOMIX_QA_RESET_CONFIRM = "true";

  try {
    await runConfiguredQaReset();
    const db = openRoomixDatabase(process.env.DATABASE_URL);
    try {
      assertPropertyCounts(db);
      assertAccess(db);
      const first = snapshot(db);
      db.close();

      await runConfiguredQaReset();
      const secondDb = openRoomixDatabase(process.env.DATABASE_URL);
      try {
        assertPropertyCounts(secondDb);
        assertAccess(secondDb);
        const second = snapshot(secondDb);
        assert(JSON.stringify(first) === JSON.stringify(second), "Reset QA deve ser idempotente para os contadores principais.");
      } finally {
        secondDb.close();
      }
    } finally {
      try {
        db.close();
      } catch {
        // Already closed in the idempotence path.
      }
    }
  } finally {
    Object.entries(previousEnv).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  console.log("[qa:reset:test] QA reset idempotente e isolamento por propriedade validados.");
};

main().catch((error) => {
  console.error(`[qa:reset:test] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
