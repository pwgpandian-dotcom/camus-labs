#!/data/data/com.termux/files/usr/bin/bash
# Starts everything as background services (they keep running after you close Termux,
# restart by themselves if they stop, and start again when the tablet reboots).
APP="$HOME/pos-server"
termux-wake-lock 2>/dev/null || true
if ! command -v sv >/dev/null; then pkg install -y termux-services; fi
[ -d "$PREFIX/var/service/pos-server" ] || bash "$APP/scripts/termux/services.sh"
# start the runit supervisor if it is not running yet
pgrep -f runsvdir >/dev/null || { . "$PREFIX/etc/profile.d/start-services.sh" 2>/dev/null; sleep 3; }
for s in pos-postgres pos-server pos-watchdog; do sv-enable $s >/dev/null 2>&1; sv up $s >/dev/null 2>&1; done
sleep 5
bash "$APP/scripts/termux/status.sh"
