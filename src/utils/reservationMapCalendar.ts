export type ReservationMapCalendarMode = "day" | "month" | "year";

export interface ReservationMapCalendarTitlePart {
  type: "month" | "year" | "literal";
  value: string;
}

const MONTH_LABELS = {
  "pt-BR": ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"],
  "en-US": ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  "es-ES": ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"],
} as const;

const WEEKDAY_LABELS = {
  "pt-BR": ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sab"],
  "en-US": ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  "es-ES": ["Dom", "Lun", "Mar", "Mie", "Jue", "Vie", "Sab"],
} as const;

export const normalizeReservationMapCalendarLocale = (locale?: string): keyof typeof MONTH_LABELS => {
  const normalized = (locale || "pt-BR").toLowerCase();
  if (normalized.startsWith("en")) return "en-US";
  if (normalized.startsWith("es")) return "es-ES";
  return "pt-BR";
};

const capitalizeFirst = (value: string) =>
  value ? `${value.charAt(0).toUpperCase()}${value.slice(1)}` : value;

export const getReservationMapCalendarMonthLabels = (locale?: string): string[] => {
  const normalized = normalizeReservationMapCalendarLocale(locale);
  return [...MONTH_LABELS[normalized]];
};

export const getReservationMapCalendarWeekdayLabels = (locale?: string): string[] => {
  const normalized = normalizeReservationMapCalendarLocale(locale);
  return [...WEEKDAY_LABELS[normalized]];
};

export const getReservationMapCalendarTitleParts = (
  date: Date,
  locale?: string,
): ReservationMapCalendarTitlePart[] => {
  const normalized = normalizeReservationMapCalendarLocale(locale);
  return new Intl.DateTimeFormat(normalized, { month: "long", year: "numeric" })
    .formatToParts(date)
    .filter((part) => part.type === "month" || part.type === "year" || part.type === "literal")
    .map((part) => ({
      type: part.type === "month" || part.type === "year" ? part.type : "literal",
      value: part.type === "month" ? capitalizeFirst(part.value) : part.value,
    }));
};

export const getReservationMapCalendarYearBlock = (year: number, blockSize = 12): number[] => {
  const startYear = Math.floor(year / blockSize) * blockSize;
  return Array.from({ length: blockSize }, (_, index) => startYear + index);
};

export const shiftReservationMapCalendarViewDate = (
  date: Date,
  mode: ReservationMapCalendarMode,
  direction: -1 | 1,
): Date => {
  const year = date.getFullYear();
  const month = date.getMonth();
  if (mode === "day") return new Date(year, month + direction, 1);
  if (mode === "month") return new Date(year + direction, month, 1);
  return new Date(year + direction * 12, month, 1);
};
