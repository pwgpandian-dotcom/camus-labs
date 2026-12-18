#!/data/data/com.termux/files/usr/bin/bash
# Termux:Boot runs this when the tablet starts.
termux-wake-lock
nohup bash "$HOME/pos-server/scripts/termux/start.sh" > /dev/null 2>&1 &
