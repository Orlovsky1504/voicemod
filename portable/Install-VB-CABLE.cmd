@echo off
chcp 65001 >nul
setlocal
rem Запускает оригинальный установщик VB-CABLE (VB-Audio, www.vb-cable.com, donationware) от имени администратора.
set "DIR=%~dp0VB-CABLE"
set "SETUP=%DIR%\VBCABLE_Setup_x64.exe"
if /i "%PROCESSOR_ARCHITECTURE%"=="x86" if not defined PROCESSOR_ARCHITEW6432 set "SETUP=%DIR%\VBCABLE_Setup.exe"

if not exist "%SETUP%" (
  echo Не найден установщик: %SETUP%
  echo Положите папку VB-CABLE рядом с этим файлом или скачайте пакет: https://vb-audio.com/Cable/
  pause
  exit /b 1
)

echo Запускаю установщик VB-CABLE. Разрешите запрос администратора и нажмите "Install Driver".
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%SETUP%' -WorkingDirectory '%DIR%' -Verb RunAs"
if errorlevel 1 (
  echo Не удалось запустить установщик ^(возможно, запрос администратора был отклонён^).
  pause
  exit /b 1
)
echo.
echo После установки перезагрузите компьютер, если Windows попросит.
echo VB-CABLE - donationware, поддержать автора: https://vb-audio.com/Cable/
timeout /t 8 >nul
