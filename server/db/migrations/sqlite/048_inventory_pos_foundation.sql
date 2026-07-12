CREATE TABLE IF NOT EXISTS inventory_pos_locations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (property_id, tenant_id, organization_id)
    REFERENCES properties(id, tenant_id, organization_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_pos_locations_code
  ON inventory_pos_locations(property_id, lower(code))
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_pos_locations_scope
  ON inventory_pos_locations(tenant_id, organization_id, property_id, status, deleted_at);

CREATE TABLE IF NOT EXISTS inventory_pos_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  default_location_id TEXT,
  item_type TEXT NOT NULL CHECK (item_type IN ('product', 'service')),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  sku TEXT,
  description TEXT,
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  promotional_price_cents INTEGER CHECK (promotional_price_cents IS NULL OR promotional_price_cents >= 0),
  sale_unit TEXT NOT NULL DEFAULT 'unid',
  stock_controlled INTEGER NOT NULL DEFAULT 1 CHECK (stock_controlled IN (0, 1)),
  minimum_stock INTEGER NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  allow_discount INTEGER NOT NULL DEFAULT 0 CHECK (allow_discount IN (0, 1)),
  allow_price_override INTEGER NOT NULL DEFAULT 0 CHECK (allow_price_override IN (0, 1)),
  require_available_stock INTEGER NOT NULL DEFAULT 1 CHECK (require_available_stock IN (0, 1)),
  allow_negative_stock INTEGER NOT NULL DEFAULT 0 CHECK (allow_negative_stock IN (0, 1)),
  stock_decrement_mode TEXT NOT NULL DEFAULT 'automatic' CHECK (stock_decrement_mode IN ('automatic', 'manual')),
  availability_json TEXT NOT NULL DEFAULT '{"pos":true,"minibar":false,"reception":false,"direct":false}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (property_id, tenant_id, organization_id)
    REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (default_location_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_locations(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (created_by) REFERENCES users(id),
  CHECK (promotional_price_cents IS NULL OR promotional_price_cents <= price_cents),
  CHECK (item_type = 'product' OR stock_controlled = 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_pos_items_sku
  ON inventory_pos_items(property_id, lower(sku))
  WHERE deleted_at IS NULL AND sku IS NOT NULL AND trim(sku) <> '';
CREATE INDEX IF NOT EXISTS idx_inventory_pos_items_scope
  ON inventory_pos_items(tenant_id, organization_id, property_id, active, deleted_at);

CREATE TABLE IF NOT EXISTS inventory_pos_stock_balances (
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (item_id, location_id),
  FOREIGN KEY (item_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_items(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (location_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_locations(id, property_id, tenant_id, organization_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_pos_balances_scope
  ON inventory_pos_stock_balances(tenant_id, organization_id, property_id, item_id);

CREATE TABLE IF NOT EXISTS inventory_pos_sales (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  charge_mode TEXT NOT NULL CHECK (charge_mode IN ('direct', 'stay')),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('pix', 'credit', 'debit', 'cash', 'stay_folio')),
  reservation_id TEXT,
  guest_id TEXT,
  room_id TEXT,
  subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  created_by TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  cancelled_at TEXT,
  cancelled_by TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (id, property_id, tenant_id, organization_id),
  UNIQUE (property_id, idempotency_key),
  FOREIGN KEY (property_id, tenant_id, organization_id)
    REFERENCES properties(id, tenant_id, organization_id),
  FOREIGN KEY (reservation_id, property_id, tenant_id, organization_id)
    REFERENCES reservations(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (guest_id, property_id, tenant_id, organization_id)
    REFERENCES guests(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (room_id, property_id, tenant_id, organization_id)
    REFERENCES rooms(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (cancelled_by) REFERENCES users(id),
  CHECK (discount_cents <= subtotal_cents),
  CHECK (total_cents = subtotal_cents - discount_cents),
  CHECK (
    (charge_mode = 'direct' AND reservation_id IS NULL AND guest_id IS NULL AND room_id IS NULL AND payment_method <> 'stay_folio')
    OR
    (charge_mode = 'stay' AND reservation_id IS NOT NULL AND guest_id IS NOT NULL AND room_id IS NOT NULL AND payment_method = 'stay_folio')
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_pos_sales_scope
  ON inventory_pos_sales(tenant_id, organization_id, property_id, completed_at, status);

CREATE TABLE IF NOT EXISTS inventory_pos_sale_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  sale_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  sku TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (sale_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_sales(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (item_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_items(id, property_id, tenant_id, organization_id),
  CHECK (total_cents = (quantity * unit_price_cents) - discount_cents)
);

CREATE INDEX IF NOT EXISTS idx_inventory_pos_sale_items_sale
  ON inventory_pos_sale_items(property_id, sale_id);
CREATE INDEX IF NOT EXISTS idx_inventory_pos_sale_items_item
  ON inventory_pos_sale_items(property_id, item_id, created_at);

CREATE TABLE IF NOT EXISTS inventory_pos_movements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  organization_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  sale_id TEXT,
  reservation_id TEXT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('initial', 'entry', 'exit', 'replenishment', 'correction', 'loss', 'sale', 'sale_reversal')),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  previous_balance INTEGER NOT NULL,
  resulting_balance INTEGER NOT NULL,
  reason TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (id, property_id, tenant_id, organization_id),
  FOREIGN KEY (item_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_items(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (location_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_locations(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (sale_id, property_id, tenant_id, organization_id)
    REFERENCES inventory_pos_sales(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (reservation_id, property_id, tenant_id, organization_id)
    REFERENCES reservations(id, property_id, tenant_id, organization_id),
  FOREIGN KEY (actor_user_id) REFERENCES users(id),
  CHECK (
    (direction = 'in' AND resulting_balance = previous_balance + quantity)
    OR
    (direction = 'out' AND resulting_balance = previous_balance - quantity)
  )
);

CREATE INDEX IF NOT EXISTS idx_inventory_pos_movements_scope
  ON inventory_pos_movements(tenant_id, organization_id, property_id, created_at);
CREATE INDEX IF NOT EXISTS idx_inventory_pos_movements_item
  ON inventory_pos_movements(property_id, item_id, created_at);
