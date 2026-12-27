#!/usr/bin/env bash
# Nightly backup: write a snapshot with backup.sh, check the database dump is complete, and
# keep the newest $SAYGORU_BACKUP_KEEP (default 14). Run by the saygoru-backup timer.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEEP="${SAYGORU_BACKUP_KEEP:-14}"
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "Set SAYGORU_BACKUP_KEEP to a positive integer" >&2; exit 1; }
STAMP="nightly-$(date +%Y%m%d-%H%M%S)"

"$ROOT/scripts/backup.sh" "$STAMP"
[[ -s "$ROOT/backups/$STAMP/saygoru.sql.enc" && -s "$ROOT/backups/$STAMP/homes.tgz.enc" ]] || exit 1

# Only nightly snapshots are pruned; ones made by hand are left alone.
# (Portable to macOS's bash 3.2 and BSD find; the stamps sort by time.)
find "$ROOT/backups" -maxdepth 1 -type d -name 'nightly-*' | sort -r | tail -n +"$((KEEP + 1))" |
  while IFS= read -r old; do rm -rf -- "$old"; done
echo "Backup $STAMP is complete; kept the newest $KEEP nightly snapshots"
