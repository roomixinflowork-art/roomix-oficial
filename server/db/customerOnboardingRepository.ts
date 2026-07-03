import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResult } from "pg";
import {
  closePostgresPool,
  getDatabaseProvider,
  openPostgresPool,
  openRoomixDatabase,
  type DatabaseProvider,
  type RoomixDatabase,
} from "./database.ts";
import {
  CustomerOnboardingError,
  type NormalizedCustomerDiscount,
  type NormalizedCustomerOnboarding,
} from "../customerOnboarding/customerOnboardingContract.ts";
import {
  deriveCustomerActivationToken,
  hashCustomerActivationToken,
} from "../customerOnboarding/customerActivationTokens.ts";

type CustomerOnboardingActor = {
  userId: string;
  role: string;
  ip?: string;
  userAgent?: string;
};

export type CustomerOnboardingCoreResult = {
  tenant: { id: string; name: string; status: string };
  organization: { id: string; name: string; status: string };
  property: { id: string; name: string; code: string; status: string; billableUnits: number };
  adminUser: {
    id: string;
    name: string;
    email: string;
    securityRole: "PROPERTY_ADMIN";
    accountType: "CUSTOMER";
    status: string;
  };
  contract: { id: string; status: string; startsAt: string };
  billing: NormalizedCustomerOnboarding["billing"] & {
    billingAccountId: string;
    subscriptionId: string;
    invoiceId: string;
    invoiceStatus: "draft";
  };
  invite: {
    id: string;
    status: "pending" | "used" | "revoked" | "expired";
    emailStatus: "not_configured" | "pending" | "sent" | "failed" | "suppressed";
    deliveryMethod: string;
    expiresAt: string;
  };
  delivery: {
    whatsapp: string | null;
  };
};

export type CustomerActivationResult = {
  userId: string;
  email: string;
  name: string;
};

export type CustomerInviteContext = {
  inviteId: string;
  userId: string;
  userStatus: string;
  email: string;
  name: string;
  propertyName: string;
  whatsapp: string | null;
  deliveryMethod: string;
  expiresAt: string;
  emailStatus: string;
  status: string;
};

type DbTransaction = {
  run(sql: string, params?: unknown[]): Promise<number>;
  one<T>(sql: string, params?: unknown[]): Promise<T | null>;
  all<T>(sql: string, params?: unknown[]): Promise<T[]>;
};

type OperationRow = {
  payload_hash: string;
  result_json: unknown;
};

const nowIso = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const toIsoString = (value: string | Date) =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const adaptPostgresSql = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

const parseJson = <T>(value: unknown): T => {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
};

const sqliteParams = (params: unknown[]) =>
  params.map((value) => (typeof value === "boolean" ? (value ? 1 : 0) : value)) as any[];

const isUniqueViolation = (error: unknown) =>
  Boolean(
    error &&
      typeof error === "object" &&
      ("code" in error && String((error as { code?: unknown }).code) === "23505"),
  ) || (error instanceof Error && /UNIQUE constraint failed/i.test(error.message));

const sqliteTx = (db: RoomixDatabase): DbTransaction => ({
  async run(sql, params = []) {
    const result = db.prepare(sql).run(...sqliteParams(params));
    return Number(result.changes || 0);
  },
  async one<T>(sql: string, params: unknown[] = []) {
    return (db.prepare(sql).get(...sqliteParams(params)) as T | undefined) || null;
  },
  async all<T>(sql: string, params: unknown[] = []) {
    return db.prepare(sql).all(...sqliteParams(params)) as T[];
  },
});

const postgresTx = (client: PoolClient): DbTransaction => ({
  async run(sql, params = []) {
    const result = await client.query(adaptPostgresSql(sql), params);
    return result.rowCount || 0;
  },
  async one<T>(sql: string, params: unknown[] = []) {
    const result = await client.query<T & Record<string, unknown>>(adaptPostgresSql(sql), params);
    return (result.rows[0] as T | undefined) || null;
  },
  async all<T>(sql: string, params: unknown[] = []) {
    const result = await client.query<T & Record<string, unknown>>(adaptPostgresSql(sql), params);
    return result.rows as T[];
  },
});

const insertContractItem = async (
  tx: DbTransaction,
  scope: { contractId: string; tenantId: string; organizationId: string; propertyId: string },
  item: {
    kind: string;
    description: string;
    quantity: number;
    unitAmount: number;
    amount: number;
    recurring: boolean;
    metadata?: Record<string, unknown>;
  },
) => {
  await tx.run(
    `INSERT INTO customer_contract_items (
      id, contract_id, tenant_id, organization_id, property_id, kind, description,
      quantity, unit_amount, amount, currency, recurring, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BRL', ?, ?)`,
    [
      newId("contract-item"),
      scope.contractId,
      scope.tenantId,
      scope.organizationId,
      scope.propertyId,
      item.kind,
      item.description,
      item.quantity,
      item.unitAmount,
      item.amount,
      item.recurring,
      JSON.stringify(item.metadata || {}),
    ],
  );
};

const insertSubscriptionItem = async (
  tx: DbTransaction,
  scope: { subscriptionId: string; tenantId: string; organizationId: string; propertyId: string },
  item: {
    itemType: string;
    description: string;
    quantity: number;
    unitAmount: number;
    amount: number;
    recurring: boolean;
    metadata?: Record<string, unknown>;
  },
) => {
  await tx.run(
    `INSERT INTO subscription_items (
      id, subscription_id, tenant_id, organization_id, property_id, item_type,
      description, quantity, unit_amount, amount, currency, recurring, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BRL', ?, ?)`,
    [
      newId("subscription-item"),
      scope.subscriptionId,
      scope.tenantId,
      scope.organizationId,
      scope.propertyId,
      item.itemType,
      item.description,
      item.quantity,
      item.unitAmount,
      item.amount,
      item.recurring,
      JSON.stringify(item.metadata || {}),
    ],
  );
};

const insertInvoiceLine = async (
  tx: DbTransaction,
  scope: { invoiceId: string; tenantId: string; organizationId: string; propertyId: string },
  item: {
    kind: "plan" | "addon" | "adjustment" | "discount";
    description: string;
    quantity: number;
    unitAmount: number;
    amount: number;
    metadata?: Record<string, unknown>;
  },
) => {
  await tx.run(
    `INSERT INTO invoice_lines (
      id, invoice_id, tenant_id, organization_id, property_id, kind, description,
      quantity, unit_amount, amount, currency, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BRL', ?)`,
    [
      newId("invoice-line"),
      scope.invoiceId,
      scope.tenantId,
      scope.organizationId,
      scope.propertyId,
      item.kind,
      item.description,
      item.quantity,
      item.unitAmount,
      item.amount,
      JSON.stringify(item.metadata || {}),
    ],
  );
};

const insertDiscount = async (
  tx: DbTransaction,
  scope: { contractId: string; tenantId: string; organizationId: string; propertyId: string },
  discount: NormalizedCustomerDiscount,
) => {
  await tx.run(
    `INSERT INTO customer_contract_discounts (
      id, contract_id, tenant_id, organization_id, property_id, discount_kind, scope,
      amount, percent, starts_at, ends_at, reason, approved_by, internal_note, status, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      discount.id,
      scope.contractId,
      scope.tenantId,
      scope.organizationId,
      scope.propertyId,
      discount.kind,
      discount.scope,
      discount.amount,
      discount.percent,
      discount.startsAt,
      discount.endsAt,
      discount.reason,
      discount.approvedBy,
      discount.internalNote,
      discount.status,
      JSON.stringify({ appliedAmount: discount.appliedAmount }),
    ],
  );
};

const createWithinTransaction = async (
  tx: DbTransaction,
  input: NormalizedCustomerOnboarding,
  idempotencyKey: string,
  payloadHash: string,
  actor: CustomerOnboardingActor,
): Promise<{ replayed: boolean; onboarding: CustomerOnboardingCoreResult }> => {
  const existing = await tx.one<OperationRow>(
    `SELECT payload_hash, result_json
       FROM customer_onboarding_operations
      WHERE idempotency_key = ?
      LIMIT 1`,
    [idempotencyKey],
  );
  if (existing) {
    if (existing.payload_hash !== payloadHash) {
      throw new CustomerOnboardingError(409, "CUSTOMER_IDEMPOTENCY_KEY_REUSED");
    }
    return { replayed: true, onboarding: parseJson<CustomerOnboardingCoreResult>(existing.result_json) };
  }

  const duplicateEmail = await tx.one<{ id: string }>(
    `SELECT id FROM users WHERE lower(email) = lower(?) AND deleted_at IS NULL LIMIT 1`,
    [input.admin.email],
  );
  if (duplicateEmail) throw new CustomerOnboardingError(409, "CUSTOMER_ADMIN_EMAIL_ALREADY_EXISTS");

  const duplicateDocument = await tx.one<{ id: string }>(
    `SELECT id
       FROM customer_contracts
      WHERE document_normalized = ?
        AND deleted_at IS NULL
        AND status IN ('draft', 'active', 'review_required')
      LIMIT 1`,
    [input.organization.documentNormalized],
  );
  if (duplicateDocument) throw new CustomerOnboardingError(409, "CUSTOMER_DOCUMENT_ALREADY_EXISTS");

  const plan = await tx.one<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM plans WHERE code = ? AND deleted_at IS NULL LIMIT 1`,
    [input.commercial.planCode],
  );
  if (!plan) throw new CustomerOnboardingError(503, "CUSTOMER_PLAN_CATALOG_NOT_READY");

  const createdAt = nowIso();
  const periodStart = input.commercial.startsAt;
  const periodEndDate = new Date(periodStart);
  periodEndDate.setUTCMonth(periodEndDate.getUTCMonth() + 1);
  const periodEnd = periodEndDate.toISOString();
  const expiresAt = new Date(Date.now() + input.activation.expiresInHours * 60 * 60 * 1000).toISOString();

  const ids = {
    operationId: newId("customer-onboarding"),
    tenantId: newId("tenant"),
    organizationId: newId("org"),
    propertyId: newId("property"),
    userId: newId("user"),
    accessId: newId("access"),
    billingAccountId: newId("billing-account"),
    contractId: newId("contract"),
    subscriptionId: newId("subscription"),
    invoiceId: newId("invoice"),
    inviteId: newId("customer-invite"),
    roomTypeId: newId("room-type"),
    auditId: newId("audit"),
  };
  const activationToken = deriveCustomerActivationToken(ids.inviteId);
  const activationTokenHash = hashCustomerActivationToken(activationToken);
  const workspaceId = `ws-${ids.tenantId}`;
  const invoiceNumber = `ROOMIX-${input.commercial.startDate.replace(/-/g, "").slice(0, 6)}-${ids.invoiceId.slice(-8).toUpperCase()}`;

  await tx.run(
    `INSERT INTO tenants (id, name, status, created_at, updated_at)
     VALUES (?, ?, 'active', ?, ?)`,
    [ids.tenantId, input.organization.tradeName, createdAt, createdAt],
  );
  await tx.run(
    `INSERT INTO organizations (
      id, tenant_id, name, owner_user_id, plan_code, status, created_at, updated_at
    ) VALUES (?, ?, ?, NULL, ?, 'active', ?, ?)`,
    [
      ids.organizationId,
      ids.tenantId,
      input.organization.legalName,
      input.commercial.planCode,
      createdAt,
      createdAt,
    ],
  );
  await tx.run(
    `INSERT INTO properties (
      id, tenant_id, organization_id, workspace_id, name, code, status, timezone, currency,
      locale, postal_code, street, address_number, address_complement, neighborhood, city,
      state, country, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 'BRL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ids.propertyId,
      ids.tenantId,
      ids.organizationId,
      workspaceId,
      input.property.name,
      input.property.code,
      input.property.timezone,
      input.property.locale,
      input.property.postalCode,
      input.property.street,
      input.property.addressNumber,
      input.property.addressComplement,
      input.property.neighborhood,
      input.property.city,
      input.property.state,
      input.property.country,
      createdAt,
      createdAt,
    ],
  );
  await tx.run(
    `INSERT INTO users (
      id, tenant_id, email, name, password_hash, security_role, account_type,
      status, session_version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'PROPERTY_ADMIN', 'CUSTOMER', 'invited', 1, ?, ?)`,
    [
      ids.userId,
      ids.tenantId,
      input.admin.email,
      input.admin.name,
      "activation-required",
      createdAt,
      createdAt,
    ],
  );
  await tx.run(`UPDATE organizations SET owner_user_id = ?, updated_at = ? WHERE id = ?`, [
    ids.userId,
    createdAt,
    ids.organizationId,
  ]);
  await tx.run(
    `INSERT INTO user_property_access (
      id, tenant_id, organization_id, property_id, user_id, role, permissions_json,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'PROPERTY_ADMIN', ?, 'active', ?, ?)`,
    [
      ids.accessId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      ids.userId,
      JSON.stringify([]),
      createdAt,
      createdAt,
    ],
  );

  await tx.run(
    `INSERT INTO billing_accounts (
      id, tenant_id, organization_id, legal_name, tax_id, currency, status, metadata_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'BRL', 'active', ?, ?, ?)`,
    [
      ids.billingAccountId,
      ids.tenantId,
      ids.organizationId,
      input.organization.legalName,
      input.organization.documentNormalized,
      JSON.stringify({
        documentType: input.organization.documentType,
        billingEmail: input.organization.email,
        financialProvider: "none",
        financialStatus: "pending_external_provider",
      }),
      createdAt,
      createdAt,
    ],
  );
  await tx.run(
    `INSERT INTO subscriptions (
      id, tenant_id, organization_id, property_id, plan_id, status, current_period_start,
      current_period_end, billing_account_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'trial', ?, ?, ?, ?, ?)`,
    [
      ids.subscriptionId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      plan.id,
      periodStart,
      periodEnd,
      ids.billingAccountId,
      createdAt,
      createdAt,
    ],
  );
  await tx.run(
    `INSERT INTO customer_contracts (
      id, tenant_id, organization_id, property_id, document_normalized, plan_code, plan_name,
      plan_price_monthly, billable_units, unit_price_monthly, recurring_addons_total,
      one_time_items_total, implementation_fee, recurring_subtotal, recurring_discount_total,
      one_time_discount_total, recurring_total, first_invoice_total, currency, billing_cycle,
      status, financial_provider, starts_at, commercial_snapshot_json, created_by_user_id,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BRL', 'monthly',
      'active', 'none', ?, ?, ?, ?, ?)`,
    [
      ids.contractId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      input.organization.documentNormalized,
      input.commercial.planCode,
      input.commercial.planName,
      input.billing.planPriceMonthly,
      input.billing.billableUnits,
      input.billing.unitPriceMonthly,
      input.billing.recurringAddOnsTotal,
      input.billing.oneTimeItemsTotal,
      input.billing.implementationFee,
      input.billing.recurringSubtotal,
      input.billing.recurringDiscountTotal,
      input.billing.oneTimeDiscountTotal,
      input.billing.recurringTotal,
      input.billing.firstInvoiceTotal,
      periodStart,
      JSON.stringify({
        organization: input.organization,
        admin: { name: input.admin.name, email: input.admin.email },
        property: input.property,
        commercial: input.commercial,
        billing: input.billing,
      }),
      actor.userId,
      createdAt,
      createdAt,
    ],
  );

  const itemScope = {
    contractId: ids.contractId,
    tenantId: ids.tenantId,
    organizationId: ids.organizationId,
    propertyId: ids.propertyId,
  };
  const subscriptionScope = {
    subscriptionId: ids.subscriptionId,
    tenantId: ids.tenantId,
    organizationId: ids.organizationId,
    propertyId: ids.propertyId,
  };
  const invoiceScope = {
    invoiceId: ids.invoiceId,
    tenantId: ids.tenantId,
    organizationId: ids.organizationId,
    propertyId: ids.propertyId,
  };
  const baseItems = [
    {
      kind: "plan",
      description: `Plano ${input.commercial.planName}`,
      quantity: 1,
      unitAmount: input.billing.planPriceMonthly,
      amount: input.billing.planPriceMonthly,
      recurring: true,
    },
    {
      kind: "unit",
      description: `${input.billing.billableUnits} UH a R$ 9,00`,
      quantity: input.billing.billableUnits,
      unitAmount: input.billing.unitPriceMonthly,
      amount: input.billing.unitsMonthlyTotal,
      recurring: true,
    },
  ];
  for (const item of baseItems) {
    await insertContractItem(tx, itemScope, item);
    await insertSubscriptionItem(tx, subscriptionScope, { ...item, itemType: item.kind });
  }
  for (const addOn of input.commercial.recurringAddOns) {
    const item = {
      kind: "recurring_addon",
      itemType: "recurring_addon",
      description: addOn.label,
      quantity: 1,
      unitAmount: addOn.amount,
      amount: addOn.amount,
      recurring: true,
      metadata: { code: addOn.code },
    };
    await insertContractItem(tx, itemScope, item);
    await insertSubscriptionItem(tx, subscriptionScope, item);
  }
  for (const channel of input.commercial.contractedChannels) {
    const item = {
      kind: "recurring_addon",
      itemType: "recurring_addon",
      description: `Canal ${channel.label}`,
      quantity: 1,
      unitAmount: channel.amount,
      amount: channel.amount,
      recurring: true,
      metadata: {
        code: channel.code,
        category: "channel",
        externalIntegration: channel.externalIntegration,
      },
    };
    await insertContractItem(tx, itemScope, item);
    await insertSubscriptionItem(tx, subscriptionScope, item);
  }
  if (input.billing.implementationFee > 0) {
    const item = {
      kind: "implementation",
      itemType: "implementation",
      description: "Implantação",
      quantity: 1,
      unitAmount: input.billing.implementationFee,
      amount: input.billing.implementationFee,
      recurring: false,
    };
    await insertContractItem(tx, itemScope, item);
    await insertSubscriptionItem(tx, subscriptionScope, item);
  }
  for (const oneTime of input.commercial.oneTimeItems) {
    const item = {
      kind: "one_time",
      itemType: "one_time",
      description: oneTime.label,
      quantity: 1,
      unitAmount: oneTime.amount,
      amount: oneTime.amount,
      recurring: false,
      metadata: { code: oneTime.code },
    };
    await insertContractItem(tx, itemScope, item);
    await insertSubscriptionItem(tx, subscriptionScope, item);
  }
  for (const discount of input.commercial.discounts) {
    await insertDiscount(tx, itemScope, discount);
    if (discount.appliedAmount > 0) {
      const item = {
        kind: "discount",
        itemType: "discount",
        description: `Desconto: ${discount.reason}`,
        quantity: 1,
        unitAmount: -discount.appliedAmount,
        amount: -discount.appliedAmount,
        recurring: !["implementation", "one_time"].includes(discount.scope),
        metadata: {
          scope: discount.scope,
          kind: discount.kind,
          approvedBy: discount.approvedBy,
          startsAt: discount.startsAt,
          endsAt: discount.endsAt,
        },
      };
      await insertContractItem(tx, itemScope, item);
      await insertSubscriptionItem(tx, subscriptionScope, item);
    }
  }

  await tx.run(
    `INSERT INTO billing_invoices (
      id, tenant_id, organization_id, property_id, invoice_number, plan_name, billing_cycle,
      amount, currency, status, subscription_id, metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'monthly', ?, 'BRL', 'draft', ?, ?, ?, ?)`,
    [
      ids.invoiceId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      invoiceNumber,
      input.commercial.planName,
      input.billing.firstInvoiceTotal,
      ids.subscriptionId,
      JSON.stringify({
        contractId: ids.contractId,
        providerStatus: "pending_external_provider",
        autoCharge: false,
      }),
      createdAt,
      createdAt,
    ],
  );
  await insertInvoiceLine(tx, invoiceScope, {
    kind: "plan",
    description: `Plano ${input.commercial.planName}`,
    quantity: 1,
    unitAmount: input.billing.planPriceMonthly,
    amount: input.billing.planPriceMonthly,
  });
  await insertInvoiceLine(tx, invoiceScope, {
    kind: "addon",
    description: `${input.billing.billableUnits} UH a R$ 9,00`,
    quantity: input.billing.billableUnits,
    unitAmount: input.billing.unitPriceMonthly,
    amount: input.billing.unitsMonthlyTotal,
  });
  for (const addOn of input.commercial.recurringAddOns) {
    await insertInvoiceLine(tx, invoiceScope, {
      kind: "addon",
      description: addOn.label,
      quantity: 1,
      unitAmount: addOn.amount,
      amount: addOn.amount,
      metadata: { code: addOn.code },
    });
  }
  for (const channel of input.commercial.contractedChannels) {
    await insertInvoiceLine(tx, invoiceScope, {
      kind: "addon",
      description: `Canal ${channel.label}`,
      quantity: 1,
      unitAmount: channel.amount,
      amount: channel.amount,
      metadata: {
        code: channel.code,
        category: "channel",
        externalIntegration: channel.externalIntegration,
      },
    });
  }
  if (input.billing.implementationFee > 0) {
    await insertInvoiceLine(tx, invoiceScope, {
      kind: "adjustment",
      description: "Implantação",
      quantity: 1,
      unitAmount: input.billing.implementationFee,
      amount: input.billing.implementationFee,
    });
  }
  for (const oneTime of input.commercial.oneTimeItems) {
    await insertInvoiceLine(tx, invoiceScope, {
      kind: "adjustment",
      description: oneTime.label,
      quantity: 1,
      unitAmount: oneTime.amount,
      amount: oneTime.amount,
      metadata: { code: oneTime.code },
    });
  }
  for (const discount of input.commercial.discounts.filter((entry) => entry.appliedAmount > 0)) {
    await insertInvoiceLine(tx, invoiceScope, {
      kind: "discount",
      description: `Desconto: ${discount.reason}`,
      quantity: 1,
      unitAmount: -discount.appliedAmount,
      amount: -discount.appliedAmount,
      metadata: { scope: discount.scope, approvedBy: discount.approvedBy },
    });
  }

  await tx.run(
    `INSERT INTO room_types (
      id, tenant_id, organization_id, property_id, name, description, capacity_adults,
      capacity_children, max_occupancy, base_occupancy, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'Unidade padrão', 'Inventário inicial criado no onboarding', 2, 0, 2, 2, 'active', ?, ?)`,
    [ids.roomTypeId, ids.tenantId, ids.organizationId, ids.propertyId, createdAt, createdAt],
  );
  for (let index = 1; index <= input.property.billableUnits; index += 1) {
    const roomNumber = String(index).padStart(3, "0");
    await tx.run(
      `INSERT INTO rooms (
        id, tenant_id, organization_id, property_id, room_type_id, number, name, status,
        housekeeping_status, maintenance_status, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'clean', 'ok', ?, ?, ?)`,
      [
        newId("room"),
        ids.tenantId,
        ids.organizationId,
        ids.propertyId,
        ids.roomTypeId,
        roomNumber,
        `Unidade ${roomNumber}`,
        true,
        createdAt,
        createdAt,
      ],
    );
  }

  await tx.run(
    `INSERT INTO customer_activation_invites (
      id, tenant_id, organization_id, property_id, user_id, token_hash, status, email_status,
      whatsapp_status, delivery_method, expires_at, created_by_user_id, created_at, updated_at,
      metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'not_configured', ?, ?, ?, ?, ?, ?, ?)`,
    [
      ids.inviteId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      ids.userId,
      activationTokenHash,
      input.admin.whatsapp || input.organization.whatsapp ? "prepared" : "not_available",
      input.activation.deliveryMethod,
      expiresAt,
      actor.userId,
      createdAt,
      createdAt,
      JSON.stringify({
        adminWhatsapp: input.admin.whatsapp || input.organization.whatsapp,
        generation: 1,
      }),
    ],
  );

  const onboarding: CustomerOnboardingCoreResult = {
    tenant: { id: ids.tenantId, name: input.organization.tradeName, status: "active" },
    organization: { id: ids.organizationId, name: input.organization.legalName, status: "active" },
    property: {
      id: ids.propertyId,
      name: input.property.name,
      code: input.property.code,
      status: "active",
      billableUnits: input.property.billableUnits,
    },
    adminUser: {
      id: ids.userId,
      name: input.admin.name,
      email: input.admin.email,
      securityRole: "PROPERTY_ADMIN",
      accountType: "CUSTOMER",
      status: "invited",
    },
    contract: { id: ids.contractId, status: "active", startsAt: input.commercial.startsAt },
    billing: {
      ...input.billing,
      billingAccountId: ids.billingAccountId,
      subscriptionId: ids.subscriptionId,
      invoiceId: ids.invoiceId,
      invoiceStatus: "draft",
    },
    invite: {
      id: ids.inviteId,
      status: "pending",
      emailStatus: "not_configured",
      deliveryMethod: input.activation.deliveryMethod,
      expiresAt,
    },
    delivery: { whatsapp: input.admin.whatsapp || input.organization.whatsapp },
  };

  await tx.run(
    `INSERT INTO customer_onboarding_operations (
      id, idempotency_key, payload_hash, status, tenant_id, organization_id, property_id,
      admin_user_id, contract_id, billing_account_id, subscription_id, invoice_id, invite_id,
      result_json, created_by_user_id, created_at, updated_at
    ) VALUES (?, ?, ?, 'succeeded', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ids.operationId,
      idempotencyKey,
      payloadHash,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      ids.userId,
      ids.contractId,
      ids.billingAccountId,
      ids.subscriptionId,
      ids.invoiceId,
      ids.inviteId,
      JSON.stringify(onboarding),
      actor.userId,
      createdAt,
      createdAt,
    ],
  );
  await tx.run(
    `INSERT INTO audit_logs (
      id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
      action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'customer_account_created', 'customer_account_created',
      'customer_onboarding', ?, 'info', ?, ?, ?, ?)`,
    [
      ids.auditId,
      ids.tenantId,
      ids.organizationId,
      ids.propertyId,
      actor.userId,
      actor.role,
      ids.operationId,
      JSON.stringify({
        tenantId: ids.tenantId,
        propertyId: ids.propertyId,
        adminUserId: ids.userId,
        contractId: ids.contractId,
        subscriptionId: ids.subscriptionId,
        invoiceId: ids.invoiceId,
        inviteId: ids.inviteId,
        planCode: input.commercial.planCode,
        billableUnits: input.property.billableUnits,
        unitPriceMonthly: input.billing.unitPriceMonthly,
        contractedChannels: input.commercial.contractedChannels.map((channel) => channel.code),
        channelAddOnsTotal: input.billing.channelAddOnsTotal,
        financialStatus: "pending_external_provider",
      }),
      actor.ip || null,
      actor.userAgent || null,
      createdAt,
    ],
  );
  return { replayed: false, onboarding };
};

export type CustomerOnboardingStore = {
  provider: DatabaseProvider;
  close(): Promise<void>;
  create(
    input: NormalizedCustomerOnboarding,
    idempotencyKey: string,
    payloadHash: string,
    actor: CustomerOnboardingActor,
  ): Promise<{ replayed: boolean; onboarding: CustomerOnboardingCoreResult }>;
  findByIdempotencyKey(
    idempotencyKey: string,
    payloadHash: string,
  ): Promise<{ replayed: true; onboarding: CustomerOnboardingCoreResult } | null>;
  updateInviteEmailStatus(
    inviteId: string,
    emailStatus: CustomerOnboardingCoreResult["invite"]["emailStatus"],
    metadata: Record<string, unknown>,
  ): Promise<void>;
  confirmActivation(tokenHash: string, passwordHash: string): Promise<CustomerActivationResult>;
  resendInvite(
    inviteId: string,
    newInviteId: string,
    expiresAt: string,
    actor: CustomerOnboardingActor,
  ): Promise<CustomerInviteContext>;
  revokeInvite(inviteId: string, actor: CustomerOnboardingActor): Promise<CustomerInviteContext>;
};

const createStore = (provider: DatabaseProvider): CustomerOnboardingStore => {
  const sqlite = provider === "sqlite" ? openRoomixDatabase() : null;
  const pool: Pool | null = provider === "postgres" ? openPostgresPool() : null;

  const withTransaction = async <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> => {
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

  const queryOne = async <T>(sql: string, params: unknown[] = []): Promise<T | null> => {
    if (sqlite) return sqliteTx(sqlite).one<T>(sql, params);
    const result: QueryResult<T & Record<string, unknown>> = await pool!.query(adaptPostgresSql(sql), params);
    return (result.rows[0] as T | undefined) || null;
  };

  const getInviteContext = async (tx: DbTransaction, inviteId: string) => {
    const row = await tx.one<
      {
        invite_id: string;
        user_id: string;
        email: string;
        name: string;
        user_status: string;
        property_name: string;
        delivery_method: string;
        expires_at: string;
        email_status: string;
        status: string;
        metadata_json: unknown;
      }
    >(
      `SELECT
         i.id AS invite_id,
         i.user_id,
         u.email,
         u.name,
         u.status AS user_status,
         p.name AS property_name,
         i.delivery_method,
         i.expires_at,
         i.email_status,
         i.status,
         i.metadata_json
       FROM customer_activation_invites i
       INNER JOIN users u ON u.id = i.user_id
       INNER JOIN properties p ON p.id = i.property_id
       WHERE i.id = ?
       LIMIT 1`,
      [inviteId],
    );
    if (!row) throw new CustomerOnboardingError(404, "CUSTOMER_INVITE_NOT_FOUND");
    const metadata = parseJson<Record<string, unknown>>(row.metadata_json || {});
    return {
      inviteId: row.invite_id,
      userId: row.user_id,
      userStatus: row.user_status,
      email: row.email,
      name: row.name,
      propertyName: row.property_name,
      whatsapp: typeof metadata.adminWhatsapp === "string" ? metadata.adminWhatsapp : null,
      deliveryMethod: row.delivery_method,
      expiresAt: toIsoString(row.expires_at),
      emailStatus: row.email_status,
      status: row.status,
    } satisfies CustomerInviteContext;
  };

  const syncOperationInviteSnapshot = async (
    tx: DbTransaction,
    invite: CustomerInviteContext,
  ) => {
    const operation = await tx.one<{ id: string; result_json: unknown }>(
      `SELECT id, result_json
         FROM customer_onboarding_operations
        WHERE admin_user_id = ?
        ORDER BY created_at DESC
        LIMIT 1`,
      [invite.userId],
    );
    if (!operation) return;
    const onboarding = parseJson<CustomerOnboardingCoreResult>(operation.result_json);
    onboarding.invite = {
      id: invite.inviteId,
      status: invite.status as CustomerOnboardingCoreResult["invite"]["status"],
      emailStatus: invite.emailStatus as CustomerOnboardingCoreResult["invite"]["emailStatus"],
      deliveryMethod: invite.deliveryMethod,
      expiresAt: invite.expiresAt,
    };
    onboarding.delivery = { whatsapp: invite.whatsapp };
    await tx.run(
      `UPDATE customer_onboarding_operations
          SET invite_id = ?, result_json = ?, updated_at = ?
        WHERE id = ?`,
      [invite.inviteId, JSON.stringify(onboarding), nowIso(), operation.id],
    );
  };

  return {
    provider,
    async close() {
      if (sqlite) sqlite.close();
      if (pool) await closePostgresPool(pool);
    },
    async create(input, idempotencyKey, payloadHash, actor) {
      try {
        return await withTransaction((tx) =>
          createWithinTransaction(tx, input, idempotencyKey, payloadHash, actor),
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          const existing = await this.findByIdempotencyKey(idempotencyKey, payloadHash);
          if (existing) return existing;
          if (error instanceof Error && /document|customer_contracts_document/i.test(error.message)) {
            throw new CustomerOnboardingError(409, "CUSTOMER_DOCUMENT_ALREADY_EXISTS");
          }
          if (error instanceof Error && /users_email_global|users.*email/i.test(error.message)) {
            throw new CustomerOnboardingError(409, "CUSTOMER_ADMIN_EMAIL_ALREADY_EXISTS");
          }
        }
        throw error;
      }
    },
    async findByIdempotencyKey(idempotencyKey, payloadHash) {
      const row = await queryOne<OperationRow>(
        `SELECT payload_hash, result_json
           FROM customer_onboarding_operations
          WHERE idempotency_key = ?
          LIMIT 1`,
        [idempotencyKey],
      );
      if (!row) return null;
      if (row.payload_hash !== payloadHash) {
        throw new CustomerOnboardingError(409, "CUSTOMER_IDEMPOTENCY_KEY_REUSED");
      }
      return { replayed: true, onboarding: parseJson<CustomerOnboardingCoreResult>(row.result_json) };
    },
    async updateInviteEmailStatus(inviteId, emailStatus, metadata) {
      await withTransaction(async (tx) => {
        const current = await tx.one<{ metadata_json: unknown }>(
          `SELECT metadata_json FROM customer_activation_invites WHERE id = ? LIMIT 1`,
          [inviteId],
        );
        const mergedMetadata = {
          ...(current ? parseJson<Record<string, unknown>>(current.metadata_json || {}) : {}),
          ...metadata,
        };
        await tx.run(
          `UPDATE customer_activation_invites
              SET email_status = ?,
                  metadata_json = ?,
                  updated_at = ?
            WHERE id = ?`,
          [emailStatus, JSON.stringify(mergedMetadata), nowIso(), inviteId],
        );
        const invite = await getInviteContext(tx, inviteId);
        await syncOperationInviteSnapshot(tx, invite);
      });
    },
    async confirmActivation(tokenHash, passwordHash) {
      const outcome = await withTransaction(async (tx) => {
        const invite = await tx.one<{
          id: string;
          user_id: string;
          tenant_id: string;
          property_id: string;
          email: string;
          name: string;
          security_role: string;
          expires_at: string;
          status: string;
        }>(
          `SELECT i.id, i.user_id, i.tenant_id, i.property_id, i.expires_at, i.status, u.email, u.name, u.security_role
             FROM customer_activation_invites i
             INNER JOIN users u ON u.id = i.user_id
            WHERE i.token_hash = ?
            LIMIT 1`,
          [tokenHash],
        );
        if (!invite || invite.status !== "pending") {
          throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_TOKEN_INVALID");
        }
        if (new Date(invite.expires_at).getTime() <= Date.now()) {
          await tx.run(
            `UPDATE customer_activation_invites
                SET status = 'expired', updated_at = ?
              WHERE id = ?
                AND tenant_id = ?
                AND property_id = ?
                AND status = 'pending'`,
            [nowIso(), invite.id, invite.tenant_id, invite.property_id],
          );
          const expiredInvite = await getInviteContext(tx, invite.id);
          await syncOperationInviteSnapshot(tx, expiredInvite);
          return null;
        }
        const usedAt = nowIso();
        const changed = await tx.run(
          `UPDATE customer_activation_invites
              SET status = 'used', used_at = ?, updated_at = ?
            WHERE id = ?
              AND tenant_id = ?
              AND property_id = ?
              AND status = 'pending'`,
          [usedAt, usedAt, invite.id, invite.tenant_id, invite.property_id],
        );
        if (changed !== 1) throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_TOKEN_INVALID");
        await tx.run(
          `UPDATE users
              SET password_hash = ?, status = 'active', session_version = session_version + 1, updated_at = ?
            WHERE id = ? AND deleted_at IS NULL`,
          [passwordHash, usedAt, invite.user_id],
        );
        await tx.run(
          `INSERT INTO audit_logs (
            id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
            action, entity_type, entity_id, severity, metadata_json, created_at
          )
          SELECT ?, i.tenant_id, i.organization_id, i.property_id, i.user_id, ?,
                 'customer_account_activated', 'customer_account_activated', 'customer_activation_invite',
                 i.id, 'info', ?, ?
            FROM customer_activation_invites i
           WHERE i.id = ?`,
          [
            newId("audit"),
            invite.security_role,
            JSON.stringify({ userId: invite.user_id, inviteId: invite.id }),
            usedAt,
            invite.id,
          ],
        );
        const usedInvite = await getInviteContext(tx, invite.id);
        await syncOperationInviteSnapshot(tx, usedInvite);
        return { userId: invite.user_id, email: invite.email, name: invite.name };
      });
      if (!outcome) throw new CustomerOnboardingError(400, "CUSTOMER_ACTIVATION_TOKEN_INVALID");
      return outcome;
    },
    async resendInvite(inviteId, newInviteId, expiresAt, actor) {
      return withTransaction(async (tx) => {
        const current = await getInviteContext(tx, inviteId);
        if (current.status === "used" || current.userStatus === "active") {
          throw new CustomerOnboardingError(409, "CUSTOMER_INVITE_ALREADY_USED");
        }
        const timestamp = nowIso();
        await tx.run(
          `UPDATE customer_activation_invites
              SET status = 'revoked', revoked_at = ?, updated_at = ?
            WHERE user_id = ? AND status = 'pending'`,
          [timestamp, timestamp, current.userId],
        );
        const original = await tx.one<{
          tenant_id: string;
          organization_id: string;
          property_id: string;
          metadata_json: unknown;
        }>(
          `SELECT tenant_id, organization_id, property_id, metadata_json
             FROM customer_activation_invites
            WHERE id = ?`,
          [inviteId],
        );
        if (!original) throw new CustomerOnboardingError(404, "CUSTOMER_INVITE_NOT_FOUND");
        const metadata = parseJson<Record<string, unknown>>(original.metadata_json || {});
        const generation = Math.max(1, Number(metadata.generation || 1)) + 1;
        const tokenHash = hashCustomerActivationToken(deriveCustomerActivationToken(newInviteId));
        await tx.run(
          `INSERT INTO customer_activation_invites (
            id, tenant_id, organization_id, property_id, user_id, token_hash, status, email_status,
            whatsapp_status, delivery_method, expires_at, created_by_user_id, created_at, updated_at,
            metadata_json
          ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'not_configured', ?, ?, ?, ?, ?, ?, ?)`,
          [
            newInviteId,
            original.tenant_id,
            original.organization_id,
            original.property_id,
            current.userId,
            tokenHash,
            current.whatsapp ? "prepared" : "not_available",
            current.deliveryMethod,
            expiresAt,
            actor.userId,
            timestamp,
            timestamp,
            JSON.stringify({ ...metadata, generation, resendOf: inviteId }),
          ],
        );
        await tx.run(
          `INSERT INTO audit_logs (
            id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
            action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'customer_invite_resent', 'customer_invite_resent',
            'customer_activation_invite', ?, 'info', ?, ?, ?, ?)`,
          [
            newId("audit"),
            original.tenant_id,
            original.organization_id,
            original.property_id,
            actor.userId,
            actor.role,
            newInviteId,
            JSON.stringify({ previousInviteId: inviteId, userId: current.userId, generation }),
            actor.ip || null,
            actor.userAgent || null,
            timestamp,
          ],
        );
        const replacement = await getInviteContext(tx, newInviteId);
        await syncOperationInviteSnapshot(tx, replacement);
        return replacement;
      });
    },
    async revokeInvite(inviteId, actor) {
      return withTransaction(async (tx) => {
        const current = await getInviteContext(tx, inviteId);
        if (current.status === "pending") {
          const timestamp = nowIso();
          await tx.run(
            `UPDATE customer_activation_invites
                SET status = 'revoked', revoked_at = ?, updated_at = ?
              WHERE id = ? AND status = 'pending'`,
            [timestamp, timestamp, inviteId],
          );
          const scope = await tx.one<{ tenant_id: string; organization_id: string; property_id: string }>(
            `SELECT tenant_id, organization_id, property_id FROM customer_activation_invites WHERE id = ?`,
            [inviteId],
          );
          if (scope) {
            await tx.run(
              `INSERT INTO audit_logs (
                id, tenant_id, organization_id, property_id, actor_user_id, actor_role, event_type,
                action, entity_type, entity_id, severity, metadata_json, ip, user_agent, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, 'customer_invite_revoked', 'customer_invite_revoked',
                'customer_activation_invite', ?, 'info', ?, ?, ?, ?)`,
              [
                newId("audit"),
                scope.tenant_id,
                scope.organization_id,
                scope.property_id,
                actor.userId,
                actor.role,
                inviteId,
                JSON.stringify({ userId: current.userId }),
                actor.ip || null,
                actor.userAgent || null,
                timestamp,
              ],
            );
          }
        }
        const updated = await getInviteContext(tx, inviteId);
        await syncOperationInviteSnapshot(tx, updated);
        return updated;
      });
    },
  };
};

export const createConfiguredCustomerOnboardingStore = () => createStore(getDatabaseProvider());
