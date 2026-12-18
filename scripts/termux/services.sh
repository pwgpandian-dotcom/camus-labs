#!/data/data/com.termux/files/usr/bin/bash
# Installs 3 background services (runit, via termux-services):
#   pos-postgres  - the database
#   pos-server    - POS server (Aurum :4100, admin + MCP :4000)
#   pos-watchdog  - checks health every minute, restarts anything stuck, daily backup
# Each one is restarted automatically by runit if it ever stops. Logs rotate (10 x 1 MB each).
set -e
SV="$PREFIX/var/service"
LOGS="$PREFIX/var/log/sv"
APP="$HOME/pos-server"
mkdir -p "$SV" "$LOGS"

mk_log() { # $1 = service name
  mkdir -p "$SV/$1/log" "$LOGS/$1"
  printf 's1000000\nn10\n' > "$LOGS/$1/config"
  cat > "$SV/$1/log/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
exec svlogd -tt "$LOGS/$1"
RUN
  chmod +x "$SV/$1/log/run"
}

# --- database ---
mkdir -p "$SV/pos-postgres"
cat > "$SV/pos-postgres/run" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
PGDATA="$PREFIX/var/lib/postgresql"
# if it was started by hand earlier, hand it over to this service
pg_ctl -D "$PGDATA" status >/dev/null 2>&1 && pg_ctl -D "$PGDATA" stop -m fast >/dev/null 2>&1
rm -f "$PGDATA/postmaster.pid" 2>/dev/null
exec postgres -D "$PGDATA" 2>&1
RUN
cat > "$SV/pos-postgres/finish" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
sleep 2
RUN
mk_log pos-postgres

# --- POS server ---
mkdir -p "$SV/pos-server"
cat > "$SV/pos-server/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
cd "$APP" || exit 1
# wait while a data move / update is running
while [ -f "$HOME/.pos-maintenance" ]; do sleep 2; done
# wait for the database (max 60 s)
i=0; until pg_isready -q -h 127.0.0.1 || [ \$i -ge 60 ]; do sleep 1; i=\$((i+1)); done
exec node --max-old-space-size=512 src/server.js 2>&1
RUN
cat > "$SV/pos-server/finish" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
sleep 3
RUN
mk_log pos-server

# --- watchdog + daily backup ---
mkdir -p "$SV/pos-watchdog"
cat > "$SV/pos-watchdog/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
exec bash "$APP/scripts/termux/watchdog.sh" 2>&1
RUN
mk_log pos-watchdog

chmod +x "$SV"/pos-*/run "$SV"/pos-*/finish 2>/dev/null || true
for s in pos-postgres pos-server pos-watchdog; do rm -f "$SV/$s/down"; done
echo "Services installed: pos-postgres, pos-server, pos-watchdog"
