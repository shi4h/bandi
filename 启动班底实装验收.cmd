@echo off
setlocal
pushd "%~dp0" || exit /b 1
python -B -X utf8 -m scripts.win_accept manual
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
