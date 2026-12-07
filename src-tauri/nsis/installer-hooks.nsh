!macro NSIS_HOOK_PREINSTALL
  ; Clean up any legacy 1.5.1 tagger sidecar left running during in-place upgrades.
  nsExec::ExecToLog 'taskkill /F /T /IM tagger-server.exe'
  Sleep 500

  ; Disable reboot flag - prevent Windows from requesting restart
  SetRebootFlag false
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; After installation, ensure no reboot is triggered
  SetRebootFlag false
!macroend
