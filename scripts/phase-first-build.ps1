# Local unsigned candidate. Inputs are verified before extraction; no publishing.
param([string]$CacheDirectory=(Join-Path $env:LOCALAPPDATA 'PhaseSourceBuild/cache'),
      [string]$OutputDirectory=(Join-Path (Split-Path $PSScriptRoot) '.phase-build/first-install'))
$ErrorActionPreference='Stop'
function Invoke-Tool([string]$Command,[string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command exited with $LASTEXITCODE" }
}
$root=Split-Path $PSScriptRoot
$revision=(git -C $root rev-parse HEAD).Trim()
if ($revision -notmatch '^[a-f0-9]{40}$') {throw 'Expected committed source'}
$build=Join-Path ([IO.Path]::GetTempPath()) ('phase-src-'+[guid]::NewGuid().ToString('N').Substring(0,8))
New-Item $build,$CacheDirectory,$OutputDirectory -ItemType Directory -Force | Out-Null
Write-Host "Building $revision in $build"
$source=Join-Path $build 'source'
$runtime=Join-Path $build 'runtime'
$feed=Join-Path $build 'feed'
$inputDir=Join-Path $build 'inputs'
New-Item $source,$runtime,$feed,$inputDir -ItemType Directory | Out-Null
Invoke-Tool git @('-C',$root,'archive','--format=zip','-o',"$build/source.zip",$revision)
[IO.Compression.ZipFile]::ExtractToDirectory("$build/source.zip",$source)
$package=Get-Content "$source/package.json" -Raw | ConvertFrom-Json
$version=$package.version
if($version -notmatch '^\d+\.\d+\.\d+$'){throw 'Invalid version'}
$lock=Get-Content "$source/config/build-preparation/inputs.lock.json" -Raw | ConvertFrom-Json
$crt=Get-Content "$source/config/build-preparation/first-install-inputs.json" -Raw|ConvertFrom-Json
foreach($item in (@($lock.inputs)+@($crt))) {
  if($item.id -in '7zip','windows-signing-kits','ffmpeg-ffmpeg-win32-x64'){continue}
  $file=Join-Path $CacheDirectory $item.id
  $candidate=$file
  if(!(Test-Path -LiteralPath $file)){
    $candidate=$file+'.'+[guid]::NewGuid().ToString('N')+'.part'
    Invoke-Tool curl.exe @('--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--retry','3','--output',$candidate,$item.url)
  }
  $hash=(Get-FileHash $candidate -Algorithm $item.digest.algorithm).Hash.ToLowerInvariant()
  if($item.digest.encoding -eq 'base64'){$hash=[Convert]::ToBase64String([Convert]::FromHexString($hash))}
  if($hash -cne $item.digest.value){throw "Invalid input digest: $($item.id)"}
  if($candidate -ne $file){Move-Item -LiteralPath $candidate -Destination $file}
  if($item.scope -eq 'native-restore'){Copy-Item $file (Join-Path $feed ([uri]$item.url).Segments[-1])}
  elseif($item.id -in 'audify-win-x64-napi10','ffmpeg-ffmpeg-win32-x64.gz','ffmpeg-win32-x64.README','ffmpeg-win32-x64.LICENSE'){Copy-Item $file (Join-Path $inputDir $item.id)}
}
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE='false'
$env:DOTNET_CLI_HOME=Join-Path $build 'dotnet-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='false'
$env:DOTNET_NOLOGO='1'
$env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='1'
$env:NUGET_PACKAGES=Join-Path $build 'nuget'
$env:ELECTRON_SKIP_BINARY_DOWNLOAD='1'
$env:CI='true'
$env:DOTNET_ROOT=Join-Path $build 'sdk'
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $CacheDirectory 'dotnet-sdk-win-x64'),$env:DOTNET_ROOT)
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $CacheDirectory 'electron-win-x64'),$runtime)
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $CacheDirectory 'rcedit'),"$build/rcedit")
# Deploy the retail VC runtime beside Electron so clean systems can load the audio addon.
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $CacheDirectory $crt.id),"$build/vc-redist")
$crtDir=Join-Path "$build/vc-redist" $crt.directory
foreach($name in 'msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'){
  if(!(Test-Path -LiteralPath (Join-Path $crtDir $name))){throw "Missing retail CRT file: $name"}
}
Get-ChildItem -LiteralPath $crtDir -File -Filter '*.dll'|Copy-Item -Destination $runtime
New-Item "$build/nsis" -ItemType Directory|Out-Null
Invoke-Tool tar.exe @('-xf',(Join-Path $CacheDirectory 'nsis'),'-C',"$build/nsis")
$pnpmVersion=(& pnpm --version).Trim()
if($pnpmVersion -ne '11.25.0'){throw "Expected pnpm 11.25.0, found $pnpmVersion"}
foreach($mode in 'app','tools'){
  $dir=Join-Path $build $mode
  New-Item $dir -ItemType Directory|Out-Null
  Copy-Item "$source/package.json","$source/pnpm-lock.yaml","$source/pnpm-workspace.yaml","$source/.npmrc" $dir
  Push-Location $dir
  try {
    $flags=@('install','--frozen-lockfile','--ignore-pnpmfile','--ignore-scripts','--reporter=append-only')
    if($mode -eq 'app'){$flags+='--prod'}
    Invoke-Tool pnpm $flags
  } finally {Pop-Location}
}
$native=Join-Path $build 'native'
Copy-Item "$source/native" $native -Recurse
Copy-Item "$source/config/stage-6/Directory.Build.props","$source/config/stage-6/Directory.Build.targets" $native -Force
$nugetConfig=Join-Path $native 'nuget.offline.config'
$escapedFeed=[Security.SecurityElement]::Escape($feed)
$xml=[IO.File]::ReadAllText("$source/config/stage-6/nuget.offline.template.config").Replace(('$'+'{feed}'),$escapedFeed)
[IO.File]::WriteAllText($nugetConfig,$xml)
New-Item "$runtime/resources/bin" -ItemType Directory|Out-Null
Push-Location $source
try{
  foreach($helper in 'smtc-helper','app-audio-helper'){
    $project=(Get-ChildItem "$native/$helper/*.csproj").FullName
    Copy-Item "$source/docs/development/stage-6/$helper-packages.lock.json" "$native/$helper/packages.lock.json"
    Invoke-Tool "$env:DOTNET_ROOT/dotnet.exe" @('restore',$project,'--configfile',$nugetConfig,'--locked-mode','--runtime','win-x64')
    Invoke-Tool "$env:DOTNET_ROOT/dotnet.exe" @('publish',$project,'-c','Release','-r','win-x64','--self-contained','true','--no-restore','-o',"$build/published/$helper")
    Copy-Item "$build/published/$helper/$helper.exe" "$runtime/resources/bin/"
  }
} finally {Pop-Location}
Invoke-Tool node @("$source/scripts/phase-first-package.cjs",$build,$revision)
$icon=(Resolve-Path "$source/assets/phase/flow-01.ico").Path
$exe=Join-Path $runtime 'Phase Visualizer.exe'
Rename-Item -LiteralPath "$runtime/electron.exe" -NewName 'Phase Visualizer.exe'
$rcedit=(Get-ChildItem "$build/rcedit" -Recurse -Filter 'rcedit-x64.exe'|Select-Object -First 1).FullName
Invoke-Tool $rcedit @($exe,'--set-icon',$icon,'--set-version-string','ProductName','Phase Visualizer','--set-version-string','FileDescription','Phase Visualizer','--set-version-string','CompanyName','DMTRXEFMV','--set-product-version',$version,'--set-file-version',$version)
Invoke-Tool "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe" @('/nologo','/target:winexe','/optimize+','/reference:System.Windows.Forms.dll',"/win32icon:$icon","/out:$build\Phase Channel.exe",(Resolve-Path "$source/native/local-channel/Channel.cs").Path,(Resolve-Path "$source/native/local-channel/PublisherTrust.cs").Path)
$out=Join-Path ([IO.Path]::GetFullPath($OutputDirectory)) "Phase-Visualizer-$version-windows-x64-setup.exe"
Invoke-Tool "$build/nsis/nsis-bundle/windows/makensis.exe" @('/INPUTCHARSET','UTF8','/V2',"/DBUILD=$build","/DOUTPUT=$out","/DVERSION=$version","/DICON=$icon",(Resolve-Path "$source/native/local-channel/first-install.nsi").Path)
$receipt=[ordered]@{version=$version;commit=$revision;sha256=(Get-FileHash $out).Hash;file=$out;work=$build}
$receipt|ConvertTo-Json|Set-Content (Join-Path $OutputDirectory 'build-receipt.json')
Write-Host "Built $out ($($receipt.sha256))"
