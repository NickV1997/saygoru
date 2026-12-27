#!/usr/bin/env bash
# Keep Saygoru running on this computer: start it at login/boot, restart it if it crashes,
# back it up every night and check its health every two minutes. Linux uses systemd user
# services; macOS uses launchd agents.
#   scripts/install-service.sh              install (or update) and start
#   scripts/install-service.sh --uninstall  stop and remove; data and backups are kept
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UNINSTALL=0
[[ "${1:-}" == "--uninstall" ]] && UNINSTALL=1

if [[ "$UNINSTALL" == 0 ]]; then
  NODE="$(command -v node)" || { echo "Node is not installed." >&2; exit 1; }
  PNPM="$(command -v pnpm)" || { echo "pnpm is not installed." >&2; exit 1; }
  # Docker Desktop and Homebrew live outside launchd's and systemd's default PATH.
  SERVICE_PATH="$(dirname "$PNPM"):$(dirname "$NODE"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
fi

# ── macOS: launchd agents ────────────────────────────────────────────────────
if [[ "$(uname -s)" == "Darwin" ]]; then
  AGENTS="$HOME/Library/LaunchAgents"
  LOGS="$HOME/Library/Logs/Saygoru"
  DOMAIN="gui/$(id -u)"
  LABELS=(dev.saygoru dev.saygoru.backup dev.saygoru.health)
  for label in "${LABELS[@]}"; do
    launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  done
  if [[ "$UNINSTALL" == 1 ]]; then
    for label in "${LABELS[@]}"; do rm -f "$AGENTS/$label.plist"; done
    echo "Saygoru service removed. Data and backups are untouched."
    exit 0
  fi
  mkdir -p "$AGENTS" "$LOGS"
  chmod 700 "$LOGS"
  xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
  # agent LABEL LOGNAME SCHEDULE-XML PROGRAM-ARGS...
  agent() {
    local label="$1" log="$2" schedule="$3" arg args=""
    shift 3
    for arg in "$@"; do args+="    <string>$(xml "$arg")</string>"$'\n'; done
    cat >"$AGENTS/$label.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$label</string>
  <key>WorkingDirectory</key>
  <string>$(xml "$ROOT")</string>
  <key>ProgramArguments</key>
  <array>
$args  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml "$SERVICE_PATH")</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$(xml "$LOGS/$log.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml "$LOGS/$log.log")</string>
$schedule
</dict>
</plist>
EOF
    plutil -lint "$AGENTS/$label.plist" >/dev/null
    # launchd can take a moment to finish unloading the old copy.
    launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist" 2>/dev/null ||
      { sleep 2; launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"; }
  }
  # Started at login, restarted 5 seconds after any exit.
  agent dev.saygoru saygoru "  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>" "$NODE" "$ROOT/scripts/start.mjs"
  # launchd runs a calendar job missed during sleep when the Mac wakes.
  agent dev.saygoru.backup backup "  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>30</integer>
  </dict>" /bin/bash "$ROOT/scripts/backup-nightly.sh"
  agent dev.saygoru.health health "  <key>StartInterval</key>
  <integer>120</integer>" "$NODE" "$ROOT/scripts/health-watch.mjs"
  echo "Saygoru is installed as a service. Logs: tail -f ~/Library/Logs/Saygoru/saygoru.log"
  exit 0
fi

# ── Linux: systemd user services ─────────────────────────────────────────────
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
NAMES=(saygoru.service saygoru-backup.service saygoru-backup.timer saygoru-health.service saygoru-health.timer)

command -v systemctl >/dev/null || { echo "This needs systemd (Linux) or launchd (macOS)." >&2; exit 1; }

if [[ "$UNINSTALL" == 1 ]]; then
  systemctl --user disable --now saygoru.service saygoru-backup.timer saygoru-health.timer 2>/dev/null || true
  for name in "${NAMES[@]}"; do rm -f "$UNITS/$name"; done
  systemctl --user daemon-reload
  echo "Saygoru service removed. Data and backups are untouched."
  exit 0
fi

# Someone just added to the docker group only gets it at their next login, and so does their
# systemd user manager. Until then, run Saygoru through the group explicitly.
SG=""
if ! docker info >/dev/null 2>&1 && command -v sg >/dev/null &&
  ! id -nG | grep -qw docker && getent group docker | grep -qw "$USER"; then
  SG="$(command -v sg)"
fi
# Reject characters that systemd or the sg shell would interpret in generated units.
case "$ROOT$SERVICE_PATH" in
  *[\\\"\'\$%\`]*|*$'\n'*|*$'\r'*) echo "Use a simple installation path or run ./install.sh --foreground." >&2; exit 1 ;;
esac
# wrap COMMAND... → an ExecStart line, through the docker group when needed.
wrap() {
  if [[ -n "$SG" ]]; then
    printf '%s docker -c "exec %s"' "$SG" "$(printf "'%s' " "$@")"
  else
    printf '"%s" ' "$@"
  fi
}
mkdir -p "$UNITS"

cat >"$UNITS/saygoru.service" <<EOF
[Unit]
Description=Saygoru
After=network-online.target
# Keep trying however often it fails; the health check reports it.
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=$ROOT
Environment="PATH=$SERVICE_PATH"
ExecStart=$(wrap "$NODE" "$ROOT/scripts/start.mjs")
Restart=always
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF

cat >"$UNITS/saygoru-backup.service" <<EOF
[Unit]
Description=Saygoru nightly backup

[Service]
Type=oneshot
WorkingDirectory=$ROOT
Environment="PATH=$SERVICE_PATH"
ExecStart=$(wrap "$ROOT/scripts/backup-nightly.sh")
EOF

cat >"$UNITS/saygoru-backup.timer" <<EOF
[Unit]
Description=Back up Saygoru every night

[Timer]
OnCalendar=*-*-* 03:30
# Missed while the computer was off: run soon after it starts.
Persistent=true
RandomizedDelaySec=10min

[Install]
WantedBy=timers.target
EOF

cat >"$UNITS/saygoru-health.service" <<EOF
[Unit]
Description=Saygoru health check

[Service]
Type=oneshot
WorkingDirectory=$ROOT
Environment="PATH=$SERVICE_PATH"
ExecStart=$(wrap "$NODE" "$ROOT/scripts/health-watch.mjs")
EOF

cat >"$UNITS/saygoru-health.timer" <<EOF
[Unit]
Description=Check Saygoru's health every two minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
EOF

systemctl --user daemon-reload
systemctl --user enable saygoru.service saygoru-backup.timer saygoru-health.timer
systemctl --user restart saygoru.service
systemctl --user start saygoru-backup.timer saygoru-health.timer

# Without lingering, user services stop at logout and don't start until someone logs in.
if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]]; then
  echo "To start Saygoru at boot before anyone logs in, run: sudo loginctl enable-linger $USER"
fi
echo "Saygoru is installed as a service. Logs: journalctl --user -u saygoru -f"
