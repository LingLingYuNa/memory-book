@echo off
chcp 65001 >nul
echo 正在啟動 Memory Book 前後台伺服器...
echo.
start "" http://localhost:3000/admin
start "" http://localhost:3000/
node "%~dp0server.js"
pause
