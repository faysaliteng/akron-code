; Akron Code as one file for Windows, without an installation (scripts/tauri/portable.js gives VERSION, LAYOUT, ICON and OUT).
; The first start unpacks the app into the person's temp folder; every later start of the same version only starts it.
; The app reads PORTABLE_EXECUTABLE_FILE and then offers the portable file as its update (electron/updater.js).
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
Name "Akron Code"
Caption "Akron Code ${VERSION}"
OutFile "${OUT}"
Icon "${ICON}"
SetCompressor /SOLID lzma
SetCompressorDictSize 64
AutoCloseWindow true
ShowInstDetails nevershow
XPStyle on
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Akron Code"
VIAddVersionKey "FileDescription" "Akron Code, portable"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AkronLogic"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
Page instfiles

Function run
  SetOutPath "$EXEDIR" ; the app must not hold its own folder as its working folder
  System::Call 'kernel32::SetEnvironmentVariableW(w "PORTABLE_EXECUTABLE_FILE", w "$EXEPATH")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "PORTABLE_EXECUTABLE_DIR", w "$EXEDIR")'
  ${GetParameters} $0
  Exec '"$INSTDIR\Akron Code.exe" $0'
FunctionEnd

Function .onInit
  StrCpy $INSTDIR "$TEMP\AkronCode-${VERSION}-portable"
  ; The windows of the app are drawn by Microsoft's WebView2, which is part of Windows 11 and of nearly every Windows 10.
  ReadRegStr $1 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${If} $1 == ""
    ReadRegStr $1 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  ${EndIf}
  ${If} $1 == ""
  ${OrIf} $1 == "0.0.0.0"
    MessageBox MB_YESNO|MB_ICONINFORMATION "Akron Code needs Microsoft Edge WebView2, and this computer does not have it yet.$\n$\nGet it from Microsoft now? Start Akron Code again afterwards." /SD IDNO IDNO +2
    ExecShell "open" "https://go.microsoft.com/fwlink/p/?LinkId=2124703"
    Quit
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\.whole"
  ${AndIf} ${FileExists} "$INSTDIR\Akron Code.exe"
    Call run
    Quit
  ${EndIf}
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  File /r "${LAYOUT}\*.*"
  FileOpen $2 "$INSTDIR\.whole" w ; written last: an unpacking that broke off is done again
  FileWrite $2 "${VERSION}"
  FileClose $2
  Call run
SectionEnd
