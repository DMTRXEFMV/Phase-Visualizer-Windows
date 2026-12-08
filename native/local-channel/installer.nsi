Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
Name "Phase Visualizer"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Phase Visualizer Local"
SetCompressor zlib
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
  SetOutPath "$INSTDIR\versions\0.1.1"
  File /r "${BUILD}\runtime\*.*"
  SetOutPath "$INSTDIR"
  File "${BUILD}\Phase Channel.exe"
  SetOutPath "$INSTDIR\channel"
  File "${BUILD}\${TARGET}.asar"
  File "${BUILD}\release.sig"
  File "${BUILD}\release.txt"
  IfFileExists "$APPDATA\Phase Visualizer Preview\settings.json" 0 skipCopy
  MessageBox MB_YESNO "Перенести копию настроек и библиотеки из Phase Visualizer Preview?" /SD IDYES IDNO skipCopy
  FileOpen $0 "$INSTDIR\copy-preview" w
  FileClose $0
  skipCopy:
  FileOpen $0 "$INSTDIR\active.txt" w
  FileWrite $0 "0.1.1"
  FileClose $0
  already:
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Phase Visualizer.lnk" "$INSTDIR\Phase Channel.exe" "" "$INSTDIR\versions\0.1.1\Phase Visualizer.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "DisplayName" "Phase Visualizer"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "Publisher" "DMTRXEFMV"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Phase Visualizer Local" 0 done
  IfFileExists "$INSTDIR\active.txt" 0 done
  Delete "$SMPROGRAMS\Phase Visualizer.lnk"
  Delete "$SMPROGRAMS\Phase Visualizer Local.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal"
  RMDir /r "$INSTDIR\versions"
  RMDir /r "$INSTDIR\channel"
  Delete "$INSTDIR\Phase Channel.exe"
  Delete "$INSTDIR\active.txt"
  Delete "$INSTDIR\copy-preview"
  Delete "$INSTDIR\staged.asar"
  Delete "$INSTDIR\channel.log"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  done:
SectionEnd
