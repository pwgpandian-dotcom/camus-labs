#!/data/data/com.termux/files/usr/bin/bash
# Safe update: backup first, get new code, install, restart. Rolls back the code if the new version does not start.
export SVDIR="${SVDIR:-$PREFIX/var/service}"
set -e
APP="$HOME/pos-server"; cd "$APP"
echo "==> 1/4 Backup before update"; bash scripts/termux/backup.sh
OLD=$(git rev-parse HEAD)
echo "==> 2/4 Getting new version"; git pull --ff-only
echo "==> 3/4 Installing"; npm ci --omit=dev --no-audit --no-fund >/dev/null; (cd apps/aurum && npm ci --omit=dev --no-audit --no-fund >/dev/null)
[ -d "$PREFIX/var/service/pos-server" ] && bash scripts/termux/services.sh >/dev/null
echo "==> 4/4 Restarting"; sv restart pos-server; sleep 8
if curl -fsS -m 10 http://127.0.0.1:4100/api/health >/dev/null; then
  echo "Updated to $(git log -1 --format='%h %s')"
else
  echo "New version did not start. Going back to the old version..."
  git checkout -q "$OLD"; npm ci --omit=dev --no-audit --no-fund >/dev/null; (cd apps/aurum && npm ci --omit=dev --no-audit --no-fund >/dev/null)
  sv restart pos-server; echo "Rolled back. Send the log to support: tail -n 80 \$PREFIX/var/log/sv/pos-server/current"
fi
