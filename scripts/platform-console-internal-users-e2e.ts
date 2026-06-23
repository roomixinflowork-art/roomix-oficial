import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

process.env.NODE_ENV = "test";
process.env.ROOMIX_DATABASE_PROVIDER = "sqlite";
process.env.ROOMIX_AUTH_SECRET = "roomix-platform-console-e2e-secret";
process.env.ROOMIX_LOGIN_RATE_LIMIT_MAX = "100";
process.env.ROOMIX_SENSITIVE_RATE_LIMIT_MAX = "1000";
delete process.env.OPENAI_API_KEY;
delete process.env.ROOMIX_OPENAI_API_KEY;

const requireFromHere = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");
const consoleRoot = process.env.ROOMIX_PLATFORM_CONSOLE_ROOT || path.resolve(root, "..", "roomix-platform-console");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roomix-console-e2e-"));
const databasePath = path.join(tempDir, "roomix.sqlite");
const seedPassword = "roomix-console-e2e-password";
const employeePassword = "roomix-Employee-E2E-123!";
const seedHashSalt = "roomix-console-e2e-salt";

process.env.DATABASE_URL = `file:${databasePath}`;
process.env.ROOMIX_AUTH_DEFAULT_PASSWORD_HASH = `scrypt:${seedHashSalt}:${crypto
  .scryptSync(seedPassword, seedHashSalt, 64)
  .toString("hex")}`;

type BrowserLike = {
  close(): Promise<void>;
  newContext(options?: Record<string, unknown>): Promise<{
    close(): Promise<void>;
    newPage(): Promise<PageLike>;
    request: {
      get(url: string, options?: Record<string, unknown>): Promise<{ status(): number; json(): Promise<unknown> }>;
    };
  }>;
};

type PageLike = {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  waitForLoadState(state?: string): Promise<unknown>;
  getByLabel(text: string | RegExp): LocatorLike;
  getByRole(role: string, options?: Record<string, unknown>): LocatorLike;
  getByPlaceholder(text: string | RegExp): LocatorLike;
  getByText(text: string | RegExp, options?: Record<string, unknown>): LocatorLike;
  locator(selector: string, options?: Record<string, unknown>): LocatorLike;
};

type LocatorLike = {
  fill(value: string): Promise<unknown>;
  click(options?: Record<string, unknown>): Promise<unknown>;
  selectOption(value: string): Promise<unknown>;
  waitFor(options?: Record<string, unknown>): Promise<unknown>;
  textContent(): Promise<string | null>;
  getByRole(role: string, options?: Record<string, unknown>): LocatorLike;
  getByPlaceholder(text: string | RegExp): LocatorLike;
  getByText(text: string | RegExp, options?: Record<string, unknown>): LocatorLike;
  locator(selector: string, options?: Record<string, unknown>): LocatorLike;
  filter(options?: Record<string, unknown>): LocatorLike;
  nth(index: number): LocatorLike;
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const getFreePort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
};

const waitForHttp = async (url: string, child: ChildProcessWithoutNullStreams, output: string[], label: string) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`${label} exited early (${child.exitCode}): ${output.join("\n")}`);
    try {
      const response = await fetch(url);
      if (response.status < 500) return;
    } catch {
      // keep waiting
    }
    await delay(250);
  }
  throw new Error(`${label} did not become ready: ${output.join("\n")}`);
};

const stopChild = async (child: ChildProcessWithoutNullStreams | null) => {
  if (!child || child.exitCode !== null) return;
  const waitForExit = () => new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  const exited = await Promise.race([waitForExit().then(() => true), delay(5_000).then(() => false)]);
  if (!exited && child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([waitForExit(), delay(2_000)]);
  }
  await delay(250);
};

const removeTempDir = async (dir: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 5) {
        console.warn(`[platform-console:e2e] Could not remove temp dir ${dir}: ${error instanceof Error ? error.message : "unknown"}`);
        return;
      }
      await delay(250 * (attempt + 1));
    }
  }
};

const loadPlaywright = () => {
  const candidates = [
    process.env.ROOMIX_PLAYWRIGHT_MODULE,
    "playwright",
    "C:\\Users\\ADM\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules\\.pnpm\\playwright@1.60.0\\node_modules\\playwright",
    "C:\\Users\\ADM\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules\\playwright",
  ].filter(Boolean) as string[];
  const errors: string[] = [];
  for (const candidate of candidates) {
    try {
      return requireFromHere(candidate) as { chromium: { launch(options?: Record<string, unknown>): Promise<BrowserLike> } };
    } catch (error) {
      errors.push(`${candidate}: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }
  throw new Error(`Playwright module not found. Tried:\n${errors.join("\n")}`);
};

const loginConsole = async (page: PageLike, consoleBaseUrl: string, email: string, password: string) => {
  await page.goto(consoleBaseUrl, { waitUntil: "domcontentloaded" });
  await page.getByLabel("E-mail Roomix").fill(email);
  await page.getByLabel(/^Senha$/).fill(password);
  await page.getByRole("button", { name: /Entrar no Console/i }).click();
  await page.getByRole("button", { name: /Configurações Internas/i }).waitFor({ timeout: 20_000 });
};

let saasProcess: ChildProcessWithoutNullStreams | null = null;
let consoleProcess: ChildProcessWithoutNullStreams | null = null;
let browser: BrowserLike | null = null;

try {
  if (!fs.existsSync(consoleRoot)) {
    throw new Error(`Platform Console repo not found: ${consoleRoot}`);
  }

  const { openRoomixDatabase } = await import("../server/db/database.ts");
  const { seedQaFoundation } = await import("./db-seed.ts");
  const db = openRoomixDatabase();
  try {
    seedQaFoundation(db);
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE users
       SET account_type = 'OWNER', security_role = 'SUPER_ADMIN_ROOMIX', status = 'active', updated_at = ?
       WHERE email = 'owner@roomix.test'`,
    ).run(now);
    db.prepare(
      `UPDATE users
       SET account_type = 'SUPER_ADMIN', security_role = 'SUPER_ADMIN_ROOMIX', status = 'active', updated_at = ?
       WHERE email = 'superadmin@roomix.test'`,
    ).run(now);
  } finally {
    db.close();
  }

  const saasPort = await getFreePort();
  const consolePort = await getFreePort();
  const saasBaseUrl = `http://127.0.0.1:${saasPort}`;
  const consoleBaseUrl = `http://127.0.0.1:${consolePort}`;
  const tsxCli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const viteCli = path.join(consoleRoot, "node_modules", "vite", "bin", "vite.js");
  const saasOutput: string[] = [];
  const consoleOutput: string[] = [];

  saasProcess = spawn(process.execPath, [tsxCli, "server.ts"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(saasPort),
      APP_PORT: String(saasPort),
      DATABASE_URL: `file:${databasePath}`,
      ROOMIX_DATABASE_PROVIDER: "sqlite",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  saasProcess.stdout.on("data", (chunk) => saasOutput.push(String(chunk)));
  saasProcess.stderr.on("data", (chunk) => saasOutput.push(String(chunk)));
  await waitForHttp(`${saasBaseUrl}/api/health`, saasProcess, saasOutput, "SaaS");

  consoleProcess = spawn(process.execPath, [viteCli, "--host", "127.0.0.1", "--port", String(consolePort)], {
    cwd: consoleRoot,
    env: {
      ...process.env,
      VITE_ROOMIX_API_BASE: saasBaseUrl,
      VITE_PLATFORM_CONSOLE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  consoleProcess.stdout.on("data", (chunk) => consoleOutput.push(String(chunk)));
  consoleProcess.stderr.on("data", (chunk) => consoleOutput.push(String(chunk)));
  await waitForHttp(consoleBaseUrl, consoleProcess, consoleOutput, "Platform Console");

  const { chromium } = loadPlaywright();
  browser = await chromium.launch({ headless: true });
  const ownerContext = await browser.newContext({ baseURL: consoleBaseUrl });
  const ownerPage = await ownerContext.newPage();

  await loginConsole(ownerPage, consoleBaseUrl, "owner@roomix.test", seedPassword);
  await ownerPage.getByRole("button", { name: /Configurações Internas/i }).click();
  await ownerPage.getByText("Usuários internos").waitFor({ timeout: 20_000 });

  const employeeEmail = `employee-e2e-${Date.now()}@roomix.test`;
  await ownerPage.getByPlaceholder("email@roomix.com.br").fill(employeeEmail);
  await ownerPage.getByPlaceholder("Nome").fill("Funcionario E2E");
  await ownerPage.getByPlaceholder("IDs de propriedades para funcionário").fill("prop-qa-alpha");
  await ownerPage.getByPlaceholder("Justificativa").fill("e2e create employee");
  await ownerPage.getByRole("button", { name: /^Convidar$/ }).click();
  await ownerPage.locator("tr", { hasText: employeeEmail }).waitFor({ timeout: 20_000 });

  const employeeContext = await browser.newContext({ baseURL: consoleBaseUrl });
  const employeePage = await employeeContext.newPage();
  await employeePage.goto(consoleBaseUrl, { waitUntil: "domcontentloaded" });
  await employeePage.getByRole("button", { name: /Primeiro acesso/i }).click();
  await employeePage.getByLabel("E-mail Roomix").fill(employeeEmail);
  await employeePage.getByLabel("Nome para exibição (opcional)").fill("Funcionario E2E");
  await employeePage.getByLabel(/Nova senha/).fill(employeePassword);
  await employeePage.getByLabel("Confirme a senha").fill(employeePassword);
  await employeePage.getByRole("button", { name: /Criar acesso e entrar/i }).click();
  await employeePage.getByText(/Acesso restrito|SUPERADMIN_REQUIRED/i).waitFor({ timeout: 20_000 });

  const employeeMe = await employeeContext.request.get(`${consoleBaseUrl}/api/auth/me`);
  assert.equal(employeeMe.status(), 200, "employee first-access session must be active before suspension");
  const employeeMeJson = (await employeeMe.json()) as {
    user: { accountType: string; commercialGatesApply: boolean; propertyIds: string[] };
  };
  assert.equal(employeeMeJson.user.accountType, "EMPLOYEE");
  assert.equal(employeeMeJson.user.commercialGatesApply, false);
  assert.deepEqual(employeeMeJson.user.propertyIds, ["prop-qa-alpha"]);

  await ownerPage.getByRole("button", { name: /Atualizar/i }).nth(0).click();
  await ownerPage.locator("tr", { hasText: employeeEmail }).getByRole("button", { name: /Suspender/i }).waitFor({
    timeout: 20_000,
  });
  const row = ownerPage.locator("tr", { hasText: employeeEmail });
  await row.getByRole("button", { name: /Suspender/i }).click();
  await ownerPage.locator("textarea").fill("e2e suspension");
  await ownerPage.getByRole("button", { name: /Confirmar/i }).click();
  await row.getByText("suspenso").waitFor({ timeout: 20_000 });
  const suspendedMe = await employeeContext.request.get(`${consoleBaseUrl}/api/auth/me`);
  assert.equal(suspendedMe.status(), 401, "suspended employee old session must be rejected");

  await row.getByRole("button", { name: /Reativar/i }).click();
  await ownerPage.getByRole("button", { name: /Confirmar/i }).click();
  await row.getByText("ativo").waitFor({ timeout: 20_000 });

  const employeeLoginContext = await browser.newContext({ baseURL: consoleBaseUrl });
  const employeeLoginPage = await employeeLoginContext.newPage();
  await employeeLoginPage.goto(consoleBaseUrl, { waitUntil: "domcontentloaded" });
  await employeeLoginPage.getByLabel("E-mail Roomix").fill(employeeEmail);
  await employeeLoginPage.getByLabel(/^Senha$/).fill(employeePassword);
  await employeeLoginPage.getByRole("button", { name: /Entrar no Console/i }).click();
  await employeeLoginPage.getByText(/Acesso restrito|SUPERADMIN_REQUIRED/i).waitFor({ timeout: 20_000 });

  await row.getByRole("button", { name: /Editar/i }).click();
  await ownerPage.locator(".notice").filter({ hasText: `Editar Funcionario E2E` }).locator("select").nth(1).selectOption("MANAGER");
  await ownerPage.locator(".notice").filter({ hasText: `Editar Funcionario E2E` }).getByPlaceholder("Justificativa").fill("e2e role change");
  await ownerPage.getByRole("button", { name: /Salvar/i }).click();
  await row.getByText("Gerente").waitFor({ timeout: 20_000 });
  const roleChangedMe = await employeeLoginContext.request.get(`${consoleBaseUrl}/api/auth/me`);
  assert.equal(roleChangedMe.status(), 401, "employee old session after role change must be rejected");

  await row.getByRole("button", { name: /Revogar/i }).click();
  await ownerPage.locator("textarea").fill("e2e revoke");
  await ownerPage.getByRole("button", { name: /Confirmar/i }).click();
  await row.getByText("revogado").waitFor({ timeout: 20_000 });

  await row.getByRole("button", { name: /Auditoria/i }).click();
  await ownerPage.getByText(/sessões invalidadas/i).nth(0).waitFor({ timeout: 20_000 });

  await employeeContext.close();
  await employeeLoginContext.close();
  await ownerContext.close();
  await browser.close();
  browser = null;
  await stopChild(consoleProcess);
  consoleProcess = null;
  await stopChild(saasProcess);
  saasProcess = null;

  console.log("[platform-console:e2e] ✓ owner manages internal employee through real Console UI");
  console.log("[platform-console:e2e] ✓ first access uses browser flow and preserves employee SaaS entitlement");
  console.log("[platform-console:e2e] ✓ suspension/role-change/revocation invalidate old browser sessions");
  console.log("[platform-console:e2e] ✓ audit history renders session invalidation evidence");
} catch (error) {
  console.error("[platform-console:e2e] failed:", error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await stopChild(consoleProcess);
  await stopChild(saasProcess);
  await removeTempDir(tempDir);
}
