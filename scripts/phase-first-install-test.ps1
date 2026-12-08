# Integration check for a disposable Windows VM. Never run on an existing user installation.
param([Parameter(Mandatory)][string]$Receipt)
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted'){throw 'Fresh hosted runner required'}
$r=Get-Content $Receipt -Raw|ConvertFrom-Json
$root=Join-Path $env:LOCALAPPDATA 'Programs/Phase Visualizer Local'
$profile=Join-Path $env:APPDATA 'Phase Visualizer Local'
$shortcut=Join-Path ([Environment]::GetFolderPath('Programs')) 'Phase Visualizer.lnk'
$reg='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PhaseVisualizerLocal'
foreach($p in $root,$profile,$shortcut,$reg,(Join-Path $env:APPDATA 'Phase Visualizer Preview')){
  if(Test-Path -LiteralPath $p){throw "Existing Phase state: $p"}
}
if((Get-FileHash $r.file).Hash -ne $r.sha256){throw 'Installer hash mismatch'}
function Run-Quiet([string]$File,[string[]]$Arguments){
  $p=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru
  if(!$p.WaitForExit(120000) -or $p.ExitCode){throw "Failed: $File $Arguments"}
}
$env:PATH="$env:SystemRoot\System32;$env:SystemRoot"
Write-Host "Fresh installation on $((Get-CimInstance Win32_OperatingSystem).Caption), $env:PROCESSOR_ARCHITECTURE"
Run-Quiet $r.file @('/S')
if((Get-Content "$root/active.txt" -Raw) -cne $r.version){throw 'Wrong first-launch version'}
if((Get-ItemProperty $reg).DisplayName -ne 'Phase Visualizer'){throw 'Missing Windows app registration'}
$shell=New-Object -ComObject WScript.Shell
$launcher=$shell.CreateShortcut($shortcut).TargetPath
if($launcher -ne (Join-Path $root 'Phase Channel.exe')){throw 'Wrong Start menu shortcut'}
$versionDir=Join-Path $root "versions/$($r.version)"
$exe=Join-Path $versionDir 'Phase Visualizer.exe'
if((Get-Item $exe).VersionInfo.ProductName -ne 'Phase Visualizer'){throw 'Incorrect Windows product name'}
if((Get-Item $r.file).VersionInfo.FileDescription -cne 'Установка Phase Visualizer'){throw 'Installer resource encoding mismatch'}
foreach($lib in 'msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'){
  if(!(Test-Path -LiteralPath (Join-Path $versionDir $lib))){throw "Missing bundled VC runtime: $lib"}
}
$resources=Join-Path $versionDir resources
$ff=Join-Path $resources 'app.asar.unpacked/node_modules/ffmpeg-static/ffmpeg.exe'
Run-Quiet $ff @('-hide_banner','-v','error','-f','lavfi','-i','color=size=64x64:duration=1','-frames:v','1','-f','null','NUL')
Run-Quiet "$resources/bin/app-audio-helper.exe" @('--list')
if(!(Test-Path "$resources/bin/smtc-helper.exe")){throw 'Missing metadata helper'}
$worker=Join-Path $resources 'app.asar.unpacked/src/main/loopback-helper.js'
if(!(Test-Path $worker)){throw 'Missing audio worker'}
# Load the native addon with the bundled Electron runtime, as the real capture worker does.
$probe=Join-Path $env:RUNNER_TEMP 'phase-audio-probe.cjs'
[IO.File]::WriteAllText($probe,"const audio=require(process.argv[2]);if(!audio.RtAudio)process.exit(2);")
$env:ELECTRON_RUN_AS_NODE='1'
try {Run-Quiet $exe @('"'+$probe+'"','"'+(Join-Path $resources 'app.asar.unpacked/node_modules/audify')+'"')}finally{Remove-Item Env:ELECTRON_RUN_AS_NODE}

Start-Process -FilePath $launcher
$timer=[Diagnostics.Stopwatch]::StartNew()
do{
  Start-Sleep -Milliseconds 400
  $ui=Get-Process -Name 'Phase Visualizer' -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $exe -and $_.MainWindowTitle -eq 'Phase Visualizer — Управление'}|Select-Object -First 1
} until($ui -or $timer.Elapsed.TotalSeconds -gt 75)
if(!$ui){throw 'Russian administration window did not open'}
if(!$ui.CloseMainWindow() -or !$ui.WaitForExit(20000)){throw 'Application did not close normally'}
$data=Join-Path $profile "profiles/$($r.version)"
if(!(Test-Path $data -PathType Container)){throw 'No first-run profile'}
# A second run of Setup and an uninstall must preserve an existing user preset.
$presets=Join-Path $data 'presets'
New-Item $presets -ItemType Directory -Force|Out-Null
$sample=Join-Path $presets 'installation-test.json'
[IO.File]::WriteAllText($sample,'{"name":"Тест установки"}')
$hash=(Get-FileHash $sample).Hash
Run-Quiet $r.file @('/S')
if((Get-FileHash $sample).Hash -ne $hash){throw 'Reinstall changed the user preset'}
Run-Quiet "$root/Uninstall.exe" @('/S')
# NSIS copies its uninstaller to TEMP and delegates to that second process.
$cleanup=[Diagnostics.Stopwatch]::StartNew()
do{
  $left=@($root,$reg,$shortcut | Where-Object {Test-Path -LiteralPath $_})
  if(!$left.Count){break}
  Start-Sleep -Milliseconds 500
}while($cleanup.Elapsed.TotalSeconds -lt 90)
if($left.Count){
  if(Test-Path -LiteralPath $root){Get-ChildItem -LiteralPath $root -Recurse -File | Select-Object -First 12 -ExpandProperty FullName}
  Get-Process -Name 'Phase*','Uninstall','Au_*' -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,Path | Out-Host
  throw "Uninstall left: $($left -join ', ')"
}
if((Get-FileHash $sample).Hash -ne $hash){throw 'Uninstall changed the user preset'}
Write-Host "PASS: clean install, first start, FFmpeg frame, native audio load, reinstall, uninstall and preset preservation."
