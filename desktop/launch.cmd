@echo off
setlocal
cd /d "%~dp0"
set "npm_config_cache=%~dp0.cache\npm"
set "ELECTRON_CACHE=%~dp0.cache\electron"
set "ELECTRON_BUILDER_CACHE=%~dp0.cache\electron-builder"
set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
if not exist "node_modules\.bin\electron.cmd" (
  echo [OpenFinLens] 未检测到 Electron 依赖，请先在 desktop 目录执行 npm install
  pause
  exit /b 1
)
call "node_modules\.bin\electron.cmd" . %*
