#!/data/data/com.termux/files/usr/bin/bash
# Copies all Aurum data (bills, menu, staff, stock, expenses...) from Supabase into this tablet.
# Get the connection string from Supabase: Project Settings -> Database -> Connection string (URI).
# Usage:  bash scripts/termux/migrate-from-supabase.sh "postgresql://postgres....supabase.com:5432/postgres"
set -e
SRC="$1"; SRC_SCHEMA="${SRC_SCHEMA:-pos}"; DEST_SCHEMA="${AURUM_SCHEMA:-aurum}"
[ -z "$SRC" ] && { echo 'Give the Supabase database URL in quotes.'; exit 1; }
cd "$HOME/pos-server" 2>/dev/null || cd "$(dirname "$0")/../.."
DEST="${DEST_DATABASE_URL:-$(grep ^DATABASE_URL= .env | cut -d= -f2-)}"
DUMP="${TMPDIR:-/tmp}/aurum-supabase.sql"

echo "==> Downloading data from Supabase (schema $SRC_SCHEMA)..."
pg_dump "$SRC" -n "$SRC_SCHEMA" --no-owner --no-privileges --no-comments -f "$DUMP"
echo "==> Stop the POS server before continuing (Ctrl+C in its window). Press Enter when stopped."
[ -t 0 ] && read -r _
echo "==> Replacing local Aurum data..."
psql "$DEST" -v ON_ERROR_STOP=1 -q -c "DROP SCHEMA IF EXISTS $DEST_SCHEMA CASCADE; DROP SCHEMA IF EXISTS $SRC_SCHEMA CASCADE;"
psql "$DEST" -v ON_ERROR_STOP=1 -q -f "$DUMP" > /dev/null
[ "$SRC_SCHEMA" != "$DEST_SCHEMA" ] && psql "$DEST" -v ON_ERROR_STOP=1 -q -c "ALTER SCHEMA $SRC_SCHEMA RENAME TO $DEST_SCHEMA;"
psql "$DEST" -q -t -c "SELECT 'bills: '||(SELECT count(*) FROM $DEST_SCHEMA.bills)||', menu items: '||(SELECT count(*) FROM $DEST_SCHEMA.items)||', staff: '||(SELECT count(*) FROM $DEST_SCHEMA.staff)"
rm -f "$DUMP"
echo "==> Done. Start the server again. Old PINs and bills work as before."
