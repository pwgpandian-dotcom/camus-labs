#!/data/data/com.termux/files/usr/bin/bash
# Saves the whole database to the tablet's shared storage (POS-Backups folder), keeps 30 days.
# If Google Drive is set up (setup-gdrive.sh), it also copies the backups there.
cd "$HOME/pos-server" && set -a && . ./.env && set +a
DIR="${BACKUP_DIR:-$HOME/pos-backups}"
[ -d "$(dirname "$DIR")" ] || DIR="$HOME/pos-backups"     # shared storage not allowed yet
mkdir -p "$DIR"
FILE="$DIR/pos-$(date +%Y-%m-%d_%H%M).dump"
pg_dump -h 127.0.0.1 -Fc -f "$FILE.tmp" pos && mv "$FILE.tmp" "$FILE" || { rm -f "$FILE.tmp"; echo "$(date) backup FAILED"; exit 1; }
# check the file can be read back (catches a broken backup early)
pg_restore -l "$FILE" >/dev/null || { echo "$(date) backup file is broken: $FILE"; exit 1; }
echo "$(date) backup saved: $FILE ($(du -h "$FILE" | cut -f1))"
find "$DIR" -name 'pos-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-30}" -delete
if command -v rclone >/dev/null && rclone listremotes 2>/dev/null | grep -q '^gdrive:'; then
  rclone copy "$FILE" gdrive:POS-Backups --retries 5 && echo "$(date) copied to Google Drive" || echo "$(date) Google Drive copy FAILED (will retry tomorrow)"
fi
# Restore:  pg_restore -h 127.0.0.1 -d pos --clean --if-exists FILE
