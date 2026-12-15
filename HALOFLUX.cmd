@echo off
setlocal
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.4 or later for Windows x64 from https://nodejs.org/
  pause
  exit /b 20
)
node.exe "%~dp0cli.mjs" settings
if errorlevel 1 (
  echo Check Node.js 22.4+ x64, Chrome x64 and README.zh-CN.md
  echo https://nodejs.org/   https://www.google.com/chrome/
  pause
  exit /b 20
)
