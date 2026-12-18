#!/data/data/com.termux/files/usr/bin/bash
# Stops the POS (until start.sh or a reboot).
export SVDIR="${SVDIR:-$PREFIX/var/service}"
for s in pos-watchdog pos-server pos-postgres; do sv down $s 2>/dev/null; done
pkill -f "node src/server.js" 2>/dev/null
touch "$HOME/.pos-stopped"
termux-wake-unlock 2>/dev/null
echo "POS stopped."
