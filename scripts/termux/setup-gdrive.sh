#!/data/data/com.termux/files/usr/bin/bash
# One time: connect Google Drive so every daily backup is also copied off the tablet.
pkg install -y rclone
echo
echo "Answer like this:  n  ->  name: gdrive  ->  storage: drive  ->  (Enter for client id/secret)"
echo "  scope: 1 (full)  ->  Enter  ->  advanced: n  ->  auto config: y  (Chrome opens, allow)  ->  team drive: n  ->  y  ->  q"
echo
rclone config
rclone mkdir gdrive:POS-Backups && echo "Google Drive is ready. Testing a backup now..." && bash "$HOME/pos-server/scripts/termux/backup.sh"
