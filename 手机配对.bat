@echo off
chcp 65001 >nul
title agentun 手机配对
echo.
echo   ==========================================
echo     agentun 手机配对
echo   ==========================================
echo.
cd /d "%~dp0desktop-agent"
if not exist node_modules\qrcode-generator call npm.cmd install --no-audit --no-fund
node --experimental-strip-types --no-warnings src/pair.ts
echo.
pause
