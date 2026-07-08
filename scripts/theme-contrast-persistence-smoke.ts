import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, "..");

const appSource = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
const cssSource = fs.readFileSync(path.join(root, "src", "index.css"), "utf8");
const repositorySource = fs.readFileSync(path.join(root, "server", "db", "inventoryRepository.ts"), "utf8");

assert(appSource.includes("PROPERTY_THEME_PREFERENCES_STORAGE_KEY"), "Theme mode must have a dedicated persisted client preference key.");
assert(appSource.includes('"roomix.propertyThemePreferences"'), "Theme preferences must be scoped outside the generic property cache.");
assert(appSource.includes("writeStoredPropertyThemePreference(next.id, nextThemeMode);"), "Changing theme mode must persist immediately by property.");
assert(appSource.includes("return applyStoredPropertyThemePreference(base);"), "Backend property normalization must reapply the stored theme preference.");
assert(appSource.includes("root.dataset.roomixTheme = resolvedTheme;"), "Theme effect must apply the resolved mode to the document root.");
assert(appSource.includes("root.style.colorScheme = resolvedTheme;"), "Theme effect must apply color-scheme for native controls.");
assert(appSource.includes('window.matchMedia("(prefers-color-scheme: dark)")'), "System theme mode must follow OS color preference.");
assert(appSource.includes("(import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV"), "Reservation map debug events must be dev-only in the frontend.");
assert(!repositorySource.includes("theme_mode"), "Theme persistence must not require a production schema migration.");

for (const selector of [
  ':root[data-roomix-theme="dark"] .text-red-700',
  ':root[data-roomix-theme="dark"] .text-amber-700',
  ':root[data-roomix-theme="dark"] .text-yellow-600',
  ':root[data-roomix-theme="dark"] .text-emerald-700',
  ':root[data-roomix-theme="dark"] .text-blue-700',
  ':root[data-roomix-theme="dark"] select',
  ':root[data-roomix-theme="dark"] select:focus-visible',
]) {
  assert(cssSource.includes(selector), `Dark theme CSS must cover ${selector}.`);
}

console.log("[theme:contrast:test] Theme persistence and dark contrast contracts passed.");
