@echo off
setlocal
cd /d "%~dp0"
set "BIN=node.exe"
if exist "runtime\node.exe" set "BIN=runtime\node.exe"
"%BIN%" -e "require('node:sqlite'); const [a,b]=process.versions.node.split('.').map(Number); if(a<22 || (a===22 && b<13))process.exit(1)" >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13 or newer is required. The Windows x64 portable ZIP includes it.
  echo https://github.com/chenxi823/tavily-mcp-pool/releases/latest
  pause
  exit /b 1
)
"%BIN%" tavily-proxy.cjs %1
if errorlevel 1 (
  pause
  exit /b 1
)
if /i "%~1"=="add" pause
