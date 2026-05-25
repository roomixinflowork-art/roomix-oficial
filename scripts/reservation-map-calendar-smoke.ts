import assert from "node:assert/strict";
import {
  getReservationMapCalendarMonthLabels,
  getReservationMapCalendarTitleParts,
  getReservationMapCalendarWeekdayLabels,
  getReservationMapCalendarYearBlock,
  shiftReservationMapCalendarViewDate,
} from "../src/utils/reservationMapCalendar";

const c = (name: string, fn: () => void) => {
  fn();
  console.log(`ok  ${name}`);
};

c("formats Portuguese month/year with natural capitalization", () => {
  const label = getReservationMapCalendarTitleParts(new Date(2026, 4, 1), "pt-BR")
    .map((part) => part.value)
    .join("");
  assert.equal(label, "Maio de 2026");
});

c("returns localized month labels without native date punctuation", () => {
  assert.deepEqual(getReservationMapCalendarMonthLabels("pt-BR").slice(0, 6), [
    "Jan",
    "Fev",
    "Mar",
    "Abr",
    "Mai",
    "Jun",
  ]);
  assert.equal(getReservationMapCalendarMonthLabels("en")[4], "May");
  assert.equal(getReservationMapCalendarMonthLabels("es")[0], "Ene");
});

c("returns localized weekday labels for the map calendar", () => {
  assert.deepEqual(getReservationMapCalendarWeekdayLabels("es").slice(0, 3), ["Dom", "Lun", "Mar"]);
});

c("builds a twelve-year block around the selected decade window", () => {
  assert.deepEqual(getReservationMapCalendarYearBlock(2026), [
    2016,
    2017,
    2018,
    2019,
    2020,
    2021,
    2022,
    2023,
    2024,
    2025,
    2026,
    2027,
  ]);
});

c("shifts day view by month without changing the selected day", () => {
  const shifted = shiftReservationMapCalendarViewDate(new Date(2026, 4, 23), "day", 1);
  assert.equal(shifted.toISOString().slice(0, 10), "2026-06-01");
});

c("shifts month view by year", () => {
  const shifted = shiftReservationMapCalendarViewDate(new Date(2026, 4, 23), "month", -1);
  assert.equal(shifted.toISOString().slice(0, 10), "2025-05-01");
});

c("shifts year view by twelve-year block", () => {
  const shifted = shiftReservationMapCalendarViewDate(new Date(2026, 4, 23), "year", 1);
  assert.equal(shifted.toISOString().slice(0, 10), "2038-05-01");
});

console.log("\nreservation-map-calendar-smoke: all assertions passed");
