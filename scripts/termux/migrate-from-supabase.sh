#!/data/data/com.termux/files/usr/bin/bash
# Copies all Aurum data (bills, menu, staff PINs, stock, expenses...) from Supabase into this tablet.
# Easiest place to copy the URL: Vercel -> aurum-pos -> Settings -> Environment Variables -> DATABASE_URL (the eye icon).
# Usage:  bash ~/pos-server/scripts/termux/migrate-from-supabase.sh 'postgresql://postgres.xxxx:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:6543/postgres'
export SVDIR="${SVDIR:-$PREFIX/var/service}"
set -e
RAW="$1"; SRC_SCHEMA="${SRC_SCHEMA:-pos}"; DEST_SCHEMA="${AURUM_SCHEMA:-aurum}"
[ -z "$RAW" ] && { echo "Paste the Supabase database URL inside single quotes ' '"; exit 1; }
cd "$HOME/pos-server" 2>/dev/null || cd "$(dirname "$0")/../.."
DEST="${DEST_DATABASE_URL:-$(grep ^DATABASE_URL= .env | cut -d= -f2-)}"
DUMP="${TMPDIR:-/tmp}/aurum-supabase.sql"

# Clean the URL: pg_dump does not understand app-only options like ?pgbouncer=true,
# and the "transaction" pooler port 6543 cannot dump -> use the session port 5432.
SRC=$(node -e '
  const u = new URL(process.argv[1]);
  const keep = new URLSearchParams();
  if (u.searchParams.get("sslmode")) keep.set("sslmode", u.searchParams.get("sslmode"));
  if (/supabase\.(co|com)$/.test(u.hostname)) { if (!keep.get("sslmode")) keep.set("sslmode", "require"); if (u.port === "6543") u.port = "5432"; }
  u.search = keep.toString(); console.log(u.toString());' "$RAW")

echo "==> 1/4 Downloading data from Supabase (schema $SRC_SCHEMA). This can take a few minutes..."
pg_dump "$SRC" -n "$SRC_SCHEMA" --no-owner --no-privileges --no-comments -f "$DUMP"
echo "    downloaded $(du -h "$DUMP" | cut -f1)"

echo "==> 2/4 Pausing the POS server"
touch "$HOME/.pos-maintenance"
command -v sv >/dev/null && sv down pos-server 2>/dev/null || true
pkill -f "node src/server.js" 2>/dev/null || true
sleep 2

echo "==> 3/4 Loading data into the tablet database"
# Supabase-only roles, in case the dump mentions them
for r in anon authenticated service_role; do psql "$DEST" -q -c "DO \$\$BEGIN CREATE ROLE $r NOLOGIN; EXCEPTION WHEN OTHERS THEN NULL; END\$\$;" >/dev/null; done
psql "$DEST" -v ON_ERROR_STOP=1 -q -c "DROP SCHEMA IF EXISTS $DEST_SCHEMA CASCADE; DROP SCHEMA IF EXISTS $SRC_SCHEMA CASCADE;"
psql "$DEST" -v ON_ERROR_STOP=1 -q --single-transaction -f "$DUMP" > /dev/null
[ "$SRC_SCHEMA" != "$DEST_SCHEMA" ] && psql "$DEST" -v ON_ERROR_STOP=1 -q -c "ALTER SCHEMA $SRC_SCHEMA RENAME TO $DEST_SCHEMA;"
rm -f "$DUMP"

echo "==> 4/4 Starting the POS server again"
rm -f "$HOME/.pos-maintenance"
command -v sv >/dev/null && sv up pos-server 2>/dev/null || true
psql "$DEST" -q -t -c "SELECT '    bills: '||(SELECT count(*) FROM $DEST_SCHEMA.bills)||', menu items: '||(SELECT count(*) FROM $DEST_SCHEMA.items)||', staff: '||(SELECT count(*) FROM $DEST_SCHEMA.staff)||', branches: '||(SELECT count(*) FROM $DEST_SCHEMA.branches)"
echo "Done. Open http://localhost:4100 and log in with your old PIN."
