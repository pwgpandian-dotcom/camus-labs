# Aurum POS on the Android tablet (Termux) — full guide

Everything runs **inside the tablet**: database (PostgreSQL), POS server, Aurum app, printers, backups.
Internet is not needed for billing. Other phones/tablets in the cafe connect over the same Wi-Fi.

```
 Tablet (Termux)
 ├─ PostgreSQL  (all bills, menu, staff, stock)
 ├─ POS server  :4000  admin, reports, MCP connector for Claude
 └─ Aurum POS   :4100  billing, KOT, kitchen screen  ← open this in Chrome
        ├─ Bluetooth bill printer   (Chrome Bluetooth, today)
        ├─ Bluetooth kitchen printer
        └─ Wi-Fi printers 9100      (server prints directly, tomorrow)
```

## 1. Install apps on the tablet (from F-Droid, not Play Store)
- **Termux**
- **Termux:Boot** (open it once after install, so it can auto-start the server)
- **Termux:API**
- Chrome (already there)

Android settings → Apps → Termux → Battery → **Unrestricted** (otherwise Android kills the server).

## 2. One command setup (inside Termux)
```bash
curl -fsSL https://raw.githubusercontent.com/pwgpandian-dotcom/camus-labs/aurum-tablet-server/scripts/termux/install.sh | bash
```
It installs Node.js + PostgreSQL, downloads the code, creates the database and settings, and sets auto-start.

## 3. Move your existing data from Supabase (one time)
Supabase → Project Settings → Database → Connection string (URI). Then:
```bash
bash ~/pos-server/scripts/termux/migrate-from-supabase.sh "postgresql://postgres.xxxx:PASSWORD@....supabase.com:5432/postgres"
```
All bills, menu, staff PINs, stock, expenses come over. Same PINs work.

## 4. Start
```bash
bash ~/pos-server/scripts/termux/start.sh
```
Open Chrome → `http://localhost:4100` → login with PIN → menu → **Install app** (home-screen icon, full screen).
After a tablet restart it starts by itself (Termux:Boot).

Kitchen tablet / phones on same Wi-Fi: `http://TABLET-IP:4100` (start.sh prints the IP).
Tip: in the Wi-Fi router, reserve a fixed IP for the main tablet.

## 5. Two printers
**Bluetooth (today):** Aurum → Settings → Printer → Bill printer: Bluetooth → pick printer. Kitchen (KOT) printer: Bluetooth → pick the 2nd printer. Test print each.
Chrome's Bluetooth works with **BLE** thermal printers. If your printer is old "classic" Bluetooth and does not show up, use the RawBT option for the bill printer, or switch to Wi-Fi.
Bluetooth printers connect to the **main tablet** only. Other devices send prints to it (turn on "This is the print station" on the main tablet).

**Wi-Fi (tomorrow):** connect both printers to the cafe Wi-Fi, note their IPs (hold FEED while switching on to print the IP).
Aurum → Settings → Printers → Bill: Wi-Fi `192.168.1.87`, Kitchen: Wi-Fi `192.168.1.88` → Save → Test.
The server on the tablet prints directly to port 9100, so every phone/tablet can print.

## 6. Backups (very important)
Every day the database is saved to the tablet folder **POS-Backups** (keeps 14 days).
Copy that folder to Google Drive or a pen drive every week. If the tablet is lost, data is only in these backups.
Restore: `pg_restore -h 127.0.0.1 -d pos --clean --if-exists ~/storage/shared/POS-Backups/pos-DATE.dump`

## 7. Connect Claude (MCP)
Your key is in `~/pos-server/.env` → `MCP_KEY`.
- **Claude on a laptop in the same Wi-Fi (Claude Desktop / Claude Code):** connector URL `http://TABLET-IP:4000/mcp/YOUR_MCP_KEY`
- **Claude on the web / phone (claude.ai → Settings → Connectors → Add custom connector):** needs a public HTTPS address. In Termux:
  ```bash
  pkg install cloudflared
  cloudflared tunnel --url http://localhost:4000
  ```
  It prints `https://something.trycloudflare.com` → connector URL `https://something.trycloudflare.com/mcp/YOUR_MCP_KEY`
  (Quick tunnels change address on restart. For a fixed address, create a named Cloudflare tunnel.)

Ask Claude: "Today's sales for all branches", "Top 10 items this week in HSR", "What is low in stock?", "Mark Cold Coffee sold out in HSR", "Change Aurum Chai price to 45 only in HSR", "Profit this month".

Tools: list_branches, sales_report, top_items, list_bills, get_bill, running_orders, menu, stock, profit_report, recent_activity, set_item_available, set_item_price.
Keep the MCP key secret — anyone with the URL can see sales and change prices. To change the key, edit `.env` and restart.

## Update to a new version
```bash
cd ~/pos-server && git pull && npm ci --omit=dev && (cd apps/aurum && npm ci --omit=dev)
```
Then restart (close Termux session and run start.sh, or reboot the tablet).

## Good to know
- If the tablet is off, nobody can bill — keep it on charger.
- The admin app on port 4000 is the new multi-outlet POS. Aurum data lives in its own part of the same database (schema `aurum`).
