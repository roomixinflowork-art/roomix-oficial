export type RateScopeType = "property" | "room_type" | "room";

export type RateSourceType =
  | "manual"
  | "template"
  | "season"
  | "copied_period"
  | "exception";

export type RateTemplateStatus = "active" | "draft" | "archived";
export type SeasonStatus = "active" | "draft" | "inactive";
export type RateActionType =
  | "create_template"
  | "update_template"
  | "delete_template"
  | "apply_rate"
  | "copy_period"
  | "create_season"
  | "update_season"
  | "delete_season"
  | "create_restriction"
  | "update_restriction"
  | "delete_restriction"
  | "create_exception"
  | "update_exception"
  | "delete_exception"
  | "confirm_preview";

export type RateWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface WeekdayPrice {
  weekday: RateWeekday;
  amount: number;
  enabled: boolean;
}

export interface RateTemplate {
  id: string;
  propertyId: string;
  name: string;
  description: string;
  baseAmount: number;
  currency: string;
  status: RateTemplateStatus;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RateApplication {
  id: string;
  propertyId: string;
  rateTemplateId?: string;
  sourceType: RateSourceType;
  startDate: string;
  endDate: string;
  scopeType: RateScopeType;
  roomTypeIds: string[];
  roomIds: string[];
  weekdays: RateWeekday[];
  weekdayPrices: WeekdayPrice[];
  defaultPrice: number | null;
  preserveExceptions: boolean;
  replaceExisting: boolean;
  applyOnlyEmptyDates: boolean;
  includeMinNights: boolean;
  includeRestrictions: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Season {
  id: string;
  propertyId: string;
  name: string;
  startDate: string;
  endDate: string;
  rateTemplateId: string;
  color: string;
  status: SeasonStatus;
  scopeType: RateScopeType;
  roomTypeIds: string[];
  roomIds: string[];
}

export interface RateRestriction {
  id: string;
  propertyId: string;
  startDate: string;
  endDate: string;
  minNights: number;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
  packageName?: string;
  holidayName?: string;
  scopeType: RateScopeType;
  roomTypeIds: string[];
  roomIds: string[];
}

export interface RateException {
  id: string;
  propertyId: string;
  date: string;
  scopeType: RateScopeType;
  roomTypeId?: string;
  roomId?: string;
  amount: number;
  reason: string;
  source: RateSourceType;
}

export interface RateCalendarCellRestrictionSummary {
  closedToArrival?: boolean;
  closedToDeparture?: boolean;
  stopSell?: boolean;
  labels: string[];
}

export interface RateCalendarCell {
  date: string;
  propertyId: string;
  roomTypeId?: string;
  roomId?: string;
  finalAmount: number | null;
  sourceType: RateSourceType | "missing";
  sourceLabel: string;
  minNights: number;
  restrictions: RateCalendarCellRestrictionSummary;
  hasException: boolean;
  hasConflict: boolean;
  isMissingRate: boolean;
}

export interface RatePreviewValue {
  date: string;
  scopeType: RateScopeType;
  roomTypeId?: string;
  roomId?: string;
  amount: number | null;
  sourceType?: RateSourceType | "missing";
}

export interface RatePreviewConflict {
  id: string;
  severity: "info" | "warning" | "blocking";
  message: string;
  date?: string;
  roomTypeId?: string;
  roomId?: string;
}

export interface RatePreviewOptions {
  applyPrice: boolean;
  copyMinNights: boolean;
  copyRestrictions: boolean;
  preserveExceptions: boolean;
  replaceExceptions: boolean;
}

export interface RatePreview {
  id: string;
  propertyId: string;
  actionType: RateActionType;
  affectedDatesCount: number;
  affectedRoomsCount: number;
  affectedRoomTypesCount: number;
  currentValues: RatePreviewValue[];
  newValues: RatePreviewValue[];
  conflicts: RatePreviewConflict[];
  warnings: string[];
  options: RatePreviewOptions;
  summary: string;
}

export interface RateChangeHistory {
  id: string;
  propertyId: string;
  actionType: RateActionType;
  actorName: string;
  actorRole: string;
  createdAt: string;
  period: {
    startDate: string;
    endDate: string;
  };
  scope: {
    scopeType: RateScopeType;
    roomTypeIds: string[];
    roomIds: string[];
  };
  summary: string;
  metadata: Record<string, unknown>;
}

export interface RatesResponseMeta {
  propertyId: string;
  tenantId: string;
  generatedAt: string;
  source: "real";
}

export type CreateRateTemplatePayload = Pick<
  RateTemplate,
  "propertyId" | "name" | "description" | "baseAmount" | "currency" | "status"
>;

export type UpdateRateTemplatePayload = Partial<
  Pick<RateTemplate, "name" | "description" | "baseAmount" | "currency" | "status">
>;

export type ApplyRatePayload = Pick<
  RateApplication,
  | "propertyId"
  | "rateTemplateId"
  | "sourceType"
  | "startDate"
  | "endDate"
  | "scopeType"
  | "roomTypeIds"
  | "roomIds"
  | "weekdays"
  | "weekdayPrices"
  | "defaultPrice"
  | "preserveExceptions"
  | "replaceExisting"
  | "applyOnlyEmptyDates"
  | "includeMinNights"
  | "includeRestrictions"
>;

export interface CopyRatePeriodPayload {
  propertyId: string;
  sourceStartDate: string;
  sourceEndDate: string;
  targetStartDate: string;
  targetEndDate: string;
  scopeType: RateScopeType;
  roomTypeIds: string[];
  roomIds: string[];
  copyRate: boolean;
  copyMinNights: boolean;
  copyRestrictions: boolean;
  copyPackageRules: boolean;
  preserveExceptions: boolean;
  replaceExisting: boolean;
  applyOnlyEmptyDates: boolean;
}

export type CreateSeasonPayload = Omit<Season, "id">;

export type CreateRateRestrictionPayload = Omit<RateRestriction, "id">;

export interface RateCalendarFilters {
  startDate: string;
  endDate: string;
  scopeType?: RateScopeType;
  roomTypeIds?: string[];
  roomIds?: string[];
}

export type GenerateRatePreviewPayload =
  | ({ actionType: "apply_rate" } & ApplyRatePayload)
  | ({ actionType: "copy_period" } & CopyRatePeriodPayload)
  | ({ actionType: "create_season" } & CreateSeasonPayload)
  | ({ actionType: "create_restriction" } & CreateRateRestrictionPayload);

export interface ConfirmRatePreviewPayload {
  propertyId: string;
  previewId: string;
  actionType: RateActionType;
  confirmedByUserId?: string;
  options: RatePreviewOptions;
}
