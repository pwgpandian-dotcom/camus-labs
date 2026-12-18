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

Stop Android from killing the server (Samsung):
- Settings → Apps → Termux → Battery → **Unrestricted**. Do the same for Termux:Boot.
- Settings → Battery → Background usage limits → **Never sleeping apps** → add Termux and Termux:Boot.
- Settings → Device care → Auto optimisation / auto restart → **off** (or set it to a time the cafe is closed).
- Keep the tablet on the charger.

### Stop Android from killing the server (do once — very important)
Android 12+ has a "phantom process killer" that closes Termux when it runs many background processes.
1. Settings → About tablet → Software information → tap **Build number** 7 times.
2. Settings → Developer options → if you see **Disable child process restrictions**, turn it **ON**.
3. Also run the fix (Developer options → **Wireless debugging** ON, use split screen with Termux):
```bash
bash ~/pos-server/scripts/termux/fix-android.sh
```
It asks for the pairing port + code and the connection port shown in Wireless debugging. At the end it must say `false`.

### One "Aurum POS" button that always works
Install **Termux:Widget** (F-Droid). Long-press the home screen → Widgets → Termux:Widget → choose **Aurum POS**.
Tapping it starts the server if it is not running, then opens the POS. Use it instead of the Chrome icon.
(Termux → Android settings → Apps → Termux → **Appear on top / Display over other apps** → Allow.)
Opening Termux also restarts the POS automatically if it was closed.

## 2. One command setup (inside Termux)
```bash
curl -fsSL https://raw.githubusercontent.com/pwgpandian-dotcom/camus-labs/aurum-tablet-server/scripts/termux/install.sh | bash
```
It installs Node.js + PostgreSQL, downloads the code, creates the database and settings, and sets auto-start.

## 3. Move your existing data (one time)
A fresh tablet has **no branches and no staff, so no PIN works yet**. Your PINs come over with the data.

**Easy way (no password needed):**
1. On the tablet, open Chrome → https://aurum-pos-red.vercel.app → log in with the **Owner PIN** → Settings → Data backup → **Download backup**. The file goes to the Download folder.
2. In Termux:
```bash
bash ~/pos-server/scripts/termux/import-backup.sh
```
It finds the newest backup file, copies branches, staff PINs, menu, tables, orders, bills, KOTs and stock, and restarts the server.
(Expenses / purchase entries are not in that file; enter recent ones again if needed.)

**Full copy (if you have the Supabase database URL):**
```bash
bash ~/pos-server/scripts/termux/migrate-from-supabase.sh 'postgresql://...'
```
After the move, stop billing on the old Vercel site, so bills are not split between two places.

## 4. Start (runs in the background, nonstop)
```bash
bash ~/pos-server/scripts/termux/start.sh
```
This starts 3 background services. You can close Termux; they keep running.
- **pos-postgres** – the database
- **pos-server** – Aurum POS (:4100) + admin and Claude connector (:4000)
- **pos-watchdog** – checks every minute; if something hangs 3 times it restarts it. Makes the daily backup at 2:30 AM.
If any of them crashes, it is restarted within seconds. After a reboot, Termux:Boot starts everything again.

Open Chrome → `http://localhost:4100` → login with PIN → menu → **Install app** (home-screen icon, full screen).
Kitchen tablet / phones on same Wi-Fi: `http://TABLET-IP:4100` (status.sh shows the IP).
Tip: in the Wi-Fi router, reserve a fixed IP for the main tablet.

Daily commands:
| What | Command |
|---|---|
| Is everything OK? | `bash ~/pos-server/scripts/termux/status.sh` |
| Stop all | `bash ~/pos-server/scripts/termux/stop.sh` |
| Start all | `bash ~/pos-server/scripts/termux/start.sh` |
| Update to new version (auto backup + undo if it fails) | `bash ~/pos-server/scripts/termux/update.sh` |
| See server logs | `tail -n 50 ~/pos-logs/pos-server.log` |

## 5. Two printers
**Bluetooth (today):** Aurum → Settings → Printer → Bill printer: Bluetooth → pick printer. Kitchen (KOT) printer: Bluetooth → pick the 2nd printer. Test print each.
Chrome's Bluetooth works with **BLE** thermal printers. If your printer is old "classic" Bluetooth and does not show up, use the RawBT option for the bill printer, or switch to Wi-Fi.
Bluetooth printers connect to the **main tablet** only. Other devices send prints to it (turn on "This is the print station" on the main tablet).

**Wi-Fi (tomorrow):** connect both printers to the cafe Wi-Fi, note their IPs (hold FEED while switching on to print the IP).
Aurum → Settings → Printers → Bill: Wi-Fi `192.168.1.87`, Kitchen: Wi-Fi `192.168.1.88` → Save → Test.
The server on the tablet prints directly to port 9100, so every phone/tablet can print.

## 6. Backups (very important)
Every night the database is saved to the tablet folder **POS-Backups** (internal storage). The last 30 days are kept and each file is checked after saving.
Copy off the tablet automatically to Google Drive (one time setup):
```bash
bash ~/pos-server/scripts/termux/setup-gdrive.sh
```
Make a backup now: `bash ~/pos-server/scripts/termux/backup.sh`
Restore: `pg_restore -h 127.0.0.1 -d pos --clean --if-exists ~/storage/shared/POS-Backups/pos-DATE.dump`

## 7. Connect Claude (MCP) – see sales, bills, stock, change menu from Claude
Turn on the connector address (runs in the background, restarts by itself):
```bash
bash ~/pos-server/scripts/termux/tunnel.sh
```
It prints a URL like `https://xxxx.trycloudflare.com/mcp/YOUR_MCP_KEY`.
claude.ai → Settings → Connectors → **Add custom connector** → paste that URL. Works in Chrome, the Claude app and Claude Desktop.
The free address changes if the tunnel restarts; `status.sh` always shows the current one.
For a **fixed address** (best for long-term): make a free Cloudflare account + domain, Zero Trust → Networks → Tunnels → create tunnel, route it to `http://localhost:4000`, copy the token, then `bash ~/pos-server/scripts/termux/tunnel.sh 'TOKEN'`.
On a laptop in the same Wi-Fi you can also use `http://TABLET-IP:4000/mcp/YOUR_MCP_KEY` directly.

Ask Claude: "Today's sales for all branches", "Top 10 items this week in HSR", "What is low in stock?", "Mark Cold Coffee sold out in HSR", "Change Aurum Chai price to 45 only in HSR", "Profit this month".

Tools: list_branches, sales_report, top_items, list_bills, get_bill, running_orders, menu, stock, profit_report, recent_activity, set_item_available, set_item_price.
Keep the MCP key secret — anyone with the URL can see sales and change prices. To change the key, edit `.env` and run `sv restart pos-server`. Turn the tunnel off: `bash ~/pos-server/scripts/termux/tunnel.sh off`.

## Good to know
- If the tablet is off, nobody can bill — keep it on charger.
- Storage: the watchdog warns in the logs when free space is under 1 GB.
- The admin app on port 4000 is the new multi-outlet POS. Aurum data lives in its own part of the same database (schema `aurum`).
