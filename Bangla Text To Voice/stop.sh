#!/usr/bin/env bash
#
# Stops the background Bangla Text To Voice server started by start.sh.

set -u

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
RUN_DIR="$SCRIPT_DIR/.run"
PID_FILE="$RUN_DIR/server.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "Bangla Text To Voice is not running (no PID file)."
  exit 0
fi

PID="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"

if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
  rm -f "$PID_FILE" "$RUN_DIR/server.url" "$RUN_DIR/server.json"
  echo "Bangla Text To Voice is not running (removed stale run files)."
  exit 0
fi

# Make sure we are stopping our server and not an unrelated process that
# happened to reuse the PID.
if [ -r "/proc/$PID/cmdline" ]; then
  CMDLINE="$(tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null || true)"
  if ! printf '%s' "$CMDLINE" | grep -q "server.js"; then
    rm -f "$PID_FILE" "$RUN_DIR/server.url" "$RUN_DIR/server.json"
    echo "PID $PID does not look like the Bangla Text To Voice server; removed stale run files."
    exit 0
  fi
fi

kill "$PID" 2>/dev/null || true
for _ in $(seq 1 25); do
  if ! kill -0 "$PID" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

if kill -0 "$PID" 2>/dev/null; then
  kill -9 "$PID" 2>/dev/null || true
fi

rm -f "$PID_FILE" "$RUN_DIR/server.url" "$RUN_DIR/server.json"
echo "Bangla Text To Voice stopped (PID $PID)."
exit 0
