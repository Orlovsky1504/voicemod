; Хуки установщика NSIS (Tauri 2: bundle.windows.nsis.installerHooks).
; Автозапуск пишет сама программа (HKCU\...\Run, имя значения "VoicemodStudio" — см. src/autostart.rs).
;
; При удалении программы запись убирается: иначе Windows при каждом входе пыталась бы запустить удалённый файл.
; Но установка новой версии поверх старой («сначала удалить» — выбор по умолчанию) тоже запускает деинсталлятор,
; причём без /UPDATE. Раньше автозапуск после такого обновления молча пропадал. Обычное удаление NSIS выполняет из
; копии во временной папке, а из установщика — прямо из папки программы ($EXEDIR = $INSTDIR): во втором случае
; запись откладывается в свой ключ и возвращается после установки.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    ${If} $EXEDIR == $INSTDIR
      ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VoicemodStudio"
      ${If} $0 != ""
        WriteRegStr HKCU "Software\VoicemodStudio" "AutostartBackup" $0
      ${EndIf}
    ${Else}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "VoicemodStudio"
      DeleteRegKey HKCU "Software\VoicemodStudio"
    ${EndIf}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VoicemodStudio"
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $0
  ReadRegStr $0 HKCU "Software\VoicemodStudio" "AutostartBackup"
  ${If} $0 != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VoicemodStudio" '"$INSTDIR\${MAINBINARYNAME}.exe" --minimized'
    DeleteRegKey HKCU "Software\VoicemodStudio"
  ${EndIf}
  Pop $0
!macroend
