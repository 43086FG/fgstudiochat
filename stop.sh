#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js not found. Please install Node.js 18+ first: https://nodejs.org/"
  exit 1
fi

PORT="$(node -p "require('./config').PORT")"
PIDFILE="$(node -p "require('./config').PID_FILE")"

echo
echo " Stopping LAN chat server..."

STOP_FAILED=0

stop_pid() {
  pid="$1"
  name="$2"
  if [ -z "$pid" ]; then
    return 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    echo " [INFO] $name process $pid is not running (already stopped)."
    return 0
  fi
  kill "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
    sleep 1
  fi
  if kill -0 "$pid" 2>/dev/null; then
    echo " [ERROR] Failed to stop $name process $pid. Stop it manually, then run ./stop.sh again."
    return 1
  fi
  echo " [OK] $name stopped."
  return 0
}

# 1. 本地服务
if [ -f "$PIDFILE" ]; then
  PID="$(tr -d '[:space:]' < "$PIDFILE" || true)"
  echo " [1/3] Stopping server (PID ${PID:-?}) ..."
  if ! stop_pid "$PID" "server"; then
    STOP_FAILED=1
  fi
else
  echo " [INFO] Server is not running (no PID file)."
fi

if [ "$STOP_FAILED" -eq 0 ]; then
  rm -f "$PIDFILE"
fi

# 端口释放检测 / 兜底处理
if command -v lsof >/dev/null 2>&1; then
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo " [WARN] Port $PORT still in use, trying to release it..."
    PIDS="$(lsof -t -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
    for p in $PIDS; do kill "$p" 2>/dev/null || true; done
    sleep 2
    for p in $PIDS; do kill -9 "$p" 2>/dev/null || true; done
    sleep 1
    if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      echo " [WARN] Port $PORT is still occupied. Check with: lsof -iTCP:$PORT -sTCP:LISTEN"
    else
      echo " [OK] Port $PORT released."
    fi
  else
    echo " [OK] Port $PORT released."
  fi
else
  echo " [INFO] lsof not found, skip port check."
fi

# 2. 清空数据
if [ "$STOP_FAILED" -eq 0 ]; then
  echo " [2/3] Clearing chat messages, uploaded files and logs..."
  if node scripts/clear-data.js; then
    echo " [3/3] Done. Chat data cleared - next start will be an empty chat room."
  else
    echo " [ERROR] Clearing chat data failed, see the messages above."
    STOP_FAILED=1
  fi
fi

if [ "$STOP_FAILED" -ne 0 ]; then
  echo
  echo " Stop / cleanup did not fully complete. Fix the issue above and run ./stop.sh again."
  exit 1
fi
