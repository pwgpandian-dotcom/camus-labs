#!/data/data/com.termux/files/usr/bin/bash
# Prints this tablet's Wi-Fi IP address (Android blocks some ways, so try a few).
IP=$(ifconfig 2>/dev/null | awk '/inet /{print $2}' | grep -vE '^127\.' | head -1)
[ -z "$IP" ] && IP=$(termux-wifi-connectioninfo 2>/dev/null | grep '"ip"' | sed 's/.*"ip": *"\([^"]*\)".*/\1/')
[ -z "$IP" ] && IP=$(ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src") print $(i+1)}')
[ -z "$IP" ] || [ "$IP" = "0.0.0.0" ] && IP="(open Wi-Fi settings > your network > IP address)"
echo "$IP"
