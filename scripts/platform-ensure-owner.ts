// Roomix Platform - idempotent owner provisioning.

import crypto from "node:crypto";

const DEFAULT_OWNER_EMAIL = "infloworkdigital@gmail.com";

const log = (msg: string) => console.log(`[platform:ensure-owner] ${msg}`);
const fail = (msg: string): never => {
  console.error(`[platform:ensure-owner] ${msg}`);
  process.exit(1);
};

const parseArgs = () => {
  const args = process.argv.slice(2);
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    }
  }
  return flags;
};

const flags = parseArgs();
const email = String(flags.email || DEFAULT_OWNER_EMAIL).trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail("Missing or invalid --email.");
}

const ownerNameFromEmail = (value: string) => value.split("@")[0].replace(/[._-]+/g, " ").trim() || value;

const TENANT_PICK_SQL = (placeholder: string) => `
  SELECT id FROM tenants
   ORDER BY CASE WHEN id = ${placeholder} THEN 0 WHEN id = 'tenant-roomix-qa' THEN 1 ELSE 2 END,
            created_at ASC
   LIMIT 1`;

(async () => {
  const { runConfiguredMigrations } = await import("../server/db/migrate.ts");
  await runConfiguredMigrations();

  const { getDatabaseProvider, openPostgresPool, openRoomixDatabase } = await import("../server/db/database.ts");
  const provider = getDatabaseProvider();
  log(`provider: ${provider}`);

  const preferredTenant = String(process.env.ROOMIX_DEFAULT_TENANT_ID || "").trim();
  let outcome: "updated" | "created" = "updated";
  let tenantId = "";
  let userId = "";

  if (provider === "postgres") {
    const pool = openPostgresPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query<{ id: string; tenant_id: string; password_hash: string }>(
        `SELECT id, tenant_id, password_hash FROM users WHERE lower(email) = lower($1)`,
        [email],
      );
      if (existing.rows.length > 0) {
        for (const row of existing.rows) {
          await client.query(
            `UPDATE users
                SET security_role = 'SUPER_ADMIN_ROOMIX',
                    account_type  = 'OWNER',
                    status = CASE WHEN password_hash = 'pending' THEN status ELSE 'active' END,
                    updated_at = now()
              WHERE id = $1`,
            [row.id],
          );
        }
        userId = existing.rows[0].id;
        tenantId = existing.rows[0].tenant_id;
        outcome = "updated";
      } else {
        const tenant = await client.query<{ id: string }>(TENANT_PICK_SQL("$1"), [preferredTenant]);
        tenantId = tenant.rows[0]?.id || "";
        if (!tenantId) {
          await client.query("ROLLBACK");
          fail("no tenant exists to attach the owner - seed a tenant first, then re-run");
        }
        userId = `user-roomix-owner-${crypto.randomBytes(6).toString("hex")}`;
        await client.query(
          `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'pending', 'SUPER_ADMIN_ROOMIX', 'OWNER', 'invited', 1, now(), now())`,
          [userId, tenantId, email, ownerNameFromEmail(email)],
        );
        outcome = "created";
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
      await pool.end().catch(() => undefined);
    }
  } else {
    const db = openRoomixDatabase();
    try {
      const nowIso = new Date().toISOString();
      const existing = db
        .prepare(`SELECT id, tenant_id, password_hash FROM users WHERE lower(email) = lower(?)`)
        .all(email) as Array<{ id: string; tenant_id: string; password_hash: string }>;
      if (existing.length > 0) {
        const update = db.prepare(
          `UPDATE users
              SET security_role = 'SUPER_ADMIN_ROOMIX',
                  account_type  = 'OWNER',
                  status = CASE WHEN password_hash = 'pending' THEN status ELSE 'active' END,
                  updated_at = ?
            WHERE id = ?`,
        );
        for (const row of existing) update.run(nowIso, row.id);
        userId = existing[0].id;
        tenantId = existing[0].tenant_id;
        outcome = "updated";
      } else {
        const tenant = db.prepare(TENANT_PICK_SQL("?")).get(preferredTenant) as { id: string } | undefined;
        tenantId = tenant?.id || "";
        if (!tenantId) fail("no tenant exists to attach the owner - seed a tenant first, then re-run");
        userId = `user-roomix-owner-${crypto.randomBytes(6).toString("hex")}`;
        db.prepare(
          `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, account_type, status, session_version, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', 'SUPER_ADMIN_ROOMIX', 'OWNER', 'invited', 1, ?, ?)`,
        ).run(userId, tenantId, email, ownerNameFromEmail(email), nowIso, nowIso);
        outcome = "created";
      }
    } finally {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }

  try {
    const { createConfiguredAuthStore } = await import("../server/db/authRepository.ts");
    const auth = createConfiguredAuthStore();
    await auth.recordAudit({
      actorUserId: userId,
      actorRole: "SUPER_ADMIN_ROOMIX",
      tenantId,
      action: "platform_owner_ensured",
      entityType: "user",
      entityId: userId,
      severity: "warning",
      metadata: { emailDomain: email.split("@")[1], outcome, accountType: "OWNER", viaCli: true },
    });
    try {
      await auth.close();
    } catch {
      /* ignore */
    }
  } catch (err) {
    log(`WARN: audit write failed (${err instanceof Error ? err.name : "unknown"}). Owner state already persisted.`);
  }

  if (outcome === "created") {
    log(`${email} created - security_role SUPER_ADMIN_ROOMIX - account_type OWNER - status invited`);
    log(`Define the password with: npm run platform:reset-password -- --email ${email}`);
  } else {
    log(`${email} ensured - security_role SUPER_ADMIN_ROOMIX - account_type OWNER - password unchanged`);
  }
})().catch((err) => {
  console.error("[platform:ensure-owner] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
