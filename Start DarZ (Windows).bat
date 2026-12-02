@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Opening the download page - install the "LTS" version, then double-click this file again.
  start https://nodejs.org
  pause
  exit /b
)
if not exist node_modules (
  echo First run: installing DarZ. This takes a minute...
  call npm install
)
echo.
echo DarZ is starting. Keep this window open while you use the website.
echo Close this window to stop the website.
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
node server.js
pause
