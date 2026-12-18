@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto :neednode
node -e "require('node:sqlite')" >nul 2>nul
if errorlevel 1 goto :neednode
if "%TAO21_NO_OPEN%"=="1" (
  node server.js %*
) else (
  node server.js --open %*
)
set "result=%errorlevel%"
if not "%result%"=="0" pause
popd
exit /b %result%
:neednode
echo Please install Node.js 24 LTS and reopen this file. No npm install is needed.
pause
popd
exit /b 1
