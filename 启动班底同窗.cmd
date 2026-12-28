@echo off
setlocal
pushd "%~dp0" || exit /b 1
call npm.cmd run live:workbench
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
