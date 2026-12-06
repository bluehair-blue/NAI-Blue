!macro NSIS_HOOK_PREINSTALL
  ; Disable reboot flag - prevent Windows from requesting restart
  SetRebootFlag false
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; After installation, ensure no reboot is triggered
  SetRebootFlag false
!macroend
