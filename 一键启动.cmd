@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
call ".\01_项目源码\一键启动.cmd" %*
set "result=%errorlevel%"
popd
exit /b %result%
