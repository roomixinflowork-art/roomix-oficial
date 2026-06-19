import type {
  ApplyRatePayload,
  ConfirmRatePreviewPayload,
  CopyRatePeriodPayload,
  CreateRateRestrictionPayload,
  CreateRateTemplatePayload,
  CreateSeasonPayload,
  GenerateRatePreviewPayload,
  RateApplication,
  RateCalendarCell,
  RateCalendarFilters,
  RateChangeHistory,
  RateException,
  RatePreview,
  RateRestriction,
  RatesResponseMeta,
  RateTemplate,
  Season,
  UpdateRateTemplatePayload,
} from "../types/rates";
import {
  buildMockRateHistory,
  buildMockRateTemplates,
  buildMockRestrictions,
  buildMockSeasons,
  buildRatesMockWorkspace,
  calendarDatesMock,
  confirmMockRatePreview,
  generateMockRatePreview,
  getMockRateCalendar,
  launchWeekdaysMock,
  toRateHistoryMock,
  toRateTemplateMock,
  toSeasonMock,
  toSpecialPeriodMock,
  type CalendarDateMock,
  type LaunchWeekdayMock,
  type RateHistoryMock,
  type RateTemplateMock,
  type SeasonMock,
  type SpecialPeriodMock,
} from "./ratesMockService";

const DEFAULT_CURRENCY = "BRL";
const DEFAULT_ACTOR = "Operador ROOMIX";
const NO_FALLBACK_STATUS = new Set([401, 403, 404, 409, 429]);
const RATES_MOCK_FALLBACK_ENV = "ROOMIX_ALLOW_RATES_MOCK_FALLBACK";

type RatesFallbackMode = "mock" | "none";

export class RatesApiError extends Error {
  readonly status?: number;
  readonly code: string;
  readonly fallbackAllowed: boolean;

  constructor(message: string, options: { status?: number; code?: string; fallbackAllowed?: boolean } = {}) {
    super(message);
    this.name = "RatesApiError";
    this.status = options.status;
    this.code = options.code || "RATES_API_ERROR";
    this.fallbackAllowed = options.fallbackAllowed ?? !NO_FALLBACK_STATUS.has(options.status || 0);
  }
}

export interface RatesRequestOptions {
  fallback?: RatesFallbackMode;
  signal?: AbortSignal;
}

export interface RatesPartialError {
  endpoint: string;
  message: string;
  status?: number;
  code?: string;
}

export interface RatesWorkspaceViewData {
  propertyId: string;
  tenantId?: string;
  source: "real" | "mock" | "empty";
  status: "idle" | "loading" | "loaded" | "empty" | "error" | "stale_blocked";
  loadedAt?: string;
  meta?: RatesResponseMeta;
  isLoading: boolean;
  isFallback: boolean;
  isEmpty: boolean;
  fallbackReason?: string;
  accessError?: string;
  partialErrors?: RatesPartialError[];
  templates: RateTemplate[];
  seasons: Season[];
  restrictions: RateRestriction[];
  exceptions: RateException[];
  calendarCells: RateCalendarCell[];
  history: RateChangeHistory[];
  rateTemplates: RateTemplateMock[];
  seasonCards: SeasonMock[];
  specialPeriods: SpecialPeriodMock[];
  historyRows: RateHistoryMock[];
  calendarDates: CalendarDateMock[];
  launchWeekdays: LaunchWeekdayMock[];
}

type JsonInit = Omit<RequestInit, "body"> & {
  body?: unknown;
};

const encodeQuery = (params: Record<string, string | string[] | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      if (value.length) query.set(key, value.join(","));
    } else if (value) {
      query.set(key, value);
    }
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
};

const extractErrorCode = async (response: Response) => {
  try {
    const payload = await response.clone().json();
    if (payload && typeof payload.error === "string") return payload.error;
    if (payload && typeof payload.code === "string") return payload.code;
  } catch {
    // Keep the HTTP status as the source of truth if the response is not JSON.
  }
  return `HTTP_${response.status}`;
};

const isExplicitMockFallbackEnabled = () => {
  if (typeof process === "undefined") return false;
  return process.env?.[RATES_MOCK_FALLBACK_ENV] === "true";
};

export const isRatesMockFallbackAllowed = () =>
  isExplicitMockFallbackEnabled();

const assertJsonResponse = async (response: Response) => {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.toLowerCase().includes("application/json")) return;

  let preview = "";
  try {
    preview = (await response.clone().text()).slice(0, 120);
  } catch {
    preview = "";
  }

  const isHtml = /<!doctype html|<html[\s>]/i.test(preview) || contentType.toLowerCase().includes("text/html");
  throw new RatesApiError(
    isHtml
      ? "A API de tarifas respondeu HTML em vez de JSON."
      : "A API de tarifas respondeu um tipo inesperado.",
    {
      status: response.status,
      code: isHtml ? "RATES_API_HTML_RESPONSE" : "RATES_API_NON_JSON_RESPONSE",
      fallbackAllowed: false,
    },
  );
};

const requestJson = async <T>(path: string, init: JsonInit = {}): Promise<T> => {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: "include",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new RatesApiError("Solicitação de tarifas cancelada.", {
        code: "RATES_REQUEST_ABORTED",
        fallbackAllowed: false,
      });
    }
    throw new RatesApiError(error instanceof Error ? error.message : "Falha de rede em tarifas.", {
      code: "RATES_NETWORK_ERROR",
      fallbackAllowed: true,
    });
  }

  if (!response.ok) {
    await assertJsonResponse(response);
    const code = await extractErrorCode(response);
    throw new RatesApiError(`Falha na API de tarifas (${response.status}).`, {
      status: response.status,
      code,
      fallbackAllowed: !NO_FALLBACK_STATUS.has(response.status),
    });
  }

  await assertJsonResponse(response);
  try {
    return (await response.json()) as T;
  } catch {
    throw new RatesApiError("A API de tarifas retornou JSON inválido.", {
      status: response.status,
      code: "RATES_API_INVALID_JSON",
      fallbackAllowed: false,
    });
  }
};

export const shouldUseRatesMockFallback = (error: unknown) =>
  isRatesMockFallbackAllowed() && (error instanceof RatesApiError ? error.fallbackAllowed : true);

const withFallback = async <T>(
  request: () => Promise<T>,
  fallback: () => T,
  options: RatesRequestOptions = {},
): Promise<T> => {
  try {
    return await request();
  } catch (error) {
    if (options.fallback !== "mock" || !shouldUseRatesMockFallback(error)) {
      throw error;
    }
    return fallback();
  }
};

const toRatesPartialError = (endpoint: string, error: unknown): RatesPartialError => ({
  endpoint,
  message: error instanceof Error ? error.message : "Não foi possível carregar uma parte das tarifas.",
  status: error instanceof RatesApiError ? error.status : undefined,
  code: error instanceof RatesApiError ? error.code : undefined,
});

const canTreatAsPartialRatesError = (error: unknown) =>
  !(error instanceof RatesApiError) || error.fallbackAllowed;

const assertRatesResponseMeta = (
  meta: RatesResponseMeta | undefined,
  requestedPropertyId: string,
  endpoint: string,
) => {
  if (!meta || typeof meta !== "object") {
    throw new RatesApiError(`Resposta de ${endpoint} sem metadata de propriedade.`, {
      code: "RATES_RESPONSE_SCOPE_MISSING",
      fallbackAllowed: false,
    });
  }
  if (meta.propertyId !== requestedPropertyId || meta.source !== "real") {
    throw new RatesApiError(`Resposta de ${endpoint} não pertence à propriedade ativa.`, {
      code: "RATES_RESPONSE_SCOPE_MISMATCH",
      fallbackAllowed: false,
    });
  }
  if (!meta.tenantId || !meta.generatedAt) {
    throw new RatesApiError(`Resposta de ${endpoint} sem origem confiável.`, {
      code: "RATES_RESPONSE_ORIGIN_INCOMPLETE",
      fallbackAllowed: false,
    });
  }
};

const assertRatesItemsScoped = (
  items: Array<{ propertyId?: string }>,
  requestedPropertyId: string,
  endpoint: string,
) => {
  const leaked = items.find((item) => item.propertyId !== requestedPropertyId);
  if (leaked) {
    throw new RatesApiError(`Resposta de ${endpoint} contém dados de outra propriedade.`, {
      code: "RATES_RESPONSE_ITEM_SCOPE_MISMATCH",
      fallbackAllowed: false,
    });
  }
};

const workspaceFromBackend = ({
  propertyId,
  meta,
  templates,
  seasons,
  restrictions,
  exceptions,
  calendarCells,
  history,
  partialErrors = [],
}: {
  propertyId: string;
  meta: RatesResponseMeta;
  templates: RateTemplate[];
  seasons: Season[];
  restrictions: RateRestriction[];
  exceptions: RateException[];
  calendarCells: RateCalendarCell[];
  history: RateChangeHistory[];
  partialErrors?: RatesPartialError[];
}): RatesWorkspaceViewData => ({
  propertyId,
  tenantId: meta.tenantId,
  source: "real",
  status:
    templates.length === 0 &&
    seasons.length === 0 &&
    restrictions.length === 0 &&
    exceptions.length === 0 &&
    history.length === 0 &&
    !calendarCells.some((cell) => !cell.isMissingRate || cell.finalAmount !== null || cell.sourceType !== "missing")
      ? "empty"
      : "loaded",
  loadedAt: meta.generatedAt,
  meta,
  isLoading: false,
  isFallback: false,
  isEmpty:
    templates.length === 0 &&
    seasons.length === 0 &&
    restrictions.length === 0 &&
    exceptions.length === 0 &&
    history.length === 0 &&
    !calendarCells.some((cell) => !cell.isMissingRate || cell.finalAmount !== null || cell.sourceType !== "missing"),
  partialErrors,
  templates,
  seasons,
  restrictions,
  exceptions,
  calendarCells,
  history,
  rateTemplates: templates.map(toRateTemplateMock),
  seasonCards: seasons.map((season) => toSeasonMock(season, templates)),
  specialPeriods: restrictions.map((restriction) => toSpecialPeriodMock(restriction, templates)),
  historyRows: history.map(toRateHistoryMock),
  calendarDates: calendarDatesMock,
  launchWeekdays: launchWeekdaysMock,
});

export const buildEmptyRatesWorkspace = (
  propertyId: string,
  options: {
    isLoading?: boolean;
    accessError?: string;
    status?: RatesWorkspaceViewData["status"];
    tenantId?: string;
  } = {},
): RatesWorkspaceViewData => ({
  propertyId,
  tenantId: options.tenantId,
  source: "empty",
  status: options.status || (options.isLoading ? "loading" : options.accessError ? "error" : "empty"),
  isLoading: Boolean(options.isLoading),
  isFallback: false,
  isEmpty: true,
  accessError: options.accessError,
  templates: [],
  seasons: [],
  restrictions: [],
  exceptions: [],
  calendarCells: [],
  history: [],
  rateTemplates: [],
  seasonCards: [],
  specialPeriods: [],
  historyRows: [],
  calendarDates: calendarDatesMock,
  launchWeekdays: launchWeekdaysMock,
});

export const buildMockRatesWorkspace = (
  propertyId: string,
  currency = DEFAULT_CURRENCY,
  actorName = DEFAULT_ACTOR,
  fallbackReason?: string,
): RatesWorkspaceViewData => {
  const workspace = buildRatesMockWorkspace(propertyId, currency, actorName);
  return {
    propertyId,
    source: "mock",
    status: "loaded",
    isLoading: false,
    isFallback: true,
    isEmpty: false,
    fallbackReason,
    templates: workspace.templates,
    seasons: workspace.seasons,
    restrictions: workspace.restrictions,
    exceptions: [],
    calendarCells: getMockRateCalendar(propertyId, {
      startDate: calendarDatesMock[0]?.iso || "2026-04-30",
      endDate: calendarDatesMock[calendarDatesMock.length - 1]?.iso || "2027-01-01",
    }),
    history: workspace.history,
    rateTemplates: workspace.rateTemplates,
    seasonCards: workspace.seasonCards,
    specialPeriods: workspace.specialPeriods,
    historyRows: workspace.historyRows,
    calendarDates: workspace.calendarDates,
    launchWeekdays: workspace.launchWeekdays,
  };
};

const pathForProperty = (propertyId: string, suffix: string) =>
  `/api/properties/${encodeURIComponent(propertyId)}/${suffix}`;

export const ratesApiService = {
  buildEmptyRatesWorkspace,
  buildMockRatesWorkspace,
  shouldUseMockFallback: shouldUseRatesMockFallback,

  async loadRatesWorkspace(
    propertyId: string,
    options: RatesRequestOptions & {
      currency?: string;
      actorName?: string;
      calendarFilters?: RateCalendarFilters;
    } = {},
  ): Promise<RatesWorkspaceViewData> {
    try {
      const calendarFilters = options.calendarFilters || {
        startDate: calendarDatesMock[0]?.iso || "2026-04-30",
        endDate: calendarDatesMock[calendarDatesMock.length - 1]?.iso || "2027-01-01",
      };
      const [templatesResult, seasonsResult, restrictionsResult, exceptionsResult, calendarCellsResult, historyResult] =
        await Promise.allSettled([
        this.listRateTemplatesScoped(propertyId, options.currency || DEFAULT_CURRENCY, {
          signal: options.signal,
        }),
        this.listSeasonsScoped(propertyId, { signal: options.signal }),
        this.listRestrictionsScoped(propertyId, { signal: options.signal }),
        this.listRateExceptionsScoped(propertyId, { signal: options.signal }),
        this.getRateCalendarScoped(propertyId, calendarFilters, { signal: options.signal }),
        this.listRateHistoryScoped(propertyId, options.actorName || DEFAULT_ACTOR, {
          signal: options.signal,
        }),
      ]);
      const partialErrors: RatesPartialError[] = [];
      const takeResult = <T>(result: PromiseSettledResult<T>, endpoint: string, fallback: T, critical = false): T => {
        if (result.status === "fulfilled") return result.value;
        if (critical || !canTreatAsPartialRatesError(result.reason)) throw result.reason;
        partialErrors.push(toRatesPartialError(endpoint, result.reason));
        return fallback;
      };
      const templates = takeResult(templatesResult, "rate-templates", { items: [], meta: undefined as never });
      const seasons = takeResult(seasonsResult, "seasons", { items: [], meta: undefined as never });
      const restrictions = takeResult(restrictionsResult, "rate-restrictions", { items: [], meta: undefined as never });
      const exceptions = takeResult(exceptionsResult, "rate-exceptions", { items: [], meta: undefined as never });
      const calendarCells = takeResult(calendarCellsResult, "rate-calendar", { items: [], meta: undefined as never }, true);
      const history = takeResult(historyResult, "rate-history", { items: [], meta: undefined as never });

      return workspaceFromBackend({
        propertyId,
        meta:
          templates.meta ||
          seasons.meta ||
          restrictions.meta ||
          exceptions.meta ||
          calendarCells.meta ||
          history.meta,
        templates: templates.items,
        seasons: seasons.items,
        restrictions: restrictions.items,
        exceptions: exceptions.items,
        calendarCells: calendarCells.items,
        history: history.items,
        partialErrors,
      });
    } catch (error) {
      if (options.fallback !== "mock" || !shouldUseRatesMockFallback(error)) {
        throw error;
      }
      return buildMockRatesWorkspace(
        propertyId,
        options.currency || DEFAULT_CURRENCY,
        options.actorName || DEFAULT_ACTOR,
        error instanceof Error ? error.message : "API de tarifas indisponível.",
      );
    }
  },

  async listRateTemplates(
    propertyId: string,
    currency = DEFAULT_CURRENCY,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const scoped = await this.listRateTemplatesScoped(propertyId, currency, options);
        return scoped.items;
      },
      () => buildMockRateTemplates(propertyId, currency),
      options,
    );
  },

  async listRateTemplatesScoped(
    propertyId: string,
    currency = DEFAULT_CURRENCY,
    options: RatesRequestOptions = {},
  ): Promise<{ items: RateTemplate[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ rateTemplates: RateTemplate[]; meta?: RatesResponseMeta }>(
      pathForProperty(propertyId, "rate-templates"),
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "rate-templates");
    assertRatesItemsScoped(payload.rateTemplates || [], propertyId, "rate-templates");
    return { items: payload.rateTemplates || [], meta: payload.meta };
  },

  async createRateTemplate(payload: CreateRateTemplatePayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateTemplate: RateTemplate }>(
          pathForProperty(payload.propertyId, "rate-templates"),
          { method: "POST", body: payload },
        );
        return response.rateTemplate;
      },
      () => ({
        ...payload,
        id: `rate-template-${Date.now()}`,
        lastUsedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async updateRateTemplate(
    propertyId: string,
    rateTemplateId: string,
    payload: UpdateRateTemplatePayload,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateTemplate: RateTemplate }>(
          pathForProperty(propertyId, `rate-templates/${encodeURIComponent(rateTemplateId)}`),
          { method: "PATCH", body: payload },
        );
        return response.rateTemplate;
      },
      () => ({
        propertyId,
        id: rateTemplateId,
        name: payload.name || "Tarifa",
        description: payload.description || "",
        baseAmount: payload.baseAmount || 0,
        currency: payload.currency || DEFAULT_CURRENCY,
        status: payload.status || "draft",
        lastUsedAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async listSeasons(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const scoped = await this.listSeasonsScoped(propertyId, options);
        return scoped.items;
      },
      () => buildMockSeasons(propertyId),
      options,
    );
  },

  async listSeasonsScoped(
    propertyId: string,
    options: RatesRequestOptions = {},
  ): Promise<{ items: Season[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ seasons: Season[]; meta?: RatesResponseMeta }>(
      pathForProperty(propertyId, "seasons"),
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "seasons");
    assertRatesItemsScoped(payload.seasons || [], propertyId, "seasons");
    return { items: payload.seasons || [], meta: payload.meta };
  },

  async createSeason(payload: CreateSeasonPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ season: Season }>(
          pathForProperty(payload.propertyId, "seasons"),
          { method: "POST", body: payload },
        );
        return response.season;
      },
      () => ({
        ...payload,
        id: `season-${Date.now()}`,
      }),
      options,
    );
  },

  async updateSeason(
    propertyId: string,
    seasonId: string,
    payload: Partial<CreateSeasonPayload>,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ season: Season }>(
          pathForProperty(propertyId, `seasons/${encodeURIComponent(seasonId)}`),
          { method: "PATCH", body: payload },
        );
        return response.season;
      },
      () => ({
        propertyId,
        id: seasonId,
        name: payload.name || "Temporada",
        startDate: payload.startDate || new Date().toISOString().slice(0, 10),
        endDate: payload.endDate || new Date().toISOString().slice(0, 10),
        rateTemplateId: payload.rateTemplateId || "",
        color: payload.color || "bg-text-vibrant",
        status: payload.status || "draft",
        scopeType: payload.scopeType || "property",
        roomTypeIds: payload.roomTypeIds || [],
        roomIds: payload.roomIds || [],
      }),
      options,
    );
  },

  async deleteSeason(propertyId: string, seasonId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () =>
        requestJson<{ id: string; deleted: true }>(
          pathForProperty(propertyId, `seasons/${encodeURIComponent(seasonId)}`),
          { method: "DELETE" },
        ),
      () => ({ id: seasonId, deleted: true as const }),
      options,
    );
  },

  async listRestrictions(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const scoped = await this.listRestrictionsScoped(propertyId, options);
        return scoped.items;
      },
      () => buildMockRestrictions(propertyId),
      options,
    );
  },

  async listRestrictionsScoped(
    propertyId: string,
    options: RatesRequestOptions = {},
  ): Promise<{ items: RateRestriction[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ rateRestrictions: RateRestriction[]; meta?: RatesResponseMeta }>(
      pathForProperty(propertyId, "rate-restrictions"),
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "rate-restrictions");
    assertRatesItemsScoped(payload.rateRestrictions || [], propertyId, "rate-restrictions");
    return { items: payload.rateRestrictions || [], meta: payload.meta };
  },

  async createRateRestriction(payload: CreateRateRestrictionPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateRestriction: RateRestriction }>(
          pathForProperty(payload.propertyId, "rate-restrictions"),
          { method: "POST", body: payload },
        );
        return response.rateRestriction;
      },
      () => ({
        ...payload,
        id: `rate-restriction-${Date.now()}`,
      }),
      options,
    );
  },

  async updateRateRestriction(
    propertyId: string,
    restrictionId: string,
    payload: Partial<CreateRateRestrictionPayload>,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ rateRestriction: RateRestriction }>(
          pathForProperty(propertyId, `rate-restrictions/${encodeURIComponent(restrictionId)}`),
          { method: "PATCH", body: payload },
        );
        return response.rateRestriction;
      },
      () => ({
        propertyId,
        id: restrictionId,
        startDate: payload.startDate || new Date().toISOString().slice(0, 10),
        endDate: payload.endDate || new Date().toISOString().slice(0, 10),
        minNights: payload.minNights || 1,
        closedToArrival: Boolean(payload.closedToArrival),
        closedToDeparture: Boolean(payload.closedToDeparture),
        stopSell: Boolean(payload.stopSell),
        packageName: payload.packageName,
        holidayName: payload.holidayName,
        scopeType: payload.scopeType || "property",
        roomTypeIds: payload.roomTypeIds || [],
        roomIds: payload.roomIds || [],
      }),
      options,
    );
  },

  async deleteRateRestriction(
    propertyId: string,
    restrictionId: string,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () =>
        requestJson<{ id: string; deleted: true }>(
          pathForProperty(propertyId, `rate-restrictions/${encodeURIComponent(restrictionId)}`),
          { method: "DELETE" },
        ),
      () => ({ id: restrictionId, deleted: true as const }),
      options,
    );
  },

  async listRateExceptions(propertyId: string, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const scoped = await this.listRateExceptionsScoped(propertyId, options);
        return scoped.items;
      },
      () => [],
      options,
    );
  },

  async listRateExceptionsScoped(
    propertyId: string,
    options: RatesRequestOptions = {},
  ): Promise<{ items: RateException[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ rateExceptions: RateException[]; meta?: RatesResponseMeta }>(
      pathForProperty(propertyId, "rate-exceptions"),
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "rate-exceptions");
    assertRatesItemsScoped(payload.rateExceptions || [], propertyId, "rate-exceptions");
    return { items: payload.rateExceptions || [], meta: payload.meta };
  },

  async getRateCalendar(
    propertyId: string,
    filters: RateCalendarFilters,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const scoped = await this.getRateCalendarScoped(propertyId, filters, options);
        return scoped.items;
      },
      () => getMockRateCalendar(propertyId, filters),
      options,
    );
  },

  async getRateCalendarScoped(
    propertyId: string,
    filters: RateCalendarFilters,
    options: RatesRequestOptions = {},
  ): Promise<{ items: RateCalendarCell[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ cells: RateCalendarCell[]; meta?: RatesResponseMeta }>(
      `${pathForProperty(propertyId, "rate-calendar")}${encodeQuery({
        startDate: filters.startDate,
        endDate: filters.endDate,
        scopeType: filters.scopeType,
        roomTypeIds: filters.roomTypeIds,
        roomIds: filters.roomIds,
      })}`,
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "rate-calendar");
    assertRatesItemsScoped(payload.cells || [], propertyId, "rate-calendar");
    return { items: payload.cells || [], meta: payload.meta };
  },

  async generateRatePreview(payload: GenerateRatePreviewPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ preview: RatePreview }>(
          pathForProperty(payload.propertyId, "rate-preview"),
          { method: "POST", body: payload },
        );
        return response.preview;
      },
      () => generateMockRatePreview(payload),
      options,
    );
  },

  async applyRate(payload: ApplyRatePayload & { previewId?: string }, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => {
        const response = await requestJson<{ application: RateApplication }>(
          pathForProperty(payload.propertyId, "rate-applications"),
          { method: "POST", body: payload },
        );
        return response.application;
      },
      () => ({
        id: `rate-application-${Date.now()}`,
        propertyId: payload.propertyId,
        rateTemplateId: payload.rateTemplateId,
        sourceType: payload.sourceType,
        startDate: payload.startDate,
        endDate: payload.endDate,
        scopeType: payload.scopeType,
        roomTypeIds: payload.roomTypeIds,
        roomIds: payload.roomIds,
        weekdays: payload.weekdays,
        weekdayPrices: payload.weekdayPrices,
        defaultPrice: payload.defaultPrice,
        preserveExceptions: payload.preserveExceptions,
        replaceExisting: payload.replaceExisting,
        applyOnlyEmptyDates: payload.applyOnlyEmptyDates,
        includeMinNights: payload.includeMinNights,
        includeRestrictions: payload.includeRestrictions,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async copyRatePeriod(
    payload: CopyRatePeriodPayload & { previewId?: string },
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const response = await requestJson<{ application: RateApplication | null }>(
          pathForProperty(payload.propertyId, "rate-copy-period"),
          { method: "POST", body: payload },
        );
        return response.application;
      },
      () => ({
        id: `rate-copy-${Date.now()}`,
        propertyId: payload.propertyId,
        sourceType: "copied_period" as const,
        startDate: payload.targetStartDate,
        endDate: payload.targetEndDate,
        scopeType: payload.scopeType,
        roomTypeIds: payload.roomTypeIds,
        roomIds: payload.roomIds,
        weekdays: [0, 1, 2, 3, 4, 5, 6] as RateApplication["weekdays"],
        weekdayPrices: [],
        defaultPrice: null,
        preserveExceptions: payload.preserveExceptions,
        replaceExisting: payload.replaceExisting,
        applyOnlyEmptyDates: payload.applyOnlyEmptyDates,
        includeMinNights: payload.copyMinNights,
        includeRestrictions: payload.copyRestrictions,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      options,
    );
  },

  async confirmRatePreview(payload: ConfirmRatePreviewPayload, options: RatesRequestOptions = {}) {
    return withFallback(
      async () => confirmMockRatePreview(payload),
      () => confirmMockRatePreview(payload),
      options,
    );
  },

  async listRateHistory(
    propertyId: string,
    actorName = DEFAULT_ACTOR,
    options: RatesRequestOptions = {},
  ) {
    return withFallback(
      async () => {
        const scoped = await this.listRateHistoryScoped(propertyId, actorName, options);
        return scoped.items;
      },
      () => buildMockRateHistory(propertyId, actorName),
      options,
    );
  },

  async listRateHistoryScoped(
    propertyId: string,
    actorName = DEFAULT_ACTOR,
    options: RatesRequestOptions = {},
  ): Promise<{ items: RateChangeHistory[]; meta: RatesResponseMeta }> {
    const payload = await requestJson<{ history: RateChangeHistory[]; meta?: RatesResponseMeta }>(
      pathForProperty(propertyId, "rate-history"),
      { signal: options.signal },
    );
    assertRatesResponseMeta(payload.meta, propertyId, "rate-history");
    assertRatesItemsScoped(payload.history || [], propertyId, "rate-history");
    return { items: payload.history || [], meta: payload.meta };
  },
};
