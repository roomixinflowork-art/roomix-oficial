import assert from "node:assert/strict";
import {
  DEFAULT_PAST_DAYS_OFFSET,
  MAX_PAST_DAYS_OFFSET,
  MIN_PAST_DAYS_OFFSET,
  addLocalDays,
  computeReservationMapStartDate,
  normalizePastDaysOffset,
  startOfLocalDay,
} from "../src/utils/reservationMapDate.ts";

const run = (label: string, fn: () => void) => {
  try {
    fn();
    process.stdout.write(`ok  ${label}\n`);
  } catch (error) {
    process.stderr.write(`FAIL ${label}\n${(error as Error).stack || error}\n`);
    process.exitCode = 1;
  }
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

run("DEFAULT_PAST_DAYS_OFFSET is 2 (today in 3rd column)", () => {
  assert.equal(DEFAULT_PAST_DAYS_OFFSET, 2);
});

run("normalizePastDaysOffset accepts 0..7", () => {
  for (let i = 0; i <= 7; i += 1) assert.equal(normalizePastDaysOffset(i), i);
});

run("normalizePastDaysOffset clamps negatives to 0", () => {
  assert.equal(normalizePastDaysOffset(-5), MIN_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(-0.4), MIN_PAST_DAYS_OFFSET);
});

run("normalizePastDaysOffset clamps over-max to 7", () => {
  assert.equal(normalizePastDaysOffset(30), MAX_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(99), MAX_PAST_DAYS_OFFSET);
});

run("normalizePastDaysOffset rounds down floats", () => {
  assert.equal(normalizePastDaysOffset(3.9), 3);
  assert.equal(normalizePastDaysOffset(0.6), 0);
});

run("normalizePastDaysOffset accepts numeric strings", () => {
  assert.equal(normalizePastDaysOffset("2"), 2);
  assert.equal(normalizePastDaysOffset("5"), 5);
});

run("normalizePastDaysOffset falls back to default on bad input", () => {
  assert.equal(normalizePastDaysOffset(undefined), DEFAULT_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(null), DEFAULT_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(""), DEFAULT_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset("abc"), DEFAULT_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(NaN), DEFAULT_PAST_DAYS_OFFSET);
  assert.equal(normalizePastDaysOffset(Infinity), DEFAULT_PAST_DAYS_OFFSET);
});

run("startOfLocalDay strips time component without UTC drift", () => {
  const noon = new Date(2026, 4, 25, 13, 45, 30, 250); // 25 May 2026 13:45:30.250 LOCAL
  const start = startOfLocalDay(noon);
  assert.equal(start.getFullYear(), 2026);
  assert.equal(start.getMonth(), 4);
  assert.equal(start.getDate(), 25);
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  assert.equal(start.getSeconds(), 0);
});

run("addLocalDays handles month/year rollover", () => {
  const dec31 = new Date(2026, 11, 31);
  const jan2 = addLocalDays(dec31, 2);
  assert.equal(jan2.getFullYear(), 2027);
  assert.equal(jan2.getMonth(), 0);
  assert.equal(jan2.getDate(), 2);
});

run("addLocalDays handles negative deltas across month boundary", () => {
  const mar1 = new Date(2026, 2, 1);
  const feb27 = addLocalDays(mar1, -2);
  assert.equal(feb27.getMonth(), 1);
  assert.equal(feb27.getDate(), 27);
});

run("computeReservationMapStartDate default offset = 2", () => {
  const today = new Date(2026, 4, 25); // 25 May 2026 LOCAL
  const visibleStart = computeReservationMapStartDate(today);
  assert.equal(visibleStart.getDate(), 23, "today=25 with offset 2 → start=23");
  assert.equal(visibleStart.getMonth(), 4);
  assert.equal(visibleStart.getFullYear(), 2026);
});

run("computeReservationMapStartDate offset 0 → today is column 1", () => {
  const today = new Date(2026, 4, 25);
  const start = computeReservationMapStartDate(today, 0);
  assert.equal(isoDay(start), isoDay(today));
});

run("computeReservationMapStartDate offset 7 → today is column 8", () => {
  const today = new Date(2026, 4, 25);
  const start = computeReservationMapStartDate(today, 7);
  // start should be 7 days BEFORE today
  assert.equal(start.getDate(), 18);
});

run("computeReservationMapStartDate clamps oversized offsets", () => {
  const today = new Date(2026, 4, 25);
  const start = computeReservationMapStartDate(today, 999);
  // Clamped to 7
  assert.equal(start.getDate(), 18);
});

run("computeReservationMapStartDate rolls over month boundary on offset", () => {
  // Today is the 1st of June → offset 2 should land on 30 May.
  const today = new Date(2026, 5, 1);
  const start = computeReservationMapStartDate(today, 2);
  assert.equal(start.getMonth(), 4);
  assert.equal(start.getDate(), 30);
});

run("computeReservationMapStartDate accepts string offsets (user input)", () => {
  const today = new Date(2026, 4, 25);
  const start = computeReservationMapStartDate(today, "4");
  assert.equal(start.getDate(), 21);
});

run("computeReservationMapStartDate falls back to default on bad config", () => {
  const today = new Date(2026, 4, 25);
  const start = computeReservationMapStartDate(today, "not-a-number");
  // Falls back to offset 2 → start = 23
  assert.equal(start.getDate(), 23);
});

if (process.exitCode) {
  process.stderr.write("\nreservation-map-date-smoke: FAILED\n");
} else {
  process.stdout.write("\nreservation-map-date-smoke: all assertions passed\n");
}
