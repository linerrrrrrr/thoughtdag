@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "ELECTRON_RUN_AS_NODE="
if exist "desktop\node_modules\electron\dist\electron.exe" (
    start "" "desktop\node_modules\electron\dist\electron.exe" "%CD%\desktop"
    exit /b
)
echo Preparing the ThoughtDAG desktop runtime for the first launch...
call npm run desktop
if errorlevel 1 pause
