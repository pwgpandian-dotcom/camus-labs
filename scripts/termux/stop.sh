#!/data/data/com.termux/files/usr/bin/bash
# Stops the POS (until start.sh or a reboot).
for s in pos-watchdog pos-server pos-postgres; do sv down $s 2>/dev/null; done
termux-wake-unlock 2>/dev/null
echo "POS stopped."
