#!/data/data/com.termux/files/usr/bin/bash
# Starts everything as background services (they keep running after you close Termux,
# restart by themselves if they stop, and start again when the tablet reboots).
export SVDIR="${SVDIR:-$PREFIX/var/service}"
APP="$HOME/pos-server"
termux-wake-lock 2>/dev/null || true
rm -f "$HOME/.pos-stopped"
# Clean up the old version that ran in the foreground (its loop ignored Ctrl+C)
for p in $(pgrep -f "scripts/termux/start.sh" 2>/dev/null); do
  [ "$p" = "$$" ] && continue
  [ "$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')" = "$$" ] && continue
  kill "$p" 2>/dev/null
done
pkill -f "sleep 86400" 2>/dev/null
if ! sv status pos-server 2>/dev/null | grep -q '^run'; then pkill -f "node src/server.js" 2>/dev/null; fi
if ! command -v sv >/dev/null; then pkg install -y termux-services; fi
bash "$APP/scripts/termux/services.sh" >/dev/null
# start the runit supervisor if it is not running yet
pgrep -f runsvdir >/dev/null || { . "$PREFIX/etc/profile.d/start-services.sh" 2>/dev/null; sleep 3; }
# Auto-start whenever Termux is opened (after Android closed it)
grep -q "pos-server/scripts/termux/autostart.sh" "$HOME/.bashrc" 2>/dev/null || \
  echo 'bash ~/pos-server/scripts/termux/autostart.sh' >> "$HOME/.bashrc"
# Home-screen button "Aurum POS" (needs the Termux:Widget app)
mkdir -p "$HOME/.shortcuts/tasks" "$HOME/.shortcuts/icons" "$HOME/pos-logs"
cp "$APP/scripts/termux/pos-launcher.sh" "$HOME/.shortcuts/tasks/Aurum POS" && chmod +x "$HOME/.shortcuts/tasks/Aurum POS"
cp "$APP/apps/aurum/public/icons/icon-192.png" "$HOME/.shortcuts/icons/Aurum POS.png" 2>/dev/null
mkdir -p "$HOME/.termux/boot" && cp "$APP/scripts/termux/boot.sh" "$HOME/.termux/boot/start-pos.sh" && chmod +x "$HOME/.termux/boot/start-pos.sh"
for s in pos-postgres pos-server pos-watchdog; do sv-enable $s >/dev/null 2>&1; sv up $s >/dev/null 2>&1; done
sleep 5
bash "$APP/scripts/termux/status.sh"
