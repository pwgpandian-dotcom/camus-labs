#!/data/data/com.termux/files/usr/bin/bash
# One-time setup of the POS server on an Android tablet (Termux).
# Run inside Termux:
#   curl -fsSL https://raw.githubusercontent.com/pwgpandian-dotcom/camus-labs/aurum-tablet-server/scripts/termux/install.sh | bash
set -e
REPO_URL="${REPO_URL:-https://github.com/pwgpandian-dotcom/camus-labs}"
BRANCH="${BRANCH:-aurum-tablet-server}"
APP_DIR="$HOME/pos-server"
PGDATA="$PREFIX/var/lib/postgresql"

echo "==> 1/6 Installing Node.js, PostgreSQL, git"
pkg update -y
pkg install -y nodejs-lts postgresql git termux-api termux-services curl || pkg install -y nodejs postgresql git termux-services curl

echo "==> 2/6 Getting the POS code"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone --depth 1 -b "$BRANCH" "$REPO_URL" "$APP_DIR"
fi
cd "$APP_DIR"

echo "==> 3/6 Starting the database"
if [ ! -d "$PGDATA" ]; then initdb "$PGDATA" >/dev/null; fi
pg_ctl -D "$PGDATA" status >/dev/null 2>&1 || pg_ctl -D "$PGDATA" -l "$HOME/postgres.log" start
sleep 3
createdb pos 2>/dev/null || true

echo "==> 4/6 Installing app packages"
npm ci --omit=dev --no-audit --no-fund
(cd apps/aurum && npm ci --omit=dev --no-audit --no-fund)

echo "==> 5/6 Writing settings (.env)"
if [ ! -f .env ]; then
  SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
  APPSECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  MCPKEY=$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
  cat > .env <<ENV
NODE_ENV=production
PORT=4000
DATABASE_URL=postgres://$(whoami)@127.0.0.1:5432/pos
DATABASE_SSL=false
JWT_SECRET=$SECRET
ALLOW_REGISTRATION=true
UPLOAD_DIR=$HOME/pos-uploads
# Aurum Cafe POS on this tablet
AURUM_ENABLED=true
AURUM_PORT=4100
AURUM_PUBLIC_URL=http://127.0.0.1:4100
AURUM_RT_SAME_HOST=true
AURUM_PRINT_HUB=true
APP_SECRET=$APPSECRET
APP_NAME=Aurum POS
# MCP connector for Claude (keep secret)
MCP_KEY=$MCPKEY
BACKUP_DIR=$HOME/storage/shared/POS-Backups
ENV
fi

echo "==> 6/6 Background services + auto-start when the tablet restarts (needs Termux:Boot)"
bash scripts/termux/services.sh
mkdir -p "$HOME/.termux/boot"
cp scripts/termux/boot.sh "$HOME/.termux/boot/start-pos.sh"
chmod +x "$HOME/.termux/boot/start-pos.sh" scripts/termux/*.sh
termux-setup-storage >/dev/null 2>&1 || true

cat <<MSG

 Setup done!
 Start the server now:      bash ~/pos-server/scripts/termux/start.sh
 Then open in Chrome:       http://localhost:4100   (Aurum POS)
                            http://localhost:4000   (Admin / reports)
 Move your old data:        bash ~/pos-server/scripts/termux/migrate-from-supabase.sh 'DATABASE_URL'
 Check everything:          bash ~/pos-server/scripts/termux/status.sh

MSG
