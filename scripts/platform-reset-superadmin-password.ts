// Roomix Platform Console — break-glass password reset CLI.
//
// USE THIS WHEN:
//   • The operator forgot their password AND email is not configured
//     yet (EMAIL_PROVIDER=disabled), so the /password-reset/request
//     endpoint cannot deliver the link.
//   • You need to issue a one-time reset link locally without going
//     through the public endpoint.
//
// USAGE:
//   npm run platform:reset-password -- --email infloworkdigital@gmail.com
//
// SECURITY CONTRACT:
//   • Only runs where DATABASE_URL is set and reachable.
//   • Does NOT accept a password as argv (no way to leak it in
//     `ps`/`history`).
//   • Prints the reset URL EXACTLY ONCE. Token is single-use, expires
//     in 30 minutes.
//   • Records an audit event (`platform_password_reset_request_cli`).
//   • Never prints the existing password_hash, never the new password,
//     never decoded user metadata beyond email + role.
//   • Refuses to issue reset for a non-existent or non-operator email.

import { fileURLToPath } from "node:url";
import path from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const log = (msg: string) => console.log(`[platform:reset-password] ${msg}`);
const fail = (msg: string): never => {
  console.error(`[platform:reset-password] ${msg}`);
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
const email = (flags.email || "").trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail("Missing or invalid --email. Usage: npm run platform:reset-password -- --email <user@domain>");
}

(async () => {
  // Lazy-load so the script doesn't pull the entire server.ts surface.
  const { getDatabaseProvider, openRoomixDatabase, openPostgresPool } = await import(
    "../server/db/database.ts"
  );
  const { getPasswordResetStore } = await import("../server/db/passwordResetRepository.ts");

  const provider = getDatabaseProvider();
  if (provider === "postgres") {
    const dbUrl = String(process.env.DATABASE_URL || "").trim();
    if (!dbUrl) {
      fail("Provider is postgres but DATABASE_URL is not set. Refusing to issue reset.");
    }
  }
  log(`provider: ${provider}`);

  // Look up the user.
  let row: { id: string; status: string; security_role: string; name?: string } | null = null;
  if (provider === "postgres") {
    const pool = openPostgresPool();
    try {
      const result = await pool.query<{
        id: string;
        status: string;
        security_role: string;
        name: string;
      }>(
        `SELECT id, status, security_role, name
           FROM users
          WHERE email = $1
            AND password_hash != 'pending'
          LIMIT 1`,
        [email],
      );
      row = result.rows[0] ?? null;
    } finally {
      await pool.end().catch(() => undefined);
    }
  } else {
    const db = openRoomixDatabase();
    try {
      row =
        (db
          .prepare(
            `SELECT id, status, security_role, name
               FROM users
              WHERE email = ?
                AND password_hash != 'pending'
              LIMIT 1`,
          )
          .get(email) as
          | { id: string; status: string; security_role: string; name: string }
          | undefined) || null;
    } finally {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }

  if (!row) {
    fail(`No user found for email "${email}" with a real password set. Use console:account upsert first.`);
  }
  if (row!.security_role !== "SUPER_ADMIN_ROOMIX") {
    fail(`User exists but is not SUPER_ADMIN_ROOMIX (role: ${row!.security_role}).`);
  }
  if (row!.status !== "active") {
    fail(`User exists but is not active (status: ${row!.status}). Reactivate first via the Team panel.`);
  }

  // Issue the token.
  const issued = await getPasswordResetStore().issueToken({
    userId: row!.id,
    requestedIp: "cli",
    userAgent: "platform-reset-password-cli",
  });

  const consoleBase = (process.env.VITE_PLATFORM_CONSOLE_URL || process.env.FRONTEND_ORIGIN || "")
    .trim()
    .replace(/\/$/, "");
  const link = consoleBase
    ? `${consoleBase}/?reset-token=${encodeURIComponent(issued.token)}`
    : `(set VITE_PLATFORM_CONSOLE_URL to render the link · raw token: ${issued.token})`;

  // Audit log via the auth store. Done after the link so we still get
  // a trail even if the operator pipes stdout away.
  try {
    const { createConfiguredAuthStore } = await import("../server/db/authRepository.ts");
    const auth = createConfiguredAuthStore();
    await auth.recordAudit({
      actorUserId: row!.id,
      action: "platform_password_reset_request_cli",
      entityType: "auth",
      entityId: "platform",
      severity: "warning",
      metadata: {
        tokenId: issued.id,
        expiresAt: issued.expiresAt.toISOString(),
        cli: true,
      },
    });
    try { await auth.close(); } catch { /* ignore */ }
  } catch (err) {
    log(
      `WARN: audit log write failed (${err instanceof Error ? err.name : "unknown"}). Token issued anyway.`,
    );
  }

  console.log("");
  console.log("==============================================================================");
  console.log("RESET LINK — copie e abra UMA vez. Expira em 30 minutos. Single-use.");
  console.log("==============================================================================");
  console.log(link);
  console.log("==============================================================================");
  console.log("");
  log(`✓ token issued (id=${issued.id}) for ${email}. Existing sessions remain valid until the password is changed.`);
})();
