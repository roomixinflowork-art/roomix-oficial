import assert from "node:assert/strict";
import {
  createChannelManagerInboundRoomMappingStore,
  seedRoomMappingsFromEnv,
} from "../server/channelManagerInboundRoomMapping.ts";

const c: Array<[string, () => void]> = [];
const add = (label: string, fn: () => void) => c.push([label, fn]);

add("register creates a new mapping", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  const rec = store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  assert.equal(rec.active, true);
  assert.equal(rec.internalRoomId, "room-101");
  assert.equal(rec.channel, "booking");
});

add("resolve returns the right room", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const found = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
  });
  assert.ok(found);
  assert.equal(found!.internalRoomId, "room-101");
});

add("resolve returns null for unmapped listing (NO fallback to any room)", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const found = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-UNKNOWN",
  });
  assert.equal(found, null);
});

add("resolve from a different tenant returns null", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const found = store.resolve({
    tenantId: "tenant-OTHER",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
  });
  assert.equal(found, null);
});

add("resolve from a different property returns null", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const found = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-2",
    channel: "booking",
    externalListingId: "L-1",
  });
  assert.equal(found, null);
});

add("resolve from a different channel returns null (same listing id allowed across channels)", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const found = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "airbnb",
    externalListingId: "L-1",
  });
  assert.equal(found, null);
});

add("register on existing (tenant, property, channel, listing) UPDATES instead of duplicating", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  const a = store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const b = store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-102",
  });
  assert.equal(a.id, b.id);
  assert.equal(b.internalRoomId, "room-102");
  const list = store.list({ tenantId: "tenant-A", propertyId: "prop-1" });
  assert.equal(list.length, 1);
});

add("list returns only the scoped property mappings", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-A1",
    internalRoomId: "room-101",
  });
  store.register({
    tenantId: "tenant-A",
    propertyId: "prop-2",
    channel: "booking",
    externalListingId: "L-A2",
    internalRoomId: "room-201",
  });
  store.register({
    tenantId: "tenant-B",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-B1",
    internalRoomId: "room-301",
  });
  const aProp1 = store.list({ tenantId: "tenant-A", propertyId: "prop-1" });
  assert.equal(aProp1.length, 1);
  assert.equal(aProp1[0].externalListingId, "L-A1");
});

add("deactivate sets active=false; subsequent resolve returns null", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  const m = store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const out = store.deactivate({ tenantId: "tenant-A", propertyId: "prop-1" }, m.id);
  assert.ok(out);
  assert.equal(out!.active, false);
  const found = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
  });
  assert.equal(found, null);
});

add("deactivate cross-tenant fails silently (returns null)", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  const m = store.register({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
    internalRoomId: "room-101",
  });
  const out = store.deactivate({ tenantId: "tenant-OTHER", propertyId: "prop-1" }, m.id);
  assert.equal(out, null);
  // mapping should remain active
  const intact = store.resolve({
    tenantId: "tenant-A",
    propertyId: "prop-1",
    channel: "booking",
    externalListingId: "L-1",
  });
  assert.ok(intact);
});

add("register validates required fields", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  assert.throws(() => store.register({ tenantId: "", propertyId: "p", channel: "booking", externalListingId: "L", internalRoomId: "R" } as never));
  assert.throws(() => store.register({ tenantId: "t", propertyId: "", channel: "booking", externalListingId: "L", internalRoomId: "R" } as never));
  assert.throws(() => store.register({ tenantId: "t", propertyId: "p", channel: "intruder", externalListingId: "L", internalRoomId: "R" } as never));
  assert.throws(() => store.register({ tenantId: "t", propertyId: "p", channel: "booking", externalListingId: "", internalRoomId: "R" } as never));
  assert.throws(() => store.register({ tenantId: "t", propertyId: "p", channel: "booking", externalListingId: "L", internalRoomId: "" } as never));
});

add("seedRoomMappingsFromEnv loads valid entries and skips bad ones", () => {
  process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS = JSON.stringify([
    { tenantId: "t", propertyId: "p", channel: "booking", externalListingId: "L1", internalRoomId: "R1" },
    { tenantId: "", propertyId: "p", channel: "booking", externalListingId: "L2", internalRoomId: "R2" }, // bad
    { tenantId: "t", propertyId: "p", channel: "airbnb", externalListingId: "L3", internalRoomId: "R3" },
  ]);
  const store = createChannelManagerInboundRoomMappingStore();
  const seeded = seedRoomMappingsFromEnv(store);
  assert.equal(seeded, 2);
  assert.ok(store.resolve({ tenantId: "t", propertyId: "p", channel: "booking", externalListingId: "L1" }));
  assert.ok(store.resolve({ tenantId: "t", propertyId: "p", channel: "airbnb", externalListingId: "L3" }));
  delete process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS;
});

add("seedRoomMappingsFromEnv returns 0 when env is unset or bad JSON", () => {
  const store = createChannelManagerInboundRoomMappingStore();
  delete process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS;
  assert.equal(seedRoomMappingsFromEnv(store), 0);
  process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS = "{not-json";
  assert.equal(seedRoomMappingsFromEnv(store), 0);
  delete process.env.CHANNEL_MANAGER_INBOUND_ROOM_MAPPINGS;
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
  process.stderr.write(`\nchannel-manager-inbound-mapping-smoke: ${failed} FAILED of ${c.length}\n`);
} else {
  process.stdout.write(`\nchannel-manager-inbound-mapping-smoke: all ${c.length} assertions passed\n`);
}
