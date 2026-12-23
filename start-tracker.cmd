@echo off
rem Double-click to open the tracker. Close this window to stop it.
cd /d "%~dp0app"
rem Already running: just open it.
netstat -ano | findstr /r /c:"127.0.0.1:8082 .*LISTENING" >nul && (start "" http://localhost:8082/dashboard & exit /b)
call npm run dev -- --port 8082 --strictPort --open /dashboard
pause
