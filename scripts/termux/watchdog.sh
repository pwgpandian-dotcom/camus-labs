#!/data/data/com.termux/files/usr/bin/bash
# Runs forever (as the pos-watchdog service). Every 30 seconds:
#  - checks the database and both web ports; restarts what is stuck (2 failures in a row)
#  - keeps the wake lock on
#  - makes the daily backup at ~2:30 AM (or at first chance after)
#  - warns in the log when storage is almost full
export SVDIR="${SVDIR:-$PREFIX/var/service}"
APP="$HOME/pos-server"
FAIL_DB=0; FAIL_WEB=0
STAMP="$HOME/.pos-last-backup"
log() { echo "$(date '+%F %T') $*"; }
while true; do
  termux-wake-lock 2>/dev/null
  if [ ! -f "$HOME/.pos-maintenance" ]; then
    if pg_isready -q -h 127.0.0.1; then FAIL_DB=0; else FAIL_DB=$((FAIL_DB+1)); log "database not answering ($FAIL_DB)"; fi
    if [ $FAIL_DB -ge 2 ]; then log "restarting database"; sv restart pos-postgres; FAIL_DB=0; fi

    if curl -fsS -m 10 http://127.0.0.1:4000/health >/dev/null && curl -fsS -m 10 http://127.0.0.1:4100/api/health >/dev/null; then
      FAIL_WEB=0
    else
      FAIL_WEB=$((FAIL_WEB+1)); log "POS server not answering ($FAIL_WEB)"
    fi
    if [ $FAIL_WEB -ge 2 ]; then log "restarting POS server"; sv restart pos-server; FAIL_WEB=0; fi

    # daily backup after 02:30, once per day
    TODAY=$(date +%F); HOUR=$(date +%H%M)
    if [ "$(cat "$STAMP" 2>/dev/null)" != "$TODAY" ] && { [ "$HOUR" -ge 0230 ] || [ ! -f "$STAMP" ]; }; then
      if bash "$APP/scripts/termux/backup.sh"; then echo "$TODAY" > "$STAMP"; else log "BACKUP FAILED"; fi
    fi

    # keep logs small (max ~5 MB each, one old copy)
    for f in "$HOME"/pos-logs/*.log; do
      [ -f "$f" ] && [ "$(wc -c < "$f")" -gt 5000000 ] && cp "$f" "$f.1" && : > "$f"
    done

    FREE_MB=$(df -m "$HOME" | awk 'NR==2{print $4}')
    [ -n "$FREE_MB" ] && [ "$FREE_MB" -lt 1024 ] && log "WARNING: only ${FREE_MB} MB storage left. Delete old files or move backups off the tablet."
  fi
  sleep 30
done
