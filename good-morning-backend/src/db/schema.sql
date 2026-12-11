-- Good Morning — central PostgreSQL schema.
-- PostgreSQL is the authoritative store. Safe to re-run.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN (
    'OWNER', 'ADMINISTRATOR', 'SUPER_MANAGER', 'HOSTEL_MANAGER', 'RESTAURANT_MANAGER',
    'RESTAURANT_CASHIER', 'GROCERY_MANAGER', 'GROCERY_CASHIER',
    'ACCOUNTANT', 'SYSTEM_ADMINISTRATOR'
  )),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rooms (
  id text PRIMARY KEY, -- e.g. AREA90-01
  housing_unit text NOT NULL,
  identifier text NOT NULL,
  label text,
  type text NOT NULL CHECK (type IN ('SINGLE', 'DOUBLE')),
  capacity int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL,
  middle_name text,
  last_name text NOT NULL,
  gender text,
  date_of_birth date,
  phone text,
  alt_phone text,
  email text,
  home_district text,
  home_address text,
  emergency_contact_name text,
  emergency_contact_phone text,
  emergency_contact_relationship text,
  institution text,
  programme text,
  faculty text,
  department text,
  year_of_study int,
  reg_number text,
  academic_year text,
  room_id text REFERENCES rooms(id),
  move_in_date date,
  monthly_amount numeric(12, 2) NOT NULL DEFAULT 0,
  deposit numeric(12, 2) NOT NULL DEFAULT 0,
  agreement_status text NOT NULL DEFAULT 'PENDING' CHECK (agreement_status IN ('PENDING', 'SIGNED', 'EXPIRED')),
  agreement_signature text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tenant_registration_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_normalized text NOT NULL UNIQUE,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'INVITED' CHECK (status IN ('INVITED','SUBMITTED','APPROVED','REVOKED')),
  applicant jsonb,
  preferred_room_id text REFERENCES rooms(id),
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tenant_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant jsonb NOT NULL,
  preferred_room_id text REFERENCES rooms(id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','DENIED')),
  agreement_accepted_at timestamptz NOT NULL,
  agreement_signature text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tenant_applications ADD COLUMN IF NOT EXISTS agreement_signature text;

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS agreement_signature text;

CREATE TABLE IF NOT EXISTS hostel_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  period_label text NOT NULL, -- e.g. "September 2026"
  expected_amount numeric(12, 2) NOT NULL DEFAULT 0,
  amount_paid numeric(12, 2) NOT NULL DEFAULT 0,
  payment_method text CHECK (payment_method IN ('CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER')),
  payment_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS food_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  unit text NOT NULL CHECK (unit IN ('kg', 'g', 'litre', 'piece')),
  cost numeric(12, 2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS daily_food_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date date NOT NULL,
  food_item_id uuid NOT NULL REFERENCES food_items(id),
  quantity numeric(12, 2) NOT NULL,
  cost numeric(12, 2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category text NOT NULL,
  selling_price numeric(12, 2) NOT NULL DEFAULT 0,
  available boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS grocery_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category text NOT NULL,
  selling_price numeric(12, 2) NOT NULL DEFAULT 0,
  buying_price numeric(12, 2) NOT NULL DEFAULT 0,
  current_stock numeric(12, 2) NOT NULL DEFAULT 0,
  low_stock_level numeric(12, 2) NOT NULL DEFAULT 0,
  unit text NOT NULL DEFAULT 'piece',
  barcode text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business text NOT NULL CHECK (business IN ('RESTAURANT', 'GROCERY')),
  date date NOT NULL,
  time text NOT NULL,
  total numeric(12, 2) NOT NULL DEFAULT 0,
  payment_method text NOT NULL CHECK (payment_method IN ('CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER')),
  status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'CANCELLED')),
  cashier text,
  sync_status text NOT NULL DEFAULT 'SYNCED' CHECK (sync_status IN ('SYNCED', 'PENDING', 'FAILED')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurant_meal_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  balance numeric(12,2) NOT NULL DEFAULT 0,
  default_charge numeric(12,2) NOT NULL DEFAULT 0,
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B')),
  active boolean NOT NULL DEFAULT true,
  expires_at date,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE restaurant_meal_cards ADD COLUMN IF NOT EXISTS expires_at date;
UPDATE restaurant_meal_cards SET expires_at=(CURRENT_DATE + INTERVAL '1 month')::date WHERE expires_at IS NULL;
CREATE TABLE IF NOT EXISTS restaurant_staff (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B')),
  name text NOT NULL,
  employee_code text,
  position text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(business, employee_code)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_staff_active ON restaurant_staff(business,name) WHERE active=true;
ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_payment_method_check;
ALTER TABLE sales ADD CONSTRAINT sales_payment_method_check CHECK (payment_method IN ('CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','OTHER','CREDIT','MEAL_CARD','PAYCHANGU','STAFF_MEAL'));
ALTER TABLE sales ADD COLUMN IF NOT EXISTS meal_card_id uuid REFERENCES restaurant_meal_cards(id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS credit_customer text;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS restaurant_staff_id uuid REFERENCES restaurant_staff(id);
CREATE INDEX IF NOT EXISTS idx_sales_meal_card_date ON sales(meal_card_id,date) WHERE meal_card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sales_restaurant_staff ON sales(restaurant_staff_id) WHERE restaurant_staff_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS trading_credit_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B','GROCERY')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','OTHER')),
  payment_date date NOT NULL,
  recorded_by uuid REFERENCES users(id),
  recorded_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trading_credit_receipts_sale ON trading_credit_receipts(sale_id);
CREATE TABLE IF NOT EXISTS restaurant_meal_card_funding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_card_id uuid NOT NULL REFERENCES restaurant_meal_cards(id),
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B')),
  amount numeric(12,2) NOT NULL,
  date date NOT NULL,
  recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS restaurant_meal_card_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_card_id uuid NOT NULL REFERENCES restaurant_meal_cards(id),
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B')),
  amount numeric(12,2) NOT NULL CHECK (amount <> 0),
  reason text NOT NULL,
  date date NOT NULL,
  recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_id text NOT NULL,
  name text NOT NULL,
  quantity numeric(12, 2) NOT NULL,
  unit_price numeric(12, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  description text NOT NULL,
  amount numeric(12, 2) NOT NULL,
  business text NOT NULL CHECK (business IN ('HOSTEL', 'RESTAURANT', 'GROCERY', 'GENERAL')),
  date date NOT NULL,
  payment_method text NOT NULL CHECK (payment_method IN ('CASH', 'AIRTEL_MONEY', 'TNM_MPAMBA', 'BANK', 'OTHER')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenants_room_id ON tenants(room_id);
CREATE INDEX IF NOT EXISTS idx_hostel_payments_tenant_id ON hostel_payments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_daily_food_records_date ON daily_food_records(date);
CREATE INDEX IF NOT EXISTS idx_sales_business_date ON sales(business, date);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_expenses_business_date ON expenses(business, date);

-- Operational management upgrade. Additive and safe to apply to existing data.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('OWNER','ADMINISTRATOR','SUPER_MANAGER','HOSTEL_MANAGER','RESTAURANT_MANAGER','RESTAURANT_CASHIER','GROCERY_MANAGER','GROCERY_CASHIER','ACCOUNTANT','SYSTEM_ADMINISTRATOR'));
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS checkout_date date;
CREATE TABLE IF NOT EXISTS hostel_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  default_monthly_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (default_monthly_price >= 0)
);
INSERT INTO hostel_settings(id) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS room_rates (
  room_id text REFERENCES rooms(id),
  effective_month text NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY(room_id, effective_month)
);
INSERT INTO room_rates(room_id,effective_month,amount)
SELECT r.id, '0001-01', COALESCE(MAX(t.monthly_amount),0) FROM rooms r LEFT JOIN tenants t ON t.room_id=r.id
GROUP BY r.id ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS rent_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  expected_amount numeric(12,2) NOT NULL CHECK (expected_amount >= 0),
  opening_balance numeric(12,2) NOT NULL DEFAULT 0,
  notes text NOT NULL DEFAULT '',
  UNIQUE(tenant_id,month)
);
ALTER TABLE rent_charges ADD COLUMN IF NOT EXISTS opening_balance numeric(12,2) NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS rent_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charge_id uuid NOT NULL REFERENCES rent_charges(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  payment_method text NOT NULL CHECK (payment_method IN ('CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','OTHER','PAYCHANGU')),
  payment_date date NOT NULL,
  recorded_by uuid REFERENCES users(id),
  reversed_at timestamptz,
  reversed_by uuid REFERENCES users(id),
  reversal_reason text NOT NULL DEFAULT '',
  legacy_payment_id uuid UNIQUE REFERENCES hostel_payments(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rent_receipts ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE rent_receipts ADD COLUMN IF NOT EXISTS reversed_by uuid REFERENCES users(id);
ALTER TABLE rent_receipts ADD COLUMN IF NOT EXISTS reversal_reason text NOT NULL DEFAULT '';
-- Preserve recognized legacy monthly balances and receipts. Unrecognized labels
-- remain in hostel_payments for manual reconciliation; nothing is deleted.
INSERT INTO rent_charges(tenant_id,month,expected_amount)
SELECT tenant_id, to_char(to_date(period_label,'FMMonth YYYY'),'YYYY-MM'), MAX(expected_amount)
FROM hostel_payments WHERE period_label ~ '^(January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}$'
GROUP BY tenant_id,period_label ON CONFLICT DO NOTHING;
INSERT INTO rent_receipts(charge_id,amount,payment_method,payment_date,legacy_payment_id)
SELECT c.id,h.amount_paid,COALESCE(h.payment_method,'OTHER'),COALESCE(h.payment_date,h.created_at::date),h.id
FROM hostel_payments h JOIN rent_charges c ON c.tenant_id=h.tenant_id
AND c.month=CASE WHEN h.period_label ~ '^(January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}$' THEN to_char(to_date(h.period_label,'FMMonth YYYY'),'YYYY-MM') END
WHERE h.amount_paid>0 AND h.period_label ~ '^(January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}$'
ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS business_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B','GROCERY')),
  name text NOT NULL,
  category text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT 'piece',
  selling_price numeric(12,2) NOT NULL CHECK (selling_price >= 0),
  buying_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (buying_price >= 0),
  low_stock_level numeric(12,2) NOT NULL DEFAULT 0 CHECK (low_stock_level >= 0),
  archived_at timestamptz,
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stock_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES business_products(id),
  date date NOT NULL,
  quantity numeric(12,2) NOT NULL CHECK (quantity > 0),
  notes text NOT NULL DEFAULT '',
  reversed_at timestamptz,
  reversed_by uuid REFERENCES users(id),
  reversal_reason text NOT NULL DEFAULT '',
  legacy_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stock_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES business_products(id),
  date date NOT NULL,
  quantity_delta numeric(12,2) NOT NULL CHECK (quantity_delta <> 0),
  reason text NOT NULL,
  recorded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stock_adjustments_product_date ON stock_adjustments(product_id,date);
ALTER TABLE stock_entries ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE stock_entries ADD COLUMN IF NOT EXISTS reversed_by uuid REFERENCES users(id);
ALTER TABLE stock_entries ADD COLUMN IF NOT EXISTS reversal_reason text NOT NULL DEFAULT '';
INSERT INTO business_products(id,business,name,category,unit,selling_price,buying_price,low_stock_level,legacy_id)
SELECT id,'GROCERY',name,category,unit,GREATEST(selling_price,0),GREATEST(buying_price,0),GREATEST(low_stock_level,0),id FROM grocery_products ON CONFLICT DO NOTHING;
INSERT INTO stock_entries(product_id,date,quantity,notes,legacy_id)
SELECT id,CURRENT_DATE,current_stock,'Opening stock imported from legacy grocery catalogue',id FROM grocery_products WHERE current_stock>0 ON CONFLICT DO NOTHING;
ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_business_check;
ALTER TABLE sales ADD CONSTRAINT sales_business_check CHECK (business IN ('RESTAURANT','RESTAURANT_A','RESTAURANT_B','GROCERY'));
-- Only new sales reduce the new inventory ledger; legacy stock is already net of old sales.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS inventory_tracked boolean NOT NULL DEFAULT false;
ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_business_check;
ALTER TABLE expenses ADD CONSTRAINT expenses_business_check CHECK (business IN ('HOSTEL','RESTAURANT','RESTAURANT_A','RESTAURANT_B','GROCERY','GENERAL'));
-- Rows created together from one "All businesses" expense share a group id; ALL itself is never stored as a business.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS expense_group_id uuid;
CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(expense_group_id) WHERE expense_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_product_date ON stock_entries(product_id,date);
CREATE INDEX IF NOT EXISTS idx_product_business ON business_products(business) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sale_items_item ON sale_items(item_id);
CREATE INDEX IF NOT EXISTS idx_receipts_charge ON rent_receipts(charge_id);
CREATE INDEX IF NOT EXISTS idx_receipts_date ON rent_receipts(payment_date);

-- Keep room assignment history so a later room move cannot change an unbilled past month.
CREATE TABLE IF NOT EXISTS tenant_room_history (
  tenant_id uuid REFERENCES tenants(id),
  effective_month text NOT NULL,
  room_id text NOT NULL REFERENCES rooms(id),
  PRIMARY KEY(tenant_id,effective_month)
);
INSERT INTO tenant_room_history(tenant_id,effective_month,room_id)
SELECT id,to_char(move_in_date,'YYYY-MM'),room_id FROM tenants WHERE room_id IS NOT NULL AND move_in_date IS NOT NULL
ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS request_receipts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  operation text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Housing units have stable IDs; changing a name keeps every room associated.
CREATE TABLE IF NOT EXISTS housing_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_housing_units_name ON housing_units(lower(btrim(name)));
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS housing_unit_id uuid REFERENCES housing_units(id);
INSERT INTO housing_units(name)
SELECT MIN(COALESCE(NULLIF(btrim(housing_unit),''),'Unassigned')) FROM rooms
WHERE housing_unit_id IS NULL
GROUP BY lower(COALESCE(NULLIF(btrim(housing_unit),''),'Unassigned')) ON CONFLICT DO NOTHING;
UPDATE rooms r SET housing_unit_id=u.id, housing_unit=u.name FROM housing_units u
WHERE r.housing_unit_id IS NULL AND lower(COALESCE(NULLIF(btrim(r.housing_unit),''),'Unassigned'))=lower(btrim(u.name));
ALTER TABLE rooms ALTER COLUMN housing_unit_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rooms_housing_unit ON rooms(housing_unit_id);

-- Online PayChangu rent payments. Additive migration; existing rental history is untouched.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS phone_normalized text;
CREATE OR REPLACE FUNCTION normalize_malawi_phone_sql(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN regexp_replace(COALESCE(raw,''), '[^0-9]', '', 'g') ~ '^0[0-9]{9}$' THEN '265' || substring(regexp_replace(raw, '[^0-9]', '', 'g') from 2)
    WHEN regexp_replace(COALESCE(raw,''), '[^0-9]', '', 'g') ~ '^265(88|89|98|99)[0-9]{7}$' THEN regexp_replace(raw, '[^0-9]', '', 'g')
    ELSE NULL END
$$;
UPDATE tenants SET phone_normalized=normalize_malawi_phone_sql(phone) WHERE phone_normalized IS DISTINCT FROM normalize_malawi_phone_sql(phone);
CREATE INDEX IF NOT EXISTS idx_tenants_phone_normalized ON tenants(phone_normalized);
DROP INDEX IF EXISTS uq_tenants_phone_normalized;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tenants_phone_normalized ON tenants(phone_normalized) WHERE phone_normalized IS NOT NULL AND deleted_at IS NULL AND checkout_date IS NULL;
CREATE OR REPLACE FUNCTION sync_tenant_phone_normalized() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.phone_normalized := normalize_malawi_phone_sql(NEW.phone); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS tenants_phone_normalized_trigger ON tenants;
CREATE TRIGGER tenants_phone_normalized_trigger BEFORE INSERT OR UPDATE OF phone ON tenants FOR EACH ROW EXECUTE FUNCTION sync_tenant_phone_normalized();

ALTER TABLE rent_receipts ADD COLUMN IF NOT EXISTS payment_attempt_id uuid;
ALTER TABLE rent_receipts DROP CONSTRAINT IF EXISTS rent_receipts_payment_method_check;
ALTER TABLE rent_receipts ADD CONSTRAINT rent_receipts_payment_method_check CHECK (payment_method IN ('CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','OTHER','PAYCHANGU'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_rent_receipts_payment_attempt ON rent_receipts(payment_attempt_id) WHERE payment_attempt_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference text NOT NULL UNIQUE,
  student_id uuid NOT NULL REFERENCES tenants(id), rental_invoice_id uuid REFERENCES rent_charges(id),
  provider text NOT NULL DEFAULT 'PAYCHANGU', provider_transaction_id text,
  amount numeric(12,2) NOT NULL CHECK (amount > 0), currency text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','CANCELLED','EXPIRED')),
  checkout_url text, failure_reason text, balance_snapshot numeric(12,2) NOT NULL DEFAULT 0,
  initiated_ip inet, paid_at timestamptz, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE payment_attempts DROP CONSTRAINT IF EXISTS payment_attempts_status_check;
ALTER TABLE payment_attempts ADD CONSTRAINT payment_attempts_status_check CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','REVERSED','FAILED','CANCELLED','EXPIRED'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_attempts_provider_transaction ON payment_attempts(provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_attempts_status_created ON payment_attempts(status,created_at);
CREATE TABLE IF NOT EXISTS payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_attempt_id uuid REFERENCES payment_attempts(id),
  provider_event_id text, event_type text NOT NULL, payload_hash text NOT NULL, raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  signature_valid boolean NOT NULL, processed boolean NOT NULL DEFAULT false, processing_result text,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_events_provider_event ON payment_events(provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_events_payload_hash ON payment_events(payload_hash);
CREATE TABLE IF NOT EXISTS payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_attempt_id uuid NOT NULL REFERENCES payment_attempts(id),
  student_id uuid NOT NULL REFERENCES tenants(id), rental_invoice_id uuid NOT NULL REFERENCES rent_charges(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_allocations_attempt ON payment_allocations(payment_attempt_id);

-- Authenticated grocery direct-charge payments. Kept separate from public rent
-- attempts because a grocery payment is posted as a sale only after verification.
CREATE TABLE IF NOT EXISTS grocery_payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  charge_id text NOT NULL UNIQUE,
  provider_transaction_id text,
  business text NOT NULL CHECK (business='GROCERY'),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  network text CHECK (network IN ('AIRTEL_MONEY','TNM_MPAMBA')),
  phone text,
  checkout_url text,
  items jsonb NOT NULL,
  cashier text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','CANCELLED','EXPIRED')),
  failure_reason text,
  request_id text UNIQUE,
  sale_id uuid UNIQUE REFERENCES sales(id),
  paid_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE grocery_payment_attempts ADD COLUMN IF NOT EXISTS checkout_url text;
ALTER TABLE grocery_payment_attempts ALTER COLUMN network DROP NOT NULL;
ALTER TABLE grocery_payment_attempts ALTER COLUMN phone DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_grocery_payment_provider_transaction ON grocery_payment_attempts(provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS grocery_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grocery_payment_attempt_id uuid REFERENCES grocery_payment_attempts(id),
  provider_event_id text,
  event_type text NOT NULL,
  payload_hash text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  signature_valid boolean NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_grocery_payment_provider_event ON grocery_payment_events(provider_event_id) WHERE provider_event_id IS NOT NULL;

-- Authenticated restaurant PayChangu direct-charge payments. Sales are posted
-- only after independent provider verification.
CREATE TABLE IF NOT EXISTS restaurant_payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  charge_id text NOT NULL UNIQUE,
  provider_transaction_id text,
  business text NOT NULL CHECK (business IN ('RESTAURANT_A','RESTAURANT_B')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL,
  network text CHECK (network IN ('AIRTEL_MONEY','TNM_MPAMBA')),
  phone text,
  checkout_url text,
  items jsonb NOT NULL,
  cashier text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','CANCELLED','EXPIRED')),
  failure_reason text,
  request_id text UNIQUE,
  sale_id uuid UNIQUE REFERENCES sales(id),
  paid_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE restaurant_payment_attempts ADD COLUMN IF NOT EXISTS checkout_url text;
ALTER TABLE restaurant_payment_attempts ALTER COLUMN network DROP NOT NULL;
ALTER TABLE restaurant_payment_attempts ALTER COLUMN phone DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_payment_provider_transaction ON restaurant_payment_attempts(provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS restaurant_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_payment_attempt_id uuid REFERENCES restaurant_payment_attempts(id),
  provider_event_id text,
  event_type text NOT NULL,
  payload_hash text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  signature_valid boolean NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_payment_provider_event ON restaurant_payment_events(provider_event_id) WHERE provider_event_id IS NOT NULL;

-- Durable manager payment notifications. Failed sends remain queued and are retried.
CREATE TABLE IF NOT EXISTS email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL,
  recipient text NOT NULL,
  subject text NOT NULL,
  text_body text NOT NULL,
  html_body text,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENDING','SENT')),
  attempt_count int NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE(dedupe_key, recipient)
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox(status, next_attempt_at);

-- Saved payment notification recipients configured by authorised administrators.
-- No row means legacy environment/user fallback is still in effect.
CREATE TABLE IF NOT EXISTS payment_notification_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  recipients text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
