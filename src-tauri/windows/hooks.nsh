; Хуки установщика NSIS (Tauri 2: bundle.windows.nsis.installerHooks).
; При удалении программы убираем запись автозапуска, которую создаёт сама программа
; (HKCU\...\Run, имя значения "VoicemodStudio" — см. src/autostart.rs): иначе Windows при каждом входе
; пыталась бы запустить уже удалённый файл.
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VoicemodStudio"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "VoicemodStudio"
!macroend
