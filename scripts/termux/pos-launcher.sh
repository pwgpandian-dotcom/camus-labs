#!/data/data/com.termux/files/usr/bin/bash
# The "Aurum POS" home-screen button (Termux:Widget). Makes sure the server is running,
# then opens the POS. Tap it instead of the old Chrome icon.
termux-wake-lock 2>/dev/null
if ! curl -fsS -m 3 http://127.0.0.1:4100/api/health >/dev/null 2>&1; then
  termux-toast "Starting Aurum POS server..." 2>/dev/null
  rm -f "$HOME/.pos-stopped"
  bash "$HOME/pos-server/scripts/termux/start.sh" >> "$HOME/pos-logs/launcher.log" 2>&1
  for i in $(seq 1 60); do
    curl -fsS -m 2 http://127.0.0.1:4100/api/health >/dev/null 2>&1 && break; sleep 1
  done
fi
termux-open-url "http://localhost:4100/"
