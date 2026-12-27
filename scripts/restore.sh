#!/usr/bin/env bash
set -euo pipefail
umask 077
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:?usage: restore.sh backups/<stamp>}"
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
[[ ! -L "$ROOT/data" && ( ! -e "$ROOT/data" || -d "$ROOT/data" ) ]] || {
  echo "data must be a directory, not a symlink" >&2
  exit 1
}
STAGE=""
PRIVATE=""
ORIGINAL="$SRC"
STOP_ON_FAILURE=0
cleanup() {
  local status=$?
  trap - EXIT
  trap '' HUP INT TERM
  if (( STOP_ON_FAILURE )); then
    "${compose[@]}" stop api worker supervisor || true
  fi
  if [[ -n "$PRIVATE" ]]; then rm -rf -- "$PRIVATE" || true; fi
  if [[ -n "$STAGE" ]]; then rm -rf -- "$STAGE" || true; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -e "$SRC/saygoru.sql.enc" || -e "$SRC/homes.tgz.enc" ]]; then
  PRIVATE="$(mktemp -d "$ROOT/.restore.XXXXXX")"
  node "$ROOT/scripts/backup-crypto.mjs" open "$SRC" "$PRIVATE"
  SRC="$PRIVATE"
fi
DUMP="$SRC/saygoru.sql"
# Backups made before the rename named the dump after the old product name.
[[ -f "$DUMP" ]] || DUMP="$SRC/office.sql"
[[ -f "$DUMP" ]] || { echo "missing saygoru.sql" >&2; exit 1; }
if [[ -e "$SRC/homes.tgz" || -L "$SRC/homes.tgz" ]]; then
  STAGE="$(mktemp -d "$ROOT/.restore.XXXXXX")"
  tar -tzf "$SRC/homes.tgz" > "$STAGE/members"
  if [[ -s "$STAGE/members" ]]; then
    while IFS= read -r member; do
      case "$member" in
        data|data/*) ;;
        *) echo "homes archive contains a path outside data" >&2; exit 1 ;;
      esac
      case "/$member/" in
        */../*) echo "homes archive contains a parent path" >&2; exit 1 ;;
      esac
    done < "$STAGE/members"
    tar -xzf "$SRC/homes.tgz" -C "$STAGE"
    [[ ! -L "$STAGE/data" && -d "$STAGE/data" ]] || {
      echo "homes archive must contain a data directory, not a symlink" >&2
      exit 1
    }
  fi
fi
STOP_ON_FAILURE=1
"${compose[@]}" stop api worker supervisor
"${compose[@]}" up -d postgres
psql_db() { "${compose[@]}" exec -T postgres psql -X -U "$DB_USER" -d "$DB_NAME" "$@"; }
until "${compose[@]}" exec -T postgres pg_isready -U "$DB_USER" >/dev/null 2>&1; do
  sleep 1
done
# Roles live outside the dump, and its grants name the runtime role. The API's
# start (its migration step) gives that role its login and grants afterwards.
psql_db --set=ON_ERROR_STOP=on -c \
  "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'office_app') THEN CREATE ROLE office_app NOLOGIN; END IF; END \$\$"
# Stop on SQL errors and roll back the dump before restoring files or starting
# the application. -f is required for psql's single-transaction mode.
psql_db --set=ON_ERROR_STOP=on --single-transaction --file=- < "$DUMP"
if [[ -n "$STAGE" && -d "$STAGE/data" ]]; then
  if [[ -e "$ROOT/data" ]]; then
    ROLLBACK="$(mktemp -d "$ROOT/data.rollback.XXXXXX")"
    mv "$ROOT/data" "$ROLLBACK/data"
    echo "Previous data preserved at $ROLLBACK/data"
  fi
  mv "$STAGE/data" "$ROOT/data"
fi
"${compose[@]}" up -d
STOP_ON_FAILURE=0
echo "Restore complete from $ORIGINAL"
