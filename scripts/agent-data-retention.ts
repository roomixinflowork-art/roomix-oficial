// Agent data retention — admin CLI (DRY-RUN by default; never auto-deletes).
//
// Usage:
//   tsx scripts/agent-data-retention.ts            # preview policy (dry-run)
//   tsx scripts/agent-data-retention.ts --apply    # requires ROOMIX_AGENT_RETENTION_ENABLED=true
//                                                   # AND a wired AgentRetentionStore
//
// This phase ships the retention POLICY + planner/executor (server/agents/retention.ts,
// unit-tested in agent-retention-smoke.ts). The DB-backed AgentRetentionStore
// adapter is intentionally NOT wired here, so this CLI cannot delete anything —
// it previews the policy and refuses --apply until an operator wires a store.
// This keeps the conservative guarantee: nothing is deleted automatically.

import {
  DEFAULT_AGENT_RETENTION_POLICY,
  isAgentRetentionEnabled,
} from "../server/agents/retention.ts";

const apply = process.argv.includes("--apply");

const banner = (msg: string) => {
  // eslint-disable-next-line no-console
  console.log(msg);
};

banner("Roomix Agent Data Retention — policy preview (DRY-RUN)");
banner("=".repeat(60));
banner(`apply requested : ${apply}`);
banner(`enable flag      : ROOMIX_AGENT_RETENTION_ENABLED=${isAgentRetentionEnabled() ? "true" : "(unset/false)"}`);
banner("");
banner("Category          Table                   RetentionDays  Protected  Enabled  PII");
banner("-".repeat(80));
for (const rule of Object.values(DEFAULT_AGENT_RETENTION_POLICY)) {
  banner(
    [
      rule.category.padEnd(17),
      String(rule.table ?? "—").padEnd(23),
      String(rule.retentionDays ?? "keep").padEnd(14),
      String(rule.protected).padEnd(10),
      String(rule.enabled).padEnd(8),
      rule.pii,
    ].join(" "),
  );
}
banner("");

if (apply) {
  banner(
    "REFUSING to delete: no DB-backed AgentRetentionStore is wired in this phase, " +
      "and deletion requires a wired store + ROOMIX_AGENT_RETENTION_ENABLED=true + per-category enabled. " +
      "Nothing was deleted. See docs/agents/AGENT_DATA_GOVERNANCE.md.",
  );
} else {
  banner(
    "Dry-run only. Enable per-category retention in the policy, wire an AgentRetentionStore, " +
      "set ROOMIX_AGENT_RETENTION_ENABLED=true, and re-run with --apply to purge aged, non-protected rows. " +
      "approvals and audit logs are always protected.",
  );
}
