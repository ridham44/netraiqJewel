; Uninstall keeps the user's data (cameras, counters, staff photos, alarm clips) unless they choose to delete it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete all NetraIQ JewelGuard data on this PC (cameras, counters, staff photos, alarm clips)?$\r$\n$\r$\nChoose No to keep it for a later reinstall." IDNO keepData
      RMDir /r "$APPDATA\NetraIQ JewelGuard"
    keepData:
  ${endIf}
!macroend
