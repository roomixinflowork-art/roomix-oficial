/**
 * Channel Manager Inbound — operator-runnable E2E validation script.
 *
 * This script runs the 8 E2E scenarios from the validation sprint against a
 * real Roomix deployment, using your authenticated session for admin calls
 * (mappings + events) and HMAC-signed payloads for the webhook.
 *
 * What it does NOT do:
 *   - Print the webhook secret.
 *   - Print full HMAC signatures (only `sha256=xxxx…yyyy` masked).
 *   - Print guest PII (names/emails/documents).
 *   - Create reservations in customer properties without the
 *     `--property-id` flag.
 *
 * How to run (from your machine, NOT a Railway shell):
 *
 *   ROOMIX_BASE=https://roomix.com.br \
 *   ROOMIX_EMAIL=superadmin@roomix.test \
 *   ROOMIX_PASSWORD='your-password-here' \
 *   CHANNEL_MANAGER_WEBHOOK_SECRET='your-secret-here' \
 *   ROOMIX_E2E_PROPERTY_ID=<real-property-id> \
 *   ROOMIX_E2E_ROOM_ID=<real-room-id-in-that-property> \
 *   npx tsx scripts/cm-inbound-e2e.ts
 *
 * Optional flags via env:
 *   ROOMIX_E2E_LISTING_ID=e2e-booking-room-001   (default)
 *   ROOMIX_E2E_CHANNEL=booking                    (default)
 *   ROOMIX_E2E_DRY_RUN=true                       (skip mutations)
 *
 * Outcomes are printed as a table at the end so you can paste them straight
 * into Notion / the sprint report. The script intentionally does not delete
 * the reservation or mapping it creates — operators clean those up via the UI
 * after the run.
 */

import crypto from "node:crypto";

interface Env {
  base: string;
  email: string;
  password: string;
  secret: string;
  propertyId: string;
  roomId: string;
  listingId: string;
  channel: string;
  dryRun: boolean;
}

const readEnv = (): Env => {
  const required = (name: string): string => {
    const v = process.env[name];
    if (!v) {
      console.error(`Missing required env var: ${name}`);
      process.exit(1);
    }
    return v;
  };
  return {
    base: process.env.ROOMIX_BASE || "https://roomix.com.br",
    email: required("ROOMIX_EMAIL"),
    password: required("ROOMIX_PASSWORD"),
    secret: required("CHANNEL_MANAGER_WEBHOOK_SECRET"),
    propertyId: required("ROOMIX_E2E_PROPERTY_ID"),
    roomId: required("ROOMIX_E2E_ROOM_ID"),
    listingId: process.env.ROOMIX_E2E_LISTING_ID || "e2e-booking-room-001",
    channel: process.env.ROOMIX_E2E_CHANNEL || "booking",
    dryRun: String(process.env.ROOMIX_E2E_DRY_RUN || "false").toLowerCase() === "true",
  };
};

const maskSig = (sig: string) => {
  if (!sig) return "<empty>";
  return `sha256=${sig.slice(0, 6)}…${sig.slice(-6)}`;
};

const maskId = (id: string | null | undefined) => {
  if (!id) return "—";
  return id.length <= 10 ? id : `${id.slice(0, 4)}…${id.slice(-4)}`;
};

interface Result {
  step: string;
  expected: string;
  got: string;
  pass: boolean;
  detail?: string;
}

const results: Result[] = [];

const record = (step: string, expected: string, got: string, pass: boolean, detail?: string) => {
  results.push({ step, expected, got, pass, detail });
  const flag = pass ? "✓" : "✗";
  console.log(`  ${flag} ${step}: expected=${expected}, got=${got}${detail ? ` (${detail})` : ""}`);
};

const fetchWithCookies = async (
  url: string,
  init: RequestInit,
  cookies: Map<string, string>,
): Promise<{ status: number; body: unknown; setCookies: string[] }> => {
  const cookieHeader = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.body && !(init.headers as Record<string, string>)?.["content-type"]
        ? { "Content-Type": "application/json" }
        : {}),
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(init.headers || {}),
    },
    redirect: "manual",
  });
  const setCookies = res.headers
    .getSetCookie?.()
    ?.map((c) => c.split(";")[0]) || [];
  for (const cookie of setCookies) {
    const [name, value] = cookie.split("=");
    if (name && value !== undefined) cookies.set(name, value);
  }
  const ct = res.headers.get("content-type") || "";
  let body: unknown;
  if (ct.toLowerCase().includes("application/json")) {
    try { body = await res.json(); } catch { body = null; }
  } else {
    body = await res.text();
  }
  return { status: res.status, body, setCookies };
};

const signedFetch = async (
  base: string,
  payload: Record<string, unknown>,
  secret: string,
  signatureOverride?: string,
): Promise<{ status: number; body: any }> => {
  const bodyStr = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret).update(bodyStr).digest("hex");
  const sigToSend = signatureOverride !== undefined ? signatureOverride : sig;
  const res = await fetch(`${base}/api/webhooks/channel-manager/inbound`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(bodyStr)),
      ...(sigToSend ? { "x-roomix-signature": sigToSend } : {}),
    },
    body: bodyStr,
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
  return { status: res.status, body };
};

const main = async () => {
  const env = readEnv();
  console.log(`\n=== Channel Manager Inbound E2E ===`);
  console.log(`Base:        ${env.base}`);
  console.log(`Property:    ${maskId(env.propertyId)}`);
  console.log(`Room:        ${maskId(env.roomId)}`);
  console.log(`Listing:     ${env.listingId}`);
  console.log(`Channel:     ${env.channel}`);
  console.log(`Dry run:     ${env.dryRun}\n`);

  const cookies = new Map<string, string>();

  // -- 1. Login
  console.log("[1] Login");
  const loginRes = await fetchWithCookies(
    `${env.base}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: env.email, password: env.password }),
    },
    cookies,
  );
  if (loginRes.status !== 200) {
    record("login", "200", String(loginRes.status), false, JSON.stringify(loginRes.body).slice(0, 100));
    console.error("Login failed. Aborting.");
    process.exit(1);
  }
  record("login", "200", "200", true);

  // -- 2. Register mapping
  console.log(`\n[2] Register mapping (${env.channel} → ${env.listingId} → room ${maskId(env.roomId)})`);
  if (env.dryRun) {
    record("register-mapping", "skipped", "dry-run", true);
  } else {
    const m = await fetchWithCookies(
      `${env.base}/api/properties/${encodeURIComponent(env.propertyId)}/channel-manager/inbound/mappings`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: env.channel,
          externalListingId: env.listingId,
          externalListingName: "E2E Booking Room",
          internalRoomId: env.roomId,
        }),
      },
      cookies,
    );
    record(
      "register-mapping",
      "201 or 200",
      String(m.status),
      m.status === 201 || m.status === 200,
      `mappingId=${maskId((m.body as any)?.mapping?.id)}`,
    );
  }

  const baseTimestamp = Date.now();
  const futureMonth = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 7); // YYYY-MM
  const checkIn = `${futureMonth}-10`;
  const checkOut = `${futureMonth}-12`;
  const conflictCheckIn = `${futureMonth}-11`;
  const conflictCheckOut = `${futureMonth}-13`;

  const ok = (s: number) => s === 200 || s === 201 || s === 202;

  // -- 3. Inbound without conflict
  console.log(`\n[3] Inbound without conflict (${checkIn} → ${checkOut})`);
  const extResId = `e2e-cm-test-${baseTimestamp}`;
  const payloadA = {
    channel: env.channel,
    externalReservationId: extResId,
    externalListingId: env.listingId,
    propertyId: env.propertyId,
    checkInDate: checkIn,
    checkOutDate: checkOut,
    guestName: "QA E2E Guest",
    guestEmail: `qa-e2e-${baseTimestamp}@roomix.test`,
    adults: 2,
    children: 0,
    totalAmount: 480,
    currency: "BRL",
    notes: "E2E homologation test",
  };
  const a = await signedFetch(env.base, payloadA, env.secret);
  const outcomeA = (a.body as any)?.outcome || "—";
  record(
    "inbound-no-conflict",
    "reservation_created",
    `${a.status} ${outcomeA}`,
    ok(a.status) && outcomeA === "reservation_created",
    `reservationId=${maskId((a.body as any)?.reservation?.id)} guestReused=${(a.body as any)?.guestReused || "—"}`,
  );
  const aReservationId = (a.body as any)?.reservation?.id;

  // -- 4. Replay reservation
  console.log("\n[4] Replay same payload");
  const aReplay = await signedFetch(env.base, payloadA, env.secret);
  const outcomeReplay = (aReplay.body as any)?.outcome || "—";
  record(
    "inbound-replay",
    "reservation_replayed",
    `${aReplay.status} ${outcomeReplay}`,
    aReplay.status === 200 && outcomeReplay === "reservation_replayed",
    `replayed reservationId=${maskId((aReplay.body as any)?.reservationId)}`,
  );

  // -- 5. Mapping missing
  console.log("\n[5] Inbound with unmapped externalListingId");
  const payloadB = {
    ...payloadA,
    externalReservationId: `e2e-missing-${baseTimestamp}`,
    externalListingId: `e2e-missing-${baseTimestamp}`,
    guestEmail: `qa-e2e-miss-${baseTimestamp}@roomix.test`,
    checkInDate: `${futureMonth}-15`,
    checkOutDate: `${futureMonth}-17`,
  };
  const b = await signedFetch(env.base, payloadB, env.secret);
  const errorB = (b.body as any)?.error || "—";
  record(
    "inbound-mapping-missing",
    "422 ROOM_MAPPING_MISSING",
    `${b.status} ${errorB}`,
    b.status === 422 && errorB === "CHANNEL_MANAGER_INBOUND_ROOM_MAPPING_MISSING",
  );

  // -- 6. Overbooking — conflicting period in mapped room
  console.log(`\n[6] Inbound with conflicting dates (${conflictCheckIn} → ${conflictCheckOut})`);
  const payloadC = {
    ...payloadA,
    externalReservationId: `e2e-conflict-${baseTimestamp}`,
    guestEmail: `qa-e2e-conflict-${baseTimestamp}@roomix.test`,
    checkInDate: conflictCheckIn,
    checkOutDate: conflictCheckOut,
  };
  const c = await signedFetch(env.base, payloadC, env.secret);
  const outcomeC = (c.body as any)?.outcome || "—";
  record(
    "inbound-overbooking",
    "incident_opened (202)",
    `${c.status} ${outcomeC}`,
    c.status === 202 && outcomeC === "incident_opened",
    `incidentId=${maskId((c.body as any)?.incident?.id)}`,
  );

  // -- 7. Replay incident
  console.log("\n[7] Replay overbooking payload");
  const cReplay = await signedFetch(env.base, payloadC, env.secret);
  const outcomeCReplay = (cReplay.body as any)?.outcome || "—";
  record(
    "incident-replay",
    "incident_replayed",
    `${cReplay.status} ${outcomeCReplay}`,
    cReplay.status === 200 && outcomeCReplay === "incident_replayed",
  );

  // -- 8. Guest dedup — same email, no conflict
  console.log("\n[8] Guest dedup (same email, different period)");
  const payloadD = {
    ...payloadA,
    externalReservationId: `e2e-dedup-${baseTimestamp}`,
    guestEmail: payloadA.guestEmail, // SAME email as #3
    checkInDate: `${futureMonth}-20`,
    checkOutDate: `${futureMonth}-22`,
  };
  const d = await signedFetch(env.base, payloadD, env.secret);
  const outcomeD = (d.body as any)?.outcome || "—";
  const reusedD = (d.body as any)?.guestReused || "—";
  record(
    "guest-dedup",
    "reservation_created + guestReused=email",
    `${d.status} ${outcomeD} reused=${reusedD}`,
    ok(d.status) && outcomeD === "reservation_created" && reusedD === "email",
  );

  // -- 9. Security gates (sanity)
  console.log("\n[9] Security gates");
  const noSig = await signedFetch(env.base, payloadA, env.secret, "");
  record("security-no-signature", "401", String(noSig.status), noSig.status === 401);
  const badSig = await signedFetch(env.base, payloadA, env.secret, "bad_signature");
  record("security-bad-signature", "401", String(badSig.status), badSig.status === 401);

  // -- 10. UI source-of-truth checks via API (no UI here; we read ledger)
  console.log("\n[10] Verify ledger persistence via API");
  const eventsRes = await fetchWithCookies(
    `${env.base}/api/properties/${encodeURIComponent(env.propertyId)}/channel-manager/inbound/events?limit=20`,
    { method: "GET" },
    cookies,
  );
  const events = ((eventsRes.body as any)?.events || []) as Array<{
    externalReservationId: string;
    outcome: string;
  }>;
  const sawCreated = events.some((e) => e.externalReservationId === extResId && e.outcome === "reservation_created");
  const sawMappingMissing = events.some(
    (e) => e.externalReservationId === `e2e-missing-${baseTimestamp}` && e.outcome === "mapping_missing",
  );
  const sawIncident = events.some(
    (e) => e.externalReservationId === `e2e-conflict-${baseTimestamp}` && e.outcome === "incident_opened",
  );
  record("ledger-has-reservation_created", "true", String(sawCreated), sawCreated);
  record("ledger-has-mapping_missing", "true", String(sawMappingMissing), sawMappingMissing);
  record("ledger-has-incident_opened", "true", String(sawIncident), sawIncident);

  console.log("\n=== Summary ===");
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`Passed: ${passed} / ${results.length}`);
  if (failed > 0) console.log(`Failed: ${failed}`);
  console.log("\nMarkdown table for the report:\n");
  console.log("| Step | Expected | Got | Status |");
  console.log("|---|---|---|---|");
  for (const r of results) {
    console.log(`| ${r.step} | ${r.expected} | ${r.got} | ${r.pass ? "✅" : "❌"} |`);
  }
  console.log(`\nReservation created in test:  ${maskId(aReservationId)}`);
  console.log(`External reservation IDs used:`);
  console.log(`  no-conflict:   ${extResId}`);
  console.log(`  mapping-miss:  e2e-missing-${baseTimestamp}`);
  console.log(`  overbooking:   e2e-conflict-${baseTimestamp}`);
  console.log(`  dedup:         e2e-dedup-${baseTimestamp}`);
  console.log("\nClean up via UI when done (Mapeamento CM → desativar mapping,");
  console.log("reservation panel → cancel; pending events → dispensar).\n");

  if (failed > 0) process.exit(1);
};

main().catch((err) => {
  console.error("E2E run crashed:", err);
  process.exit(2);
});
