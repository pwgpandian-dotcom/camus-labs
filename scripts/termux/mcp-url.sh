#!/data/data/com.termux/files/usr/bin/bash
# Prints the full MCP connector URL (tunnel address + /mcp/<MCP_KEY>).
APP="$HOME/pos-server"
KEY=$(grep -E '^MCP_KEY=' "$APP/.env" | cut -d= -f2-)
[ -n "$KEY" ] || exit 1
if [ -n "$PUBLIC_HOST" ]; then BASE="https://$PUBLIC_HOST"
else
  BASE=$(grep -ho 'https://[a-z0-9-]*\.trycloudflare\.com' "$PREFIX/var/log/sv/pos-tunnel/current" 2>/dev/null | tail -n 1)
fi
[ -n "$BASE" ] || exit 1
echo "$BASE/mcp/$KEY"
