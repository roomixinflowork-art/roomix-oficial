import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appPath = path.resolve(__dirname, "../src/App.tsx");
const appSource = fs.readFileSync(appPath, "utf8");

const dashboardStart = appSource.indexOf("const Dashboard = ({");
const dashboardEnd = appSource.indexOf("const OperationalPulse =", dashboardStart);

assert(dashboardStart >= 0, "Dashboard component must exist.");
assert(dashboardEnd > dashboardStart, "OperationalPulse marker must follow Dashboard.");

const dashboardSource = appSource.slice(dashboardStart, dashboardEnd);

assert(
  dashboardSource.includes("reportsFetchPulse(property.id, todayIso)"),
  "Dashboard should use the tenant/property-scoped backend operational pulse when entitled.",
);
assert(
  dashboardSource.includes("reportsCanUseOperationalPulseForPlan"),
  "Dashboard should respect operational pulse plan gating before fetching.",
);
assert(
  !dashboardSource.includes("+2.4%") && !dashboardSource.includes("+12%"),
  "Dashboard must not render hardcoded trend percentages.",
);
assert(
  !dashboardSource.includes("dashboard.demoDataMode"),
  "Dashboard footer must not label real property data as demo mode.",
);
assert(
  !dashboardSource.includes(">Booking.com<") &&
    !dashboardSource.includes(">Airbnb<") &&
    !dashboardSource.includes(">Expedia<"),
  "Dashboard channel summary must not hardcode OTA channels.",
);
assert(
  !/rounded-\[(32|40)px\]/.test(dashboardSource),
  "Dashboard card radius should stay restrained.",
);
assert(
  dashboardSource.includes("property.channelEntitlements?.selectedChannels"),
  "Dashboard channel summary should be derived from property channel entitlements.",
);

console.log("dashboard-real-data-smoke: ok");
