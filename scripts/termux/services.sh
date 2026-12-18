#!/data/data/com.termux/files/usr/bin/bash
# Installs 3 background services (runit, via termux-services):
#   pos-postgres  - the database
#   pos-server    - POS server (Aurum :4100, admin + MCP :4000)
#   pos-watchdog  - checks health every 30 s, restarts anything stuck, daily backup, log rotation
# runit restarts any of them within seconds if it stops.
# Kept to as FEW processes as possible: Android 12+ kills apps that start too many
# child processes ("phantom process killer"). Logs go to ~/pos-logs (no extra log processes).
set -e
SV="$PREFIX/var/service"
APP="$HOME/pos-server"
LOGS="$HOME/pos-logs"
mkdir -p "$SV" "$LOGS"

# --- database (small, few background processes) ---
mkdir -p "$SV/pos-postgres"
cat > "$SV/pos-postgres/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
exec >>"$LOGS/postgres.log" 2>&1
PGDATA="\$PREFIX/var/lib/postgresql"
# if it was started by hand earlier, hand it over to this service
pg_ctl -D "\$PGDATA" status >/dev/null 2>&1 && pg_ctl -D "\$PGDATA" stop -m fast >/dev/null 2>&1
rm -f "\$PGDATA/postmaster.pid" 2>/dev/null
exec postgres -D "\$PGDATA" \\
  -c max_connections=25 -c shared_buffers=64MB \\
  -c max_worker_processes=1 -c max_parallel_workers=0 -c max_parallel_workers_per_gather=0 \\
  -c max_parallel_maintenance_workers=0 -c max_logical_replication_workers=0 \\
  -c max_sync_workers_per_subscription=0 -c autovacuum_max_workers=1 \\
  -c wal_level=minimal -c max_wal_senders=0 -c logging_collector=off
RUN
printf '#!/data/data/com.termux/files/usr/bin/sh\nsleep 2\n' > "$SV/pos-postgres/finish"

# --- POS server ---
mkdir -p "$SV/pos-server"
cat > "$SV/pos-server/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
exec >>"$LOGS/pos-server.log" 2>&1
cd "$APP" || exit 1
# wait while a data move / update is running
while [ -f "$HOME/.pos-maintenance" ]; do sleep 2; done
# wait for the database (max 60 s)
i=0; until pg_isready -q -h 127.0.0.1 || [ \$i -ge 60 ]; do sleep 1; i=\$((i+1)); done
echo "\$(date '+%F %T') starting POS server"
export DB_POOL_SIZE=4 DB_POOL=3
exec node --max-old-space-size=384 src/server.js
RUN
printf '#!/data/data/com.termux/files/usr/bin/sh\nsleep 2\n' > "$SV/pos-server/finish"

# --- watchdog + daily backup ---
mkdir -p "$SV/pos-watchdog"
cat > "$SV/pos-watchdog/run" <<RUN
#!/data/data/com.termux/files/usr/bin/sh
exec >>"$LOGS/watchdog.log" 2>&1
exec bash "$APP/scripts/termux/watchdog.sh"
RUN

# Claude connector tunnel (only if it was turned on with tunnel.sh)
if [ -d "$SV/pos-tunnel" ]; then
cat > "$SV/pos-tunnel/run" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
exec >>"$HOME/pos-logs/tunnel.log" 2>&1
if [ -s "$HOME/.pos-tunnel-token" ]; then
  exec cloudflared tunnel --no-autoupdate run --token "$(cat "$HOME/.pos-tunnel-token")" 2>&1
fi
exec cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4000 2>&1
RUN
fi

# remove the old separate log processes (older version used svlogd)
OLD=""
for s in pos-tunnel pos-watchdog pos-server pos-postgres; do
  if [ -d "$SV/$s/log" ]; then
    OLD="$OLD $s"
    sv force-stop "$s" >/dev/null 2>&1 || true
    rm -rf "$SV/$s/log"
    pkill -f "runsv $s\$" 2>/dev/null || true
  fi
done
if [ -n "$OLD" ]; then
  pkill svlogd 2>/dev/null || true
  sleep 6   # runsvdir starts the services again without the log part
  for s in pos-postgres pos-server pos-watchdog; do sv up "$s" >/dev/null 2>&1 || true; done
  [ -f "$SV/pos-tunnel/down" ] || sv up pos-tunnel >/dev/null 2>&1 || true
fi
chmod +x "$SV"/pos-*/run "$SV"/pos-*/finish 2>/dev/null || true
for s in pos-postgres pos-server pos-watchdog; do rm -f "$SV/$s/down"; done
echo "Services installed: pos-postgres, pos-server, pos-watchdog (logs in ~/pos-logs)"
