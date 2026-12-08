# Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
param([switch]$Acceptance,[ValidatePattern('^\d{1,4}\.\d{1,4}\.\d{1,4}$')][string]$TargetVersion='1.1.2')
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
$build=Join-Path $root '.phase-build/hal'
$nsis=Join-Path $build 'nsis-bundle/windows/makensis.exe'
if(!(Test-Path $nsis)){throw 'Prepare the SHA256-pinned NSIS archive specified in config/build-preparation/inputs.lock.json.'}
$nodeArgs=@((Join-Path $PSScriptRoot 'phase-channel-pack.cjs'))
if([version]$TargetVersion -le [version]'0.1.1'){throw 'Target must be newer than the bootstrap.'}
$nodeArgs+='--target='+$TargetVersion
if($Acceptance){$nodeArgs+='--qa'}
& node @nodeArgs
if($LASTEXITCODE){throw 'ASAR packaging failed'}
$provider=[Security.Cryptography.CspParameters]::new(24)
$provider.KeyContainerName='DMTRXEFMV-Phase-Local-Test-Channel-v1'
$provider.Flags=[Security.Cryptography.CspProviderFlags]::UseNonExportableKey
$rsa=[Security.Cryptography.RSACryptoServiceProvider]::new(3072,$provider)
try{
 $xml=$rsa.ToXmlString($false)
 $source='internal static class LocalTrust { public const string Id="R17"; public const string PublicXml="'+$xml+'"; }'
 [IO.File]::WriteAllText((Join-Path $build 'LocalTrust.cs'),$source)
 $output=Join-Path $build 'Phase Channel.exe'
 & "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:winexe /optimize+ /reference:System.Windows.Forms.dll "/out:$output" (Join-Path $root 'native/local-channel/Channel.cs') (Join-Path $build 'LocalTrust.cs')
 if($LASTEXITCODE){throw 'Launcher compile failed'}
 $payload=Get-Item (Join-Path $build ($TargetVersion+'.asar'))
 $expires=[DateTime]::UtcNow.AddDays(90).ToString('yyyy-MM-dd')
 $fields=@('Phase Visualizer Local','phase-win-x64-electron43-r16',$TargetVersion,(Get-FileHash $payload.FullName).Hash,$payload.Length,$expires,'Проверка обновлений из GitHub Releases. Подписанные пакеты приложения, сохранение сцен и восстановление после сбоя.')
 $raw=[Text.Encoding]::UTF8.GetBytes(($fields -join "`n")+"`n")
 [IO.File]::WriteAllBytes((Join-Path $build 'release.txt'),$raw)
 [IO.File]::WriteAllBytes((Join-Path $build 'release.sig'),$rsa.SignData($raw,'SHA256'))
}finally{$rsa.Dispose()}
$output=Join-Path $build 'Phase-Visualizer-Local-Setup.exe'
$short=Join-Path ([IO.Path]::GetTempPath()) ('ph-'+[guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $short | Out-Null
foreach($name in @('runtime','Phase Channel.exe',($TargetVersion+'.asar'),'release.sig','release.txt')){
 Copy-Item -LiteralPath (Join-Path $build $name) -Destination $short -Recurse
}
& $nsis /V2 "/DBUILD=$short" "/DOUTPUT=$output" "/DTARGET=$TargetVersion" (Join-Path $root 'native/local-channel/installer.nsi')
if($LASTEXITCODE){throw 'NSIS failed'}
$resolved=(Resolve-Path -LiteralPath $short).Path
if([IO.Path]::GetDirectoryName($resolved) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and [IO.Path]::GetFileName($resolved) -match '^ph-[a-f0-9]{8}$'){
 Remove-Item -LiteralPath $resolved -Recurse -Force
}
Get-FileHash $output

