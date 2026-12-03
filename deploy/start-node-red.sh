#!/usr/bin/env bash
#
# Start Node-RED with the nvm-managed Node for this user.
#
# Cron (@reboot) and systemd both run with a minimal environment, so node is
# not on PATH. This sources nvm, waits for the USB serial adapter to enumerate,
# and execs Node-RED in the foreground (so cron/systemd can supervise it).
#
# Usage:
#   deploy/start-node-red.sh          # start
#   deploy/start-node-red.sh --stop   # stop the running instance
#
set -u

NODE_RED_DIR="${NODE_RED_DIR:-$HOME/.node-red}"
LOG="$NODE_RED_DIR/node-red.log"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

PORT="${NODE_RED_PORT:-1880}"

# The bin wrapper rewrites the command line, so match on the listening port
# instead of the process name.
find_pid() {
  fuser "$PORT/tcp" 2>/dev/null | tr -d ' ' | head -c 20
}

if [ "${1:-}" = "--stop" ]; then
  pid="$(find_pid)"
  if [ -n "$pid" ]; then
    kill "$pid" && echo "stopped node-red (pid $pid)"
  else
    echo "node-red is not running"
  fi
  exit 0
fi

# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh" >/dev/null 2>&1

cd "$NODE_RED_DIR" || { echo "no $NODE_RED_DIR" >&2; exit 1; }

if [ -n "$(find_pid)" ]; then
  echo "node-red already running"
  exit 0
fi

# give the CP210x bridge time to appear on a cold boot
sleep "${START_DELAY:-10}"

echo "--- $(date -Is) starting node-red with $(node -v)" >>"$LOG"
exec ./node_modules/.bin/node-red -u "$NODE_RED_DIR" >>"$LOG" 2>&1
