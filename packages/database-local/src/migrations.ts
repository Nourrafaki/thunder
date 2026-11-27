/**
 * Migrations SQLite versionnées. Chaque migration est appliquée une seule fois,
 * dans une transaction, et enregistrée dans `schema_migrations`.
 *
 * Conventions :
 *  - identifiants TEXT (UUID v4), jamais réutilisés ;
 *  - montants en centimes (INTEGER), quantités en millièmes (INTEGER), taux en points de base ;
 *  - horodatages ISO 8601 UTC (TEXT) + décalage du poste en minutes (device_offset_min) ;
 *  - `tenant_id` sur chaque table métier (isolation d'entreprise dès le schéma, §9).
 */
export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: "socle-organisation-acces",
    sql: `
CREATE TABLE tenant (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  activity TEXT NOT NULL DEFAULT 'retail',
  currency TEXT NOT NULL DEFAULT 'MAD',
  country TEXT NOT NULL DEFAULT 'MA',
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE branch (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Africa/Casablanca',
  business_day_start TEXT NOT NULL DEFAULT '06:00',
  address TEXT,
  phone TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, code)
) STRICT;

CREATE TABLE terminal (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT NOT NULL REFERENCES branch(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  receipt_sequence INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, branch_id, code)
) STRICT;

CREATE TABLE user (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, username)
) STRICT;

CREATE TABLE role (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  max_line_discount_bp INTEGER NOT NULL DEFAULT 0,
  max_ticket_discount_bp INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, code)
) STRICT;

CREATE TABLE role_permission (
  role_id TEXT NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
) STRICT;

CREATE TABLE user_role (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES role(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
) STRICT;

CREATE TABLE employee (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  user_id TEXT REFERENCES user(id),
  display_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_employee_tenant ON employee(tenant_id, is_active);

CREATE TABLE audit_event (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  branch_id TEXT,
  terminal_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  device_offset_min INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX idx_audit_tenant_time ON audit_event(tenant_id, created_at);
`
  },
  {
    version: 2,
    name: "catalogue",
    sql: `
CREATE TABLE category (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  parent_id TEXT REFERENCES category(id),
  name TEXT NOT NULL,
  color TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name, parent_id)
) STRICT;

CREATE TABLE product (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  sku TEXT,
  name TEXT NOT NULL,
  name_ar TEXT,
  search_text TEXT NOT NULL,
  category_id TEXT REFERENCES category(id),
  unit TEXT NOT NULL DEFAULT 'pc',
  kind TEXT NOT NULL DEFAULT 'product' CHECK (kind IN ('product','service')),
  price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
  cost_minor INTEGER CHECK (cost_minor IS NULL OR cost_minor >= 0),
  tax_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  price_includes_tax INTEGER NOT NULL DEFAULT 1,
  track_stock INTEGER NOT NULL DEFAULT 1,
  stock_threshold_milli INTEGER,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX idx_product_sku ON product(tenant_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX idx_product_search ON product(tenant_id, is_active, search_text);
CREATE INDEX idx_product_favorite ON product(tenant_id, is_favorite) WHERE is_favorite = 1;

CREATE TABLE barcode (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  product_id TEXT NOT NULL REFERENCES product(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  qty_milli INTEGER NOT NULL DEFAULT 1000,
  UNIQUE (tenant_id, value)
) STRICT;
CREATE INDEX idx_barcode_product ON barcode(product_id);
`
  },
  {
    version: 3,
    name: "caisse-ventes-stock",
    sql: `
CREATE TABLE cash_session (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT NOT NULL REFERENCES branch(id),
  terminal_id TEXT NOT NULL REFERENCES terminal(id),
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  opened_by_user_id TEXT NOT NULL REFERENCES user(id),
  opened_at TEXT NOT NULL,
  opening_minor INTEGER NOT NULL CHECK (opening_minor >= 0),
  blind INTEGER NOT NULL DEFAULT 0,
  closed_by_user_id TEXT REFERENCES user(id),
  closed_at TEXT,
  counted_minor INTEGER,
  expected_minor INTEGER,
  variance_minor INTEGER,
  comment TEXT
) STRICT;
CREATE UNIQUE INDEX idx_cash_session_open ON cash_session(terminal_id) WHERE status = 'open';
CREATE INDEX idx_cash_session_time ON cash_session(tenant_id, opened_at);

CREATE TABLE cash_movement (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  cash_session_id TEXT NOT NULL REFERENCES cash_session(id),
  kind TEXT NOT NULL CHECK (kind IN ('in','out')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_cash_movement_session ON cash_movement(cash_session_id);

CREATE TABLE sale (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT NOT NULL REFERENCES branch(id),
  terminal_id TEXT NOT NULL REFERENCES terminal(id),
  cash_session_id TEXT REFERENCES cash_session(id),
  number TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('sale','return')),
  original_sale_id TEXT REFERENCES sale(id),
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','voided')),
  payment_status TEXT NOT NULL,
  print_status TEXT NOT NULL DEFAULT 'pending',
  gross_minor INTEGER NOT NULL,
  discount_minor INTEGER NOT NULL,
  ticket_discount_minor INTEGER NOT NULL DEFAULT 0,
  ticket_discount_reason TEXT,
  tax_minor INTEGER NOT NULL,
  total_excl_tax_minor INTEGER NOT NULL,
  total_minor INTEGER NOT NULL,
  paid_minor INTEGER NOT NULL,
  change_minor INTEGER NOT NULL DEFAULT 0,
  cashier_user_id TEXT NOT NULL REFERENCES user(id),
  customer_id TEXT,
  reason TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  device_offset_min INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, number)
) STRICT;
CREATE INDEX idx_sale_time ON sale(tenant_id, branch_id, created_at);
CREATE INDEX idx_sale_session ON sale(cash_session_id);
CREATE INDEX idx_sale_original ON sale(original_sale_id);

CREATE TABLE sale_line (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  sale_id TEXT NOT NULL REFERENCES sale(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL REFERENCES product(id),
  original_line_id TEXT REFERENCES sale_line(id),
  label TEXT NOT NULL,
  qty_milli INTEGER NOT NULL,
  unit_price_minor INTEGER NOT NULL,
  tax_rate_bp INTEGER NOT NULL,
  price_includes_tax INTEGER NOT NULL DEFAULT 1,
  discount_bp INTEGER,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  discount_reason TEXT,
  gross_minor INTEGER NOT NULL,
  net_minor INTEGER NOT NULL,
  tax_minor INTEGER NOT NULL,
  net_excl_tax_minor INTEGER NOT NULL,
  performer_employee_id TEXT REFERENCES employee(id)
) STRICT;
CREATE INDEX idx_sale_line_sale ON sale_line(sale_id);
CREATE INDEX idx_sale_line_product ON sale_line(product_id);
CREATE INDEX idx_sale_line_performer ON sale_line(performer_employee_id);

CREATE TABLE sale_line_share (
  sale_line_id TEXT NOT NULL REFERENCES sale_line(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employee(id),
  share_bp INTEGER NOT NULL CHECK (share_bp BETWEEN 1 AND 10000),
  PRIMARY KEY (sale_line_id, employee_id)
) STRICT;

CREATE TABLE payment (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  sale_id TEXT NOT NULL REFERENCES sale(id) ON DELETE CASCADE,
  cash_session_id TEXT REFERENCES cash_session(id),
  method TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
  status TEXT NOT NULL DEFAULT 'recorded',
  reference TEXT,
  cashier_user_id TEXT NOT NULL REFERENCES user(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_payment_session ON payment(cash_session_id, method);
CREATE INDEX idx_payment_sale ON payment(sale_id);

CREATE TABLE stock_movement (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT NOT NULL REFERENCES branch(id),
  product_id TEXT NOT NULL REFERENCES product(id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli <> 0),
  kind TEXT NOT NULL CHECK (kind IN ('sale','return','receipt','correction','loss','inventory','transfer_out','transfer_in')),
  ref_type TEXT,
  ref_id TEXT,
  reason TEXT,
  user_id TEXT NOT NULL REFERENCES user(id),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_stock_movement_product ON stock_movement(tenant_id, branch_id, product_id);
CREATE INDEX idx_stock_movement_ref ON stock_movement(ref_type, ref_id);

CREATE VIEW stock_level AS
  SELECT tenant_id, branch_id, product_id, SUM(qty_milli) AS qty_milli
  FROM stock_movement GROUP BY tenant_id, branch_id, product_id;

CREATE TABLE held_cart (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  terminal_id TEXT NOT NULL REFERENCES terminal(id),
  user_id TEXT NOT NULL REFERENCES user(id),
  label TEXT,
  cart_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_held_cart_terminal ON held_cart(terminal_id, created_at);
`
  },
  {
    version: 4,
    name: "impression-synchronisation-modeles",
    sql: `
CREATE TABLE print_job (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  terminal_id TEXT NOT NULL REFERENCES terminal(id),
  sale_id TEXT REFERENCES sale(id),
  kind TEXT NOT NULL DEFAULT 'receipt',
  is_duplicate INTEGER NOT NULL DEFAULT 0,
  template_version INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','printed','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_print_job_status ON print_job(terminal_id, status, created_at);

CREATE TABLE outbox_event (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT NOT NULL,
  terminal_id TEXT NOT NULL,
  author_user_id TEXT,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  device_offset_min INTEGER NOT NULL DEFAULT 0,
  acked_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
) STRICT;
CREATE INDEX idx_outbox_pending ON outbox_event(tenant_id, created_at) WHERE acked_at IS NULL;

CREATE TABLE receipt_template (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT REFERENCES branch(id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  body_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0,
  author_user_id TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE theme (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  branch_id TEXT REFERENCES branch(id),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  body_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0,
  author_user_id TEXT,
  created_at TEXT NOT NULL
) STRICT;
`
  },
  {
    version: 5,
    name: "reglages-poste",
    sql: `
ALTER TABLE terminal ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}';
`
  },
  {
    version: 6,
    name: "preferences-utilisateur",
    sql: `
ALTER TABLE user ADD COLUMN prefs_json TEXT NOT NULL DEFAULT '{}';
`
  },
  {
    version: 7,
    name: "sauvegardes",
    sql: `
CREATE TABLE app_setting (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE backup_run (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('auto','manual')),
  target TEXT NOT NULL CHECK (target IN ('local','external')),
  path TEXT,
  size_bytes INTEGER,
  sha256 TEXT,
  key_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok','failed','skipped')),
  verified INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;
CREATE INDEX idx_backup_run_time ON backup_run(tenant_id, started_at);
`
  },
  {
    version: 8,
    name: "rapports réservés à la direction",
    // Décision du gérant (2026-11-27) : le personnel (caissiers, responsables) ne voit plus aucun rapport.
    // Seuls le propriétaire et le comptable gardent l'accès.
    sql: `
DELETE FROM role_permission
WHERE permission IN ('reports.own', 'reports.team')
  AND role_id IN (SELECT id FROM role WHERE code IN ('cashier', 'branch_manager'));
`
  },
  {
    version: 9,
    name: "promotions",
    sql: `
CREATE TABLE promotion (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenant(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('percent','price','buy_get','bundle')),
  value INTEGER NOT NULL DEFAULT 0,
  qty_a INTEGER,
  qty_b INTEGER,
  starts_at TEXT,
  ends_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX idx_promotion_live ON promotion(tenant_id, is_active);
CREATE TABLE promotion_target (
  promotion_id TEXT NOT NULL REFERENCES promotion(id) ON DELETE CASCADE,
  product_id TEXT,
  category_id TEXT,
  CHECK ((product_id IS NULL) <> (category_id IS NULL))
) STRICT;
CREATE INDEX idx_promotion_target ON promotion_target(promotion_id);
`
  }
];
