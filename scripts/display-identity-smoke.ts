import assert from "node:assert/strict";
import {
  buildSystemBlockGuestEmail,
  formatTechnicalId,
  formatTruncatedId,
  getInvoiceDisplayCode,
  getReservationDisplayCode,
  getRoomDisplayName,
  getRoomShortCode,
  isSystemBlockGuest,
  SYSTEM_BLOCK_GUEST_EMAIL_SUFFIX,
} from "../src/utils/displayIdentity.ts";

const cases: Array<[string, () => void]> = [];
const c = (label: string, fn: () => void) => cases.push([label, fn]);

c("formatTruncatedId returns last 4 chars uppercase", () => {
  assert.equal(formatTruncatedId("D991B6A0-EE12-4116-9D6F-C3D0767B7831"), "7831");
});

c("formatTruncatedId honors custom length", () => {
  // "...C3D0767B7831", last 6 chars = "7B7831"
  assert.equal(formatTruncatedId("D991B6A0-EE12-4116-9D6F-C3D0767B7831", 6), "7B7831");
});

c("formatTruncatedId returns '' for empty input", () => {
  assert.equal(formatTruncatedId(""), "");
  assert.equal(formatTruncatedId(null), "");
  assert.equal(formatTruncatedId(undefined), "");
});

c("formatTechnicalId uses default prefix", () => {
  assert.equal(formatTechnicalId("ABC-DEF-1234"), "ID técnico: …F-1234");
});

c("getRoomDisplayName prefers displayName", () => {
  assert.equal(getRoomDisplayName({ displayName: "Suíte Master", id: "u1" }), "Suíte Master");
});

c("getRoomDisplayName ignores a UUID stored as name", () => {
  assert.equal(
    getRoomDisplayName({
      name: "UNIDADE D991B6A0-EE12-4116-9D6F-C3D0767B7831",
      number: 10,
    }),
    "Quarto 10",
  );
});

c("getRoomDisplayName ignores UUID stored as room number", () => {
  const name = getRoomDisplayName({
    id: "D991B6A0-EE12-4116-9D6F-C3D0767B7831",
    number: "D991B6A0-EE12-4116-9D6F-C3D0767B7831",
  });
  assert.equal(name, "Quarto …7831");
});

c("getRoomDisplayName falls back to room number", () => {
  assert.equal(getRoomDisplayName({ number: 10 }), "Quarto 10");
  assert.equal(getRoomDisplayName({ unitNumber: "101" }), "Quarto 101");
});

c("getRoomDisplayName falls back to tail of id when no name/number", () => {
  const name = getRoomDisplayName({ id: "D991B6A0-EE12-4116-9D6F-C3D0767B7831" });
  assert.ok(name.startsWith("Quarto …"), `expected tail format, got ${name}`);
  assert.ok(!name.includes("D991B6A0"));
});

c("getRoomDisplayName fallback for empty", () => {
  assert.equal(getRoomDisplayName(null), "Unidade sem nome");
  assert.equal(getRoomDisplayName({}), "Unidade sem nome");
});

c("getRoomShortCode pads numeric", () => {
  assert.equal(getRoomShortCode({ number: 10 }), "U-010");
  assert.equal(getRoomShortCode({ number: "5" }), "U-005");
});

c("getRoomShortCode uses tail when no number", () => {
  const code = getRoomShortCode({ id: "D991B6A0-EE12-4116-9D6F-C3D0767B7831" });
  assert.equal(code, "U-7831");
});

c("getRoomShortCode ignores UUID stored as room number", () => {
  const code = getRoomShortCode({
    id: "D991B6A0-EE12-4116-9D6F-C3D0767B7831",
    unitNumber: "D991B6A0-EE12-4116-9D6F-C3D0767B7831",
  });
  assert.equal(code, "U-7831");
});

c("getReservationDisplayCode prefers stored code", () => {
  assert.equal(
    getReservationDisplayCode({ reservationCode: "RES-2026-000123", id: "u1" }),
    "RES-2026-000123",
  );
});

c("getReservationDisplayCode ignores UUID stored as code", () => {
  const code = getReservationDisplayCode({
    reservationCode: "77E8EEC3-35FA-422C-AC66-BD64449F8023",
    id: "77E8EEC3-35FA-422C-AC66-BD64449F8023",
    createdAt: "2026-05-23",
  });
  assert.equal(code, "RES-2026-9F8023");
});

c("getReservationDisplayCode falls back to RES-{tail}", () => {
  assert.equal(
    getReservationDisplayCode({ id: "77E8EEC3-35FA-422C-AC66-BD64449F8023" }),
    "RES-9F8023",
  );
});

c("getInvoiceDisplayCode prefers stored number", () => {
  assert.equal(
    getInvoiceDisplayCode({ invoiceNumber: "FAT-2026-000123", id: "x" }),
    "FAT-2026-000123",
  );
});

c("getInvoiceDisplayCode builds from year + tail", () => {
  assert.equal(
    getInvoiceDisplayCode({ id: "77E8EEC3-35FA-422C-AC66-BD64449F8023", issueDate: "2026-05-23" }),
    "FAT-2026-9F8023",
  );
});

c("system-block guest email pattern", () => {
  const email = buildSystemBlockGuestEmail("prop-01");
  assert.ok(email.endsWith(SYSTEM_BLOCK_GUEST_EMAIL_SUFFIX));
  assert.ok(email.includes("prop-01"));
});

c("isSystemBlockGuest detects suffix", () => {
  assert.equal(isSystemBlockGuest({ email: "block.prop-01@roomix-system.internal" }), true);
  assert.equal(isSystemBlockGuest({ email: "maria@example.com" }), false);
  assert.equal(isSystemBlockGuest(null), false);
});

let failed = 0;
for (const [label, fn] of cases) {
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
  process.stderr.write(`\ndisplay-identity-smoke: ${failed} FAILED of ${cases.length}\n`);
} else {
  process.stdout.write(`\ndisplay-identity-smoke: all ${cases.length} assertions passed\n`);
}
