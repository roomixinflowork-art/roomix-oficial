import { LucideIcon } from "lucide-react";

export type ReportTypeV2 = "summary" | "reservations" | "occupancy" | "financial" | "channels" | "guests" | "cancellations";

export type DateBasisType = "stay" | "created" | "checkin" | "checkout";

export type GroupingType = "daily" | "weekly" | "monthly";

export type ComparisonType = "none" | "previous" | "year";

export type ReportFiltersV2 = {
  propertyId?: string;
  from: string;
  to: string;
  dateBasis: DateBasisType;
  comparison: ComparisonType;
  grouping: GroupingType;
  status?: string;
  source?: string;
  channel?: string;
  roomTypeId?: string;
  roomId?: string;
  paymentStatus?: string;
  search?: string;
  page?: number;
  pageSize?: number;
};

export type KpiCardData = {
  id: string;
  label: string;
  value: string | number;
  comparisonLabel?: string;
  comparisonDelta?: number; // percentage delta (e.g. 5.2 for +5.2%)
  comparisonState?: "positive" | "negative" | "neutral";
  tooltipKey: string;
  accentClass?: string;
  icon: LucideIcon;
  drillDownSection?: string;
  prominence?: "primary" | "secondary";
};

export type TimeSeriesDataPoint = {
  label: string; // date string or period label
  value: number;
  comparisonValue?: number;
};
