@echo off
rem O-MAP Maker - Windows build script
rem Runs: npm install -> npm test -> npm run dist
rem All output is saved to build-log.txt in this folder.
setlocal
cd /d %~dp0
set LOG=build-log.txt

echo O-MAP Maker build started. > %LOG%
echo Date: %DATE% %TIME% >> %LOG%

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found on this PC.
  echo Please install Node.js 20 or later from https://nodejs.org/ and run this file again.
  echo [ERROR] Node.js not found. >> %LOG%
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node --version') do set NODEVER=%%v
echo Node.js version: %NODEVER%
echo Node.js version: %NODEVER% >> %LOG%

echo.
echo === Step 1/3: npm install ===
echo === Step 1/3: npm install === >> %LOG%
call npm install >> %LOG% 2>&1
if errorlevel 1 (
  echo [FAILED] Step 1 npm install failed. See build-log.txt.
  pause
  exit /b 1
)

echo.
echo === Step 2/3: npm test ===
echo === Step 2/3: npm test === >> %LOG%
call npm test >> %LOG% 2>&1
if errorlevel 1 (
  echo [FAILED] Step 2 npm test failed. See build-log.txt.
  pause
  exit /b 1
)

echo.
echo === Step 3/3: npm run dist ===
echo === Step 3/3: npm run dist === >> %LOG%
call npm run dist >> %LOG% 2>&1
if errorlevel 1 (
  echo [FAILED] Step 3 npm run dist failed. See build-log.txt.
  pause
  exit /b 1
)

echo.
echo === BUILD OK ===
echo Installer and portable exe are in the dist folder.
echo === BUILD OK === >> %LOG%
pause
endlocal
