#!/data/data/com.termux/files/usr/bin/bash
# Termux:Boot runs this when the tablet starts.
termux-wake-lock
sleep 5
rm -f "$HOME/.pos-stopped"
mkdir -p "$HOME/pos-logs"
bash "$HOME/pos-server/scripts/termux/start.sh" >> "$HOME/pos-logs/boot.log" 2>&1
