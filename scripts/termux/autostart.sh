#!/data/data/com.termux/files/usr/bin/bash
# Runs each time a Termux window opens (from ~/.bashrc). If Android closed the POS,
# this brings it back without typing anything.
[ -f "$HOME/.pos-stopped" ] && exit 0          # you stopped it on purpose with stop.sh
if ! curl -fsS -m 3 http://127.0.0.1:4100/api/health >/dev/null 2>&1; then
  echo "POS was not running - starting it..."
  bash "$HOME/pos-server/scripts/termux/start.sh"
fi
