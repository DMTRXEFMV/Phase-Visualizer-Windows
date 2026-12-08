# Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$b=Join-Path $root '.phase-build/hal'
$q=Join-Path ([IO.Path]::GetTempPath()) ('phase-qa-'+[guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $q | Out-Null
$slot='0.1.1-'+[guid]::NewGuid().ToString('N')
$v=Join-Path $q "versions/$slot"
New-Item -Type Directory -Path "$q/versions","$q/channel" | Out-Null
Copy-Item -LiteralPath "$b/runtime" -Destination $v -Recurse
Copy-Item -LiteralPath "$b/qa.asar" -Destination "$v/resources/app.asar" -Force
Copy-Item -LiteralPath "$b/Phase Channel.exe" -Destination $q
Copy-Item -LiteralPath "$b/release.txt","$b/release.sig","$b/0.1.2.asar" -Destination "$q/channel"
[IO.File]::WriteAllText("$q/active.txt",$slot)
New-Item -ItemType File -Path "$q/copy-preview" | Out-Null
[IO.File]::WriteAllText("$b/lastqa.txt",$q)
Start-Process -FilePath "$q/Phase Channel.exe" -WindowStyle Hidden
$timer=[Diagnostics.Stopwatch]::StartNew()
while($timer.Elapsed.TotalSeconds -lt 150){
 if(Test-Path "$q/results/error.json"){throw [IO.File]::ReadAllText("$q/results/error.json")}
 $active=[IO.File]::ReadAllText("$q/active.txt").Trim()
 if($active.StartsWith('0.1.2-')){break}
 Start-Sleep -Milliseconds 500
}
if(!$active.StartsWith('0.1.2-')){throw "Update did not commit: $q"}
$profiles=Join-Path $env:APPDATA 'Phase Visualizer Local/profiles'
$a=Get-Content -LiteralPath "$profiles/$slot/settings.json" -Raw | ConvertFrom-Json
$new=Get-Content -LiteralPath "$profiles/$active/settings.json" -Raw | ConvertFrom-Json
foreach($field in @('layers','scenes')){
 if((ConvertTo-Json $a.$field -Depth 100 -Compress) -cne (ConvertTo-Json $new.$field -Depth 100 -Compress)){throw "Lost $field"}
}
if($new.layers.Count -ne 5 -or $new.layers[3].settings.custom.params.phase_hal_core.uGain -ne 0.76){throw 'Lost custom core'}
$presets=0
foreach($f in Get-ChildItem -LiteralPath "$profiles/$slot/presets" -File -Recurse){
 $rel=[IO.Path]::GetRelativePath("$profiles/$slot",$f.FullName)
 if((Get-FileHash $f.FullName).Hash -ne (Get-FileHash (Join-Path "$profiles/$active" $rel)).Hash){throw 'Library changed'}
 $presets++
}
$result=Get-Content "$q/results/before-update.json" -Raw | ConvertFrom-Json
[pscustomobject]@{A='0.1.1';B='0.1.2';matchingScenes=$a.scenes.Count;matchingPresetFiles=$presets;coreGain=0.76;floating=$result.floating;compiledShaders=$result.shaders.Count;exportBytes=$result.exportBytes;initialLayerCount=$result.oldLayers} | ConvertTo-Json | Set-Content "$q/results/accepted.json"
Get-Content "$q/results/accepted.json"

