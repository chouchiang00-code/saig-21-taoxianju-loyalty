@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
call ".\一键启动.cmd" --target owner %*
set "result=%errorlevel%"
popd
exit /b %result%
