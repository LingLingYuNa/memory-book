@echo off
chcp 65001 >nul
echo 正在啟動 Memory Book 本機前後台伺服器...
echo.
start "" http://localhost:3000/admin
start "" http://localhost:3000/
node "%~dp0scripts\local-server.js"
pause
