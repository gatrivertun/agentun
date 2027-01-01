@echo off
chcp 65001 >nul
title agentun 一键安装与配对启动
echo.
echo   ==========================================
echo     agentun 一键安装与手机配对启动器
echo   ==========================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-all.ps1"
echo.
pause
