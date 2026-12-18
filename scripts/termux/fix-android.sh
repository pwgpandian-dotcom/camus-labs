#!/data/data/com.termux/files/usr/bin/bash
# One-time fix so Android stops killing the POS (Android 12+ "phantom process killer"
# kills apps like Termux that run many background processes - the database needs several).
# Needs: Settings > About tablet > Software information > tap "Build number" 7 times,
#        then Settings > Developer options > Wireless debugging = ON (tablet on Wi-Fi).
set -e
command -v adb >/dev/null || pkg install -y android-tools
echo
echo "Open Settings > Developer options > Wireless debugging > 'Pair device with pairing code'."
echo "Use split screen (Termux + Settings) so the code stays visible."
read -r -p "Pairing port (the number after ':' in IP & Port of the pairing popup): " PPORT
read -r -p "Wi-Fi pairing code (6 digits): " PCODE
adb pair "127.0.0.1:$PPORT" "$PCODE"
echo
read -r -p "Now the port on the main Wireless debugging screen (IP address & Port): " CPORT
adb connect "127.0.0.1:$CPORT"
sleep 1
adb shell "settings put global settings_enable_monitor_phantom_procs false" || true
adb shell "device_config set_sync_disabled_for_tests persistent" || true
adb shell "device_config put activity_manager max_phantom_processes 2147483647" || true
adb shell "dumpsys deviceidle whitelist +com.termux" >/dev/null 2>&1 || true
adb shell "dumpsys deviceidle whitelist +com.termux.boot" >/dev/null 2>&1 || true
adb shell "cmd appops set com.termux RUN_ANY_IN_BACKGROUND allow" || true
adb shell "cmd appops set com.termux RUN_IN_BACKGROUND allow" || true
echo
echo "Check (should say false): $(adb shell settings get global settings_enable_monitor_phantom_procs)"
adb disconnect >/dev/null 2>&1 || true
echo "Done. This stays after restarts. You can turn Wireless debugging off now."
