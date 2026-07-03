import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appPath = path.resolve(__dirname, "../src/App.tsx");
const appSource = fs.readFileSync(appPath, "utf8");

const sidebarStart = appSource.indexOf("const Sidebar = ({");
const sidebarEnd = appSource.indexOf("const PropertyTagBadge =", sidebarStart);

assert(sidebarStart >= 0, "Sidebar component must exist.");
assert(sidebarEnd > sidebarStart, "PropertyTagBadge marker must follow Sidebar.");

const sidebarSource = appSource.slice(sidebarStart, sidebarEnd);
const planCardStart = sidebarSource.indexOf("{/* Upgrade Card */}");
const planCardSource = planCardStart >= 0
  ? sidebarSource.slice(planCardStart)
  : sidebarSource;

assert(
  sidebarSource.includes("configuredUnitCapacity"),
  "Sidebar plan card should derive capacity from property/account data.",
);
assert(
  sidebarSource.includes("getPlanIncludedUnits"),
  "Sidebar plan card should account for plan included units.",
);
assert(
  !sidebarSource.includes("/20"),
  "Sidebar plan card must not hardcode the inventory denominator.",
);
assert(
  !planCardSource.includes('t("common.actions")'),
  "Sidebar plan card CTA must be a specific action, not a generic Actions button.",
);
assert(
  sidebarSource.includes('setView(planActionTarget)'),
  "Sidebar plan card CTA should route to a concrete module.",
);

console.log("sidebar-plan-capacity-smoke: ok");
