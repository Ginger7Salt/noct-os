@echo off
chcp 65001 >nul
title 心动小手机 · NOCT OS
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   没找到 node。先装 Node.js 24 或更高版本：https://nodejs.org/
  echo   装完记得关掉这个窗口重新双击一次。
  echo.
  pause
  exit /b 1
)

node scripts\start.mjs
echo.
echo   服务已经停了。
pause
