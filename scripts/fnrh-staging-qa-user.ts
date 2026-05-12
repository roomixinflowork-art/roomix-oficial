import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { stdin, stderr } from "node:process";
import { Pool } from "pg";

const QA_EMAIL = "fnrh.qa@roomix.test";
const QA_USER_ID = "user-roomix-fnrh-qa";
const QA_ACCESS_ID = "access-fnrh-qa-alpha";
const QA_PROPERTY_ID = "prop-qa-alpha";
const QA_ROLE = "PROPERTY_ADMIN";
const DEFAULT_APP_URL = "https://roomix-oficial-production.up.railway.app";

type CliOptions = {
  validateOnline: boolean;
  generatePassword: boolean;
  copyPasswordToClipboard: boolean;
};

const parseOptions = (): CliOptions => {
  const args = new Set(process.argv.slice(2));
  const enabled = (value?: string) => /^(1|true|yes)$/i.test(value || "");
  return {
    validateOnline: args.has("--validate-online") || enabled(process.env.FNRH_QA_VALIDATE_ONLINE),
    generatePassword: args.has("--generate-password") || enabled(process.env.FNRH_QA_GENERATE_PASSWORD),
    copyPasswordToClipboard:
      args.has("--copy-password-to-clipboard") || enabled(process.env.FNRH_QA_COPY_PASSWORD_TO_CLIPBOARD),
  };
};

const randomId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

const makeScryptHash = (password: string) => {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
};

const getDatabaseUrl = () =>
  process.env.DATABASE_PUBLIC_URL ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  "";

const getPool = () => {
  const connectionString = getDatabaseUrl();
  if (!connectionString || !connectionString.startsWith("postgres")) {
    throw new Error("DATABASE_PUBLIC_URL or DATABASE_URL must be set to a PostgreSQL URL.");
  }
  const hostname = new URL(connectionString).hostname;
  const ssl =
    hostname === "localhost" || hostname === "127.0.0.1"
      ? false
      : { rejectUnauthorized: false };
  return new Pool({ connectionString, ssl });
};

const generatePassword = () => `Rmxf_${crypto.randomBytes(24).toString("base64url")}`;

const getQaCpfForMaskingCheck = () => ["123", "456", "789", "09"].join("");

const copyToClipboard = (value: string) => {
  if (process.platform === "win32") {
    const result = spawnSync(
      "powershell",
      ["-NoProfile", "-Command", "$input | Set-Clipboard"],
      { input: value, encoding: "utf8" },
    );
    return result.status === 0;
  }
  const command = process.platform === "darwin" ? "pbcopy" : "xclip";
  const args = process.platform === "darwin" ? [] : ["-selection", "clipboard"];
  const result = spawnSync(command, args, { input: value, encoding: "utf8" });
  return result.status === 0;
};

const promptHidden = async (prompt: string) => {
  if (!stdin.isTTY) {
    throw new Error("FNRH_QA_PASSWORD is required when no TTY is available. Use --generate-password for one-time validation.");
  }
  stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  let password = "";
  try {
    for await (const chunk of stdin) {
      const text = String(chunk);
      for (const char of text) {
        if (char === "\u0003") {
          throw new Error("Password prompt cancelled.");
        }
        if (char === "\r" || char === "\n") {
          stderr.write("\n");
          return password;
        }
        if (char === "\b" || char === "\u007f") {
          password = password.slice(0, -1);
          continue;
        }
        password += char;
      }
    }
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
  }
  return password;
};

const resolvePassword = async (options: CliOptions) => {
  const envPassword = process.env.FNRH_QA_PASSWORD || "";
  if (envPassword) {
    return { password: envPassword, source: "env" as const, copied: false };
  }
  if (options.generatePassword) {
    const password = generatePassword();
    const copied = options.copyPasswordToClipboard ? copyToClipboard(password) : false;
    return { password, source: "generated" as const, copied };
  }
  const password = await promptHidden("FNRH QA staging password: ");
  return { password, source: "prompt" as const, copied: false };
};

const upsertQaUser = async (pool: Pool, passwordHash: string) => {
  const property = await pool.query<{
    id: string;
    tenant_id: string;
    organization_id: string;
  }>(
    `SELECT id, tenant_id, organization_id
       FROM properties
      WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
      LIMIT 1`,
    [QA_PROPERTY_ID],
  );
  if (property.rowCount !== 1) {
    throw new Error(`QA property ${QA_PROPERTY_ID} was not found or is inactive.`);
  }
  const scope = property.rows[0];
  await pool.query("BEGIN");
  try {
    await pool.query(
      `INSERT INTO users (id, tenant_id, email, name, password_hash, security_role, status, session_version, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'active', 1, now(), now())
       ON CONFLICT (tenant_id, email) DO UPDATE SET
         name = excluded.name,
         password_hash = excluded.password_hash,
         security_role = excluded.security_role,
         status = 'active',
         deleted_at = NULL,
         session_version = users.session_version + 1,
         updated_at = now()`,
      [QA_USER_ID, scope.tenant_id, QA_EMAIL, "FNRH QA Staging", passwordHash, QA_ROLE],
    );
    await pool.query(
      `INSERT INTO user_property_access (id, tenant_id, organization_id, property_id, user_id, role, permissions_json, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, '[]'::jsonb, 'active', now(), now())
       ON CONFLICT (user_id, property_id) DO UPDATE SET
         role = excluded.role,
         permissions_json = excluded.permissions_json,
         status = 'active',
         deleted_at = NULL,
         updated_at = now()`,
      [QA_ACCESS_ID, scope.tenant_id, scope.organization_id, scope.id, QA_USER_ID, QA_ROLE],
    );
    await pool.query("COMMIT");
    return scope;
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
};

const requestJson = async (url: string, init: RequestInit = {}) => {
  const response = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  let body: any = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { response, body };
};

const validateOnline = async (password: string) => {
  const appUrl = (process.env.FNRH_STAGING_APP_URL || process.env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, "");
  const login = await requestJson(`${appUrl}/api/auth/login`, {
    method: "POST",
    body: JSON.stringify({ email: QA_EMAIL, password }),
  });
  const cookie = login.response.headers.get("set-cookie")?.split(";")[0] || "";
  if (!login.response.ok || !cookie) {
    throw new Error(`Online login failed with status ${login.response.status}.`);
  }

  const authenticated = (path: string, init: RequestInit = {}) =>
    requestJson(`${appUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        cookie,
      },
    });

  const me = await authenticated("/api/auth/me");
  const initialSettings = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/settings`);
  const dummyApiKey = `fnrh_sandbox_dummy_${crypto.randomBytes(12).toString("hex")}`;
  const dummyCpf = getQaCpfForMaskingCheck();
  const patchSettings = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/settings`, {
    method: "PATCH",
    body: JSON.stringify({
      enabled: true,
      environment: "sandbox",
      cadasturStatus: "regular",
      cadasturNumber: "QA-FNRH-STAGING",
      fnrhResponsibleName: "Responsavel QA FNRH",
      fnrhResponsibleCpf: dummyCpf,
      apiKey: dummyApiKey,
      apiVersion: "v1",
    }),
  });
  const settings = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/settings`);
  const connection = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/test-connection`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  const logs = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/logs`);
  const productionBlocked = await authenticated(`/api/properties/${QA_PROPERTY_ID}/fnrh/settings`, {
    method: "PATCH",
    body: JSON.stringify({ enabled: true, environment: "production" }),
  });

  const settingsText = JSON.stringify(settings.body?.settings || {});
  const logsText = JSON.stringify(logs.body?.logs || []);
  const hasApiKeyLeak =
    Object.prototype.hasOwnProperty.call(settings.body?.settings || {}, "apiKey") ||
    Object.prototype.hasOwnProperty.call(settings.body?.settings || {}, "api_key") ||
    settingsText.includes(dummyApiKey);
  const cpfMasked =
    typeof settings.body?.settings?.fnrhResponsibleCpfMasked === "string" &&
    !settingsText.includes(dummyCpf) &&
    /[*x]/i.test(settings.body.settings.fnrhResponsibleCpfMasked);
  const logsSanitized = !logsText.includes(dummyApiKey) && !logsText.includes(dummyCpf);

  return {
    loginStatus: login.response.status,
    meStatus: me.response.status,
    meEmail: me.body?.user?.email,
    meRole: me.body?.user?.securityRole,
    initialSettingsStatus: initialSettings.response.status,
    patchSettingsStatus: patchSettings.response.status,
    getSettingsStatus: settings.response.status,
    hasApiKey: settings.body?.settings?.hasApiKey === true,
    apiKeyReturned: hasApiKeyLeak,
    cpfMasked,
    testConnectionStatus: connection.response.status,
    testConnectionDryRun: connection.body?.result?.dryRun === true,
    testConnectionEnvironment: connection.body?.result?.environment || null,
    logsStatus: logs.response.status,
    logsSanitized,
    productionBlockedStatus: productionBlocked.response.status,
    productionBlockedCode: productionBlocked.body?.code || productionBlocked.body?.error || null,
  };
};

const assertOnlineSummary = (summary: Awaited<ReturnType<typeof validateOnline>>) => {
  const failures = [
    summary.loginStatus !== 200 ? "login" : null,
    summary.meStatus !== 200 || summary.meEmail !== QA_EMAIL ? "auth/me" : null,
    summary.initialSettingsStatus !== 200 ? "initial settings" : null,
    summary.patchSettingsStatus !== 200 ? "patch settings" : null,
    summary.getSettingsStatus !== 200 ? "get settings" : null,
    !summary.hasApiKey || summary.apiKeyReturned ? "api key masking" : null,
    !summary.cpfMasked ? "cpf masking" : null,
    summary.testConnectionStatus !== 200 || !summary.testConnectionDryRun ? "test connection dry-run" : null,
    summary.logsStatus !== 200 || !summary.logsSanitized ? "sanitized logs" : null,
    summary.productionBlockedStatus !== 403 || summary.productionBlockedCode !== "FNRH_PRODUCTION_BLOCKED"
      ? "production block"
      : null,
  ].filter(Boolean);
  if (failures.length) {
    throw new Error(`Online validation failed: ${failures.join(", ")}`);
  }
};

const main = async () => {
  const options = parseOptions();
  const password = await resolvePassword(options);
  if (password.password.length < 16) {
    throw new Error("FNRH QA password must have at least 16 characters.");
  }
  const pool = getPool();
  try {
    const passwordHash = makeScryptHash(password.password);
    const scope = await upsertQaUser(pool, passwordHash);
    const summary: Record<string, unknown> = {
      email: QA_EMAIL,
      propertyId: scope.id,
      role: QA_ROLE,
      passwordSource: password.source,
      passwordPrinted: false,
      passwordCopiedToClipboard: password.copied,
      hashStoredOnly: true,
      onlineValidation: "not_requested",
    };
    if (options.validateOnline) {
      const onlineSummary = await validateOnline(password.password);
      assertOnlineSummary(onlineSummary);
      summary.onlineValidation = onlineSummary;
    }
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end();
  }
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Unknown FNRH QA staging error.");
  process.exit(1);
});
