@echo off
cd /d "%~dp0"
echo ============================================================
echo   Sourav Photography - Client Gallery Portal
echo ============================================================
echo.
echo   Admin Panel (Your PC):  http://localhost:3000/admin
echo   Default Admin Password: sourav123
echo.
echo   Wait 3-5 seconds for your Public Customer Link (https://...trycloudflare.com)
echo   It will appear below AND inside your Admin Panel!
echo   Keep this window open while customers download their photos.
echo ============================================================
echo.
start "" "http://localhost:3000/admin"
node server.js
pause
