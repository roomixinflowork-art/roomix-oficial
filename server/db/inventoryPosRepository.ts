import crypto from "node:crypto";
import type { PoolClient } from "pg";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
  type RoomixPostgresPool,
} from "./database.ts";
import { hasPermission, SecurityError, type AuthContext } from "../security.ts";
import { inventoryPosPlanIncluded } from "../planGates.ts";

type DbTransaction = {
  provider: DatabaseProvider;
  run(sql: string, params?: unknown[]): Promise<number>;
  one<T>(sql: string, params?: unknown[]): Promise<T | null>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
};

export class InventoryPosError extends SecurityError {}

export type InventoryPosAvailability = {
  pos: boolean;
  minibar: boolean;
  reception: boolean;
  direct: boolean;
};

export type InventoryPosItem = {
  id: string;
  propertyId: string;
  type: "product" | "service";
  name: string;
  category: string;
  sku: string | null;
  description: string | null;
  priceCents: number;
  costCents: number | null;
  promotionalPriceCents: number | null;
  saleUnit: string;
  stockControlled: boolean;
  minimumStock: number;
  stock: number | null;
  active: boolean;
  allowDiscount: boolean;
  allowPriceOverride: boolean;
  requireAvailableStock: boolean;
  allowNegativeStock: boolean;
  stockDecrementMode: "automatic" | "manual";
  defaultLocationId: string | null;
  availability: InventoryPosAvailability;
  lastMovementAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type InventoryPosLocation = {
  id: string;
  propertyId: string;
  name: string;
  code: string;
  status: "active" | "inactive";
  isDefault: boolean;
};

export type InventoryPosHistoryEvent = {
  id: string;
  occurredAt: string;
  type: "sale" | "stay_charge" | "stock_adjustment" | "loss" | "cancellation";
  description: string;
  reservationId: string | null;
  reservationCode: string | null;
  roomName: string | null;
  valueCents: number | null;
  actorUserId: string;
  actorName: string;
  status: string;
  saleId: string | null;
};

export type InventoryPosBootstrap = {
  items: InventoryPosItem[];
  locations: InventoryPosLocation[];
  summary: {
    activeItems: number;
    totalStockValueCents: number | null;
    lowStockCount: number;
    monthMovementCount: number;
    activeLocationCount: number;
  };
  capabilities: {
    manageItems: boolean;
    adjustStock: boolean;
    viewCost: boolean;
    createSale: boolean;
    applyDiscount: boolean;
    cancelSale: boolean;
    viewHistory: boolean;
    viewReports: boolean;
    exportData: boolean;
  };
  plan: { tier: string; itemLimit: number | null };
  integrations: { imageUpload: false; roomixDirect: false; stayChargeLedger: "linked_only" };
};

export type InventoryPosStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  getBootstrap(context: AuthContext, propertyId: string): Promise<InventoryPosBootstrap>;
  createLocation(context: AuthContext, propertyId: string, input: unknown): Promise<InventoryPosLocation>;
  createItem(context: AuthContext, propertyId: string, input: unknown): Promise<InventoryPosItem>;
  updateItem(context: AuthContext, propertyId: string, itemId: string, input: unknown): Promise<InventoryPosItem>;
  removeItem(context: AuthContext, propertyId: string, itemId: string): Promise<{ id: string; disposition: "deleted" | "deactivated" }>;
  adjustStock(context: AuthContext, propertyId: string, input: unknown): Promise<{ item: InventoryPosItem; movementId: string }>;
  listEligibleStays(context: AuthContext, propertyId: string): Promise<any[]>;
  createSale(
    context: AuthContext,
    propertyId: string,
    input: unknown,
    options: { canApplyDiscount: boolean },
  ): Promise<{ sale: any; replayed: boolean }>;
  cancelSale(context: AuthContext, propertyId: string, saleId: string, input: unknown): Promise<{ sale: any; replayed: boolean }>;
  getHistory(context: AuthContext, propertyId: string, filters?: Record<string, unknown>): Promise<{ rows: InventoryPosHistoryEvent[]; totalCount: number; page: number; pageSize: number; users: Array<{ id: string; name: string }>; summary: { salesCents: number; stayCharges: number; stockAdjustments: number; cancellations: number } }>;
  getReports(context: AuthContext, propertyId: string, filters?: Record<string, unknown>): Promise<any>;
};

type PropertyScope = {
  id: string;
  tenantId: string;
  organizationId: string;
  planTier: string;
  itemLimit: number | null;
};

type ItemRow = {
  id: string;
  property_id: string;
  default_location_id: string | null;
  item_type: "product" | "service";
  name: string;
  category: string;
  sku: string | null;
  description: string | null;
  price_cents: number | string;
  cost_cents: number | string;
  promotional_price_cents: number | string | null;
  sale_unit: string;
  stock_controlled: boolean | number;
  minimum_stock: number | string;
  active: boolean | number;
  allow_discount: boolean | number;
  allow_price_override: boolean | number;
  require_available_stock: boolean | number;
  allow_negative_stock: boolean | number;
  stock_decrement_mode: "automatic" | "manual";
  availability_json: unknown;
  stock_quantity: number | string | null;
  last_movement_at: string | null;
  created_at: string;
  updated_at: string;
};

type LocationRow = {
  id: string;
  property_id: string;
  name: string;
  code: string;
  status: "active" | "inactive";
  is_default: boolean | number;
};

const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const nowIso = () => new Date().toISOString();
const isoValue = (value: unknown) => {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value || ""));
  return Number.isNaN(parsed.getTime()) ? String(value || "") : parsed.toISOString();
};
const isTrue = (value: unknown) => value === true || value === 1;
const adaptPostgresSql = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};
const sqliteParams = (params: unknown[]) =>
  params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value)) as any[];
const sqliteTx = (db: RoomixDatabase): DbTransaction => ({
  provider: "sqlite",
  async run(sql, params = []) {
    return Number(db.prepare(sql).run(...sqliteParams(params)).changes || 0);
  },
  async one<T>(sql: string, params: unknown[] = []) {
    return (db.prepare(sql).get(...sqliteParams(params)) as T | undefined) || null;
  },
  async all<T>(sql: string, params: unknown[] = []) {
    return db.prepare(sql).all(...sqliteParams(params)) as T[];
  },
});
const postgresTx = (client: PoolClient): DbTransaction => ({
  provider: "postgres",
  async run(sql, params = []) {
    return (await client.query(adaptPostgresSql(sql), params)).rowCount || 0;
  },
  async one<T>(sql: string, params: unknown[] = []) {
    const result = await client.query(adaptPostgresSql(sql), params);
    return (result.rows[0] as T | undefined) || null;
  },
  async all<T>(sql: string, params: unknown[] = []) {
    return (await client.query(adaptPostgresSql(sql), params)).rows as T[];
  },
});

const textValue = (value: unknown, code: string, max = 160) => {
  const text = String(value ?? "").trim();
  if (!text) throw new InventoryPosError(400, code);
  if (text.length > max) throw new InventoryPosError(400, `${code}_TOO_LONG`);
  return text;
};
const optionalText = (value: unknown, max = 500) => {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text.length > max) throw new InventoryPosError(400, "INVENTORY_TEXT_TOO_LONG");
  return text;
};
const integerValue = (value: unknown, code: string, minimum = 0) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum) throw new InventoryPosError(400, code);
  return number;
};
const booleanValue = (value: unknown, fallback: boolean) =>
  value === undefined ? fallback : value === true || value === 1 || value === "true";
const asObject = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};
const parseJson = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
};
const normalizeAvailability = (value: unknown): InventoryPosAvailability => {
  const source = asObject(value);
  return {
    pos: source.pos !== false,
    minibar: booleanValue(source.minibar, false),
    reception: booleanValue(source.reception, false),
    direct: false,
  };
};

const normalizePlan = (value: unknown) => {
  const normalized = String(value || "starter").trim().toLowerCase();
  return normalized === "pro" ? "growth" : normalized;
};
const planLimit = (plan: string) => {
  if (plan === "enterprise" || plan === "platform sandbox") return null;
  if (plan === "growth" || plan === "evolution") return 500;
  return 0;
};

const toItem = (row: ItemRow, canViewCost: boolean): InventoryPosItem => ({
  id: row.id,
  propertyId: row.property_id,
  type: row.item_type,
  name: row.name,
  category: row.category,
  sku: row.sku,
  description: row.description,
  priceCents: Number(row.price_cents || 0),
  costCents: canViewCost ? Number(row.cost_cents || 0) : null,
  promotionalPriceCents: row.promotional_price_cents === null ? null : Number(row.promotional_price_cents),
  saleUnit: row.sale_unit,
  stockControlled: isTrue(row.stock_controlled),
  minimumStock: Number(row.minimum_stock || 0),
  stock: isTrue(row.stock_controlled) ? Number(row.stock_quantity || 0) : null,
  active: isTrue(row.active),
  allowDiscount: isTrue(row.allow_discount),
  allowPriceOverride: isTrue(row.allow_price_override),
  requireAvailableStock: isTrue(row.require_available_stock),
  allowNegativeStock: isTrue(row.allow_negative_stock),
  stockDecrementMode: row.stock_decrement_mode,
  defaultLocationId: row.default_location_id,
  availability: normalizeAvailability(parseJson(row.availability_json, {})),
  lastMovementAt: row.last_movement_at,
  createdAt: isoValue(row.created_at),
  updatedAt: isoValue(row.updated_at),
});

const toLocation = (row: LocationRow): InventoryPosLocation => ({
  id: row.id,
  propertyId: row.property_id,
  name: row.name,
  code: row.code,
  status: row.status,
  isDefault: isTrue(row.is_default),
});

const itemSelect = `
  SELECT i.*,
    COALESCE((SELECT SUM(b.quantity) FROM inventory_pos_stock_balances b
      WHERE b.item_id = i.id AND b.property_id = i.property_id
        AND b.tenant_id = i.tenant_id AND b.organization_id = i.organization_id), 0) AS stock_quantity,
    (SELECT MAX(m.created_at) FROM inventory_pos_movements m
      WHERE m.item_id = i.id AND m.property_id = i.property_id
        AND m.tenant_id = i.tenant_id AND m.organization_id = i.organization_id) AS last_movement_at
  FROM inventory_pos_items i`;

const getScope = async (tx: DbTransaction, context: AuthContext, propertyId: string): Promise<PropertyScope> => {
  if (!propertyId) throw new InventoryPosError(400, "PROPERTY_REQUIRED");
  const property = await tx.one<{
    id: string;
    tenant_id: string;
    organization_id: string;
    plan_code: string | null;
  }>(
    `SELECT p.id, p.tenant_id, p.organization_id,
       COALESCE(
         (SELECT pl.code FROM subscriptions s JOIN plans pl ON pl.id = s.plan_id
          WHERE s.tenant_id = p.tenant_id AND s.property_id = p.id
            AND s.deleted_at IS NULL AND pl.deleted_at IS NULL
          ORDER BY s.created_at DESC LIMIT 1),
         (SELECT o.plan_code FROM organizations o
          WHERE o.id = p.organization_id AND o.tenant_id = p.tenant_id LIMIT 1)
       ) AS plan_code
     FROM properties p
     WHERE p.id = ? AND p.tenant_id = ? AND p.status = 'active' AND p.deleted_at IS NULL
     LIMIT 1`,
    [propertyId, context.tenantId],
  );
  if (!property) throw new InventoryPosError(404, "PROPERTY_NOT_FOUND");
  if (!(context.canAccessAllProperties || context.securityRole === "SUPER_ADMIN_ROOMIX")) {
    const membership = await tx.one<{ id: string }>(
      `SELECT id FROM user_property_access
       WHERE tenant_id = ? AND property_id = ? AND user_id = ?
         AND status = 'active' AND deleted_at IS NULL LIMIT 1`,
      [context.tenantId, propertyId, context.actorUserId],
    );
    if (!membership || !context.allowedPropertyIds.includes(propertyId)) {
      throw new InventoryPosError(403, "PROPERTY_FORBIDDEN");
    }
  }
  const tier = normalizePlan(property.plan_code);
  if (!inventoryPosPlanIncluded(tier)) {
    throw new InventoryPosError(403, "INVENTORY_POS_NOT_INCLUDED");
  }
  return {
    id: property.id,
    tenantId: property.tenant_id,
    organizationId: property.organization_id,
    planTier: tier,
    itemLimit: context.securityRole === "SUPER_ADMIN_ROOMIX" ? null : planLimit(tier),
  };
};

const listItems = async (tx: DbTransaction, scope: PropertyScope, canViewCost: boolean) => {
  const rows = await tx.all<ItemRow>(
    `${itemSelect}
     WHERE i.property_id = ? AND i.tenant_id = ? AND i.organization_id = ? AND i.deleted_at IS NULL
     ORDER BY i.active DESC, lower(i.name) ASC`,
    [scope.id, scope.tenantId, scope.organizationId],
  );
  return rows.map((row) => toItem(row, canViewCost));
};

const getItemRow = async (tx: DbTransaction, scope: PropertyScope, itemId: string, lock = false) => {
  const row = await tx.one<ItemRow>(
    `${itemSelect}
     WHERE i.id = ? AND i.property_id = ? AND i.tenant_id = ? AND i.organization_id = ? AND i.deleted_at IS NULL
     LIMIT 1${lock && tx.provider === "postgres" ? " FOR UPDATE" : ""}`,
    [itemId, scope.id, scope.tenantId, scope.organizationId],
  );
  if (!row) throw new InventoryPosError(404, "INVENTORY_ITEM_NOT_FOUND");
  return row;
};

const getLocationRow = async (tx: DbTransaction, scope: PropertyScope, locationId: string) => {
  const row = await tx.one<LocationRow>(
    `SELECT * FROM inventory_pos_locations
     WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?
       AND status = 'active' AND deleted_at IS NULL LIMIT 1`,
    [locationId, scope.id, scope.tenantId, scope.organizationId],
  );
  if (!row) throw new InventoryPosError(404, "INVENTORY_LOCATION_NOT_FOUND");
  return row;
};

const normalizeItemInput = (input: unknown, existing?: ItemRow | null) => {
  const source = asObject(input);
  const type = String(source.type ?? source.itemType ?? existing?.item_type ?? "product");
  if (type !== "product" && type !== "service") throw new InventoryPosError(400, "INVENTORY_ITEM_TYPE_INVALID");
  const priceCents = integerValue(source.priceCents ?? existing?.price_cents ?? 0, "INVENTORY_PRICE_INVALID");
  const costCents = integerValue(source.costCents ?? existing?.cost_cents ?? 0, "INVENTORY_COST_INVALID");
  const promotionalRaw = source.promotionalPriceCents ?? existing?.promotional_price_cents ?? null;
  const promotionalPriceCents = promotionalRaw === null || promotionalRaw === ""
    ? null
    : integerValue(promotionalRaw, "INVENTORY_PROMOTIONAL_PRICE_INVALID");
  if (promotionalPriceCents !== null && promotionalPriceCents > priceCents) {
    throw new InventoryPosError(400, "INVENTORY_PROMOTIONAL_PRICE_INVALID");
  }
  const stockControlled = type === "product" && booleanValue(source.stockControlled, existing ? isTrue(existing.stock_controlled) : true);
  const availability = normalizeAvailability(source.availability ?? parseJson(existing?.availability_json, {}));
  return {
    type,
    name: textValue(source.name ?? existing?.name, "INVENTORY_ITEM_NAME_REQUIRED", 120),
    category: textValue(source.category ?? existing?.category, "INVENTORY_CATEGORY_REQUIRED", 80),
    sku: optionalText(source.sku ?? existing?.sku, 80),
    description: optionalText(source.description ?? existing?.description, 160),
    priceCents,
    costCents,
    promotionalPriceCents,
    saleUnit: textValue(source.saleUnit ?? existing?.sale_unit ?? "unid", "INVENTORY_SALE_UNIT_REQUIRED", 20),
    stockControlled,
    minimumStock: stockControlled
      ? integerValue(source.minimumStock ?? existing?.minimum_stock ?? 0, "INVENTORY_MINIMUM_STOCK_INVALID")
      : 0,
    active: booleanValue(source.active, existing ? isTrue(existing.active) : true),
    allowDiscount: booleanValue(source.allowDiscount, existing ? isTrue(existing.allow_discount) : false),
    allowPriceOverride: booleanValue(source.allowPriceOverride, existing ? isTrue(existing.allow_price_override) : false),
    requireAvailableStock: stockControlled && booleanValue(source.requireAvailableStock, existing ? isTrue(existing.require_available_stock) : true),
    allowNegativeStock: stockControlled && booleanValue(source.allowNegativeStock, existing ? isTrue(existing.allow_negative_stock) : false),
    stockDecrementMode: String(source.stockDecrementMode ?? existing?.stock_decrement_mode ?? "automatic") === "manual" ? "manual" as const : "automatic" as const,
    defaultLocationId: optionalText(source.defaultLocationId ?? existing?.default_location_id, 100),
    availability,
    initialStock: stockControlled ? integerValue(source.initialStock ?? 0, "INVENTORY_INITIAL_STOCK_INVALID") : 0,
  };
};

const insertMovement = async (
  tx: DbTransaction,
  scope: PropertyScope,
  input: {
    itemId: string;
    locationId: string;
    saleId?: string | null;
    reservationId?: string | null;
    type: string;
    direction: "in" | "out";
    quantity: number;
    previous: number;
    resulting: number;
    reason: string;
    actorUserId: string;
  },
) => {
  const id = newId("inv-mov");
  await tx.run(
    `INSERT INTO inventory_pos_movements (
      id, tenant_id, organization_id, property_id, item_id, location_id,
      sale_id, reservation_id, movement_type, direction, quantity,
      previous_balance, resulting_balance, reason, actor_user_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, scope.tenantId, scope.organizationId, scope.id, input.itemId, input.locationId,
      input.saleId || null, input.reservationId || null, input.type, input.direction,
      input.quantity, input.previous, input.resulting, input.reason, input.actorUserId, nowIso(),
    ],
  );
  return id;
};

const getBalance = async (
  tx: DbTransaction,
  scope: PropertyScope,
  itemId: string,
  locationId: string,
  lock = false,
) => {
  const row = await tx.one<{ quantity: number | string }>(
    `SELECT quantity FROM inventory_pos_stock_balances
     WHERE item_id = ? AND location_id = ? AND property_id = ?
       AND tenant_id = ? AND organization_id = ?
     LIMIT 1${lock && tx.provider === "postgres" ? " FOR UPDATE" : ""}`,
    [itemId, locationId, scope.id, scope.tenantId, scope.organizationId],
  );
  return row ? Number(row.quantity) : 0;
};

const setBalance = async (
  tx: DbTransaction,
  scope: PropertyScope,
  itemId: string,
  locationId: string,
  quantity: number,
) => {
  await tx.run(
    `INSERT INTO inventory_pos_stock_balances (
      tenant_id, organization_id, property_id, item_id, location_id, quantity, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (item_id, location_id) DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at`,
    [scope.tenantId, scope.organizationId, scope.id, itemId, locationId, quantity, nowIso()],
  );
};

const isUniqueViolation = (error: unknown) =>
  Boolean(error && typeof error === "object" && "code" in error && String((error as any).code) === "23505")
  || (error instanceof Error && /UNIQUE constraint failed/i.test(error.message));

const fingerprintSale = (input: Record<string, any>) => {
  const items = Array.isArray(input.items)
    ? input.items.map((item: any) => ({ itemId: String(item.itemId || ""), quantity: Number(item.quantity || 0) }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId))
    : [];
  return crypto.createHash("sha256").update(JSON.stringify({
    items,
    chargeMode: input.chargeMode,
    paymentMethod: input.paymentMethod,
    reservationId: input.reservationId || null,
    discountCents: Number(input.discountCents || 0),
  })).digest("hex");
};

const loadSale = async (tx: DbTransaction, scope: PropertyScope, saleId: string) => {
  const sale = await tx.one<any>(
    `SELECT s.*, r.reservation_code, rooms.name AS room_name, g.full_name AS guest_name
     FROM inventory_pos_sales s
     LEFT JOIN reservations r ON r.id = s.reservation_id AND r.property_id = s.property_id
       AND r.tenant_id = s.tenant_id AND r.organization_id = s.organization_id
     LEFT JOIN rooms ON rooms.id = s.room_id AND rooms.property_id = s.property_id
       AND rooms.tenant_id = s.tenant_id AND rooms.organization_id = s.organization_id
     LEFT JOIN guests g ON g.id = s.guest_id AND g.property_id = s.property_id
       AND g.tenant_id = s.tenant_id AND g.organization_id = s.organization_id
     WHERE s.id = ? AND s.property_id = ? AND s.tenant_id = ? AND s.organization_id = ?
     LIMIT 1`,
    [saleId, scope.id, scope.tenantId, scope.organizationId],
  );
  if (!sale) throw new InventoryPosError(404, "INVENTORY_SALE_NOT_FOUND");
  const items = await tx.all<any>(
    `SELECT id, item_id, item_name, sku, quantity, unit_price_cents, discount_cents, total_cents
     FROM inventory_pos_sale_items
     WHERE sale_id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?
     ORDER BY created_at ASC`,
    [saleId, scope.id, scope.tenantId, scope.organizationId],
  );
  return {
    id: sale.id,
    status: sale.status,
    chargeMode: sale.charge_mode,
    paymentMethod: sale.payment_method,
    reservationId: sale.reservation_id,
    reservationCode: sale.reservation_code,
    guestId: sale.guest_id,
    guestName: sale.guest_name,
    roomId: sale.room_id,
    roomName: sale.room_name,
    subtotalCents: Number(sale.subtotal_cents),
    discountCents: Number(sale.discount_cents),
    totalCents: Number(sale.total_cents),
    completedAt: isoValue(sale.completed_at),
    cancelledAt: sale.cancelled_at ? isoValue(sale.cancelled_at) : null,
    cancelReason: sale.cancel_reason,
    items: items.map((item) => ({
      id: item.id,
      itemId: item.item_id,
      name: item.item_name,
      sku: item.sku,
      quantity: Number(item.quantity),
      unitPriceCents: Number(item.unit_price_cents),
      discountCents: Number(item.discount_cents),
      totalCents: Number(item.total_cents),
    })),
  };
};

const dateOnly = (value: unknown, fallback: string) => {
  const text = String(value || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : fallback;
};
const startOfDay = (date: string) => `${date}T00:00:00.000Z`;
const nextDay = (date: string) => {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString();
};

const createStore = (provider: DatabaseProvider): InventoryPosStore => {
  const sqlite = provider === "sqlite" ? openRoomixDatabase() : null;
  const pool: RoomixPostgresPool | null = provider === "postgres" ? openPostgresPool() : null;

  const withReader = async <T>(fn: (tx: DbTransaction) => Promise<T>) => {
    if (sqlite) return fn(sqliteTx(sqlite));
    const client = await pool!.connect();
    try {
      return await fn(postgresTx(client));
    } finally {
      client.release();
    }
  };

  const withTransaction = async <T>(fn: (tx: DbTransaction) => Promise<T>) => {
    if (sqlite) {
      sqlite.exec("BEGIN IMMEDIATE;");
      try {
        const result = await fn(sqliteTx(sqlite));
        sqlite.exec("COMMIT;");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK;");
        throw error;
      }
    }
    const client = await pool!.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(postgresTx(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  const store: InventoryPosStore = {
    provider,
    async close() {
      if (sqlite) sqlite.close();
      if (pool) await closePostgresPool(pool);
    },

    async getBootstrap(context, propertyId) {
      return withReader(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const canViewCost = hasPermission(context, "inventory:view_cost");
        const items = await listItems(tx, scope, canViewCost);
        const locations = (await tx.all<LocationRow>(
          `SELECT * FROM inventory_pos_locations
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL
           ORDER BY is_default DESC, lower(name) ASC`,
          [scope.id, scope.tenantId, scope.organizationId],
        )).map(toLocation);
        const monthStart = new Date();
        monthStart.setUTCDate(1);
        monthStart.setUTCHours(0, 0, 0, 0);
        const movementCount = await tx.one<{ count: number | string }>(
          `SELECT COUNT(*) AS count FROM inventory_pos_movements
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND created_at >= ?`,
          [scope.id, scope.tenantId, scope.organizationId, monthStart.toISOString()],
        );
        return {
          items,
          locations,
          summary: {
            activeItems: items.filter((item) => item.active).length,
            totalStockValueCents: canViewCost
              ? items.reduce((sum, item) => sum + (item.stock || 0) * (item.costCents || 0), 0)
              : null,
            lowStockCount: items.filter((item) => item.active && item.stockControlled && (item.stock || 0) <= item.minimumStock).length,
            monthMovementCount: Number(movementCount?.count || 0),
            activeLocationCount: locations.filter((location) => location.status === "active").length,
          },
          capabilities: {
            manageItems: hasPermission(context, "inventory:manage_items"),
            adjustStock: hasPermission(context, "inventory:adjust_stock"),
            viewCost: canViewCost,
            createSale: hasPermission(context, "inventory:create_sale"),
            applyDiscount: hasPermission(context, "inventory:apply_discount"),
            cancelSale: hasPermission(context, "inventory:cancel_sale"),
            viewHistory: hasPermission(context, "inventory:view_history"),
            viewReports: hasPermission(context, "inventory:view_reports"),
            exportData: hasPermission(context, "inventory:export"),
          },
          plan: { tier: scope.planTier, itemLimit: scope.itemLimit },
          integrations: { imageUpload: false as const, roomixDirect: false as const, stayChargeLedger: "linked_only" as const },
        };
      });
    },

    async createLocation(context, propertyId, input) {
      try {
        return await withTransaction(async (tx) => {
          const scope = await getScope(tx, context, propertyId);
          const source = asObject(input);
          const name = textValue(source.name, "INVENTORY_LOCATION_NAME_REQUIRED", 80);
          const code = textValue(source.code || name, "INVENTORY_LOCATION_CODE_REQUIRED", 40)
            .toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
          const isDefault = booleanValue(source.isDefault, false);
          if (!code) throw new InventoryPosError(400, "INVENTORY_LOCATION_CODE_REQUIRED");
          if (isDefault) {
            await tx.run(
              `UPDATE inventory_pos_locations SET is_default = ?, updated_at = ?
               WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL`,
              [false, nowIso(), scope.id, scope.tenantId, scope.organizationId],
            );
          }
          const id = newId("inv-location");
          await tx.run(
            `INSERT INTO inventory_pos_locations (
              id, tenant_id, organization_id, property_id, name, code, status, is_default, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
            [id, scope.tenantId, scope.organizationId, scope.id, name, code, isDefault, nowIso(), nowIso()],
          );
          return toLocation((await getLocationRow(tx, scope, id)));
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new InventoryPosError(409, "INVENTORY_LOCATION_CODE_CONFLICT");
        throw error;
      }
    },

    async createItem(context, propertyId, input) {
      try {
        return await withTransaction(async (tx) => {
          const scope = await getScope(tx, context, propertyId);
          const currentCount = await tx.one<{ count: number | string }>(
            `SELECT COUNT(*) AS count FROM inventory_pos_items
             WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL`,
            [scope.id, scope.tenantId, scope.organizationId],
          );
          if (scope.itemLimit !== null && Number(currentCount?.count || 0) >= scope.itemLimit) {
            throw new InventoryPosError(403, "INVENTORY_ITEM_LIMIT_REACHED");
          }
          const normalized = normalizeItemInput(input);
          if (normalized.stockControlled && !normalized.defaultLocationId) {
            throw new InventoryPosError(400, "INVENTORY_LOCATION_REQUIRED");
          }
          if (normalized.defaultLocationId) await getLocationRow(tx, scope, normalized.defaultLocationId);
          const id = newId("inv-item");
          await tx.run(
            `INSERT INTO inventory_pos_items (
              id, tenant_id, organization_id, property_id, default_location_id, item_type,
              name, category, sku, description, price_cents, cost_cents, promotional_price_cents,
              sale_unit, stock_controlled, minimum_stock, active, allow_discount,
              allow_price_override, require_available_stock, allow_negative_stock,
              stock_decrement_mode, availability_json, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id, scope.tenantId, scope.organizationId, scope.id, normalized.defaultLocationId,
              normalized.type, normalized.name, normalized.category, normalized.sku,
              normalized.description, normalized.priceCents, normalized.costCents,
              normalized.promotionalPriceCents, normalized.saleUnit, normalized.stockControlled,
              normalized.minimumStock, normalized.active, normalized.allowDiscount,
              normalized.allowPriceOverride, normalized.requireAvailableStock,
              normalized.allowNegativeStock, normalized.stockDecrementMode,
              JSON.stringify(normalized.availability), context.actorUserId, nowIso(), nowIso(),
            ],
          );
          if (normalized.stockControlled && normalized.defaultLocationId) {
            await setBalance(tx, scope, id, normalized.defaultLocationId, normalized.initialStock);
            if (normalized.initialStock > 0) {
              await insertMovement(tx, scope, {
                itemId: id,
                locationId: normalized.defaultLocationId,
                type: "initial",
                direction: "in",
                quantity: normalized.initialStock,
                previous: 0,
                resulting: normalized.initialStock,
                reason: "Estoque inicial",
                actorUserId: context.actorUserId,
              });
            }
          }
          return toItem(await getItemRow(tx, scope, id), hasPermission(context, "inventory:view_cost"));
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new InventoryPosError(409, "INVENTORY_SKU_CONFLICT");
        throw error;
      }
    },

    async updateItem(context, propertyId, itemId, input) {
      try {
        return await withTransaction(async (tx) => {
          const scope = await getScope(tx, context, propertyId);
          const existing = await getItemRow(tx, scope, itemId, true);
          const normalized = normalizeItemInput(input, existing);
          if (normalized.stockControlled && !normalized.defaultLocationId) {
            throw new InventoryPosError(400, "INVENTORY_LOCATION_REQUIRED");
          }
          if (normalized.defaultLocationId) await getLocationRow(tx, scope, normalized.defaultLocationId);
          const usage = await tx.one<{ count: number | string }>(
            `SELECT (
               (SELECT COUNT(*) FROM inventory_pos_sale_items si
                WHERE si.item_id = ? AND si.property_id = ? AND si.tenant_id = ? AND si.organization_id = ?)
               +
               (SELECT COUNT(*) FROM inventory_pos_movements m
                WHERE m.item_id = ? AND m.property_id = ? AND m.tenant_id = ? AND m.organization_id = ?)
             ) AS count`,
            [
              itemId, scope.id, scope.tenantId, scope.organizationId,
              itemId, scope.id, scope.tenantId, scope.organizationId,
            ],
          );
          if (Number(usage?.count || 0) > 0) {
            if (normalized.type !== existing.item_type) {
              throw new InventoryPosError(409, "INVENTORY_ITEM_TYPE_LOCKED");
            }
            if (normalized.stockControlled !== isTrue(existing.stock_controlled)) {
              throw new InventoryPosError(409, "INVENTORY_STOCK_CONTROL_LOCKED");
            }
            if (normalized.defaultLocationId !== existing.default_location_id) {
              throw new InventoryPosError(409, "INVENTORY_LOCATION_CHANGE_REQUIRES_TRANSFER");
            }
          }
          await tx.run(
            `UPDATE inventory_pos_items SET
              default_location_id = ?, item_type = ?, name = ?, category = ?, sku = ?, description = ?,
              price_cents = ?, cost_cents = ?, promotional_price_cents = ?, sale_unit = ?,
              stock_controlled = ?, minimum_stock = ?, active = ?, allow_discount = ?,
              allow_price_override = ?, require_available_stock = ?, allow_negative_stock = ?,
              stock_decrement_mode = ?, availability_json = ?, updated_at = ?
             WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ? AND deleted_at IS NULL`,
            [
              normalized.defaultLocationId, normalized.type, normalized.name, normalized.category,
              normalized.sku, normalized.description, normalized.priceCents, normalized.costCents,
              normalized.promotionalPriceCents, normalized.saleUnit, normalized.stockControlled,
              normalized.minimumStock, normalized.active, normalized.allowDiscount,
              normalized.allowPriceOverride, normalized.requireAvailableStock,
              normalized.allowNegativeStock, normalized.stockDecrementMode,
              JSON.stringify(normalized.availability), nowIso(), itemId, scope.id,
              scope.tenantId, scope.organizationId,
            ],
          );
          if (normalized.stockControlled && normalized.defaultLocationId) {
            const balance = await getBalance(tx, scope, itemId, normalized.defaultLocationId, true);
            await setBalance(tx, scope, itemId, normalized.defaultLocationId, balance);
          }
          return toItem(await getItemRow(tx, scope, itemId), hasPermission(context, "inventory:view_cost"));
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new InventoryPosError(409, "INVENTORY_SKU_CONFLICT");
        throw error;
      }
    },

    async removeItem(context, propertyId, itemId) {
      return withTransaction(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        await getItemRow(tx, scope, itemId, true);
        const usage = await tx.one<{ count: number | string }>(
          `SELECT (
             (SELECT COUNT(*) FROM inventory_pos_sale_items si WHERE si.item_id = ? AND si.property_id = ?)
             +
             (SELECT COUNT(*) FROM inventory_pos_movements m WHERE m.item_id = ? AND m.property_id = ?)
           ) AS count`,
          [itemId, scope.id, itemId, scope.id],
        );
        if (Number(usage?.count || 0) > 0) {
          await tx.run(
            `UPDATE inventory_pos_items SET active = ?, updated_at = ?
             WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?`,
            [false, nowIso(), itemId, scope.id, scope.tenantId, scope.organizationId],
          );
          return { id: itemId, disposition: "deactivated" as const };
        }
        await tx.run(
          `UPDATE inventory_pos_items SET active = ?, deleted_at = ?, updated_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?`,
          [false, nowIso(), nowIso(), itemId, scope.id, scope.tenantId, scope.organizationId],
        );
        return { id: itemId, disposition: "deleted" as const };
      });
    },

    async adjustStock(context, propertyId, input) {
      return withTransaction(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const source = asObject(input);
        const itemId = textValue(source.itemId, "INVENTORY_ITEM_REQUIRED", 120);
        const row = await getItemRow(tx, scope, itemId, true);
        if (!isTrue(row.stock_controlled)) throw new InventoryPosError(409, "INVENTORY_ITEM_NOT_STOCK_CONTROLLED");
        const locationId = textValue(source.locationId || row.default_location_id, "INVENTORY_LOCATION_REQUIRED", 120);
        await getLocationRow(tx, scope, locationId);
        const type = String(source.type || "correction");
        const allowed = new Set(["entry", "exit", "replenishment", "correction", "loss"]);
        if (!allowed.has(type)) throw new InventoryPosError(400, "INVENTORY_MOVEMENT_TYPE_INVALID");
        const direction: "in" | "out" = type === "entry" || type === "replenishment"
          ? "in"
          : type === "exit" || type === "loss"
            ? "out"
            : String(source.direction) === "out" ? "out" : "in";
        const quantity = integerValue(source.quantity, "INVENTORY_QUANTITY_INVALID", 1);
        const reason = textValue(source.reason, "INVENTORY_MOVEMENT_REASON_REQUIRED", 240);
        const previous = await getBalance(tx, scope, itemId, locationId, true);
        const resulting = direction === "in" ? previous + quantity : previous - quantity;
        if (resulting < 0 && !isTrue(row.allow_negative_stock)) {
          throw new InventoryPosError(409, "INVENTORY_STOCK_INSUFFICIENT");
        }
        await setBalance(tx, scope, itemId, locationId, resulting);
        const movementId = await insertMovement(tx, scope, {
          itemId,
          locationId,
          type,
          direction,
          quantity,
          previous,
          resulting,
          reason,
          actorUserId: context.actorUserId,
        });
        return {
          item: toItem(await getItemRow(tx, scope, itemId), hasPermission(context, "inventory:view_cost")),
          movementId,
        };
      });
    },

    async listEligibleStays(context, propertyId) {
      return withReader(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const today = new Date().toISOString().slice(0, 10);
        const rows = await tx.all<any>(
          `SELECT r.id, r.reservation_code, r.status, r.check_in_date, r.check_out_date,
             r.guest_id, g.full_name AS guest_name, r.room_id, rooms.name AS room_name, rooms.number AS room_number
           FROM reservations r
           JOIN guests g ON g.id = r.guest_id AND g.property_id = r.property_id
             AND g.tenant_id = r.tenant_id AND g.organization_id = r.organization_id
           JOIN rooms ON rooms.id = r.room_id AND rooms.property_id = r.property_id
             AND rooms.tenant_id = r.tenant_id AND rooms.organization_id = r.organization_id
           WHERE r.property_id = ? AND r.tenant_id = ? AND r.organization_id = ?
             AND r.deleted_at IS NULL
             AND r.status IN ('confirmed', 'pre_checkin', 'checked_in', 'in_stay')
             AND r.check_out_date >= ?
           ORDER BY r.check_in_date ASC, lower(g.full_name) ASC
           LIMIT 100`,
          [scope.id, scope.tenantId, scope.organizationId, today],
        );
        return rows.map((row) => ({
          id: row.id,
          reservationCode: row.reservation_code,
          status: row.status,
          checkInDate: isoValue(row.check_in_date).slice(0, 10),
          checkOutDate: isoValue(row.check_out_date).slice(0, 10),
          guestId: row.guest_id,
          guestName: row.guest_name,
          roomId: row.room_id,
          roomName: row.room_name || row.room_number,
        }));
      });
    },

    async createSale(context, propertyId, input, options) {
      const source = asObject(input);
      const idempotencyKey = textValue(source.idempotencyKey, "INVENTORY_IDEMPOTENCY_KEY_REQUIRED", 160);
      const fingerprint = fingerprintSale(source);
      try {
        return await withTransaction(async (tx) => {
          const scope = await getScope(tx, context, propertyId);
          const existing = await tx.one<{ id: string; request_fingerprint: string }>(
            `SELECT id, request_fingerprint FROM inventory_pos_sales
             WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND idempotency_key = ?
             LIMIT 1${tx.provider === "postgres" ? " FOR UPDATE" : ""}`,
            [scope.id, scope.tenantId, scope.organizationId, idempotencyKey],
          );
          if (existing) {
            if (existing.request_fingerprint !== fingerprint) {
              throw new InventoryPosError(409, "INVENTORY_SALE_IDEMPOTENCY_CONFLICT");
            }
            return { sale: await loadSale(tx, scope, existing.id), replayed: true };
          }

          const rawItems = Array.isArray(source.items) ? source.items : [];
          if (rawItems.length === 0 || rawItems.length > 100) {
            throw new InventoryPosError(400, "INVENTORY_SALE_ITEMS_REQUIRED");
          }
          const quantities = new Map<string, number>();
          for (const raw of rawItems) {
            const item = asObject(raw);
            const itemId = textValue(item.itemId, "INVENTORY_ITEM_REQUIRED", 120);
            const quantity = integerValue(item.quantity, "INVENTORY_QUANTITY_INVALID", 1);
            quantities.set(itemId, (quantities.get(itemId) || 0) + quantity);
          }

          const saleLines: Array<{ row: ItemRow; quantity: number; unitPriceCents: number; totalCents: number }> = [];
          for (const [itemId, quantity] of quantities) {
            const row = await getItemRow(tx, scope, itemId, true);
            if (!isTrue(row.active)) throw new InventoryPosError(409, "INVENTORY_ITEM_INACTIVE");
            const availability = normalizeAvailability(parseJson(row.availability_json, {}));
            if (!availability.pos) throw new InventoryPosError(409, "INVENTORY_ITEM_NOT_AVAILABLE_AT_POS");
            const unitPriceCents = row.promotional_price_cents === null
              ? Number(row.price_cents)
              : Number(row.promotional_price_cents);
            saleLines.push({ row, quantity, unitPriceCents, totalCents: unitPriceCents * quantity });
          }
          const subtotalCents = saleLines.reduce((sum, line) => sum + line.totalCents, 0);
          const discountCents = integerValue(source.discountCents || 0, "INVENTORY_DISCOUNT_INVALID");
          if (discountCents > 0) {
            if (!options.canApplyDiscount) throw new InventoryPosError(403, "INVENTORY_DISCOUNT_FORBIDDEN");
            if (saleLines.some((line) => !isTrue(line.row.allow_discount))) {
              throw new InventoryPosError(409, "INVENTORY_ITEM_DISCOUNT_NOT_ALLOWED");
            }
          }
          if (discountCents > subtotalCents) throw new InventoryPosError(400, "INVENTORY_DISCOUNT_INVALID");

          const chargeMode = String(source.chargeMode || "direct");
          if (chargeMode !== "direct" && chargeMode !== "stay") {
            throw new InventoryPosError(400, "INVENTORY_CHARGE_MODE_INVALID");
          }
          const directMethods = new Set(["pix", "credit", "debit", "cash"]);
          let paymentMethod = String(source.paymentMethod || "cash");
          let stay: any = null;
          if (chargeMode === "stay") {
            paymentMethod = "stay_folio";
            const reservationId = textValue(source.reservationId, "INVENTORY_RESERVATION_REQUIRED", 120);
            const today = new Date().toISOString().slice(0, 10);
            stay = await tx.one<any>(
              `SELECT r.id, r.guest_id, r.room_id
               FROM reservations r
               WHERE r.id = ? AND r.property_id = ? AND r.tenant_id = ? AND r.organization_id = ?
                 AND r.deleted_at IS NULL
                 AND r.status IN ('confirmed', 'pre_checkin', 'checked_in', 'in_stay')
                 AND r.check_out_date >= ?
               LIMIT 1${tx.provider === "postgres" ? " FOR UPDATE" : ""}`,
              [reservationId, scope.id, scope.tenantId, scope.organizationId, today],
            );
            if (!stay) throw new InventoryPosError(409, "INVENTORY_STAY_INELIGIBLE");
          } else if (!directMethods.has(paymentMethod)) {
            throw new InventoryPosError(400, "INVENTORY_PAYMENT_METHOD_INVALID");
          }

          const saleId = newId("inv-sale");
          const completedAt = nowIso();
          await tx.run(
            `INSERT INTO inventory_pos_sales (
              id, tenant_id, organization_id, property_id, idempotency_key, request_fingerprint,
              status, charge_mode, payment_method, reservation_id, guest_id, room_id,
              subtotal_cents, discount_cents, total_cents, created_by, completed_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              saleId, scope.tenantId, scope.organizationId, scope.id, idempotencyKey, fingerprint,
              chargeMode, paymentMethod, stay?.id || null, stay?.guest_id || null, stay?.room_id || null,
              subtotalCents, discountCents, subtotalCents - discountCents, context.actorUserId,
              completedAt, completedAt, completedAt,
            ],
          );

          for (const line of saleLines) {
            await tx.run(
              `INSERT INTO inventory_pos_sale_items (
                id, tenant_id, organization_id, property_id, sale_id, item_id, item_name,
                sku, quantity, unit_price_cents, discount_cents, total_cents, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
              [
                newId("inv-sale-item"), scope.tenantId, scope.organizationId, scope.id,
                saleId, line.row.id, line.row.name, line.row.sku, line.quantity,
                line.unitPriceCents, line.totalCents, completedAt,
              ],
            );
            if (!isTrue(line.row.stock_controlled) || line.row.stock_decrement_mode !== "automatic") continue;
            const locationId = line.row.default_location_id;
            if (!locationId) throw new InventoryPosError(409, "INVENTORY_LOCATION_REQUIRED");
            await getLocationRow(tx, scope, locationId);
            const previous = await getBalance(tx, scope, line.row.id, locationId, true);
            const resulting = previous - line.quantity;
            if (resulting < 0 && (isTrue(line.row.require_available_stock) || !isTrue(line.row.allow_negative_stock))) {
              throw new InventoryPosError(409, "INVENTORY_STOCK_INSUFFICIENT");
            }
            await setBalance(tx, scope, line.row.id, locationId, resulting);
            await insertMovement(tx, scope, {
              itemId: line.row.id,
              locationId,
              saleId,
              reservationId: stay?.id || null,
              type: "sale",
              direction: "out",
              quantity: line.quantity,
              previous,
              resulting,
              reason: chargeMode === "stay" ? "Consumo lançado na hospedagem" : "Venda no PDV",
              actorUserId: context.actorUserId,
            });
          }
          return { sale: await loadSale(tx, scope, saleId), replayed: false };
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          return withReader(async (tx) => {
            const scope = await getScope(tx, context, propertyId);
            const existing = await tx.one<{ id: string; request_fingerprint: string }>(
              `SELECT id, request_fingerprint FROM inventory_pos_sales
               WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND idempotency_key = ? LIMIT 1`,
              [scope.id, scope.tenantId, scope.organizationId, idempotencyKey],
            );
            if (existing?.request_fingerprint === fingerprint) {
              return { sale: await loadSale(tx, scope, existing.id), replayed: true };
            }
            throw new InventoryPosError(409, "INVENTORY_SALE_IDEMPOTENCY_CONFLICT");
          });
        }
        throw error;
      }
    },

    async cancelSale(context, propertyId, saleId, input) {
      return withTransaction(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const reason = textValue(asObject(input).reason, "INVENTORY_CANCELLATION_REASON_REQUIRED", 240);
        const sale = await tx.one<any>(
          `SELECT * FROM inventory_pos_sales
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?
           LIMIT 1${tx.provider === "postgres" ? " FOR UPDATE" : ""}`,
          [saleId, scope.id, scope.tenantId, scope.organizationId],
        );
        if (!sale) throw new InventoryPosError(404, "INVENTORY_SALE_NOT_FOUND");
        if (sale.status === "cancelled") return { sale: await loadSale(tx, scope, saleId), replayed: true };

        const saleMovements = await tx.all<any>(
          `SELECT * FROM inventory_pos_movements
           WHERE sale_id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ?
             AND movement_type = 'sale'
           ORDER BY created_at ASC`,
          [saleId, scope.id, scope.tenantId, scope.organizationId],
        );
        for (const movement of saleMovements) {
          const previous = await getBalance(tx, scope, movement.item_id, movement.location_id, true);
          const quantity = Number(movement.quantity);
          const resulting = previous + quantity;
          await setBalance(tx, scope, movement.item_id, movement.location_id, resulting);
          await insertMovement(tx, scope, {
            itemId: movement.item_id,
            locationId: movement.location_id,
            saleId,
            reservationId: sale.reservation_id,
            type: "sale_reversal",
            direction: "in",
            quantity,
            previous,
            resulting,
            reason: `Cancelamento: ${reason}`,
            actorUserId: context.actorUserId,
          });
        }
        const cancelledAt = nowIso();
        await tx.run(
          `UPDATE inventory_pos_sales SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?,
             cancel_reason = ?, updated_at = ?
           WHERE id = ? AND property_id = ? AND tenant_id = ? AND organization_id = ? AND status = 'completed'`,
          [cancelledAt, context.actorUserId, reason, cancelledAt, saleId, scope.id, scope.tenantId, scope.organizationId],
        );
        return { sale: await loadSale(tx, scope, saleId), replayed: false };
      });
    },

    async getHistory(context, propertyId, filters = {}) {
      return withReader(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const today = new Date().toISOString().slice(0, 10);
        const defaultFromDate = new Date();
        defaultFromDate.setUTCDate(defaultFromDate.getUTCDate() - 30);
        const from = dateOnly(filters.from, defaultFromDate.toISOString().slice(0, 10));
        const to = dateOnly(filters.to, today);
        const fromAt = startOfDay(from);
        const toAt = nextDay(to);
        const saleRows = await tx.all<any>(
          `SELECT s.*, r.reservation_code, rooms.name AS room_name,
             creator.name AS creator_name, canceller.name AS canceller_name
           FROM inventory_pos_sales s
           LEFT JOIN reservations r ON r.id = s.reservation_id AND r.property_id = s.property_id
             AND r.tenant_id = s.tenant_id AND r.organization_id = s.organization_id
           LEFT JOIN rooms ON rooms.id = s.room_id AND rooms.property_id = s.property_id
             AND rooms.tenant_id = s.tenant_id AND rooms.organization_id = s.organization_id
           JOIN users creator ON creator.id = s.created_by AND creator.tenant_id = s.tenant_id
           LEFT JOIN users canceller ON canceller.id = s.cancelled_by AND canceller.tenant_id = s.tenant_id
           WHERE s.property_id = ? AND s.tenant_id = ? AND s.organization_id = ?
             AND ((s.completed_at >= ? AND s.completed_at < ?)
               OR (s.cancelled_at IS NOT NULL AND s.cancelled_at >= ? AND s.cancelled_at < ?))`,
          [scope.id, scope.tenantId, scope.organizationId, fromAt, toAt, fromAt, toAt],
        );
        const movementRows = await tx.all<any>(
          `SELECT m.*, i.name AS item_name, u.name AS actor_name, r.reservation_code, rooms.name AS room_name
           FROM inventory_pos_movements m
           JOIN inventory_pos_items i ON i.id = m.item_id AND i.property_id = m.property_id
             AND i.tenant_id = m.tenant_id AND i.organization_id = m.organization_id
           JOIN users u ON u.id = m.actor_user_id AND u.tenant_id = m.tenant_id
           LEFT JOIN reservations r ON r.id = m.reservation_id AND r.property_id = m.property_id
             AND r.tenant_id = m.tenant_id AND r.organization_id = m.organization_id
           LEFT JOIN rooms ON rooms.id = r.room_id AND rooms.property_id = r.property_id
             AND rooms.tenant_id = r.tenant_id AND rooms.organization_id = r.organization_id
           WHERE m.property_id = ? AND m.tenant_id = ? AND m.organization_id = ?
             AND m.created_at >= ? AND m.created_at < ?
             AND m.movement_type NOT IN ('sale', 'sale_reversal')`,
          [scope.id, scope.tenantId, scope.organizationId, fromAt, toAt],
        );
        const events: InventoryPosHistoryEvent[] = [];
        for (const sale of saleRows) {
          const completedAt = isoValue(sale.completed_at);
          const cancelledAt = sale.cancelled_at ? isoValue(sale.cancelled_at) : null;
          if (completedAt >= fromAt && completedAt < toAt) {
            events.push({
              id: `sale:${sale.id}`,
              occurredAt: completedAt,
              type: sale.charge_mode === "stay" ? "stay_charge" : "sale",
              description: sale.charge_mode === "stay" ? "Consumo lançado na hospedagem" : "Venda concluída",
              reservationId: sale.reservation_id,
              reservationCode: sale.reservation_code,
              roomName: sale.room_name,
              valueCents: Number(sale.total_cents),
              actorUserId: sale.created_by,
              actorName: sale.creator_name,
              status: "completed",
              saleId: sale.id,
            });
          }
          if (cancelledAt && cancelledAt >= fromAt && cancelledAt < toAt) {
            events.push({
              id: `cancellation:${sale.id}`,
              occurredAt: cancelledAt,
              type: "cancellation",
              description: sale.cancel_reason || "Venda cancelada",
              reservationId: sale.reservation_id,
              reservationCode: sale.reservation_code,
              roomName: sale.room_name,
              valueCents: -Number(sale.total_cents),
              actorUserId: sale.cancelled_by,
              actorName: sale.canceller_name || "Usuário",
              status: "cancelled",
              saleId: sale.id,
            });
          }
        }
        for (const movement of movementRows) {
          events.push({
            id: `movement:${movement.id}`,
            occurredAt: isoValue(movement.created_at),
            type: movement.movement_type === "loss" ? "loss" : "stock_adjustment",
            description: `${movement.item_name}: ${movement.reason}`,
            reservationId: movement.reservation_id,
            reservationCode: movement.reservation_code,
            roomName: movement.room_name,
            valueCents: null,
            actorUserId: movement.actor_user_id,
            actorName: movement.actor_name,
            status: movement.direction === "in" ? "confirmed" : "registered",
            saleId: movement.sale_id,
          });
        }
        const typeFilter = optionalText(filters.type, 40);
        const userFilter = optionalText(filters.userId, 120);
        const filtered = events
          .filter((event) => !typeFilter || typeFilter === "all" || event.type === typeFilter)
          .filter((event) => !userFilter || userFilter === "all" || event.actorUserId === userFilter)
          .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
        const page = Math.max(1, integerValue(filters.page || 1, "INVENTORY_PAGE_INVALID", 1));
        const pageSize = Math.min(100, Math.max(1, integerValue(filters.pageSize || 10, "INVENTORY_PAGE_SIZE_INVALID", 1)));
        const users = await tx.all<{ id: string; name: string }>(
          `SELECT u.id, u.name
           FROM users u JOIN user_property_access a ON a.user_id = u.id AND a.tenant_id = u.tenant_id
           WHERE a.property_id = ? AND a.tenant_id = ? AND a.organization_id = ?
             AND a.status = 'active' AND a.deleted_at IS NULL AND u.status = 'active' AND u.deleted_at IS NULL
           GROUP BY u.id, u.name
           ORDER BY lower(u.name) ASC`,
          [scope.id, scope.tenantId, scope.organizationId],
        );
        return {
          rows: filtered.slice((page - 1) * pageSize, page * pageSize),
          totalCount: filtered.length,
          page,
          pageSize,
          users,
          summary: {
            salesCents: filtered.filter((event) => event.type === "sale" && event.valueCents !== null).reduce((sum, event) => sum + Number(event.valueCents), 0),
            stayCharges: filtered.filter((event) => event.type === "stay_charge").length,
            stockAdjustments: filtered.filter((event) => event.type === "stock_adjustment" || event.type === "loss").length,
            cancellations: filtered.filter((event) => event.type === "cancellation").length,
          },
        };
      });
    },

    async getReports(context, propertyId, filters = {}) {
      return withReader(async (tx) => {
        const scope = await getScope(tx, context, propertyId);
        const canViewCost = hasPermission(context, "inventory:view_cost");
        const today = new Date().toISOString().slice(0, 10);
        const defaultFrom = new Date();
        defaultFrom.setUTCDate(defaultFrom.getUTCDate() - 6);
        const from = dateOnly(filters.from, defaultFrom.toISOString().slice(0, 10));
        const to = dateOnly(filters.to, today);
        const fromAt = startOfDay(from);
        const toAt = nextDay(to);
        const monthDate = new Date();
        monthDate.setUTCDate(1);
        monthDate.setUTCHours(0, 0, 0, 0);
        const sales = await tx.all<any>(
          `SELECT id, charge_mode, total_cents, completed_at
           FROM inventory_pos_sales
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ?
             AND status = 'completed' AND completed_at >= ? AND completed_at < ?
           ORDER BY completed_at ASC`,
          [scope.id, scope.tenantId, scope.organizationId, fromAt, toAt],
        );
        const saleItems = await tx.all<any>(
          `SELECT si.item_id, si.item_name, SUM(si.quantity) AS quantity,
             SUM(si.total_cents) AS value_cents, COUNT(DISTINCT si.sale_id) AS sales_count
           FROM inventory_pos_sale_items si
           JOIN inventory_pos_sales s ON s.id = si.sale_id AND s.property_id = si.property_id
             AND s.tenant_id = si.tenant_id AND s.organization_id = si.organization_id
           WHERE si.property_id = ? AND si.tenant_id = ? AND si.organization_id = ?
             AND s.status = 'completed' AND s.completed_at >= ? AND s.completed_at < ?
           GROUP BY si.item_id, si.item_name
           ORDER BY quantity DESC, value_cents DESC, lower(si.item_name) ASC`,
          [scope.id, scope.tenantId, scope.organizationId, fromAt, toAt],
        );
        const todaySales = await tx.one<{ total: number | string }>(
          `SELECT COALESCE(SUM(total_cents), 0) AS total FROM inventory_pos_sales
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND status = 'completed'
             AND completed_at >= ? AND completed_at < ?`,
          [scope.id, scope.tenantId, scope.organizationId, startOfDay(today), nextDay(today)],
        );
        const monthSales = await tx.one<{ total: number | string }>(
          `SELECT COALESCE(SUM(total_cents), 0) AS total FROM inventory_pos_sales
           WHERE property_id = ? AND tenant_id = ? AND organization_id = ? AND status = 'completed'
             AND completed_at >= ?`,
          [scope.id, scope.tenantId, scope.organizationId, monthDate.toISOString()],
        );
        const items = await listItems(tx, scope, canViewCost);
        const criticalStock = items
          .filter((item) => item.active && item.stockControlled && (item.stock || 0) <= item.minimumStock)
          .map((item) => ({
            itemId: item.id,
            name: item.name,
            current: item.stock || 0,
            minimum: item.minimumStock,
            status: (item.stock || 0) <= 0 ? "critical" : "low_stock",
          }));
        const seriesMap = new Map<string, number>();
        const cursor = new Date(`${from}T00:00:00.000Z`);
        const end = new Date(`${to}T00:00:00.000Z`);
        while (cursor <= end) {
          seriesMap.set(cursor.toISOString().slice(0, 10), 0);
          cursor.setUTCDate(cursor.getUTCDate() + 1);
        }
        for (const sale of sales) {
          const key = isoValue(sale.completed_at).slice(0, 10);
          seriesMap.set(key, (seriesMap.get(key) || 0) + Number(sale.total_cents));
        }
        const history = await store.getHistory(context, propertyId, { from, to, page: 1, pageSize: 8 });
        const totalValue = sales.reduce((sum, sale) => sum + Number(sale.total_cents), 0);
        const itemCount = saleItems.reduce((sum, item) => sum + Number(item.quantity), 0);
        return {
          range: { from, to },
          kpis: {
            salesTodayCents: Number(todaySales?.total || 0),
            salesMonthCents: Number(monthSales?.total || 0),
            criticalItems: criticalStock.length,
            recentMovements: history.totalCount,
          },
          salesSummary: {
            series: Array.from(seriesMap, ([date, valueCents]) => ({ date, valueCents })),
            averageTicketCents: sales.length > 0 ? Math.round(totalValue / sales.length) : 0,
            itemsSold: itemCount,
            stayCharges: sales.filter((sale) => sale.charge_mode === "stay").length,
          },
          bestSellers: saleItems.slice(0, 10).map((item, index) => ({
            rank: index + 1,
            itemId: item.item_id,
            name: item.item_name,
            quantity: Number(item.quantity),
            salesCount: Number(item.sales_count),
            valueCents: Number(item.value_cents),
          })),
          criticalStock,
          recentMovements: history.rows,
        };
      });
    },
  };

  return store;
};

export const createConfiguredInventoryPosStore = (): InventoryPosStore =>
  createStore(getDatabaseProvider());
