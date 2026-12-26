@echo off
setlocal
cd /d "%~dp0"
title LAN Chat Server

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js 18+ from https://nodejs.org/
  pause
  exit /b 1
)

for /f "delims=" %%i in ('node -p "require('./config').PORT"') do set "PORT=%%i"
for /f "delims=" %%i in ('node -p "require('./config').PID_FILE"') do set "PIDFILE=%%i"
if not defined PORT set "PORT=8091"

echo.
echo  LAN chat launcher (local network only, no tunnel)
echo  ------------------------------------------------
echo  Port     : %PORT%
echo  PID file : %PIDFILE%
echo.

call :check_running
if errorlevel 1 goto END

call :check_port
if errorlevel 1 goto END

rem Mirror for the better-sqlite3 prebuilt binary (GitHub may be blocked)
set "npm_config_better_sqlite3_binary_host=https://registry.npmmirror.com/-/binary/better-sqlite3"

if not exist "node_modules" (
  echo  [1/3] Installing dependencies, please wait...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo  [ERROR] npm install failed. Check your network / npm registry, then run start.bat again.
    goto END
  )
)

node -e "require('better-sqlite3')" >nul 2>nul
if errorlevel 1 (
  echo  [2/3] Preparing native SQLite module...
  call npm rebuild better-sqlite3
)

node -e "require('better-sqlite3')" >nul 2>nul
if errorlevel 1 (
  echo  [ERROR] better-sqlite3 failed to load. Delete the node_modules folder, then run start.bat again.
  goto END
)

echo  [3/3] Starting the LAN chat server...
echo.
set "OPEN_BROWSER=1"
node server.js
echo.
echo  Server stopped.

:END
echo.
pause
exit /b 0

:check_running
if not exist "%PIDFILE%" exit /b 0
set "OLDPID="
set /p OLDPID=<"%PIDFILE%"
if not defined OLDPID exit /b 0
tasklist /FI "PID eq %OLDPID%" /NH 2>nul | findstr /I "node.exe" >nul
if errorlevel 1 (
  echo  [INFO] Removing stale PID file ^(process %OLDPID% is no longer running^).
  del /q "%PIDFILE%" >nul 2>nul
  exit /b 0
)
echo  [INFO] LAN chat server is already running ^(PID %OLDPID%^).
echo         Local   : http://localhost:%PORT%
node -e "const os=require('os'),p=require('./config');const s=[];for(const v of Object.values(os.networkInterfaces()))for(const i of v||[])if(i.family==='IPv4'&&!i.internal)s.push('http://'+i.address+':'+p.PORT);if(s.length)console.log('        LAN     : '+s.join('\r\n                  '));else console.log('        LAN     : no LAN IPv4 address found');"
echo         Run stop.bat first if you want to restart it.
start "" "http://localhost:%PORT%"
exit /b 1

:check_port
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if errorlevel 1 exit /b 0
echo  [INFO] Port %PORT% is already in use by another process.
echo         Run stop.bat first, or start with another port: set PORT=8092 ^&^& npm start
exit /b 1
