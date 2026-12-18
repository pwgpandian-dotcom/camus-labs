#!/data/data/com.termux/files/usr/bin/bash
# Termux:Boot runs this when the tablet starts: wake lock + start the service supervisor.
termux-wake-lock
. "$PREFIX/etc/profile.d/start-services.sh"
