import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const commandExists = (command: string) => {
  const probe = process.platform === "win32" ? "where.exe" : "which";
  return spawnSync(probe, [command], { encoding: "utf8" }).status === 0;
};

type Check = {
  name: string;
  status: "pass" | "warn" | "fail";
  detail: string;
};

const checks: Check[] = [];

const add = (check: Check) => checks.push(check);

const hasFile = (relativePath: string) => fs.existsSync(path.join(repoRoot, relativePath));

const fileIncludes = (relativePath: string, needle: string) => {
  const filePath = path.join(repoRoot, relativePath);
  if (!fs.existsSync(filePath)) return false;
  return fs.readFileSync(filePath, "utf8").includes(needle);
};

const checkLocalPort = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const done = (value: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(700);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });

const gitTrackedBackups = () => {
  const result = spawnSync("git", ["ls-files"], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .filter((file) => /(^tmp\/backups\/|\.dump$|\.backup$|\.sql\.gz$)/i.test(file));
};

const run = async () => {
  add({
    name: "drp_doc",
    status: hasFile("docs/BACKUP_AND_DRP.md") ? "pass" : "fail",
    detail: "docs/BACKUP_AND_DRP.md exists",
  });

  for (const script of [
    "scripts/db-backup-postgres.ts",
    "scripts/db-restore-drill.ts",
    "scripts/db-restore-validate.ts",
  ]) {
    add({
      name: script,
      status: hasFile(script) ? "pass" : "fail",
      detail: `${script} exists`,
    });
  }

  for (const pattern of ["tmp/backups/", "*.dump", "*.sql.gz", "*.backup"]) {
    add({
      name: `gitignore:${pattern}`,
      status: fileIncludes(".gitignore", pattern) ? "pass" : "fail",
      detail: `${pattern} is ignored`,
    });
  }

  for (const scriptName of ["db:backup:pg", "db:restore:dry-run", "db:restore:validate", "drp:check"]) {
    add({
      name: `package:${scriptName}`,
      status: fileIncludes("package.json", `"${scriptName}"`) ? "pass" : "fail",
      detail: `${scriptName} package alias exists`,
    });
  }

  for (const command of ["pg_dump", "pg_restore", "psql"]) {
    add({
      name: `tool:${command}`,
      status: commandExists(command) ? "pass" : "warn",
      detail: `${command} ${commandExists(command) ? "available" : "not found on PATH"}`,
    });
  }

  const localPostgres = await checkLocalPort(5433);
  add({
    name: "local_postgres_5433",
    status: localPostgres ? "pass" : "warn",
    detail: localPostgres ? "127.0.0.1:5433 is listening" : "127.0.0.1:5433 is not listening",
  });

  const trackedBackups = gitTrackedBackups();
  add({
    name: "tracked_backup_files",
    status: trackedBackups.length === 0 ? "pass" : "fail",
    detail: trackedBackups.length === 0 ? "no tracked backup artifacts" : trackedBackups.join(","),
  });

  for (const check of checks) {
    console.log(`[drp:check] ${check.status.toUpperCase()} ${check.name} - ${check.detail}`);
  }

  const failures = checks.filter((check) => check.status === "fail");
  const warnings = checks.filter((check) => check.status === "warn");
  console.log(`[drp:check] summary pass=${checks.length - failures.length - warnings.length} warn=${warnings.length} fail=${failures.length}`);

  if (failures.length) process.exitCode = 1;
};

run();
