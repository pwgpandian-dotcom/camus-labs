#!/bin/sh
# Daily database backup. Restore with:
#   docker compose exec -T db pg_restore -U pos -d pos --clean --if-exists < backups/pos-YYYY-MM-DD_HHMM.dump
set -e
HOST=${PGHOST:-db}
FILE=/backups/pos-$(date +%Y-%m-%d_%H%M).dump
pg_dump -h "$HOST" -U pos -d pos -Fc -f "$FILE.tmp" && mv "$FILE.tmp" "$FILE"
echo "backup saved: $FILE"
find /backups -name 'pos-*.dump' -mtime +"${KEEP_DAYS:-14}" -delete
