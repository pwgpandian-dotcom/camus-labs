#!/data/data/com.termux/files/usr/bin/bash
# Starts PostgreSQL + POS server and keeps them running. Also makes a daily backup.
APP_DIR="$HOME/pos-server"
PGDATA="$PREFIX/var/lib/postgresql"
cd "$APP_DIR" || exit 1
termux-wake-lock 2>/dev/null || true          # stop Android from sleeping the server

pg_ctl -D "$PGDATA" status >/dev/null 2>&1 || pg_ctl -D "$PGDATA" -l "$HOME/postgres.log" start
for i in $(seq 1 20); do pg_isready -q -h 127.0.0.1 && break; sleep 1; done

# daily backup loop (in background)
( while true; do bash scripts/termux/backup.sh >> "$HOME/pos-backup.log" 2>&1; sleep 86400; done ) &

IP=$(ip -4 addr show wlan0 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1)
echo "Aurum POS:  http://localhost:4100   other devices on Wi-Fi: http://${IP:-TABLET-IP}:4100"
echo "Admin:      http://localhost:4000"
# restart automatically if it ever crashes
while true; do
  node src/server.js >> "$HOME/pos-server.log" 2>&1
  echo "$(date) server stopped, restarting in 3s" >> "$HOME/pos-server.log"
  sleep 3
done
