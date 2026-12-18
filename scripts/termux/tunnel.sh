#!/data/data/com.termux/files/usr/bin/bash
# Makes the MCP connector reachable from Claude on the web/phone, as a background service
# that restarts by itself.
#   bash tunnel.sh                 -> free quick tunnel (address changes when it restarts;
#                                     status.sh always shows the current one)
#   bash tunnel.sh <TUNNEL_TOKEN>  -> fixed address (named Cloudflare tunnel, token from
#                                     Cloudflare Zero Trust -> Networks -> Tunnels)
#   bash tunnel.sh off             -> stop it
export SVDIR="${SVDIR:-$PREFIX/var/service}"
set -e
SV="$PREFIX/var/service"; LOGS="$PREFIX/var/log/sv"
if [ "$1" = "off" ]; then
  sv down pos-tunnel 2>/dev/null || true; touch "$SV/pos-tunnel/down" 2>/dev/null || true
  echo "Tunnel stopped."; exit 0
fi
command -v cloudflared >/dev/null || pkg install -y cloudflared
mkdir -p "$SV/pos-tunnel/log" "$LOGS/pos-tunnel"
if [ -n "$1" ]; then
  printf '%s' "$1" > "$HOME/.pos-tunnel-token"; chmod 600 "$HOME/.pos-tunnel-token"
fi
cat > "$SV/pos-tunnel/run" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
if [ -s "$HOME/.pos-tunnel-token" ]; then
  exec cloudflared tunnel --no-autoupdate run --token "$(cat "$HOME/.pos-tunnel-token")" 2>&1
fi
exec cloudflared tunnel --no-autoupdate --url http://127.0.0.1:4000 2>&1
RUN
printf '#!/data/data/com.termux/files/usr/bin/sh\nsleep 10\n' > "$SV/pos-tunnel/finish"
printf 's1000000\nn5\n' > "$LOGS/pos-tunnel/config"
printf '#!/data/data/com.termux/files/usr/bin/sh\nexec svlogd -tt "%s"\n' "$LOGS/pos-tunnel" > "$SV/pos-tunnel/log/run"
chmod +x "$SV/pos-tunnel/run" "$SV/pos-tunnel/finish" "$SV/pos-tunnel/log/run"
rm -f "$SV/pos-tunnel/down"
sv-enable pos-tunnel >/dev/null 2>&1 || true
sv restart pos-tunnel >/dev/null 2>&1 || sv up pos-tunnel >/dev/null 2>&1 || true
echo "Tunnel starting... waiting for the address"
for i in $(seq 1 30); do
  URL=$(bash "$HOME/pos-server/scripts/termux/mcp-url.sh" 2>/dev/null) && [ -n "$URL" ] && break; sleep 2
done
echo; echo " Claude connector URL:"; echo "   ${URL:-not ready yet - run status.sh in a minute}"
