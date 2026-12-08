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
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Phase Visualizer Local" 0 done
  IfFileExists "$INSTDIR\active.txt" 0 done
  Delete "$SMPROGRAMS\Phase Visualizer.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal"
  RMDir /r "$INSTDIR\versions"
  RMDir /r "$INSTDIR\channel"
  Delete "$INSTDIR\Phase Channel.exe"
  Delete "$INSTDIR\staged.asar"
  Delete "$INSTDIR\channel.log"
  Delete "$INSTDIR\active.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  done:
SectionEnd
