import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backupDir = path.resolve(process.cwd(), "tmp", "backups");

const commandExists = (command: string) => {
  const probe = process.platform === "win32" ? "where.exe" : "which";
  return spawnSync(probe, [command], { encoding: "utf8" }).status === 0;
};

const getArgValue = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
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

const run = () => {
  const dumpPath = getArgValue("--dump");
  const pgRestoreAvailable = commandExists("pg_restore");

  console.log("[db:restore:dry-run] mode=dry-run");
  console.log("[db:restore:dry-run] destructive_restore=disabled");
  console.log(`[db:restore:dry-run] pg_restore=${pgRestoreAvailable ? "available" : "missing"}`);
  console.log(`[db:restore:dry-run] default_backup_dir=${path.relative(process.cwd(), backupDir)}`);

  if (!dumpPath) {
    console.log("[db:restore:dry-run] no --dump provided; printing restore drill checklist only.");
    console.log("[db:restore:dry-run] 1. Restore Railway backup/PITR into a new isolated Postgres service.");
    console.log("[db:restore:dry-run] 2. Do not point the live app at the restored database.");
    console.log("[db:restore:dry-run] 3. Set DATABASE_URL only in the validation shell.");
    console.log("[db:restore:dry-run] 4. Run ROOMIX_DRP_VALIDATE_CONFIRM=true npm run db:restore:validate.");
    console.log("[db:restore:dry-run] 5. Run npm run db:postgres:test only if the restored DB is disposable.");
    return;
  }

  const resolvedDump = path.resolve(process.cwd(), dumpPath);
  if (!fs.existsSync(resolvedDump)) {
    throw new Error(`Dump file does not exist: ${dumpPath}`);
  }

  if (!pgRestoreAvailable) {
    console.log("[db:restore:dry-run] dump exists, but pg_restore is missing; archive listing skipped.");
    return;
  }

  const result = spawnSync("pg_restore", ["--list", resolvedDump], {
    encoding: "utf8",
    windowsHide: true,
  });

  if (result.status !== 0) {
    throw new Error(`pg_restore --list failed: ${sanitizeText(result.stderr || result.stdout)}`);
  }

  const archiveItems = result.stdout.split(/\r?\n/).filter(Boolean).length;
  console.log(`[db:restore:dry-run] archive_items=${archiveItems}`);
  console.log("[db:restore:dry-run] archive listing succeeded; no database was modified.");
};

try {
  run();
} catch (error) {
  printErrorAndExit(error);
}
