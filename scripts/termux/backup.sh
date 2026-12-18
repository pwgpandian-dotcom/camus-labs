#!/data/data/com.termux/files/usr/bin/bash
# Saves the whole database to the tablet's shared storage (POS-Backups folder), keeps 14 days.
# Copy this folder to Google Drive / a pen drive sometimes - the tablet can get lost or break.
cd "$HOME/pos-server" && set -a && . ./.env && set +a
DIR="${BACKUP_DIR:-$HOME/pos-backups}"
mkdir -p "$DIR"
FILE="$DIR/pos-$(date +%Y-%m-%d_%H%M).dump"
pg_dump -h 127.0.0.1 -Fc -f "$FILE.tmp" pos && mv "$FILE.tmp" "$FILE" && echo "$(date) backup saved: $FILE"
find "$DIR" -name 'pos-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete
# Restore:  pg_restore -h 127.0.0.1 -d pos --clean --if-exists FILE
