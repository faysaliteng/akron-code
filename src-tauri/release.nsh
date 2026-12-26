; What the installer of the released Akron Code does besides Tauri's own script (src-tauri/release.conf.json).
;
; 1. The Akron Code that a person has from before the Rust version (up to 1.8.71) came with another installer
;    (electron-builder's) and has an entry of its own in Windows' list of programs. Its updater starts this setup and quits.
;    The new version takes its place: the same folder and the same program name, so that shortcuts, the taskbar, start at
;    login and links go on working. The old files and the old entry go away. Chats, settings and keys lie elsewhere.
; 2. The program is two files, "Akron Code.exe" and akron-node.exe, and the second one ends a moment after the first.
; 3. The app does not start when a file lies in its folder "app" that does not belong to it (src-tauri/src/seal.rs), and
;    Tauri's script only copies over what is there. So that folder is emptied first.

!include LogicLib.nsh

!define AKRON_NAME "Akron Code"
; electron-builder's name for com.akronbot.app: a UUID made of the identifier (test/tauri-release.test.js makes it again).
!define AKRON_OLD "ae950e71-760e-52d9-af05-13e8d10d8a28"

Var AkronOldDir ; where the old version is, empty when there is none
Var AkronOldFor ; currentuser or allusers

; Before the first page: finds the old version. Unless the person has chosen a folder, this one goes where the old one is.
!define MUI_CUSTOMFUNCTION_GUIINIT AkronPlace
Function AkronPlace
  Push $0
  StrCpy $AkronOldFor "currentuser"
  ReadRegStr $AkronOldDir HKCU "Software\${AKRON_OLD}" "InstallLocation"
  ${IfNot} ${FileExists} "$AkronOldDir\Uninstall ${AKRON_NAME}.exe"
    StrCpy $AkronOldFor "allusers"
    ReadRegStr $AkronOldDir HKLM "Software\${AKRON_OLD}" "InstallLocation"
    ${IfNot} ${FileExists} "$AkronOldDir\Uninstall ${AKRON_NAME}.exe"
      StrCpy $AkronOldDir ""
    ${EndIf}
  ${EndIf}
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${AKRON_NAME}" "UninstallString"
  ${If} $AkronOldDir != ""
  ${AndIf} $AkronOldFor == "currentuser" ; the folder of an installation for all users is not ours to write to
  ${AndIf} $0 == "" ; a Rust version that is already there stays where it is
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\${AKRON_NAME}" ; Tauri's own proposal
    StrCpy $INSTDIR $AkronOldDir
  ${EndIf}
  Pop $0
FunctionEnd

; AkronWait: waits up to 20 seconds until the program file on the stack is no longer running (Windows then lets it be
; opened for writing). Nothing is written.
!macro AkronWaitFunction un
Function ${un}AkronWait
  Exch $0
  Push $1
  Push $2
  StrCpy $1 0
  ${DoWhile} $1 < 40
    ${IfNot} ${FileExists} "$0"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $2 "$0" a
    ${IfNot} ${Errors}
      FileClose $2
      ${ExitDo}
    ${EndIf}
    Sleep 500
    IntOp $1 $1 + 1
  ${Loop}
  ClearErrors
  Pop $2
  Pop $1
  Pop $0
FunctionEnd
!macroend
!insertmacro AkronWaitFunction ""
!insertmacro AkronWaitFunction "un."

; The old version goes, by its own uninstaller and without a question; it leaves the person's data alone, and when it
; cannot take away every file it puts all of them back. It runs from a copy, as electron-builder's installers do it.
Function AkronOldGoes
  Push $0
  Push $1
  ${If} $AkronOldFor == "allusers"
  ${AndIf} ${Silent} ; nobody is there to answer Windows' question for an administrator
    DetailPrint "The earlier Akron Code for all users stays: $AkronOldDir"
    Goto done
  ${EndIf}
  InitPluginsDir
  SetOutPath $PLUGINSDIR ; Windows does not remove a folder somebody works in
  StrCpy $1 "/S /KEEP_APP_DATA /$AkronOldFor --updated"
  ${If} $AkronOldDir == $INSTDIR
    StrCpy $1 "$1 --keep-shortcuts" ; they lead to the same file as before
  ${EndIf}
  again:
  DetailPrint "Removing the earlier Akron Code: $AkronOldDir"
  CopyFiles /SILENT "$AkronOldDir\Uninstall ${AKRON_NAME}.exe" "$PLUGINSDIR\old-uninstaller.exe"
  ClearErrors
  ${If} $AkronOldFor == "allusers"
    ExecShellWait "runas" "$PLUGINSDIR\old-uninstaller.exe" "$1 _?=$AkronOldDir"
  ${Else}
    ExecWait '"$PLUGINSDIR\old-uninstaller.exe" $1 _?=$AkronOldDir' $0
    DetailPrint "Its uninstaller ended with $0"
  ${EndIf}
  ${If} ${FileExists} "$AkronOldDir\Uninstall ${AKRON_NAME}.exe"
    ${If} $AkronOldFor == "allusers"
      MessageBox MB_OK|MB_ICONINFORMATION "The earlier ${AKRON_NAME} was installed for all users and is still there. You can remove it in Windows' settings, under Apps." /SD IDOK
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "The earlier ${AKRON_NAME} could not be removed. Close it, then try again. Nothing has been changed so far." /SD IDCANCEL IDRETRY again
      SetErrorLevel 2
      Abort "The earlier ${AKRON_NAME} could not be removed."
    ${EndIf}
  ${EndIf}
  done:
  Pop $1
  Pop $0
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ${If} ${Silent} ; no page, so nobody has called it yet
    Call AkronPlace
  ${EndIf}
  ${If} $AkronOldDir != ""
    ${If} $AkronOldFor == "currentuser" ; it quits by itself after it has started this setup
      Push "$AkronOldDir\${AKRON_NAME}.exe"
      Call AkronWait
    ${EndIf}
    !insertmacro CheckIfAppIsRunning "$AkronOldDir\${AKRON_NAME}.exe" "${AKRON_NAME}"
    Call AkronOldGoes
  ${EndIf}
  ${If} $UpdateMode = 1 ; the running Rust version has started this and quits: it gets the time to do so
    Push "$INSTDIR\${MAINBINARYNAME}.exe"
    Call AkronWait
  ${Else}
    !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${AKRON_NAME}"
  ${EndIf}
  Push "$INSTDIR\akron-node.exe"
  Call AkronWait
  !insertmacro CheckIfAppIsRunning "$INSTDIR\akron-node.exe" "${AKRON_NAME}"
  SetOutPath $INSTDIR
  ${If} $INSTDIR != "$LOCALAPPDATA\${AKRON_NAME}"
    RMDir "$LOCALAPPDATA\${AKRON_NAME}" ; Tauri's script made it before the place was known; only an empty folder goes
  ${EndIf}
  !insertmacro AkronOwnFoldersGo
!macroend

; Only beside the seal of the app, which no other program has: the folder may be one that the person has chosen.
!macro AkronOwnFoldersGo
  ${If} ${FileExists} "$INSTDIR\app.seal"
  ${AndIf} ${FileExists} "$INSTDIR\akron-node.exe"
    RMDir /r "$INSTDIR\app"
    RMDir /r "$INSTDIR\runtimes"
    RMDir /r "$INSTDIR\speech-engine"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${AKRON_NAME}"
  Push "$INSTDIR\akron-node.exe"
  Call un.AkronWait
  !insertmacro CheckIfAppIsRunning "$INSTDIR\akron-node.exe" "${AKRON_NAME}"
  !insertmacro AkronOwnFoldersGo
!macroend
