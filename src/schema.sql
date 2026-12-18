-- Safe to run many times (IF NOT EXISTS). Runs automatically when the server starts.
-- Structure:  store (your business / brand)  ->  outlets (branches)  ->  stock, bills per outlet
-- Money = integer paise.

CREATE TABLE IF NOT EXISTS stores (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  gstin TEXT,
  settings JSONB NOT NULL DEFAULT '{}',    -- receipt header/footer etc.
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outlets (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,                       -- short code used in bill numbers, e.g. MDU1
  address TEXT,
  phone TEXT,
  gstin TEXT,                               -- outlet GSTIN if different state
  active BOOLEAN NOT NULL DEFAULT true,
  next_invoice_no INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, code)
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  outlet_id INT REFERENCES outlets(id) ON DELETE SET NULL,  -- NULL = head office (all outlets)
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','manager','cashier')),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE (store_id, name)
);

-- One product list (catalog) shared by all outlets.
CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  category_id INT REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  sku TEXT,
  barcode TEXT,
  price INT NOT NULL CHECK (price >= 0),
  cost INT NOT NULL DEFAULT 0,
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  track_stock BOOLEAN NOT NULL DEFAULT true,
  low_stock_alert INT NOT NULL DEFAULT 5,
  image_url TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, sku),
  UNIQUE (store_id, barcode)
);

-- Stock is different in every outlet. Price can optionally be different per outlet too.
CREATE TABLE IF NOT EXISTS outlet_products (
  outlet_id INT NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  stock INT NOT NULL DEFAULT 0,
  price_override INT CHECK (price_override >= 0),
  PRIMARY KEY (outlet_id, product_id)
);

-- Customers are shared across outlets (customer can buy in any branch).
CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (store_id, phone)
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  outlet_id INT NOT NULL REFERENCES outlets(id),
  invoice_no TEXT NOT NULL,
  customer_id INT REFERENCES customers(id) ON DELETE SET NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  source TEXT NOT NULL DEFAULT 'pos',
  status TEXT NOT NULL CHECK (status IN ('pending','paid','refunded','cancelled')),
  subtotal INT NOT NULL,
  discount INT NOT NULL DEFAULT 0,
  tax INT NOT NULL,
  total INT NOT NULL,
  paid INT NOT NULL DEFAULT 0,
  change_due INT NOT NULL DEFAULT 0,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, invoice_no)
);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INT REFERENCES products(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  unit_price INT NOT NULL,
  cost INT NOT NULL DEFAULT 0,
  quantity INT NOT NULL CHECK (quantity > 0),
  tax_rate NUMERIC(5,2) NOT NULL,
  tax INT NOT NULL,
  line_total INT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash','card','upi','wallet','other')),
  amount INT NOT NULL,
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stock_transfers (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  from_outlet_id INT NOT NULL REFERENCES outlets(id),
  to_outlet_id INT NOT NULL REFERENCES outlets(id),
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  transfer_id INT NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  quantity INT NOT NULL CHECK (quantity > 0)
);

-- Every stock change is recorded here (audit trail).
CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  outlet_id INT NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  change INT NOT NULL,
  reason TEXT NOT NULL,   -- sale | refund | restock | adjustment | transfer_in | transfer_out
  order_id INT REFERENCES orders(id) ON DELETE SET NULL,
  transfer_id INT REFERENCES stock_transfers(id) ON DELETE SET NULL,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- API keys for your websites/apps. We store only a SHA-256 hash, never the real key
-- (same idea as passwords): even if the database leaks, keys can't be used.
CREATE TABLE IF NOT EXISTS api_keys (
  id SERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,                     -- first chars, to recognise the key in the list
  key_hash TEXT NOT NULL UNIQUE,
  outlet_id INT REFERENCES outlets(id) ON DELETE CASCADE,   -- optional: lock key to one outlet
  created_by INT REFERENCES users(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who did what, when (every create/update/delete through the API)
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  store_id INT NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  outlet_id INT,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  api_key_id INT REFERENCES api_keys(id) ON DELETE SET NULL,
  action TEXT NOT NULL,                     -- e.g. "POST /api/orders"
  status INT NOT NULL,
  body JSONB,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_store_date ON audit_logs (store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_store_date ON orders (store_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_outlet_date ON orders (outlet_id, created_at);
CREATE INDEX IF NOT EXISTS idx_products_store ON products (store_id);
CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements (product_id, outlet_id);
