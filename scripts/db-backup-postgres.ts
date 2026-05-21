import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backupDir = path.resolve(process.cwd(), "tmp", "backups");

const isTruthy = (value: string | undefined) =>
  ["1", "true", "yes", "y"].includes((value || "").trim().toLowerCase());

const isDryRun = () => process.argv.includes("--dry-run") || isTruthy(process.env.ROOMIX_DRP_DRY_RUN);

const commandExists = (command: string) => {
  const probe = process.platform === "win32" ? "where.exe" : "which";
  return spawnSync(probe, [command], { encoding: "utf8" }).status === 0;
};

const timestampForFilename = () => new Date().toISOString().replace(/[:.]/g, "-");

const ensureBackupDir = () => {
  fs.mkdirSync(backupDir, { recursive: true });
  return backupDir;
};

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

const requirePostgresUrl = (databaseUrl: string | undefined) => {
  if (!databaseUrl?.trim()) throw new Error("DATABASE_URL must be set to a PostgreSQL URL.");
  if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("DATABASE_URL must start with postgres:// or postgresql://.");
  }
  return new URL(databaseUrl);
};

const buildPgEnvironment = (databaseUrl: string) => {
  const parsed = requirePostgresUrl(databaseUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL must include a database name.");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || "5432",
    PGDATABASE: database,
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
  };

  const sslMode = parsed.searchParams.get("sslmode") || process.env.PGSSLMODE;
  if (sslMode) env.PGSSLMODE = sslMode;
  return env;
};

const printErrorAndExit = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(sanitizeText(message));
  process.exitCode = 1;
};

const run = async () => {
  const databaseUrl = process.env.DATABASE_URL;
  const dryRun = isDryRun();
  const confirmed = isTruthy(process.env.ROOMIX_DRP_CONFIRM);
  const allowProductionBackup = isTruthy(process.env.ROOMIX_DRP_ALLOW_PRODUCTION_BACKUP);

  if (!dryRun && !confirmed) {
    throw new Error("Refusing backup without ROOMIX_DRP_CONFIRM=true.");
  }

  if (!dryRun && process.env.NODE_ENV === "production" && !allowProductionBackup) {
    throw new Error(
      "Refusing backup with NODE_ENV=production without ROOMIX_DRP_ALLOW_PRODUCTION_BACKUP=true.",
    );
  }

  const outputDir = ensureBackupDir();
  const outputFile = path.join(outputDir, `roomix-postgres-${timestampForFilename()}.dump`);
  const pgDumpAvailable = commandExists("pg_dump");
  const parsed = databaseUrl ? requirePostgresUrl(databaseUrl) : undefined;

  console.log(`[db:backup:pg] mode=${dryRun ? "dry-run" : "execute"}`);
  console.log(`[db:backup:pg] source=${databaseUrl ? maskDatabaseUrl(databaseUrl) : "unset"}`);
  console.log(`[db:backup:pg] host=${parsed?.hostname || "unset"}`);
  console.log(`[db:backup:pg] output=${path.relative(process.cwd(), outputFile)}`);
  console.log(`[db:backup:pg] pg_dump=${pgDumpAvailable ? "available" : "missing"}`);

  if (dryRun) {
    console.log("[db:backup:pg] dry-run complete; no dump was created.");
    return;
  }

  requirePostgresUrl(databaseUrl);

  if (!pgDumpAvailable) {
    throw new Error("pg_dump is not available on PATH. Install PostgreSQL client tools before backup.");
  }

  const child = spawn(
    "pg_dump",
    ["--format=custom", "--no-owner", "--no-privileges", "--file", outputFile],
    {
      env: buildPgEnvironment(databaseUrl || ""),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) return resolve();
      reject(new Error(`pg_dump failed with exit code ${code}: ${sanitizeText(stderr)}`));
    });
  });

  const stats = fs.statSync(outputFile);
  console.log(`[db:backup:pg] created=${path.relative(process.cwd(), outputFile)}`);
  console.log(`[db:backup:pg] size_bytes=${stats.size}`);
  console.log("[db:backup:pg] reminder=do not commit or upload this dump to unsafe storage.");
};

run().catch(printErrorAndExit);
