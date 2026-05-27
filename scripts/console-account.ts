// Roomix Platform Console — local CLI for creating/updating real operator
// accounts (SUPER_ADMIN_ROOMIX) without ever exposing the chosen password
// in a chat message, command-line argv, shell history, or text file.
//
// Usage:
//   npm run console:account -- upsert <email>     Create/update with password set NOW
//   npm run console:account -- invite <email>     Pre-validate email; the operator sets their
//                                                 own password later via "Primeiro acesso" on
//                                                 the Console login screen.
//   npm run console:account -- pending            List invites waiting for first access
//   npm run console:account -- list               List active operators
//   npm run console:account -- disable <email>    Deactivate + revoke sessions
//
// What happens on `upsert`:
//   1. Prompts for a display name (defaults to the email local-part).
//   2. Prompts twice for the password — the input is read in raw mode
//      so nothing is echoed back to the terminal.
//   3. Hashes the password with scrypt (same algorithm as the existing
//      seed + login). Plaintext is discarded immediately.
//   4. Inserts/updates the user row in the local DB with the
//      SUPER_ADMIN_ROOMIX security role.
//   5. Inserts an access row for every property registered in the local
//      tenant so the operator can already see real data on first login.
//   6. Records an audit entry (`platform_console.account_upserted`).
//   7. Prints only "✓ <email> ready" — never the password or the hash.
//
// Safety:
//   • Plaintext password lives only in memory inside this process.
//   • The hash that lands in the DB is irreversible.
//   • No --password CLI flag exists, on purpose, to keep secrets out of
//     `ps`/`history`/etc.
//   • Bound by the local DB the dev server is already using
//     (`openRoomixDatabase()` — same as db-seed.ts).

import crypto from "node:crypto";
import { promisify } from "node:util";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scrypt = promisify(crypto.scrypt);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const log = (msg: string) => console.log(`[console:account] ${msg}`);
const fail = (msg: string): never => {
  console.error(`[console:account] ${msg}`);
  process.exit(1);
};

// ---- Hidden password input -----------------------------------------------
//
// Readline's interface does not natively hide input on Windows; we drop to
// raw stdin and manually buffer keystrokes, mirroring the pattern used by
// `inquirer` and similar libraries. Ctrl+C aborts cleanly.
function promptHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(prompt);
    let value = "";
    const wasRaw = stdin.isRaw;
    if (!stdin.isTTY) {
      // Non-interactive shell — read a single line from stdin without the
      // raw dance. Useful for the rare CI smoke that pipes input.
      const rl = readline.createInterface({ input: stdin });
      rl.once("line", (line) => {
        rl.close();
        stdout.write("\n");
        resolve(line);
      });
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "") {
          // Ctrl+C — abort
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          reject(new Error("aborted"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        if (ch < " ") continue;
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

function promptVisible(prompt: string, defaultValue?: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const display = defaultValue ? `${prompt} [${defaultValue}]: ` : `${prompt}: `;
    rl.question(display, (answer) => {
      rl.close();
      const value = (answer || "").trim();
      resolve(value || defaultValue || "");
    });
  });
}

// ---- DB helpers ----------------------------------------------------------

const now = () => new Date().toISOString();

const validateEmail = (email: string) => {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(`invalid email: ${email || "(empty)"}`);
  }
  return email.toLowerCase();
};

// Same hashing function used by scripts/hash-password.mjs and server auth.
async function hashPassword(plain: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = (await scrypt(plain, salt, 64)) as Buffer;
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

// ---- Subcommands ---------------------------------------------------------

async function cmdUpsert(email: string) {
  const safeEmail = validateEmail(email);
  const { openRoomixDatabase } = await import("../server/db/database.ts");

  const defaultName = safeEmail.split("@")[0].replace(/[._-]+/g, " ");
  const name = await promptVisible("Display name", defaultName);
  const password = await promptHidden("Password (min 12 chars, hidden): ");
  if (password.length < 12) {
    fail("password must be at least 12 characters");
  }
  const confirm = await promptHidden("Confirm password (hidden):       ");
  if (confirm !== password) {
    fail("passwords do not match");
  }

  const passwordHash = await hashPassword(password);

  const db = openRoomixDatabase();
  try {
    // We reuse the existing QA tenant so the operator immediately sees
    // the seeded properties. SUPER_ADMIN_ROOMIX role grants console
    // access globally; property access rows are kept for parity with
    // the seed.
    const tenantId = "tenant-roomix-qa";
    const orgId = "org-roomix-qa";
    const userId = `user-roomix-console-${crypto.randomBytes(6).toString("hex")}`;

    // Pull existing properties for this tenant so we can scope access
    // rows. If there are none yet, the SUPER_ADMIN_ROOMIX role still
    // grants global visibility via isRoomixInternalStaff().
    const properties = db
      .prepare(`SELECT id, organization_id, workspace_id FROM properties WHERE tenant_id = ? AND status != 'deleted'`)
      .all(tenantId) as Array<{ id: string; organization_id: string; workspace_id: string }>;

    const existing = db
      .prepare(`SELECT id FROM users WHERE tenant_id = ? AND email = ?`)
      .get(tenantId, safeEmail) as { id: string } | undefined;

    const finalUserId = existing?.id || userId;

    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, email) DO UPDATE SET
         name = excluded.name,
         password_hash = excluded.password_hash,
         security_role = excluded.security_role,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    ).run(
      finalUserId,
      tenantId,
      safeEmail,
      name,
      passwordHash,
      "SUPER_ADMIN_ROOMIX",
      "active",
      1,
      now(),
      now(),
    );

    for (const prop of properties) {
      db.prepare(
        `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, property_id) DO UPDATE SET
           role = excluded.role,
           status = excluded.status,
           updated_at = excluded.updated_at`,
      ).run(
        `access-${finalUserId}-${prop.id}`,
        tenantId,
        prop.organization_id || orgId,
        prop.id,
        finalUserId,
        "SUPER_ADMIN_ROOMIX",
        "[]",
        "active",
        now(),
        now(),
      );
    }

    db.prepare(
      `INSERT INTO audit_logs (id, tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `audit-${crypto.randomBytes(8).toString("hex")}`,
      tenantId,
      finalUserId,
      "SUPER_ADMIN_ROOMIX",
      existing ? "platform_console.account_updated" : "platform_console.account_created",
      "user",
      finalUserId,
      "info",
      JSON.stringify({
        emailDomain: safeEmail.split("@")[1],
        propertyCount: properties.length,
        viaCli: true,
      }),
      "cli",
      "console-account.ts",
      now(),
    );

    log(`✓ ${safeEmail} ready · role SUPER_ADMIN_ROOMIX · ${properties.length} property access row(s)`);
    log(`  Log in at http://localhost:5174 with the password you just set.`);
  } finally {
    db.close();
  }
}

async function cmdInvite(email: string) {
  const safeEmail = validateEmail(email);
  const { openRoomixDatabase } = await import("../server/db/database.ts");

  const db = openRoomixDatabase();
  try {
    const tenantId = "tenant-roomix-qa";
    const userId = `user-roomix-console-invite-${crypto.randomBytes(6).toString("hex")}`;
    const existing = db
      .prepare(`SELECT id, status, password_hash FROM users WHERE tenant_id = ? AND email = ?`)
      .get(tenantId, safeEmail) as { id: string; status: string; password_hash: string } | undefined;

    if (existing && existing.status === "active" && existing.password_hash !== "pending") {
      log(`⚠ ${safeEmail} já é operador ativo. Use 'disable' antes de reconvidar, ou 'upsert' para trocar a senha agora.`);
      return;
    }

    const finalUserId = existing?.id || userId;
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, 'invited', 1, ?, ?)
       ON CONFLICT(tenant_id, email) DO UPDATE SET
         password_hash = 'pending',
         security_role = excluded.security_role,
         status = 'invited',
         updated_at = excluded.updated_at`,
    ).run(
      finalUserId,
      tenantId,
      safeEmail,
      safeEmail.split("@")[0].replace(/[._-]+/g, " "),
      "SUPER_ADMIN_ROOMIX",
      now(),
      now(),
    );

    db.prepare(
      `INSERT INTO audit_logs (id, tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      `audit-${crypto.randomBytes(8).toString("hex")}`,
      tenantId,
      finalUserId,
      "SUPER_ADMIN_ROOMIX",
      "platform_console.invite_created",
      "user",
      finalUserId,
      "info",
      JSON.stringify({ emailDomain: safeEmail.split("@")[1], viaCli: true }),
      "cli",
      "console-account.ts",
      now(),
    );

    log(`✓ ${safeEmail} convidado · status 'invited' · senha pendente`);
    log(`  Abra http://localhost:5174 → "Primeiro acesso" → digite o e-mail e defina a senha.`);
  } finally {
    db.close();
  }
}

async function cmdPending() {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const db = openRoomixDatabase();
  try {
    const rows = db
      .prepare(
        `SELECT email, name, updated_at
         FROM users
         WHERE status = 'invited' AND password_hash = 'pending'
         ORDER BY updated_at DESC`,
      )
      .all() as Array<{ email: string; name: string; updated_at: string }>;
    if (rows.length === 0) {
      log("nenhum convite pendente — todo mundo já fez o primeiro acesso");
      return;
    }
    log(`${rows.length} convite(s) aguardando primeiro acesso:`);
    for (const row of rows) {
      console.log(`  · ${row.email.padEnd(40)} ${row.name}`);
    }
  } finally {
    db.close();
  }
}

async function cmdList() {
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const db = openRoomixDatabase();
  try {
    const rows = db
      .prepare(
        `SELECT email, name, security_role, status, updated_at
         FROM users
         WHERE security_role IN ('SUPER_ADMIN_ROOMIX','SUPER_ADMIN','QA')
           AND status = 'active'
         ORDER BY updated_at DESC`,
      )
      .all() as Array<{ email: string; name: string; security_role: string; status: string; updated_at: string }>;
    if (rows.length === 0) {
      log("no platform console operators registered yet — run `upsert <email>` first");
      return;
    }
    log(`${rows.length} platform console operator(s):`);
    for (const row of rows) {
      console.log(`  · ${row.email.padEnd(40)} ${row.security_role.padEnd(20)} ${row.name}`);
    }
  } finally {
    db.close();
  }
}

async function cmdDisable(email: string) {
  const safeEmail = validateEmail(email);
  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const db = openRoomixDatabase();
  try {
    const result = db
      .prepare(
        `UPDATE users SET status = 'inactive', session_version = session_version + 1, updated_at = ?
         WHERE email = ? AND security_role IN ('SUPER_ADMIN_ROOMIX','SUPER_ADMIN','QA')`,
      )
      .run(now(), safeEmail);
    if (result.changes === 0) {
      log(`no console operator matches ${safeEmail}`);
      return;
    }
    log(`✓ ${safeEmail} disabled (existing sessions revoked)`);
  } finally {
    db.close();
  }
}

// ---- Entrypoint ----------------------------------------------------------

async function main() {
  const [, , command, ...rest] = process.argv;
  if (!command) {
    console.log(
      [
        "Roomix Platform Console — operator account CLI",
        "",
        "Commands:",
        "  npm run console:account -- upsert <email>     Create or update an operator (prompts for name + password)",
        "  npm run console:account -- invite <email>     Pre-validate email; operator picks password via 'Primeiro acesso'",
        "  npm run console:account -- pending            List invites awaiting first access",
        "  npm run console:account -- list               Show active console operators",
        "  npm run console:account -- disable <email>    Deactivate an operator and revoke their sessions",
        "",
        "Passwords are typed interactively; they never appear in argv, history, or logs.",
      ].join("\n"),
    );
    return;
  }

  switch (command) {
    case "upsert":
      if (!rest[0]) fail("usage: upsert <email>");
      await cmdUpsert(rest[0]);
      break;
    case "invite":
      if (!rest[0]) fail("usage: invite <email>");
      await cmdInvite(rest[0]);
      break;
    case "pending":
      await cmdPending();
      break;
    case "list":
      await cmdList();
      break;
    case "disable":
      if (!rest[0]) fail("usage: disable <email>");
      await cmdDisable(rest[0]);
      break;
    default:
      fail(`unknown command: ${command}`);
  }
}

main().catch((err) => {
  if (err instanceof Error && err.message === "aborted") {
    console.error("\n[console:account] aborted");
    process.exitCode = 130;
    return;
  }
  console.error("[console:account] failed:", err);
  process.exitCode = 1;
});
