Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
Name "Phase Visualizer"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Phase Visualizer Local"
SetCompressor zlib
!define MUI_ICON "${ICON}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Phase Visualizer"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "DMTRXEFMV"
VIAddVersionKey "FileDescription" "Установка Phase Visualizer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "DMTRXEFMV and contributors"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Section
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Phase Visualizer Local"
  IfFileExists "$INSTDIR\active.txt" already
  SetOutPath "$INSTDIR\versions\${VERSION}"
  File /r "${BUILD}\runtime\*.*"
  SetOutPath "$INSTDIR"
  File "${BUILD}\Phase Channel.exe"
  CreateDirectory "$INSTDIR\channel"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Phase Visualizer.lnk" "$INSTDIR\Phase Channel.exe" "" "$INSTDIR\versions\${VERSION}\Phase Visualizer.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "DisplayName" "Phase Visualizer"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "Publisher" "DMTRXEFMV"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  IfErrors failed
  FileOpen $0 "$INSTDIR\active.tmp" w
  IfErrors failed
  FileWrite $0 "${VERSION}"
  FileClose $0
  Rename "$INSTDIR\active.tmp" "$INSTDIR\active.txt"
  IfErrors failed
  Goto done
  already:
    MessageBox MB_OK "Phase Visualizer уже установлен. Откройте раздел «Информация», чтобы проверить обновления." /SD IDOK
    Goto done
  failed:
    SetErrorLevel 1
    Abort "Установку завершить не удалось."
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ; Setup always installs in this per-user directory. The temporary NSIS
  ; uninstaller may receive a short or redirected spelling of the same path.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Phase Visualizer Local"
  IfFileExists "$INSTDIR\active.txt" 0 done
  SetOutPath "$TEMP"
  ; Electron workers and virus scanners can briefly keep installed files open.
  StrCpy $0 0
  retry_files:
  ClearErrors
  RMDir /r "$INSTDIR\versions"
  IfFileExists "$INSTDIR\versions\*.*" wait_files
  Goto files_removed
  wait_files:
    IntOp $0 $0 + 1
    IntCmp $0 30 in_use 0 in_use
    Sleep 1000
    Goto retry_files
  in_use:
    SetErrorLevel 1
    Abort "Закройте Phase Visualizer и повторите удаление."
  files_removed:
  RMDir /r "$INSTDIR\channel"
  Delete "$INSTDIR\Phase Channel.exe"
  Delete "$INSTDIR\staged.asar"
  Delete "$INSTDIR\channel.log"
  Delete "$INSTDIR\active.txt"
  Delete "$SMPROGRAMS\Phase Visualizer.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  done:
SectionEnd
