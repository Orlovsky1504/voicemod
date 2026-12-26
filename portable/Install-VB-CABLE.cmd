@echo off
chcp 65001 >nul
setlocal
rem Запускает оригинальный установщик VB-CABLE (VB-Audio, www.vb-cable.com, donationware) от имени администратора.
set "DIR=%~dp0VB-CABLE"
set "SETUP=%DIR%\VBCABLE_Setup_x64.exe"
if /i "%PROCESSOR_ARCHITECTURE%"=="x86" if not defined PROCESSOR_ARCHITEW6432 set "SETUP=%DIR%\VBCABLE_Setup.exe"

rem Без блоков в скобках: путь вида "...Portable (1)" закрывал блок раньше времени, и файл падал с ошибкой синтаксиса.
if not exist "%SETUP%" goto :missing

echo Запускаю установщик VB-CABLE. Разрешите запрос администратора и нажмите "Install Driver".
rem PowerShell берётся из Windows по полному пути, а пути передаются переменными окружения: апостроф в имени папки не ломает команду.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:SETUP -WorkingDirectory $env:DIR -Verb RunAs"
if errorlevel 1 goto :failed
echo.
echo После установки перезагрузите компьютер, если Windows попросит.
echo VB-CABLE - donationware, поддержать автора: https://vb-audio.com/Cable/
timeout /t 8 >nul
exit /b 0

:missing
echo Не найден установщик: "%SETUP%"
echo Положите папку VB-CABLE рядом с этим файлом или скачайте пакет: https://vb-audio.com/Cable/
pause
exit /b 1

:failed
echo Не удалось запустить установщик - возможно, запрос администратора был отклонён.
pause
exit /b 1
