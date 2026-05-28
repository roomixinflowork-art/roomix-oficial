// Roomix Platform Console — production bootstrap CLI.
//
// PROBLEM IT SOLVES:
//   The SaaS' Railway startCommand runs `db:migrate && start`. It does NOT
//   run `db:seed`, so production starts with EMPTY tables (just schema).
//   Without at least one SUPER_ADMIN_ROOMIX user, nobody can log into the
//   Platform Console, and the existing public endpoints to invite/reset
//   require an already-active superadmin. Chicken-and-egg.
//
// WHAT THIS DOES:
//   • Idempotently ensures a tenant row exists (default "tenant-roomix-qa"
//     to match seed semantics; override via --tenant).
//   • Idempotently ensures the given email exists as SUPER_ADMIN_ROOMIX in
//     status='invited' with password_hash='pending'.
//   • Records an audit entry (`platform_console.bootstrap_invite`).
//   • Refuses to clobber an already-active operator.
//   • Prints next steps: open Console → "Primeiro acesso" → email + new
//     password → done.
//
// USAGE:
//   npm run platform:console:bootstrap -- --email <user@domain> [--tenant <id>]
//
// SECURITY:
//   • Never accepts a password — the operator picks their own via the
//     Primeiro acesso flow.
//   • Never prints any hash.
//   • Dual-provider via getDatabaseProvider(); on Railway, run with
//     DATABASE_URL pointing to DATABASE_PUBLIC_URL so external access works.

import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const log = (msg: string) => console.log(`[platform:console:bootstrap] ${msg}`);
const fail = (msg: string): never => {
  console.error(`[platform:console:bootstrap] ${msg}`);
  process.exit(1);
};

const parseArgs = (): Record<string, string> => {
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
const email = (flags.email || "").trim().toLowerCase();
const tenantId = (flags.tenant || "tenant-roomix-qa").trim();

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail("Missing or invalid --email. Usage: npm run platform:console:bootstrap -- --email <user@domain>");
}

const fallbackName = email.split("@")[0].replace(/[._-]+/g, " ");
const userId = `user-roomix-console-${crypto.randomBytes(6).toString("hex")}`;
const nowIso = () => new Date().toISOString();

(async () => {
  const { getDatabaseProvider, openRoomixDatabase, openPostgresPool } = await import(
    "../server/db/database.ts"
  );

  const provider = getDatabaseProvider();
  log(`provider: ${provider}`);
  log(`tenant: ${tenantId}`);
  log(`email: ${email}`);

  if (provider === "postgres") {
    const dbUrl = String(process.env.DATABASE_URL || "").trim();
    if (!dbUrl) fail("Provider is postgres but DATABASE_URL is not set.");
  }

  // --- Step 1: ensure tenant exists (idempotent) ---
  if (provider === "postgres") {
    const pool = openPostgresPool();
    try {
      const existing = await pool.query<{ id: string }>(
        `SELECT id FROM tenants WHERE id = $1 LIMIT 1`,
        [tenantId],
      );
      if (existing.rows.length === 0) {
        await pool.query(
          `INSERT INTO tenants (id, name, status, created_at, updated_at)
           VALUES ($1, $2, 'active', $3, $3)
           ON CONFLICT (id) DO NOTHING`,
          [tenantId, "Roomix Platform", nowIso()],
        );
        log(`✓ tenant created: ${tenantId}`);
      } else {
        log(`✓ tenant already exists: ${tenantId}`);
      }

      // --- Step 2: check if user already active ---
      const existingUser = await pool.query<{
        id: string;
        status: string;
        password_hash: string;
        security_role: string;
      }>(
        `SELECT id, status, password_hash, security_role
           FROM users
          WHERE tenant_id = $1 AND email = $2
          LIMIT 1`,
        [tenantId, email],
      );

      if (
        existingUser.rows[0] &&
        existingUser.rows[0].status === "active" &&
        existingUser.rows[0].password_hash !== "pending"
      ) {
        fail(
          `${email} is already active in tenant ${tenantId}. Use /password-reset/request (public endpoint) to recover access — do not re-bootstrap an active operator.`,
        );
      }

      const finalUserId = existingUser.rows[0]?.id || userId;

      // --- Step 3: upsert user as invited / pending ---
      await pool.query(
        `INSERT INTO users (
           id, tenant_id, email, name, password_hash, security_role,
           status, session_version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, 'pending', 'SUPER_ADMIN_ROOMIX',
           'invited', 1, $5, $5
         )
         ON CONFLICT (tenant_id, email) DO UPDATE SET
           password_hash = 'pending',
           security_role = 'SUPER_ADMIN_ROOMIX',
           status = 'invited',
           updated_at = EXCLUDED.updated_at`,
        [finalUserId, tenantId, email, fallbackName, nowIso()],
      );

      // --- Step 4: audit ---
      await pool.query(
        `INSERT INTO audit_logs (
           id, tenant_id, actor_user_id, actor_role, action, entity_type,
           entity_id, severity, metadata_json, ip, user_agent, created_at
         ) VALUES (
           $1, $2, $3, 'SUPER_ADMIN_ROOMIX', 'platform_console.bootstrap_invite',
           'user', $3, 'warning', $4, 'cli', 'platform-console-bootstrap', $5
         )`,
        [
          `audit-${crypto.randomBytes(8).toString("hex")}`,
          tenantId,
          finalUserId,
          JSON.stringify({
            emailDomain: email.split("@")[1],
            cli: true,
            tenantId,
          }),
          nowIso(),
        ],
      );

      log(`✓ ${email} invited · status 'invited' · password pending`);
    } finally {
      await pool.end().catch(() => undefined);
    }
  } else {
    // sqlite
    const db = openRoomixDatabase();
    try {
      const existingTenant = db
        .prepare(`SELECT id FROM tenants WHERE id = ? LIMIT 1`)
        .get(tenantId) as { id: string } | undefined;
      if (!existingTenant) {
        db.prepare(
          `INSERT INTO tenants (id, name, status, created_at, updated_at)
           VALUES (?, ?, 'active', ?, ?)
           ON CONFLICT(id) DO NOTHING`,
        ).run(tenantId, "Roomix Platform", nowIso(), nowIso());
        log(`✓ tenant created: ${tenantId}`);
      } else {
        log(`✓ tenant already exists: ${tenantId}`);
      }

      const existing = db
        .prepare(`SELECT id, status, password_hash FROM users WHERE tenant_id = ? AND email = ? LIMIT 1`)
        .get(tenantId, email) as
        | { id: string; status: string; password_hash: string }
        | undefined;

      if (existing && existing.status === "active" && existing.password_hash !== "pending") {
        fail(
          `${email} is already active in tenant ${tenantId}. Use /password-reset/request (public endpoint) to recover access — do not re-bootstrap an active operator.`,
        );
      }

      const finalUserId = existing?.id || userId;

      db.prepare(
        `INSERT INTO users (
           id, tenant_id, email, name, password_hash, security_role,
           status, session_version, created_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, 'pending', 'SUPER_ADMIN_ROOMIX',
           'invited', 1, ?, ?
         )
         ON CONFLICT(tenant_id, email) DO UPDATE SET
           password_hash = 'pending',
           security_role = 'SUPER_ADMIN_ROOMIX',
           status = 'invited',
           updated_at = excluded.updated_at`,
      ).run(finalUserId, tenantId, email, fallbackName, nowIso(), nowIso());

      db.prepare(
        `INSERT INTO audit_logs (
           id, tenant_id, actor_user_id, actor_role, action, entity_type,
           entity_id, severity, metadata_json, ip, user_agent, created_at
         ) VALUES (
           ?, ?, ?, 'SUPER_ADMIN_ROOMIX', 'platform_console.bootstrap_invite',
           'user', ?, 'warning', ?, 'cli', 'platform-console-bootstrap', ?
         )`,
      ).run(
        `audit-${crypto.randomBytes(8).toString("hex")}`,
        tenantId,
        finalUserId,
        finalUserId,
        JSON.stringify({ emailDomain: email.split("@")[1], cli: true, tenantId }),
        nowIso(),
      );

      log(`✓ ${email} invited · status 'invited' · password pending`);
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  console.log("");
  console.log("==============================================================================");
  console.log("NEXT STEPS — concluir o cadastro");
  console.log("==============================================================================");
  console.log(`1. Abra ${process.env.VITE_PLATFORM_CONSOLE_URL || "https://plataformroomixconsole.com"}`);
  console.log(`2. Clique em "Primeiro acesso".`);
  console.log(`3. Digite o e-mail: ${email}`);
  console.log(`4. Escolha uma senha (≥12 chars, letras + números).`);
  console.log(`5. Clique "Concluir" — sessão é criada automaticamente.`);
  console.log("==============================================================================");
  console.log("");
})().catch((err) => {
  console.error(`[platform:console:bootstrap] FAILED:`, err instanceof Error ? err.message : err);
  process.exit(1);
});
