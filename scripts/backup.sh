#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="${1-$(date +%Y%m%d-%H%M%S)}"
case "$STAMP" in
  ""|.|..|*/*) echo "backup stamp must be a single nonempty path component" >&2; exit 1 ;;
esac
OUT="${ROOT}/backups/${STAMP}"
# The database's own user and name, which may predate the rename: the environment, then .env.
env_value() {
  local value="${!1:-}"
  if [[ -z "$value" && -f "$ROOT/.env" ]]; then
    value="$(sed -n "s/^$1=//p" "$ROOT/.env" | tail -n1)"
    value="${value%\"}" && value="${value#\"}"
  fi
  printf '%s' "${value:-$2}"
}
DB_USER="$(env_value POSTGRES_USER saygoru)"
DB_NAME="$(env_value POSTGRES_DB saygoru)"
compose=(docker compose -f "$ROOT/infra/compose/docker-compose.yml")
# Compose resolves its default env file relative to the compose file, not the
# repo root; point it at the root .env when one exists (vars may also come
# from the environment, so its absence is not an error).
if [[ -f "$ROOT/.env" ]]; then compose=(docker compose --env-file "$ROOT/.env" -f "$ROOT/infra/compose/docker-compose.yml"); fi
[[ ! -L "$ROOT/backups" && ! -L "$OUT" ]] || { echo "backup directory must not be a symlink" >&2; exit 1; }
mkdir -p "$ROOT/backups"
chmod 700 "$ROOT/backups"
if [[ -e "$OUT" ]]; then
  [[ -d "$OUT" && ! -L "$OUT" ]] || { echo "invalid backup directory" >&2; exit 1; }
  chmod 700 "$OUT"
  for artifact in "$OUT/saygoru.sql" "$OUT/homes.tgz" "$OUT/saygoru.sql.enc" "$OUT/homes.tgz.enc"; do
    [[ ! -L "$artifact" ]] || { echo "backup artifact must not be a symlink" >&2; exit 1; }
    if [[ -e "$artifact" ]]; then
      [[ -f "$artifact" ]] || { echo "backup artifact is not a file" >&2; exit 1; }
      chmod 600 "$artifact"
    fi
  done
fi
STAGE="$(mktemp -d "$ROOT/backups/.partial.XXXXXXXX")"
trap 'rm -rf -- "$STAGE"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
"${compose[@]}" exec -T postgres pg_dump -U "$DB_USER" "$DB_NAME" > "$STAGE/saygoru.sql"
if [[ "${SAYGORU_BACKUP_SKIP_HOMES:-0}" == "1" ]] || [[ ! -e "$ROOT/data" && ! -L "$ROOT/data" ]]; then
  tar -czf "$STAGE/homes.tgz" --files-from /dev/null
else
  [[ ! -L "$ROOT/data" && -d "$ROOT/data" ]] || { echo "data must be a directory, not a symlink" >&2; exit 1; }
  tar -czf "$STAGE/homes.tgz" -C "$ROOT" data
fi
if [[ "$STAMP" == nightly-* ]] && ! tail -n 5 "$STAGE/saygoru.sql" | grep -q "PostgreSQL database dump complete"; then
  echo "backup $STAMP is incomplete" >&2
  exit 1
fi
node "$ROOT/scripts/backup-crypto.mjs" seal "$STAGE"
# Publish both files together. On reuse, atomically swap directories so even a
# crash during publication leaves a complete snapshot at the requested path.
python3 - "$STAGE" "$OUT" <<'PYTHON'
import ctypes
import errno
import os
import sys

stage, output = sys.argv[1:]
try:
    os.rename(stage, output)
except OSError as error:
    if error.errno not in (errno.EEXIST, errno.ENOTEMPTY):
        raise
    if os.path.islink(output) or set(os.listdir(output)) - {"saygoru.sql", "homes.tgz", "saygoru.sql.enc", "homes.tgz.enc"}:
        sys.exit("refusing to replace a directory containing unrelated files")
    libc = ctypes.CDLL(None, use_errno=True)
    paths = os.fsencode(stage), os.fsencode(output)
    if sys.platform == "darwin":
        result = libc.renamex_np(*paths, 2)  # RENAME_SWAP
    elif hasattr(libc, "renameat2"):
        result = libc.renameat2(-100, paths[0], -100, paths[1], 2)  # RENAME_EXCHANGE
    else:
        sys.exit("atomic backup replacement unavailable; choose a new stamp")
    if result != 0:
        raise OSError(ctypes.get_errno(), "atomic backup replacement failed")
PYTHON
echo "Backup written to $OUT"
