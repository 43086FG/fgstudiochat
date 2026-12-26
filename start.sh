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
echo " LAN chat launcher (local network only, no tunnel)"
echo " ------------------------------------------------"
echo " Port     : $PORT"
echo " PID file : $PIDFILE"
echo

if [ -f "$PIDFILE" ]; then
  OLDPID="$(tr -d '[:space:]' < "$PIDFILE" || true)"
  if [ -n "$OLDPID" ] && kill -0 "$OLDPID" 2>/dev/null; then
    echo " [INFO] LAN chat server is already running (PID $OLDPID)."
    echo "        Local   : http://localhost:$PORT"
    node -e "const os=require('os'),p=require('./config');const s=[];for(const v of Object.values(os.networkInterfaces()))for(const i of v||[])if(i.family==='IPv4'&&!i.internal)s.push('http://'+i.address+':'+p.PORT);if(s.length)console.log('        LAN     : '+s.join('\n                  '));else console.log('        LAN     : no LAN IPv4 address found');"
    echo "        Run ./stop.sh first if you want to restart it."
    exit 0
  fi
  echo " [INFO] Removing stale PID file (process ${OLDPID:-?} is not running)."
  rm -f "$PIDFILE"
fi

# 端口占用检测（其他进程占着 8091 时直接提示，不盲目启动）
if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo " [INFO] Port $PORT is already in use by another process."
  echo "        Run ./stop.sh first, or start with another port: PORT=8092 npm start"
  exit 1
fi

# better-sqlite3 预编译包默认从 GitHub 下载，国内网络可用镜像加速
export npm_config_better_sqlite3_binary_host="https://registry.npmmirror.com/-/binary/better-sqlite3"

if [ ! -d node_modules ]; then
  echo " [1/3] Installing dependencies, please wait..."
  npm install --no-audit --no-fund
fi

if ! node -e "require('better-sqlite3')" >/dev/null 2>&1; then
  echo " [2/3] Preparing native SQLite module..."
  npm rebuild better-sqlite3 || true
fi

if ! node -e "require('better-sqlite3')" >/dev/null 2>&1; then
  echo " [ERROR] better-sqlite3 failed to load. Delete node_modules, then run ./start.sh again."
  exit 1
fi

echo " [3/3] Starting the LAN chat server..."
echo "         Stop    : ./stop.sh (clears chat data)"
echo

export OPEN_BROWSER=0
exec node server.js
