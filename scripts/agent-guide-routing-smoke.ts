// Unit smoke for the Roomix GUIDE routing layer.
//
// Asserts the fast/light split required by the chatbot-guide feature:
//   (1) HOW-TO / EXPLAIN / WHERE-IS / WHAT-IS questions select the lightweight
//       `roomix_guide` agent, which carries ZERO heavy property tools (so
//       runAllowedTools runs ~0 database queries).
//   (2) DATA / OPERATION questions (occupancy, reservations, rates-as-status,
//       billing, pending items, dates, "how is my property doing?") still select
//       the heavy `roomix_property_ops_analyst`.
//   (3) The deterministic, LLM-off guide fallback returns a real answer + steps.
//
// Pure-function level: no server spawn, no DB, no network — fast and stable.

import assert from "node:assert/strict";
import {
  ROOMIX_AGENT_REGISTRY,
  ROOMIX_AGENT_PERMISSION_MATRIX,
  selectRoomixAgent,
} from "../server/agents/agentRegistry.ts";
import {
  buildGuideFallbackAnswer,
  looksLikeGuideQuestion,
} from "../server/agents/roomixKnowledge.ts";
import type { AgentChatContext } from "../server/agents/types.ts";
import type { AuthContext } from "../server/security.ts";

// selectRoomixAgent only reads authContext.securityRole (via isInternalAgentUser).
const customer = { securityRole: "TENANT_OWNER" } as unknown as AuthContext;
const superadmin = { securityRole: "SUPER_ADMIN_ROOMIX" } as unknown as AuthContext;

const ctx = (over: Partial<AgentChatContext> = {}): AgentChatContext => ({
  route: "/?view=dashboard",
  view: "dashboard",
  userRole: "TENANT_OWNER",
  accountId: "org-roomix-qa",
  language: "pt-BR",
  readOnly: true,
  ...over,
});

const select = (message: string, context: AgentChatContext, auth: AuthContext = customer) =>
  selectRoomixAgent({ message, clientContext: context, authContext: auth });

let failures = 0;
const check = (label: string, fn: () => void) => {
  try {
    fn();
    console.log(`  ok  ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

// --- (0) Registry guarantees ------------------------------------------------

check("guide agent exists and carries ZERO tools", () => {
  const guide = ROOMIX_AGENT_REGISTRY.roomix_guide;
  assert(guide, "roomix_guide must be registered");
  assert.equal(guide.allowedTools.length, 0, "guide must have no allowedTools (no heavy tools)");
  assert.equal(guide.allowedRoles, "any");
});

check("guide permission matrix grants no property/internal tools", () => {
  const matrix = ROOMIX_AGENT_PERMISSION_MATRIX.roomix_guide;
  assert(matrix, "roomix_guide must be in the permission matrix");
  assert.equal(matrix.propertyTools.length, 0, "guide must have no propertyTools");
  assert.equal(matrix.internalOnlyTools.length, 0, "guide must have no internalOnlyTools");
  assert.equal(matrix.readOnly, true, "guide must be read-only");
});

// --- (1) HOW-TO / EXPLAIN / WHERE -> guide ---------------------------------

const howToQuestions = [
  "Como faço para publicar minhas tarifas?",
  "Como uso o Channel Manager?",
  "O que é a Booking Engine?",
  "Onde fica a configuração da propriedade?",
  "Para que serve o FNRH?",
  "Explica como funcionam as automações de mensagem",
  "Me ajuda a entender as reservas no mapa",
  "How do I connect a channel like Booking.com?",
  "What is the booking engine?",
  "Where do I set up rates?",
];

for (const message of howToQuestions) {
  check(`how-to -> guide: "${message}"`, () => {
    assert(looksLikeGuideQuestion(message), "should match guide intent");
    const agent = select(message, ctx({ propertyId: "prop-qa-alpha" }));
    assert.equal(agent.code, "roomix_guide", `expected roomix_guide, got ${agent.code}`);
    assert.equal(agent.allowedTools.length, 0, "guide path must run zero heavy tools");
  });
}

// --- (2) DATA / OPERATION -> heavy path (NOT the guide) --------------------
// The current heavy path is the ops analyst for internal users and the client
// assistant for customers; both carry the heavy property tools. The guarantee
// here is that a data/operation question NEVER falls into the light guide.

const dataQuestions = [
  "Qual é a minha ocupação hoje?",
  // Regression: accented "ocupação" with NO other data token. The data-intent
  // root is ASCII ("ocupac"), so without diacritic-stripping these silently fell
  // through to the light guide and the user got no occupancy number.
  "Qual a ocupação atual?",
  "Qual minha ocupação?",
  "ocupação agora",
  "Quais reservas tenho para amanhã?",
  "Como está essa propriedade?",
  "Como está minha ocupação esta semana?",
  "Mostre o faturamento do mês",
  "Quais pendências devo resolver primeiro?",
  "Tenho reservas chegando hoje?",
  "Quanto faturei em 12/06?",
  "How is my property doing?",
  "How much did I make this month?",
];

const HEAVY_AGENTS = new Set(["roomix_property_ops_analyst", "roomix_client_assistant"]);

for (const message of dataQuestions) {
  check(`data -> heavy path (not guide): "${message}"`, () => {
    const agent = select(message, ctx({ propertyId: "prop-qa-alpha" }));
    assert.notEqual(agent.code, "roomix_guide", `data question must not go to the light guide`);
    assert(
      HEAVY_AGENTS.has(agent.code),
      `expected a heavy-tool agent, got ${agent.code}`,
    );
    assert(agent.allowedTools.length > 0, "data path must run the heavy property tools");
  });
}

// Internal/superadmin data question keeps reaching the property ops analyst.
for (const message of ["Como está essa propriedade?", "Quais pendências devo resolver primeiro?"]) {
  check(`internal data -> ops analyst: "${message}"`, () => {
    const agent = select(message, ctx({ propertyId: "prop-qa-alpha" }), superadmin);
    assert.equal(agent.code, "roomix_property_ops_analyst", `got ${agent.code}`);
  });
}

// --- (3) Mixed / ambiguity edge cases --------------------------------------

check("how-to that mentions an ops noun still routes to guide", () => {
  // "tarifa"/"reserva" are ops nouns, but the SHAPE is how-to -> guide.
  assert.equal(select("Como crio uma tarifa nova?", ctx({ propertyId: "p" })).code, "roomix_guide");
  assert.equal(select("Como abro uma reserva?", ctx({ propertyId: "p" })).code, "roomix_guide");
});

check("data question WITHOUT how-to shape stays on analyst", () => {
  assert.equal(
    select("Minhas reservas de hoje", ctx({ propertyId: "p" })).code,
    "roomix_property_ops_analyst",
  );
});

check("'como está minha ocupação' (status phrasing) goes to a heavy path, not guide", () => {
  assert.notEqual(
    select("Como está minha ocupação hoje?", ctx({ propertyId: "p" })).code,
    "roomix_guide",
  );
});

check("vague/conversational message with property prefers light guide (no ~14s snapshot)", () => {
  assert.equal(select("oi, tudo bem?", ctx({ propertyId: "p" })).code, "roomix_guide");
});

check("internal security question still reaches the security auditor (not guide)", () => {
  assert.equal(
    select("Audite o isolamento multi-tenant", ctx({ propertyId: "p" }), superadmin).code,
    "roomix_security_auditor",
  );
});

// --- (4) Deterministic LLM-off fallback ------------------------------------

check("guide fallback answers a rates how-to with steps", () => {
  const answer = buildGuideFallbackAnswer("Como publico minhas tarifas?", "pt-BR");
  assert(answer, "should match the rates topic");
  assert(answer!.summary.length > 0, "summary must be non-empty");
  assert(answer!.steps.length >= 2, "must include actionable steps");
});

check("guide fallback answers a channel-manager how-to in English", () => {
  const answer = buildGuideFallbackAnswer("How do I connect a channel?", "en");
  assert(answer, "should match the channel manager topic");
  assert(/channel manager/i.test(answer!.summary), "answer should mention the channel manager");
});

if (failures > 0) {
  console.error(`\n[agent:guide:routing] ${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\n[agent:guide:routing] Roomix guide routing smoke checks passed.");
