# POS Server v2 — multi-outlet, with desktop admin app

> **Running Aurum Cafe POS on an Android tablet? Start with [TABLET_SETUP.md](TABLET_SETUP.md).**
> This server also hosts Aurum POS (`apps/aurum`) and an MCP connector for Claude (`/mcp`).

One central **Point of Sale backend** for your business with many outlets (branches),
plus a **desktop admin app** to manage everything, and Supabase-style extras.

```
            ┌──────────── Cloud server (one place) ────────────┐
 Outlet 1 ──┤  Node.js API  +  PostgreSQL  +  Realtime  + Files │── Desktop admin app (owner)
 Outlet 2 ──┤  /api  (REST)    /realtime (WebSocket)            │── Your websites (API key)
 ...  10  ──┤  daily backups                                    │
            └───────────────────────────────────────────────────┘
```

## What you get

| Feature | What it means |
|---|---|
| **Outlets** | Each branch has its own stock, bill numbers (`MDU-000123`), staff and reports. Product list is shared. |
| **Per-outlet price** | Same product can cost more in one branch (e.g. airport). |
| **Stock transfer** | Move stock Madurai → Chennai in one step, fully recorded. |
| **No overselling** | Even if 2 counters sell the last item at the same second, only one succeeds (checked inside the DB update). |
| **Roles** | Owner (all) · Manager with outlet (runs one branch) · Manager without outlet (area / head office) · Cashier (billing, one outlet). |
| **Desktop admin app** | Dashboard, billing screen, bills, products, stock, transfers, customers, outlets, staff, API keys, audit log, settings. |
| **Realtime** *(like Supabase Realtime)* | Owner dashboard updates live when any outlet makes a bill. WebSocket at `/realtime`. |
| **API keys** *(like Supabase keys)* | Create many named keys, lock a key to one outlet, see "last used", revoke anytime. Only a hash is stored. |
| **Audit log** | Every change: who, what, when, from which IP. Passwords hidden. |
| **File storage** *(like Supabase Storage)* | Product images (JPG/PNG/WEBP, 2 MB). |
| **Auto backups** | Daily `pg_dump`, keeps 14 days, one-command restore. |
| **Security** | bcrypt passwords, JWT, login rate-limit (10/min), API rate-limit, helmet headers, CORS allow-list. |
| **Reports** | Sales, tax, discount, gross profit, refunds, payment-method split, outlet comparison, daily trend, low stock — in your timezone (IST default). |

## Run on your laptop (development)

Needs Node 20+ and PostgreSQL.

```bash
npm install
cp .env.example .env          # set DATABASE_URL and JWT_SECRET
npm run seed                  # demo business with 3 outlets + sample bills
npm run dev                   # http://localhost:4000  ← open this, it's the admin app
```
Demo logins (store code `demo-cafe`, password `demo12345`):
`owner@demo.com` (head office) · `mdu.cashier@demo.com` (Madurai cashier) · `che.manager@demo.com` (Chennai manager)

Tests (uses a separate DB that gets **wiped**):
```bash
TEST_DATABASE_URL=postgres://pos:pos@localhost:5432/pos_test npm test   # 16 tests
```

## Put it on the cloud (for 10 outlets)

All outlets must reach one server over the internet.

**Option A — a VPS (DigitalOcean, AWS Lightsail, Hetzner…) with Docker** — recommended, cheapest for 10 outlets
```bash
git clone <your repo> && cd pos-server
cp .env.example .env     # set JWT_SECRET, POSTGRES_PASSWORD, ALLOW_REGISTRATION=true
docker compose up -d     # starts Postgres + API + daily backup
```
Then put a domain + HTTPS in front (Caddy or Nginx + Let's Encrypt). Open `https://pos.yourdomain.com`, register your business once, then set `ALLOW_REGISTRATION=false` and `docker compose up -d` again.

**Option B — managed platform (Render / Railway) + hosted Postgres (Neon / Supabase DB)**
Deploy with the Dockerfile, set `DATABASE_URL` (+ `DATABASE_SSL=true`), `JWT_SECRET`, `NODE_ENV=production`.
Note: on these platforms uploaded images need a persistent disk/volume mounted at `UPLOAD_DIR`.

Restore a backup:
```bash
docker compose exec -T db pg_restore -U pos -d pos --clean --if-exists < backups/pos-2026-12-18_0200.dump
```
Copy the `backups/` folder to another place (Google Drive, S3) regularly — a backup on the same machine is not enough.

## Desktop app (Windows)

Two ways — both open the same admin app:

1. **Install from browser (easiest):** open your server URL in Chrome/Edge → address bar install icon → "Install POS Admin". You get a desktop + Start-menu icon and its own window.
2. **Windows .exe (Electron)** in `desktop/`:
   ```bash
   cd desktop && npm install
   npm start          # run it
   npm run dist       # builds installer + zip into desktop/dist (run this on Windows)
   ```
   First launch asks for your server URL. Change later: *File → Change server*.

## Connect your websites / other projects

Create a key in **API Keys** (lock it to an outlet if the website belongs to one branch). Call from your **backend** (never put the key in browser code):

```bash
curl https://pos.yourdomain.com/api/products?outlet_id=2 -H "x-api-key: pos_live_..."
curl -X POST https://pos.yourdomain.com/api/orders -H "x-api-key: pos_live_..." -H "content-type: application/json" \
  -d '{"outlet_id":2,"items":[{"product_id":1,"quantity":2}],"payments":[{"method":"upi","amount":5250,"reference":"UPI-REF"}]}'
```
Live events for your own app: `wss://pos.yourdomain.com/realtime?api_key=pos_live_...`
→ `{ "type": "order.created" | "order.updated" | "stock.changed", "outlet_id": 2, "data": {...} }`

## Money rule
All amounts are **integers in paise** (₹25.50 = `2550`). Prices are **tax-exclusive**: `total = subtotal + GST − discount`.

## API reference

Auth: `Authorization: Bearer <token>` (staff) or `x-api-key` (integration). Outlet staff are automatically limited to their outlet; head office passes `outlet_id`.

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/me` |
| Store | `GET/PATCH /api/store` (settings: `receipt_header`, `receipt_footer`, timezone) |
| Outlets | `GET/POST /api/outlets` · `PATCH /api/outlets/:id` |
| Staff | `GET/POST /api/users` · `PATCH /api/users/:id` |
| API keys | `GET/POST /api/api-keys` · `DELETE /api/api-keys/:id` |
| Audit | `GET /api/audit-logs?action=&user_id=&outlet_id=` |
| Catalog | `GET/POST /api/categories` · `DELETE /api/categories/:id` · `GET/POST /api/products` · `GET/PATCH/DELETE /api/products/:id` · `GET /api/products/barcode/:code` |
| Stock | `POST /api/products/:id/stock` · `PUT /api/products/:id/outlet-price` · `GET /api/products/:id/stock-history` · `GET/POST /api/stock-transfers` |
| Images | `POST /api/products/:id/image` (multipart field `image`) · `DELETE /api/products/:id/image` |
| Customers | `GET/POST /api/customers` · `GET/PATCH /api/customers/:id` |
| Orders | `POST /api/orders` · `GET /api/orders` · `GET /api/orders/:id` · `GET /api/orders/:id/receipt` · `POST /api/orders/:id/payments` · `/cancel` · `/refund` |
| Reports | `GET /api/reports/summary` · `/outlets` · `/daily` · `/top-products` · `/low-stock` |

## Known limits (next steps)
- **Offline billing:** if an outlet's internet goes down, it can't bill. Next step: offline mode in the billing screen that syncs later.
- GST invoice series per financial year, HSN codes and e-invoicing are not added yet.
- Images are on the server disk; move to S3/R2 if you run more than one server.
