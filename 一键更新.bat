@echo off
chcp 65001 >nul
title agentun 一键更新
echo.
echo   ==========================================
echo     agentun 一键更新
echo   ==========================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update.ps1"
echo.
pause
