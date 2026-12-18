#!/data/data/com.termux/files/usr/bin/bash
# Shows if everything is running, the address for other devices, and the last backup.
APP="$HOME/pos-server"
IP=$(bash "$APP/scripts/termux/ip.sh")
ok() { [ "$1" = 0 ] && echo "OK" || echo "NOT RUNNING"; }
pg_isready -q -h 127.0.0.1; DB=$?
curl -fsS -m 5 http://127.0.0.1:4100/api/health >/dev/null; AU=$?
curl -fsS -m 5 http://127.0.0.1:4000/health >/dev/null; AD=$?
echo "----------------------------------------------"
echo " Database         : $(ok $DB)"
echo " Aurum POS        : $(ok $AU)   http://localhost:4100"
echo " Admin + MCP      : $(ok $AD)   http://localhost:4000"
echo " Other devices    : http://$IP:4100"
echo " Last backup      : $(cat "$HOME/.pos-last-backup" 2>/dev/null || echo 'not yet')"
echo " Free storage     : $(df -h "$HOME" | awk 'NR==2{print $4}')"
if [ -d "$PREFIX/var/service/pos-tunnel" ] && [ ! -f "$PREFIX/var/service/pos-tunnel/down" ]; then
  if [ -s "$HOME/.pos-tunnel-token" ]; then echo " Claude (MCP)     : fixed tunnel on (your own domain)/mcp/<MCP_KEY>"
  else echo " Claude (MCP)     : $(bash "$APP/scripts/termux/mcp-url.sh" 2>/dev/null || echo 'tunnel starting...')"; fi
else echo " Claude (MCP)     : off  (turn on: bash ~/pos-server/scripts/termux/tunnel.sh)"; fi
echo "----------------------------------------------"
[ $AU != 0 ] && echo " Logs: tail -n 50 \$PREFIX/var/log/sv/pos-server/current"
true
