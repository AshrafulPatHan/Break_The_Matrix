#!/usr/bin/env bash
#
# Bangla Text To Voice — one-click launcher.
#
# What it does:
#   1. Starts the Bun server in the background (if it is not already running).
#   2. Waits until the server is healthy.
#   3. Opens the app in a new Brave tab.
#
# Works when executed from a terminal or double-clicked in a file manager
# (no terminal window needs to stay open).
#
# Optional environment variables:
#   PORT=4000 ./start.sh    Preferred starting port (auto-increments if busy).
#   BUN_BIN=/path/to/bun    Explicit Bun executable.
#   BRAVE_BIN=/path/to/brave Explicit Brave executable.

set -u

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

APP_ID="bangla-text-to-voice"
APP_NAME="Bangla Text To Voice"
RUN_DIR="$SCRIPT_DIR/.run"
URL_FILE="$RUN_DIR/server.url"
PID_FILE="$RUN_DIR/server.pid"
LOG_FILE="$RUN_DIR/server.log"

mkdir -p "$RUN_DIR" 2>/dev/null || true

notify_error() {
  local message="$1"
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -i dialog-error "$APP_NAME" "$message" >/dev/null 2>&1 || true
  fi
}

fail() {
  echo "ERROR: $1" >&2
  notify_error "$1"
  exit 1
}

# ---------------------------------------------------------------------------
# Locate Bun
# ---------------------------------------------------------------------------
BUN_BIN="${BUN_BIN:-}"
if [ -z "$BUN_BIN" ]; then
  if command -v bun >/dev/null 2>&1; then
    BUN_BIN="$(command -v bun)"
  elif [ -x "$HOME/.bun/bin/bun" ]; then
    BUN_BIN="$HOME/.bun/bin/bun"
  elif [ -x "/usr/local/bin/bun" ]; then
    BUN_BIN="/usr/local/bin/bun"
  fi
fi

if [ -z "$BUN_BIN" ] || [ ! -x "$BUN_BIN" ]; then
  fail "Bun was not found. Install Bun first: https://bun.sh"
fi

if ! command -v curl >/dev/null 2>&1; then
  fail "curl is required to check whether the local server is ready."
fi

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
is_app_healthy() {
  local url="$1"
  [ -n "$url" ] || return 1
  curl -fsS --max-time 2 "$url/api/health" 2>/dev/null | grep -q "\"app\":\"$APP_ID\""
}

open_in_brave() {
  local url="$1"
  local brave_bin="${BRAVE_BIN:-}"

  if [ -z "$brave_bin" ]; then
    if command -v brave-browser >/dev/null 2>&1; then
      brave_bin="$(command -v brave-browser)"
    elif command -v brave >/dev/null 2>&1; then
      brave_bin="$(command -v brave)"
    elif [ -x "/usr/bin/brave-browser" ]; then
      brave_bin="/usr/bin/brave-browser"
    elif [ -x "/opt/brave.com/brave/brave-browser" ]; then
      brave_bin="/opt/brave.com/brave/brave-browser"
    fi
  fi

  if [ -n "$brave_bin" ] && [ -x "$brave_bin" ]; then
    # When Brave is already open this opens the URL as a new tab.
    nohup "$brave_bin" --new-tab "$url" >/dev/null 2>&1 &
    disown 2>/dev/null || true
    echo "Opened in Brave: $url"
    return 0
  fi

  if command -v xdg-open >/dev/null 2>&1; then
    nohup xdg-open "$url" >/dev/null 2>&1 &
    disown 2>/dev/null || true
    echo "Brave was not found; opened with the default browser: $url"
    return 0
  fi

  echo "Open this URL in Brave: $url"
  return 1
}

# ---------------------------------------------------------------------------
# Already running? Just open a new tab.
# ---------------------------------------------------------------------------
if [ -f "$URL_FILE" ]; then
  EXISTING_URL="$(tr -d '\r\n' < "$URL_FILE" 2>/dev/null || true)"
  if is_app_healthy "$EXISTING_URL"; then
    echo "$APP_NAME is already running at $EXISTING_URL"
    open_in_brave "$EXISTING_URL" || true
    exit 0
  fi
fi

# ---------------------------------------------------------------------------
# Start the server in the background
# ---------------------------------------------------------------------------
rm -f "$URL_FILE"
touch "$LOG_FILE" 2>/dev/null || fail "Cannot write to $LOG_FILE"

{
  printf '\n[%s] Starting %s...\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$APP_NAME"
} >>"$LOG_FILE"

nohup "$BUN_BIN" run "$SCRIPT_DIR/server.js" >>"$LOG_FILE" 2>&1 &
SERVER_PID=$!
disown 2>/dev/null || true

# ---------------------------------------------------------------------------
# Wait for the server to report its URL and become healthy
# ---------------------------------------------------------------------------
URL=""
for _ in $(seq 1 75); do
  if [ -s "$URL_FILE" ]; then
    CANDIDATE_URL="$(tr -d '\r\n' < "$URL_FILE" 2>/dev/null || true)"
    if is_app_healthy "$CANDIDATE_URL"; then
      URL="$CANDIDATE_URL"
      break
    fi
  fi

  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi

  sleep 0.2
done

if [ -z "$URL" ]; then
  echo "ERROR: The server did not start in time." >&2
  echo "---- Last log lines ($LOG_FILE) ----" >&2
  tail -n 25 "$LOG_FILE" >&2 2>/dev/null || true
  notify_error "The local server could not be started. Check .run/server.log."
  exit 1
fi

echo "$APP_NAME is running at $URL"
open_in_brave "$URL" || true
exit 0
