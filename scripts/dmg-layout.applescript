-- Used with CAPTAIN_DMG_REFRESH_LAYOUT=1 to update assets/dmg-layout.dsstore.
on run arguments
  set mountPath to item 1 of arguments
  set volumeFolder to POSIX file mountPath as alias
  tell application "Finder"
    set volumeName to name of volumeFolder
    open volumeFolder
    set installerWindow to container window of volumeFolder
    set current view of installerWindow to icon view
    set toolbar visible of installerWindow to false
    set statusbar visible of installerWindow to false
    set bounds of installerWindow to {160, 120, 920, 640}
    set viewOptions to icon view options of installerWindow
    set arrangement of viewOptions to not arranged
    set icon size of viewOptions to 112
    set text size of viewOptions to 14
    set background picture of viewOptions to file ".background:background.png" of disk volumeName
    set position of item "CaptainAI.app" of installerWindow to {150, 260}
    set position of item "Applications" of installerWindow to {610, 260}
    delay 1
    close installerWindow
  end tell
end run
