import assert from "node:assert/strict";
import {
  ALLOWED_INBOUND_CHANNELS,
  ALLOWED_INBOUND_MODES,
  computeInboundIdempotencyKey,
  normalizeInboundReservationPayload,
  sanitizeInboundForLogging,
} from "../src/utils/channelManagerInboundContract.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

const validPayload = (overrides: Record<string, unknown> = {}) => ({
  channel: "booking",
  externalReservationId: "BK-12345",
  externalListingId: "LISTING-99",
  propertyId: "prop-A",
  checkInDate: "2026-06-10",
  checkOutDate: "2026-06-12",
  guestName: "Ana Souza",
  adults: 2,
  children: 1,
  totalAmount: 480,
  currency: "brl",
  notes: "Pagar no check-in.",
  ...overrides,
});

add("normalize accepts a fully valid payload", () => {
  const r = normalizeInboundReservationPayload(validPayload());
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.payload.channel, "booking");
    assert.equal(r.payload.externalReservationId, "BK-12345");
    assert.equal(r.payload.adults, 2);
    assert.equal(r.payload.children, 1);
    assert.equal(r.payload.currency, "BRL");
    assert.equal(r.payload.nights, 2);
  }
});

add("normalize defaults adults=1 and children=0 when omitted", () => {
  const r = normalizeInboundReservationPayload(validPayload({ adults: undefined, children: undefined }));
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.payload.adults, 1);
    assert.equal(r.payload.children, 0);
  }
});

add("normalize REJECTS unknown channel", () => {
  const r = normalizeInboundReservationPayload(validPayload({ channel: "tripadvisor" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_CHANNEL_INVALID");
});

add("normalize REJECTS missing externalReservationId", () => {
  const r = normalizeInboundReservationPayload(validPayload({ externalReservationId: "" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_EXTERNAL_RESERVATION_ID_REQUIRED");
});

add("normalize REJECTS missing externalListingId", () => {
  const r = normalizeInboundReservationPayload(validPayload({ externalListingId: "" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_EXTERNAL_LISTING_ID_REQUIRED");
});

add("normalize REJECTS missing propertyId", () => {
  const r = normalizeInboundReservationPayload(validPayload({ propertyId: "" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_PROPERTY_ID_REQUIRED");
});

add("normalize REJECTS missing guestName", () => {
  const r = normalizeInboundReservationPayload(validPayload({ guestName: "" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_GUEST_NAME_REQUIRED");
});

add("normalize REJECTS checkOut <= checkIn", () => {
  const r = normalizeInboundReservationPayload(
    validPayload({ checkInDate: "2026-06-12", checkOutDate: "2026-06-12" }),
  );
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_DATES_INVALID");
});

add("normalize REJECTS invalid ISO date", () => {
  const r = normalizeInboundReservationPayload(validPayload({ checkInDate: "06/10/2026" }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_CHECK_IN_INVALID");
});

add("normalize REJECTS adults out of bounds", () => {
  const r = normalizeInboundReservationPayload(validPayload({ adults: 0 }));
  assert.equal(r.ok, false);
  const r2 = normalizeInboundReservationPayload(validPayload({ adults: 17 }));
  assert.equal(r2.ok, false);
});

add("normalize REJECTS negative totalAmount", () => {
  const r = normalizeInboundReservationPayload(validPayload({ totalAmount: -1 }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "INBOUND_TOTAL_AMOUNT_INVALID");
});

add("normalize accepts totalAmount=null", () => {
  const r = normalizeInboundReservationPayload(validPayload({ totalAmount: null }));
  assert.equal(r.ok, true);
});

add("normalize truncates notes to 2000 chars", () => {
  const r = normalizeInboundReservationPayload(
    validPayload({ notes: "x".repeat(2500) }),
  );
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.payload.notes!.length, 2000);
  }
});

add("normalize REJECTS guestName > 200 chars", () => {
  const r = normalizeInboundReservationPayload(validPayload({ guestName: "x".repeat(201) }));
  assert.equal(r.ok, false);
});

add("normalize REJECTS null/undefined input", () => {
  assert.equal(normalizeInboundReservationPayload(null).ok, false);
  assert.equal(normalizeInboundReservationPayload(undefined).ok, false);
  assert.equal(normalizeInboundReservationPayload([]).ok, false);
});

add("ALLOWED_INBOUND_CHANNELS exposes the documented enum", () => {
  for (const ch of ["booking", "airbnb", "expedia", "channel_manager", "direct", "other"]) {
    assert.ok(ALLOWED_INBOUND_CHANNELS.has(ch as never));
  }
  assert.equal(ALLOWED_INBOUND_CHANNELS.size, 6);
});

add("ALLOWED_INBOUND_MODES exposes mock|homologation|production", () => {
  for (const m of ["mock", "homologation", "production"]) {
    assert.ok(ALLOWED_INBOUND_MODES.has(m as never));
  }
  assert.equal(ALLOWED_INBOUND_MODES.size, 3);
});

add("computeInboundIdempotencyKey is deterministic + case-normalized", () => {
  const a = computeInboundIdempotencyKey({
    tenantId: "Tenant-A",
    propertyId: "Prop-1",
    channel: "BOOKING",
    externalReservationId: "BK-1",
  });
  const b = computeInboundIdempotencyKey({
    tenantId: "tenant-a",
    propertyId: "prop-1",
    channel: "booking",
    externalReservationId: "bk-1",
  });
  assert.equal(a, b);
  assert.equal(a, "tenant-a::prop-1::booking::bk-1");
});

add("computeInboundIdempotencyKey differs across tenants", () => {
  const a = computeInboundIdempotencyKey({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalReservationId: "X",
  });
  const b = computeInboundIdempotencyKey({
    tenantId: "tenant-B",
    propertyId: "prop-1",
    channel: "booking",
    externalReservationId: "X",
  });
  assert.notEqual(a, b);
});

add("sanitizeInboundForLogging strips PII", () => {
  const r = normalizeInboundReservationPayload(
    validPayload({ guestEmail: "ana@x.com", guestDocument: "12345678900" }),
  );
  assert.equal(r.ok, true);
  if (r.ok) {
    const safe = sanitizeInboundForLogging(r.payload);
    assert.equal(safe.guestName, "[REDACTED]");
    assert.equal(safe.guestEmail, "[REDACTED]");
    assert.equal(safe.guestDocument, "[REDACTED]");
    assert.equal(safe.notes, "[REDACTED]");
    assert.equal(safe.channel, "booking");
    assert.equal(safe.externalReservationId, "BK-12345");
  }
});

add("sanitizeInboundForLogging is null-safe", () => {
  assert.deepEqual(sanitizeInboundForLogging(null), {});
  assert.deepEqual(sanitizeInboundForLogging(undefined), {});
});

let failed = 0;
for (const [label, fn] of c) {
  try {
    fn();
    process.stdout.write(`ok  ${label}\n`);
  } catch (error) {
    failed += 1;
    process.stderr.write(`FAIL ${label}\n${(error as Error).stack || error}\n`);
  }
}
if (failed) {
  process.exitCode = 1;
  process.stderr.write(`\nchannel-manager-inbound-contract-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nchannel-manager-inbound-contract-smoke: all ${c.length} assertions passed\n`);
}
