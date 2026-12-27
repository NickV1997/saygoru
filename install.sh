#!/usr/bin/env bash
# Saygoru installer for macOS and Linux: one command from a fresh machine to your first agent.
#
#   ./install.sh            install this checkout and open Saygoru
#   ./install.sh --yes      same, without asking before installing system packages
#   ./install.sh --no-app   skip the desktop app (use Saygoru in your browser)
#   ./install.sh --foreground      run Saygoru in this terminal instead of as a service
#   ./install.sh --team-computer   run an enrolled Linux or macOS worker (see docs/team-computers.md)
#   ./install.sh --pair    make this laptop discoverable by your Wizard on Tailscale
#   ./install.sh --allow-open-egress   permit LAN access for new agent computers on a fresh install
#   ./install.sh --check    only report what is missing or out of date
#
# It makes sure Git, Node.js 24, pnpm 9.15 and Docker (with Compose) are installed and
# current, installs Saygoru's dependencies, generates private settings, builds the agent
# computer and starts the database. Then it installs Saygoru as a service that starts at
# login and restarts itself (systemd on Linux, launchd on macOS) with nightly backups and
# health alerts, installs the Saygoru desktop app and opens it. Creating your account there
# takes you straight into the Wizard, which hatches your first agent.
#
# Safe to run again: it updates what is there and never overwrites your settings (.env).
set -euo pipefail

NODE_MAJOR=24
PNPM_VERSION="9.15.0"
REPO_URL="${SAYGORU_REPO:-}"
INSTALL_DIR="${SAYGORU_DIR:-$HOME/saygoru}"

ALLOW_OPEN=0
ASSUME_YES=0
CHECK_ONLY=0
FRESH_INSTALL=0
NO_APP=0
FOREGROUND=0
PAIR_COMPUTER=0
TEAM_COMPUTER=0
for arg in "$@"; do
  case "$arg" in
    --allow-open-egress) ALLOW_OPEN=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    --pair) PAIR_COMPUTER=1; TEAM_COMPUTER=1 ;;
    --team-computer) TEAM_COMPUTER=1 ;;
    --check) CHECK_ONLY=1 ;;
    --no-app) NO_APP=1 ;;
    --foreground) FOREGROUND=1 ;;
    -h | --help)
      sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (try --help)" >&2
      exit 2
      ;;
  esac
done

# ── Looks ────────────────────────────────────────────────────────────────────
if [ -t 1 ]; then
  BOLD=$'\e[1m' DIM=$'\e[2m' ORANGE=$'\e[38;5;208m' GREEN=$'\e[32m' RED=$'\e[31m' RESET=$'\e[0m'
else
  BOLD="" DIM="" ORANGE="" GREEN="" RED="" RESET=""
fi
say() { printf '%s\n' "$*"; }
step() { printf '\n%s◉ %s%s\n' "$ORANGE$BOLD" "$*" "$RESET"; }
ok() { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
todo() { printf '  %s•%s %s\n' "$ORANGE" "$RESET" "$*"; }
fail() {
  printf '\n  %s✗ %s%s\n' "$RED" "$*" "$RESET" >&2
  exit 1
}
ask() {
  # ask "question" → 0 for yes. --yes answers yes; no terminal answers no.
  [ "$ASSUME_YES" = 1 ] && return 0
  [ -t 0 ] || return 1
  local reply
  read -r -p "  $1 [Y/n] " reply
  [[ -z "$reply" || "$reply" =~ ^[Yy] ]]
}

creature() {
  cat <<EOF
${ORANGE}
        .-""""-.
      .'  ●  ●  '.      ${RESET}${BOLD}Saygoru${RESET}${ORANGE}
     :     ‿      :     ${RESET}${DIM}your team of fluffy agents${RESET}${ORANGE}
      '.        .'
        '-.__.-'
${RESET}
EOF
}

# ── Platform ─────────────────────────────────────────────────────────────────
OS="$(uname -s)"
PKG=""
case "$OS" in
  Darwin) PKG="brew" ;;
  Linux)
    if command -v apt-get >/dev/null 2>&1; then PKG="apt"
    elif command -v dnf >/dev/null 2>&1; then PKG="dnf"
    elif command -v pacman >/dev/null 2>&1; then PKG="pacman"
    elif command -v zypper >/dev/null 2>&1; then PKG="zypper"
    fi
    ;;
  *) fail "Saygoru installs on macOS and Linux." ;;
esac

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then SUDO="sudo"; fi

pkg_install() {
  case "$PKG" in
    brew) brew install "$@" ;;
    apt) $SUDO apt-get update -qq && $SUDO apt-get install -y -qq "$@" ;;
    dnf) $SUDO dnf install -y -q "$@" ;;
    pacman) $SUDO pacman -S --noconfirm --needed "$@" ;;
    zypper) $SUDO zypper --non-interactive install "$@" ;;
    *) return 1 ;;
  esac
}

# Match package.json without depending on GNU sort on macOS.
supported_node() {
  node -e '
    const [major, minor, patch] = process.versions.node.split(".").map(Number);
    process.exitCode = major === 24 || major >= 26 ||
      (major === 22 && (minor > 22 || (minor === 22 && patch >= 2))) ? 0 : 1;
  '
}

MISSING=0
need() {
  MISSING=1
  todo "$*"
}

# ── Checks and installs ──────────────────────────────────────────────────────
# Download into a private file and verify the complete pinned installer before execution.
verified_installer() (
  local file digest
  file="$(mktemp -t saygoru-installer.XXXXXXXX)"
  trap 'rm -f -- "$file"' EXIT
  curl --proto '=https' --proto-redir '=https' -fsSL "$1" -o "$file"
  if command -v sha256sum >/dev/null; then digest="$(sha256sum "$file")"
  else digest="$(shasum -a 256 "$file")"; fi
  [ "${digest%% *}" = "$2" ] || fail "Installer checksum mismatch. Nothing was executed."
  /bin/bash "$file"
)

ensure_brew() {
  [ "$PKG" = "brew" ] || return 0
  command -v brew >/dev/null 2>&1 && return 0
  [ "$CHECK_ONLY" = 1 ] && { need "Homebrew is not installed"; return 0; }
  ask "Homebrew (the macOS package manager) is needed. Install it?" || fail "Install Homebrew from https://brew.sh, then run this again."
  verified_installer https://raw.githubusercontent.com/Homebrew/install/6096e4c85b4908be92dafd6e9a49633622a0003e/install.sh \
    1a3e980f037257256f665a6dd3a67091d6f760e62459ea73c1bbd2e454c6530b
  eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
}

ensure_basics() {
  local tool tools="git curl"
  # Backups use Python; macOS has it with the Command Line Tools that Homebrew installs.
  [ "$OS" = "Linux" ] && tools="$tools python3"
  for tool in $tools; do
    if command -v "$tool" >/dev/null 2>&1; then
      ok "$tool"
    elif [ "$CHECK_ONLY" = 1 ]; then
      need "$tool is not installed"
    else
      ask "$tool is needed. Install it?" || fail "Install $tool, then run this again."
      pkg_install "$tool" || fail "Could not install $tool. Install it, then run this again."
      ok "$tool installed"
    fi
  done
}

load_nvm() {
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" || true
}

ensure_node() {
  load_nvm
  local current=""
  command -v node >/dev/null 2>&1 && current="$(node -p 'process.versions.node' 2>/dev/null || true)"
  if [ -n "$current" ] && supported_node; then
    ok "Node.js $current"
    if [ "${current%%.*}" -lt "$NODE_MAJOR" ]; then
      todo "Node.js $NODE_MAJOR is recommended (you have $current); it works, but run with --yes to upgrade"
      [ "$ASSUME_YES" = 1 ] && [ "$CHECK_ONLY" = 0 ] && install_node
    fi
    return 0
  fi
  if [ "$CHECK_ONLY" = 1 ]; then
    need "Node.js $NODE_MAJOR is needed${current:+ (found $current)}"
    return 0
  fi
  ask "Saygoru needs Node.js $NODE_MAJOR${current:+ (you have $current)}. Install it for your user with nvm?" ||
    fail "Install Node.js $NODE_MAJOR (https://nodejs.org), then run this again."
  install_node
}

install_node() {
  if ! command -v nvm >/dev/null 2>&1; then
    PROFILE=/dev/null verified_installer https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh \
      2d8359a64a3cb07c02389ad88ceecd43f2fa469c06104f92f98df5b6f315275f >/dev/null
    load_nvm
  fi
  nvm install "$NODE_MAJOR" >/dev/null
  nvm alias default "$NODE_MAJOR" >/dev/null
  nvm use "$NODE_MAJOR" >/dev/null
  ok "Node.js $(node -p 'process.versions.node') (via nvm; new terminals pick it up after: source ~/.nvm/nvm.sh)"
}

ensure_pnpm() {
  local current=""
  command -v pnpm >/dev/null 2>&1 && current="$(pnpm --version 2>/dev/null || true)"
  if [ "$current" = "$PNPM_VERSION" ]; then
    ok "pnpm $current"
    return 0
  fi
  if [ "$CHECK_ONLY" = 1 ]; then
    need "pnpm $PNPM_VERSION is needed${current:+ (found $current)}"
    return 0
  fi
  # Corepack ships with Node and pins the exact pnpm the project expects.
  if command -v corepack >/dev/null 2>&1; then
    corepack enable >/dev/null 2>&1 || $SUDO corepack enable >/dev/null 2>&1 || true
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack prepare "pnpm@$PNPM_VERSION" --activate >/dev/null 2>&1 || true
  fi
  if [ "$(pnpm --version 2>/dev/null || true)" != "$PNPM_VERSION" ]; then
    npm install -g "pnpm@$PNPM_VERSION" >/dev/null 2>&1 || $SUDO npm install -g "pnpm@$PNPM_VERSION" >/dev/null
  fi
  [ "$(pnpm --version)" = "$PNPM_VERSION" ] || fail "Check your PATH. Saygoru requires pnpm $PNPM_VERSION."
  ok "pnpm $PNPM_VERSION"
}

docker_ready() {
  docker info >/dev/null 2>&1
}

docker_group_ready() {
  [ "$OS" = Linux ] && command -v sg >/dev/null &&
    id -nG "$USER" | grep -qw docker && sg docker -c "docker info" </dev/null >/dev/null 2>&1
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    if [ "$CHECK_ONLY" = 1 ]; then
      need "Docker is not installed (your agents' computer runs in it)"
      return 0
    fi
    ask "Docker runs your agents' computer and the database. Install it?" ||
      fail "Install Docker (https://docs.docker.com/get-docker/), then run this again."
    case "$PKG" in
      brew)
        brew install --cask docker
        say "  Opening Docker Desktop; finish its first-run steps, then come back here."
        open -a Docker || true
        ;;
      apt) pkg_install docker.io docker-compose-v2 || pkg_install docker.io docker-compose-plugin || pkg_install docker.io docker-compose ;;
      dnf) pkg_install docker docker-compose-plugin || pkg_install moby-engine docker-compose ;;
      pacman) pkg_install docker docker-compose ;;
      zypper) pkg_install docker docker-compose ;;
      *) fail "Install Docker (https://docs.docker.com/get-docker/), then run this again." ;;
    esac
  fi
  if [ "$OS" = "Linux" ] && ! docker_ready; then
    [ "$CHECK_ONLY" = 1 ] || $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
    if ! docker_ready && [ "$(id -u)" -ne 0 ] && ! id -nG "$USER" 2>/dev/null | grep -qw docker; then
      if [ "$CHECK_ONLY" = 1 ]; then
        need "Your user cannot use Docker yet (not in the docker group)"
        return 0
      fi
      ask "Join the docker group? This grants root-level control of this computer." &&
        $SUDO usermod -aG docker "$USER" &&
        say "  Added. This terminal does not know yet: the rest runs through 'sg docker'." ||
        fail "Start a Docker daemon accessible to your account, then run this again."
    fi
  fi
  if [ "$OS" = "Darwin" ] && [ "$CHECK_ONLY" = 0 ] && ! docker_ready; then
    open -a Docker || todo "Start your Docker engine now"
  fi
  # Docker Desktop on macOS takes a while to start the first time.
  local waited=0
  while ! docker_ready && ! docker_group_ready; do
    [ "$CHECK_ONLY" = 1 ] && { need "Docker is installed but not running"; return 0; }
    [ "$waited" -ge 120 ] && fail "Docker is not running. Start Docker, then run this again."
    [ "$waited" -eq 0 ] && say "  Waiting for Docker to start…"
    sleep 3
    waited=$((waited + 3))
  done
  ok "Docker $(docker_cmd version --format '{{.Server.Version}}' 2>/dev/null || echo ready)"
  if ! docker_cmd compose version >/dev/null 2>&1; then
    [ "$CHECK_ONLY" = 1 ] && { need "Docker Compose is missing"; return 0; }
    case "$PKG" in
      apt|dnf) pkg_install docker-compose-plugin || pkg_install docker-compose-v2 || pkg_install docker-compose || true ;;
      pacman|zypper) pkg_install docker-compose || true ;;
    esac
  fi
  if ! docker_cmd compose up --help 2>/dev/null | grep -q -- '--wait '; then
    [ "$CHECK_ONLY" = 1 ] && { need "Docker Compose with up --wait is required"; return 0; }
    fail "Install a current Docker Compose plugin with support for docker compose up --wait."
  fi
  ok "Docker Compose $(docker_cmd compose version --short)"
}

# Runs docker directly, or through the docker group when this shell joined it just now.
docker_cmd() {
  if docker info >/dev/null 2>&1; then
    docker "$@"
  else
    sg docker -c "docker $(printf '%q ' "$@")"
  fi
}

in_docker_group() {
  if docker info >/dev/null 2>&1; then
    "$@"
  else
    sg docker -c "$(printf '%q ' "$@")"
  fi
}

# Runs a step quietly; on failure shows what went wrong instead of exiting silently.
quietly() {
  local label="$1"
  shift
  local log
  log="$(mktemp -t saygoru-step.XXXXXX)"
  if ! "$@" >"$log" 2>&1; then
    tail -n 25 "$log" >&2
    fail "$label failed (full log: $log)"
  fi
  rm -f "$log"
}

# ── Saygoru itself ───────────────────────────────────────────────────────────
locate_checkout() {
  local here
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ -f "$here/pnpm-workspace.yaml" ] && [ -d "$here/apps/web" ]; then
    ROOT="$here"
    ok "Saygoru at $ROOT"
    return 0
  fi
  if [ -d "$INSTALL_DIR/.git" ]; then
    ROOT="$INSTALL_DIR"
    ok "Saygoru at $ROOT"
    return 0
  fi
  [ -n "$REPO_URL" ] || fail "Run this from your Saygoru folder, or set SAYGORU_REPO to its git address."
  [ "$CHECK_ONLY" = 1 ] && { need "Saygoru will be downloaded to $INSTALL_DIR"; ROOT=""; return 0; }
  git clone --quiet "$REPO_URL" "$INSTALL_DIR"
  ROOT="$INSTALL_DIR"
  ok "Downloaded Saygoru to $ROOT"
}

setup_saygoru() {
  cd "$ROOT"
  step "Installing Saygoru"
  quietly "Installing dependencies" pnpm install --frozen-lockfile
  ok "Dependencies"
  [ ! -L .env ] || fail "Use a private .env file in the checkout, not a symbolic link."
  if [ -f .env ]; then
    chmod 600 .env
    node scripts/migrate-env.mjs
    ok "Your settings (.env) are kept as they are"
    if grep -Eq '^SIGNUPS_ENABLED=(true|1)$' .env; then
      todo "Registration is enabled. For an existing private account, set SIGNUPS_ENABLED=false in .env and restart."
    fi
  else
    if [ "$ALLOW_OPEN" = 0 ] && [ "$OS" = Darwin ] && [ -t 0 ] && [ "$ASSUME_YES" = 0 ]; then
      say "  Docker Desktop cannot enforce Linux network restrictions. Agent computers stay unavailable unless you allow access to the host and LAN."
      local answer
      read -r -p "  Allow agent computers to access this Mac and local network? [y/N] " answer
      if [[ "$answer" =~ ^[Yy]$ ]]; then ALLOW_OPEN=1; fi
    fi
    if [ "$ALLOW_OPEN" = 1 ]; then node scripts/setup-env.mjs --allow-open-egress
    else node scripts/setup-env.mjs; fi
    FRESH_INSTALL=1
    ok "Private settings created in .env (back this file up with your data)"
  fi
  if grep -Eq '^SANDBOX_COMPUTER_EGRESS=(open|auto)$' .env; then
    todo "Your settings allow agent computers to reach the local network. Use only trusted tasks."
  else
    todo "Agent computers require verified Linux network rules. See docs/self-host-docker-computers.md before using them."
  fi
  say "  Building your agents' computer (the first time takes a few minutes)…"
  quietly "Building the agent computer" in_docker_group pnpm sandbox:build
  ok "Agent computer"
  quietly "Starting the database" in_docker_group pnpm db:up
  ok "Database"
}

open_browser() {
  local url="$1"
  if [ "$OS" = "Darwin" ]; then open "$url"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 &
  fi
}

web_url() {
  local port
  port="$(grep -E '^WEB_PORT=[0-9]+$' "$ROOT/.env" 2>/dev/null | tail -n1 | cut -d= -f2 || true)"
  printf 'http://127.0.0.1:%s' "${port:-5173}"
}

# A different server may already own the port. Never send a new user to its signup page.
web_ready() {
  curl --noproxy '*' --max-time 5 -fsS "$1/" 2>/dev/null | grep -F '<title>Saygoru Agent</title>' >/dev/null
}

# Runs Saygoru in this terminal (--foreground, or when there is no service manager).
launch_foreground() {
  step "Waking up Saygoru"
  local log
  log="$(mktemp -t saygoru-dev.XXXXXX)"
  in_docker_group pnpm dev >"$log" 2>&1 &
  local pid=$!
  trap 'kill $pid 2>/dev/null; wait $pid 2>/dev/null; printf "\n%sSaygoru stopped. Start it again any time with: pnpm dev%s\n" "$DIM" "$RESET"' INT TERM
  local url="" waited=0
  if grep -Eq '^(WEB_PORT|API_PORT)=[0-9]+$' "$ROOT/.env"; then url="$(web_url)"; fi
  until [ -n "$url" ]; do
    url="$(grep -oE 'Open http://127\.0\.0\.1:[0-9]+' "$log" | head -n1 | cut -d" " -f2 || true)"
    kill -0 "$pid" 2>/dev/null || { tail -n 30 "$log" >&2; fail "Saygoru did not start (log above, full log at $log)."; }
    [ "$waited" -ge 300 ] && fail "Saygoru is taking too long to start (log: $log)."
    sleep 1
    waited=$((waited + 1))
  done
  until web_ready "$url"; do
    kill -0 "$pid" 2>/dev/null || fail "Saygoru stopped while starting (log: $log)."
    [ "$waited" -ge 900 ] && fail "Web startup timed out (log: $log)."
    waited=$((waited + 1))
    sleep 1
  done
  ok "Running at $url"
  creature
  say "  ${BOLD}Last step:${RESET} create your account in the browser."
  say "  The Wizard then helps you hatch your first agent."
  say ""
  say "  ${DIM}Opening $url/sign-up · keep this window open while you use Saygoru · Ctrl+C stops it${RESET}"
  open_browser "$url/sign-up"
  wait "$pid"
}

has_service_manager() {
  [ "$OS" = "Darwin" ] || systemctl --user show-environment >/dev/null 2>&1
}

service_log_hint() {
  if [ "$OS" = "Darwin" ]; then say "tail -f ~/Library/Logs/Saygoru/saygoru.log"
  else say "journalctl --user -u saygoru -f"
  fi
}

# The desktop app proves it is talking to this Saygoru with a private token. Adding it before
# the service starts saves the app a restart on first launch.
ensure_app_token() {
  grep -qE '^SAYGORU_DESKTOP_STACK_TOKEN=[a-f0-9]{64}$' "$ROOT/.env" && return 0
  printf '\n# Lets the Saygoru desktop app recognise this server.\nSAYGORU_DESKTOP_STACK_TOKEN=%s\n' \
    "$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')" >>"$ROOT/.env"
}

install_service() {
  step "Keeping Saygoru running"
  ensure_app_token
  # Not through the docker group: the script checks whether the service will need it.
  quietly "Installing the Saygoru service" bash "$ROOT/scripts/install-service.sh"
  ok "Saygoru starts when you log in and restarts itself if it stops"
  ok "Nightly backups (in $ROOT/backups) and health alerts"
  if [ "$OS" = "Linux" ] && command -v loginctl >/dev/null 2>&1 &&
    [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != "yes" ]; then
    if ask "Start Saygoru when this computer boots, even before you log in?"; then
      $SUDO loginctl enable-linger "$USER" && ok "Starts at boot"
    else
      todo "Saygoru starts when you log in (run 'sudo loginctl enable-linger $USER' to start it at boot)"
    fi
  fi
}

wait_until_up() {
  local url waited=0
  url="$(web_url)"
  say "  Starting Saygoru (the first start builds it, which takes a few minutes)…"
  until web_ready "$url"; do
    if [ "$waited" -ge 900 ]; then
      say "  See what it is doing with: $(service_log_hint)"
      fail "Saygoru is taking too long to start."
    fi
    sleep 3
    waited=$((waited + 3))
  done
  ok "Running at $url"
}

has_desktop_session() {
  [ "$OS" = "Darwin" ] || [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]
}

install_app() {
  step "Installing the Saygoru app"
  if ! (quietly "Building the desktop app" pnpm desktop:install); then
    todo "Saygoru is running in your browser. Retry the optional app later with pnpm desktop:install."
    return 1
  fi
  if [ "$OS" = "Darwin" ]; then
    ok "Saygoru is in Applications (open it from Launchpad or Spotlight)"
  else
    ok "Saygoru is in your app menu"
  fi
}

open_app() {
  if [ "$OS" = "Darwin" ]; then
    open -a Saygoru
  else
    local app="${XDG_DATA_HOME:-$HOME/.local/share}/saygoru/app/saygoru"
    (setsid "$app" >/dev/null 2>&1 &) || return 1
  fi
}

finish() {
  local url with_app="$1"
  url="$(web_url)"
  creature
  say "  ${BOLD}Saygoru is running${RESET}, and keeps running after you close this window."
  say ""
  local opened=0
  [ "$with_app" = 1 ] && open_app && opened=1
  if [ "$FRESH_INSTALL" = 0 ]; then
    say "  ${BOLD}Updated.${RESET} Your agents, chats and settings are as you left them."
    [ "$opened" = 1 ] || say "  Open it at $url"
  elif [ "$opened" = 1 ]; then
    say "  ${BOLD}Last step:${RESET} in the Saygoru app, choose ${BOLD}This computer${RESET}, then create your account."
    say "  The Wizard then helps you hatch your first agent."
  else
    say "  ${BOLD}Last step:${RESET} create your account at $url/sign-up"
    say "  The Wizard then helps you hatch your first agent."
    open_browser "$url/sign-up"
  fi
  say ""
  say "  ${DIM}Logs: $(service_log_hint) · stop for good: pnpm service:install --uninstall${RESET}"
}

main() {
  creature
  step "Checking what Saygoru needs"
  ensure_brew
  ensure_basics
  ensure_node
  ensure_pnpm
  if [ "$TEAM_COMPUTER" = 0 ]; then ensure_docker; fi
  locate_checkout
  if [ "$CHECK_ONLY" = 1 ]; then
    if [ "$MISSING" = 1 ]; then
      say ""
      say "Run ./install.sh to install what is missing."
      exit 1
    fi
    say ""
    say "Everything Saygoru needs is installed and up to date."
    exit 0
  fi
  if [ "$TEAM_COMPUTER" = 1 ]; then
    cd "$ROOT"
    export SAYGORU_TEAM_ENROLLMENT="${SAYGORU_TEAM_ENROLLMENT:-$HOME/.config/saygoru/computer.json}"
    SAYGORU_TEAM_ENV="${SAYGORU_TEAM_ENV:-$HOME/.config/saygoru/worker.env}"
    if [ "$PAIR_COMPUTER" = 1 ]; then
      command -v tailscale >/dev/null || fail "Install Tailscale and sign in to the same tailnet as your other laptop."
      quietly "Installing pairing dependencies" pnpm install --frozen-lockfile
      quietly "Generating database client" pnpm db:generate
      node --import tsx packages/adapters/src/cli/pair-team-computer.ts
      if [ ! -f "$SAYGORU_TEAM_ENV" ]; then
        say "To run agents here, configure the workspace worker environment (docs/team-computers.md), then run ./install.sh --team-computer."
        exit 0
      fi
      exec node --env-file="$SAYGORU_TEAM_ENV" --import tsx apps/worker/src/index.ts
    fi
    [ -f "${SAYGORU_TEAM_ENV:-}" ] || fail "Set SAYGORU_TEAM_ENV to the private worker environment file (docs/team-computers.md)."
    [ -f "${SAYGORU_TEAM_ENROLLMENT:-}" ] || fail "Set SAYGORU_TEAM_ENROLLMENT to the pairing file downloaded from Account settings."
    quietly "Installing worker dependencies" pnpm install --frozen-lockfile
    quietly "Generating worker database client" pnpm db:generate
    exec node --env-file="$SAYGORU_TEAM_ENV" --import tsx apps/worker/src/index.ts
  fi
  setup_saygoru
  if [ "$FOREGROUND" = 1 ] || ! has_service_manager; then
    [ "$FOREGROUND" = 1 ] || todo "No user service manager here, so Saygoru runs in this terminal"
    launch_foreground
    return
  fi
  install_service
  wait_until_up
  local with_app=0
  if [ "$NO_APP" = 0 ] && has_desktop_session; then
    install_app && with_app=1
  fi
  finish "$with_app"
}

main
