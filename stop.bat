@echo off
setlocal
cd /d "%~dp0"
title Stop LAN Chat Server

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
echo  Stopping LAN chat server...

rem 1) stop node server
if not exist "%PIDFILE%" goto NOTRUNNING
set "PID="
set /p PID=<"%PIDFILE%"
if not defined PID goto NOTRUNNING
call :is_running %PID% node.exe
if not errorlevel 1 goto KILLSERVER
echo  [INFO] Server process %PID% is not running ^(already stopped^).
goto CLEANPID

:KILLSERVER
echo  [1/3] Stopping server ^(PID %PID%^) ...
taskkill /PID %PID% /T /F >nul 2>nul
call :wait_stop %PID% node.exe
if errorlevel 1 goto SERVERKILLFAIL
echo  [OK] Server stopped.
goto PORTCHECK

:SERVERKILLFAIL
echo  [ERROR] Failed to stop server process %PID%. Close it manually, then run stop.bat again.
goto FAIL

:PORTCHECK
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo  [WARN] Port %PORT% still looks occupied, retrying once...
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do taskkill /PID %%p /T /F >nul 2>nul
  ping -n 2 127.0.0.1 >nul
  netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
  if not errorlevel 1 (
    echo  [WARN] Port %PORT% is still occupied. Check with: netstat -ano ^| findstr :%PORT%
  ) else (
    echo  [OK] Port %PORT% released.
  )
) else (
  echo  [OK] Port %PORT% released.
)

:CLEANPID
del /q "%PIDFILE%" >nul 2>nul

:CLEAR
echo  [2/3] Clearing chat messages, uploaded files and logs...
node scripts\clear-data.js
if errorlevel 1 (
  echo  [ERROR] Clearing chat data failed, see the messages above.
  goto FAIL
)

echo  [3/3] Done. Chat data cleared - next start will be an empty chat room.
goto END

:NOTRUNNING
echo  [1/3] Server is not running ^(no PID file^).
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  set "FREEPORT="
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do set "FREEPORT=%%p"
  if defined FREEPORT (
    echo  [1/3] Port %PORT% is held by PID %FREEPORT%, stopping it...
    taskkill /PID %FREEPORT% /T /F >nul 2>nul
    ping -n 2 127.0.0.1 >nul
  )
) else (
  echo  [OK] Port %PORT% is free.
)
goto CLEAR

:FAIL
echo.
echo  Stop / cleanup did not fully complete. Fix the issue above and run stop.bat again.

:END
echo.
pause
exit /b 0

:is_running
tasklist /FI "PID eq %1" /NH 2>nul | findstr /I "%2" >nul
if errorlevel 1 exit /b 1
exit /b 0

:wait_stop
set /a __n=0
:wait_stop_loop
ping -n 2 127.0.0.1 >nul
tasklist /FI "PID eq %1" /NH 2>nul | findstr /I "%2" >nul
if errorlevel 1 exit /b 0
set /a __n+=1
if %__n% lss 10 goto wait_stop_loop
exit /b 1
