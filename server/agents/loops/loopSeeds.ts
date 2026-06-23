// Roomix Agent Operational Loops — default seed definitions.
// Loops are seeded ENABLED with a daily cadence and their initial mode. The
// scheduler worker is still env-gated (OFF by default), so nothing auto-runs
// until ROOMIX_AGENT_LOOP_WORKER_ENABLED=true — but they are always runnable
// on demand ("Executar agora"). ensureSeeds is idempotent (ON CONFLICT DO
// NOTHING), so a restart never resets runtime state.

import type { LoopSeed } from "./loopTypes.ts";
import {
  ENGINEERING_REPORT_LOOP_ID,
  PROPERTY_OPS_LOOP_ID,
  SECURITY_COMPLIANCE_LOOP_ID,
  SYSTEM_READINESS_LOOP_ID,
} from "./loopExecutors.ts";

const DAILY = 24 * 60 * 60 * 1000;

export const OPERATIONAL_LOOP_SEEDS: LoopSeed[] = [
  {
    id: SYSTEM_READINESS_LOOP_ID,
    agentId: "roomix_system_mapper",
    name: "System Readiness",
    kind: "operational",
    mode: "SCHEDULED_REPORT",
    scheduleIntervalMs: DAILY,
    enabled: true,
    maxAttempts: 3,
  },
  {
    id: PROPERTY_OPS_LOOP_ID,
    agentId: "roomix_property_ops_analyst",
    name: "Property Operations Watch",
    kind: "operational",
    mode: "SCHEDULED_INTERNAL_RECOMMENDATIONS",
    scheduleIntervalMs: DAILY,
    enabled: true,
    maxAttempts: 3,
  },
  {
    id: SECURITY_COMPLIANCE_LOOP_ID,
    agentId: "roomix_security_auditor",
    name: "Security Compliance Watch",
    kind: "operational",
    mode: "SCHEDULED_REPORT",
    scheduleIntervalMs: DAILY,
    enabled: true,
    maxAttempts: 3,
  },
  {
    id: ENGINEERING_REPORT_LOOP_ID,
    agentId: "loop_engineering",
    name: "Loop Engineering Report",
    kind: "engineering",
    mode: "ENGINEERING_REPORT",
    scheduleIntervalMs: DAILY,
    enabled: true,
    maxAttempts: 3,
  },
];
