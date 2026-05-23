/**
 * Pure date helpers for the Reservation Map.
 * Lives outside React so it stays testable in plain Node (see
 * scripts/reservation-map-date-smoke.ts).
 *
 * Design contract:
 *   - All inputs/outputs use the user's LOCAL calendar day. We do not feed
 *     UTC into these helpers because that drifts the rendered grid by ±1 day
 *     when the user sits in a non-UTC timezone (the historical Roomix bug).
 *   - `pastDaysOffset` is the number of calendar days BEFORE "today" that
 *     the map should render. Default is 2 so today lands in the 3rd column.
 *   - The offset is applied on initial open, on the explicit "Hoje" action,
 *     and on property switch — never on manual prev/next navigation.
 */

export const DEFAULT_PAST_DAYS_OFFSET = 2;
export const MIN_PAST_DAYS_OFFSET = 0;
export const MAX_PAST_DAYS_OFFSET = 7;

/**
 * Clamp a raw offset value (string | number | unknown) into the supported
 * range. Returns DEFAULT_PAST_DAYS_OFFSET for non-finite / undefined input.
 */
export const normalizePastDaysOffset = (value: unknown): number => {
  if (value === undefined || value === null || value === "") return DEFAULT_PAST_DAYS_OFFSET;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_PAST_DAYS_OFFSET;
  const rounded = Math.floor(numeric);
  if (rounded < MIN_PAST_DAYS_OFFSET) return MIN_PAST_DAYS_OFFSET;
  if (rounded > MAX_PAST_DAYS_OFFSET) return MAX_PAST_DAYS_OFFSET;
  return rounded;
};

/**
 * Return a new Date at 00:00 LOCAL time for the same calendar day as `input`.
 * Equivalent to legacy startOfDay but kept here so the helper is self-contained.
 */
export const startOfLocalDay = (input: Date): Date => {
  const d = new Date(input.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
};

/**
 * Add `delta` calendar days (positive or negative) to `input`, preserving the
 * local 00:00 anchor.
 */
export const addLocalDays = (input: Date, delta: number): Date => {
  const d = startOfLocalDay(input);
  d.setDate(d.getDate() + delta);
  return d;
};

/**
 * Compute the visibleStartDate for the Reservation Map.
 *
 *   visibleStartDate = today - pastDaysOffset
 *
 * Today is captured at LOCAL midnight to avoid the UTC drift bug. The output
 * is also a local-midnight Date, ready to be consumed by buildDays().
 */
export const computeReservationMapStartDate = (
  today: Date,
  pastDaysOffsetRaw: unknown = DEFAULT_PAST_DAYS_OFFSET,
): Date => {
  const offset = normalizePastDaysOffset(pastDaysOffsetRaw);
  return addLocalDays(today, -offset);
};
