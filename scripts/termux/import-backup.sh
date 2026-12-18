#!/data/data/com.termux/files/usr/bin/bash
# Moves your Aurum data to this tablet using the "Download backup" file from the old POS.
# No database password needed. The old online POS is not changed.
#   1) Old POS in Chrome -> login with Owner PIN -> Settings -> Data backup -> Download backup
#   2) bash ~/pos-server/scripts/termux/import-backup.sh      (finds the newest file in Download)
export SVDIR="${SVDIR:-$PREFIX/var/service}"
APP="$HOME/pos-server"
FILE="$1"
if [ -z "$FILE" ]; then
  [ -d "$HOME/storage/downloads" ] || termux-setup-storage
  sleep 1
  FILE=$(ls -t "$HOME"/storage/downloads/aurum-pos-backup-*.json /storage/emulated/0/Download/aurum-pos-backup-*.json 2>/dev/null | head -n 1)
fi
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "No backup file found in Download."
  echo "Download it first: old POS -> Owner PIN -> Settings -> Data backup -> Download backup."
  echo "If Termux asked for storage permission, tap Allow and run this again."
  exit 1
fi
echo "Using: $FILE"
pg_isready -q -h 127.0.0.1 || { echo "Database is not running. Run start.sh first."; exit 1; }
bash "$APP/scripts/termux/backup.sh" >/dev/null 2>&1 || true
touch "$HOME/.pos-maintenance"
sv down pos-server 2>/dev/null; sleep 2
cd "$APP" && node scripts/import-aurum-backup.js "$FILE"; RC=$?
rm -f "$HOME/.pos-maintenance"
sv up pos-server 2>/dev/null
if [ $RC = 0 ]; then
  sleep 6
  echo; echo "Done. Open Chrome -> http://localhost:4100 and log in with your usual PIN."
else
  echo "Import failed. Nothing was changed. Send a screenshot of this screen."
fi
exit $RC
