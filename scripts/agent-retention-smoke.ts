// Agent data retention — deterministic smoke (no DB, no external call).
// Verifies: dry-run never deletes; disabled categories never delete;
// protected categories (approvals/audit) are never deleted even if toggled;
// enabled categories delete only eligible (aged) rows; audit is recorded.

import assert from "node:assert/strict";
import {
  DEFAULT_AGENT_RETENTION_POLICY,
  executeAgentDataRetention,
  planAgentDataRetention,
  type AgentRetentionStore,
  type RetentionAuditFn,
  type RetentionRule,
  type AgentDataCategory,
} from "../server/agents/retention.ts";

const NOW = new Date("2026-06-22T00:00:00.000Z");
const OLD = "2026-01-01T00:00:00.000Z"; // ~170 days old
const RECENT = "2026-06-21T00:00:00.000Z"; // 1 day old

const makeStore = () => {
  const data: Record<string, string[]> = {
    agent_runs: [OLD, OLD, RECENT],
    agent_messages: [OLD, RECENT],
    agent_tool_calls: [OLD, RECENT],
    agent_audit_logs: [OLD, OLD],
    approval_requests: [OLD, OLD],
    agent_recommendations: [OLD, RECENT],
  };
  const store: AgentRetentionStore = {
    async countOlderThan(table, cutoffIso) {
      return (data[table] || []).filter((d) => d < cutoffIso).length;
    },
    async deleteOlderThan(table, cutoffIso) {
      const before = (data[table] || []).length;
      data[table] = (data[table] || []).filter((d) => d >= cutoffIso);
      return before - (data[table] || []).length;
    },
  };
  return { store, data };
};

const clonePolicy = (
  over: Partial<Record<AgentDataCategory, Partial<RetentionRule>>>,
): Record<AgentDataCategory, RetentionRule> => {
  const out = {} as Record<AgentDataCategory, RetentionRule>;
  for (const [cat, rule] of Object.entries(DEFAULT_AGENT_RETENTION_POLICY)) {
    out[cat as AgentDataCategory] = { ...rule, ...(over[cat as AgentDataCategory] || {}) };
  }
  return out;
};

let passed = 0;
const events: string[] = [];
const audit: RetentionAuditFn = async (event, _meta) => {
  events.push(event);
};

const run = async () => {
  // 1. Dry-run with default policy → nothing deleted; dry-run audited.
  {
    const { store, data } = makeStore();
    events.length = 0;
    const result = await executeAgentDataRetention({ store, now: NOW, apply: false, audit });
    assert.equal(result.apply, false);
    assert.equal(result.totalDeleted, 0);
    assert.equal(data.agent_messages.length, 2, "dry-run must not delete");
    assert.ok(events.includes("agent_retention_dry_run"));
    passed += 1;
  }

  // 2. apply=true but default policy has all purges disabled → nothing deleted.
  {
    const { store, data } = makeStore();
    const result = await executeAgentDataRetention({ store, now: NOW, apply: true, audit });
    assert.equal(result.totalDeleted, 0, "disabled categories must not delete");
    assert.equal(data.agent_runs.length, 3);
    passed += 1;
  }

  // 3. apply=true with message enabled → deletes only aged rows.
  {
    const { store, data } = makeStore();
    const policy = clonePolicy({ message: { enabled: true } });
    events.length = 0;
    const result = await executeAgentDataRetention({ store, policy, now: NOW, apply: true, audit });
    assert.equal(result.deletedByCategory.message, 1, "only the aged message deleted");
    assert.equal(data.agent_messages.length, 1);
    assert.equal(data.agent_messages[0], RECENT, "recent row retained");
    assert.ok(events.includes("agent_retention_purge"));
    passed += 1;
  }

  // 4. Protected categories never delete, even if someone toggles enabled+window.
  {
    const { store, data } = makeStore();
    const policy = clonePolicy({
      approval: { enabled: true, protected: true, retentionDays: 1 },
      audit_log: { enabled: true, protected: true, retentionDays: 1 },
    });
    const result = await executeAgentDataRetention({ store, policy, now: NOW, apply: true, audit });
    assert.equal(data.approval_requests.length, 2, "approvals are protected");
    assert.equal(data.agent_audit_logs.length, 2, "audit logs are protected");
    assert.equal(result.deletedByCategory.approval ?? 0, 0);
    assert.equal(result.deletedByCategory.audit_log ?? 0, 0);
    passed += 1;
  }

  // 5. Plan reports eligibility without deleting (apply=false).
  {
    const { store, data } = makeStore();
    const plan = await planAgentDataRetention({ store, now: NOW, apply: false });
    const messages = plan.find((p) => p.category === "message");
    assert.ok(messages && messages.eligible === 1 && messages.willDelete === false);
    assert.equal(data.agent_messages.length, 2, "planning never mutates");
    passed += 1;
  }

  // eslint-disable-next-line no-console
  console.log(`[agent:retention:test] ${passed} retention/LGPD checks passed.`);
};

run().catch((error) => {
  // eslint-disable-next-line no-console
  console.error("[agent:retention:test] FAILED:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
