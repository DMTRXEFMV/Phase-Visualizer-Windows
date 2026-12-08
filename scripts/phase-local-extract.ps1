param([Parameter(Mandatory=$true)][string]$BuildRoot)
$ErrorActionPreference='Stop'
$phaseProject=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$phaseBuild=[IO.Path]::GetFullPath($BuildRoot)
if(-not $phaseBuild.StartsWith((Join-Path $phaseProject '.phase-build')+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected build directory'}
$phaseInputs=Join-Path $phaseBuild 'inputs'
$phaseLock=Get-Content -LiteralPath (Join-Path $phaseProject 'config/build-preparation/inputs.lock.json') -Raw | ConvertFrom-Json
Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach($phasePair in @(@('electron-win-x64','electron'),@('dotnet-sdk-win-x64','dotnet'),@('rcedit','rcedit'))){
  $phaseInput=$phaseLock.inputs | Where-Object id -EQ $phasePair[0]
  $phaseArchive=Join-Path $phaseInputs $phaseInput.id
  $phaseActual=(Get-FileHash -LiteralPath $phaseArchive -Algorithm $phaseInput.digest.algorithm).Hash
  if($phaseActual -ine $phaseInput.digest.value){throw "Input hash mismatch: $($phaseInput.id)"}
  $phaseDestination=Join-Path $phaseBuild $phasePair[1]
  if($phasePair[0] -eq 'dotnet-sdk-win-x64'){
    $phaseDestination=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'PhaseVisualizerBuild/20261027-sdk'))
  }
  if(Test-Path -LiteralPath $phaseDestination){throw "Extraction directory already exists: $phaseDestination"}
  [IO.Directory]::CreateDirectory($phaseDestination) | Out-Null
  $phaseZip=[IO.Compression.ZipFile]::OpenRead($phaseArchive)
  try{
    foreach($phaseEntry in $phaseZip.Entries){
      if($phaseEntry.FullName -match '(^[/\\]|(^|[/\\])\.\.([/\\]|$)|:)' -or (($phaseEntry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000){throw 'Unexpected ZIP path/type'}
      $phaseTarget=[IO.Path]::GetFullPath((Join-Path $phaseDestination $phaseEntry.FullName))
      if(-not $phaseTarget.StartsWith($phaseDestination+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'ZIP path escapes destination'}
      if($phaseEntry.FullName.EndsWith('/')){[IO.Directory]::CreateDirectory($phaseTarget)|Out-Null;continue}
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($phaseTarget))|Out-Null
      [IO.Compression.ZipFileExtensions]::ExtractToFile($phaseEntry,$phaseTarget,$false)
    }
  }finally{$phaseZip.Dispose()}
  Write-Output "Extracted verified $($phaseInput.id)"
}
