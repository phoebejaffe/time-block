#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
label="day.timeblock.dev-supervisor"
plist="$HOME/Library/LaunchAgents/${label}.plist"
config_dir="$HOME/.config/time-block"
config_file="$config_dir/worktree-dev.json"
log_file="$HOME/Library/Logs/time-block-dev-supervisor.log"
uid="$(id -u)"

set_supervisor_config() {
  node - "$config_file" "$1" <<'NODE'
const fs = require('node:fs')
const file = process.argv[2]
const enabled = process.argv[3] === 'true'
let config = {}
try {
  config = JSON.parse(fs.readFileSync(file, 'utf8'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
if (!config || typeof config !== 'object' || Array.isArray(config)) config = {}
config.supervisor = enabled
fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
NODE
}

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$uid/$label" 2>/dev/null || true
  rm -f "$plist"
  mkdir -p "$config_dir"
  set_supervisor_config false
  echo "Removed the time-block dev supervisor launch agent and disabled supervisor mode."
  exit 0
fi

mkdir -p "$config_dir" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

set_supervisor_config true

node_bin="$(command -v node)"
"$node_bin" "$root/scripts/dev-server.js" --prune >/dev/null
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>$node_bin</string>
    <string>$root/scripts/dev-supervisor.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$root</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>$log_file</string>
  <key>StandardErrorPath</key>
  <string>$log_file</string>
</dict>
</plist>
EOF
chmod 644 "$plist"

launchctl bootout "gui/$uid/$label" 2>/dev/null || true
launchctl bootstrap "gui/$uid" "$plist"
launchctl kickstart -k "gui/$uid/$label"

echo "Installed and started the time-block dev supervisor."
echo "Log: $log_file"
