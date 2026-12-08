# Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
$ErrorActionPreference='Stop'
$b=Join-Path (Split-Path $PSScriptRoot) '.phase-build/hal'
$q=(Resolve-Path ([IO.File]::ReadAllText("$b/lastqa.txt"))).Path
if([IO.Path]::GetDirectoryName($q) -ne [IO.Path]::GetTempPath().TrimEnd('\') -or [IO.Path]::GetFileName($q) -notmatch '^phase-qa-[a-f0-9]{8}$'){throw 'Not a QA installation'}
$slot=[IO.File]::ReadAllText("$q/active.txt")
if(!$slot.StartsWith('0.1.2-')){throw 'Acceptance must pass first'}
$src=Join-Path $q 'channel'
$tool=Join-Path $q 'Phase Channel.exe'
$exe=Join-Path $q "versions/$slot/Phase Visualizer.exe"
$settings=Join-Path $env:APPDATA "Phase Visualizer Local/profiles/$slot/settings.json"
$originalScene=(Get-Content $settings -Raw | ConvertFrom-Json).layers | ConvertTo-Json -Depth 100
function RequireExit([string]$op,[int]$code){
 $proc=Start-Process -FilePath $tool -ArgumentList $op -Wait -PassThru -WindowStyle Hidden -RedirectStandardOutput "$q/cmd.out" -RedirectStandardError "$q/cmd.err"
 if($proc.ExitCode -ne $code){throw "$op exit $($proc.ExitCode): $([IO.File]::ReadAllText("$q/cmd.err"))"}
}
$provider=[Security.Cryptography.CspParameters]::new(24)
$provider.KeyContainerName='DMTRXEFMV-Phase-Local-Test-Channel-v1'
$provider.Flags=[Security.Cryptography.CspProviderFlags]::UseExistingKey
$rsa=[Security.Cryptography.RSACryptoServiceProvider]::new($provider)
try{
 $f=Get-Item "$b/qa-early-exit.asar"
 $fields=@('Phase Visualizer Local','phase-win-x64-electron43-r16','0.1.3',(Get-FileHash $f.FullName).Hash,$f.Length,[DateTime]::UtcNow.AddDays(1).ToString('yyyy-MM-dd'),'Disposable recovery test.')
 $raw=[Text.Encoding]::UTF8.GetBytes(($fields -join "`n")+"`n")
 $sig=$rsa.SignData($raw,'SHA256')
 [IO.File]::WriteAllBytes("$src/release.txt",$raw)
 [IO.File]::WriteAllBytes("$src/release.sig",[byte[]]::new($sig.Length))
 RequireExit check 1
 [IO.File]::WriteAllBytes("$src/release.sig",$sig)
 [IO.File]::WriteAllBytes("$src/0.1.3.asar",[byte[]]::new(1024))
 RequireExit stage 1
 Copy-Item -LiteralPath $f.FullName -Destination "$src/0.1.3.asar" -Force
 RequireExit stage 0
 $app=Get-Process 'Phase Visualizer' | Where-Object {$_.Path -eq $exe -and $_.MainWindowHandle -ne 0} | Select-Object -First 1
 if(!$app){throw 'QA version B is not running'}
 $start=[Diagnostics.ProcessStartInfo]::new($tool,("apply "+$app.Id))
 $start.UseShellExecute=$false
 $start.CreateNoWindow=$true
 $start.RedirectStandardOutput=$true
 $super=[Diagnostics.Process]::Start($start)
 $ready=$super.StandardOutput.ReadLineAsync()
 if(!$ready.Wait(35000) -or $ready.Result -ne 'READY'){throw 'Helper did not prepare rollback test'}
 if(!$app.CloseMainWindow()){throw 'Could not close the QA control window'}
 if(!$super.WaitForExit(90000) -or $super.ExitCode -ne 1){throw 'Broken candidate unexpectedly succeeded'}
 if([IO.File]::ReadAllText("$q/active.txt") -ne $slot){throw 'Lost active slot'}
 $restored=$false
 for($i=0;$i -lt 80;$i++){if(Get-Process 'Phase Visualizer' -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $exe -and $_.MainWindowHandle -ne 0}){$restored=$true;break};Start-Sleep -Milliseconds 250}
 if(!$restored){throw 'Prior window did not reopen'}
 $after=(Get-Content $settings -Raw | ConvertFrom-Json).layers | ConvertTo-Json -Depth 100
 if($originalScene -cne $after){throw 'Scene changed during rollback'}
 [pscustomobject]@{foreignSignatureRejected=$true;truncatedPayloadRejected=$true;failedCandidate='0.1.3';restoredWindow='0.1.2';matchingLayers=$true} | ConvertTo-Json | Set-Content "$q/results/recovery.json"
 Get-Content "$q/results/recovery.json"
}finally{
 $rsa.Dispose()
 Copy-Item -LiteralPath "$b/release.txt","$b/release.sig" -Destination $src -Force
}

