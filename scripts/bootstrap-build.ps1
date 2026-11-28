param([switch]$RefreshLock)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskTools = Join-Path $taskRoot '.artifacts\tools'
$taskLock = Join-Path $PSScriptRoot 'build-tools.lock.json'
New-Item -ItemType Directory -Path $taskTools -Force | Out-Null

function Get-Download([string]$Url, [string]$Destination, [string]$Algorithm, [string]$Expected) {
  if ((Test-Path -LiteralPath $Destination) -and $Expected -and (Get-FileHash -LiteralPath $Destination -Algorithm $Algorithm).Hash -ne $Expected) {
    $taskResolved = [IO.Path]::GetFullPath($Destination)
    if (-not $taskResolved.StartsWith([IO.Path]::GetFullPath($taskTools) + [IO.Path]::DirectorySeparatorChar)) { throw 'Download is outside build-tools directory.' }
    Remove-Item -LiteralPath $taskResolved -Force
  }
  if (Test-Path -LiteralPath $Destination) { return }
  Write-Output ('Downloading ' + $Url)
  $taskPartial = $Destination + '.download'
  & curl.exe --http1.1 --location --fail --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 30 --max-time 600 --continue-at - --output $taskPartial $Url
  if ($LASTEXITCODE -ne 0) {
    Invoke-WebRequest -Uri $Url -OutFile $taskPartial -Resume -TimeoutSec 600
  }
  if ($Expected -and (Get-FileHash -LiteralPath $taskPartial -Algorithm $Algorithm).Hash -ne $Expected) { throw ('Checksum mismatch: ' + $Url) }
  Move-Item -LiteralPath $taskPartial -Destination $Destination -Force
}

if ($RefreshLock -or -not (Test-Path -LiteralPath $taskLock)) {
  $taskReleases = Invoke-RestMethod 'https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json'
  $taskSdk = $taskReleases.releases | ForEach-Object { $_.sdks } | Where-Object { $_.version -eq $taskReleases.'latest-sdk' } | Select-Object -First 1
  $taskSdkFile = $taskSdk.files | Where-Object { $_.rid -eq 'win-x64' -and $_.name.EndsWith('.zip') } | Select-Object -First 1
  if (-not $taskSdkFile) { throw 'No stable .NET 10 Windows x64 SDK archive found.' }
  $taskNode = (Invoke-RestMethod 'https://nodejs.org/dist/index.json') | Where-Object { $_.version -like 'v24.*' -and $_.lts } | Select-Object -First 1
  if (-not $taskNode) { throw 'No Node 24 LTS release found.' }
  $taskNodeName = 'node-' + $taskNode.version + '-win-x64.zip'
  $taskNodeSums = (Invoke-WebRequest ('https://nodejs.org/dist/' + $taskNode.version + '/SHASUMS256.txt')).Content
  $taskNodeHash = ($taskNodeSums -split '\r?\n' | Where-Object { $_.EndsWith('  ' + $taskNodeName) } | Select-Object -First 1) -split '\s+' | Select-Object -First 1
  if (-not $taskNodeHash) { throw 'No official Node checksum found.' }
  [ordered]@{
    sdk = @{ version=$taskSdk.version; url=$taskSdkFile.url; sha512=$taskSdkFile.hash }
    node = @{ version=$taskNode.version; url=('https://nodejs.org/dist/' + $taskNode.version + '/' + $taskNodeName); sha256=$taskNodeHash }
    inno = @{ version='6.7.3'; url='https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe'; sha256='9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732' }
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskLock -Encoding utf8
}
$taskVersions = Get-Content -LiteralPath $taskLock -Raw | ConvertFrom-Json
$taskSdkZip = Join-Path $taskTools ('dotnet-sdk-' + $taskVersions.sdk.version + '.zip')
$taskNodeZip = Join-Path $taskTools ('node-' + $taskVersions.node.version + '.zip')
$taskInnoExe = Join-Path $taskTools ('innosetup-' + $taskVersions.inno.version + '.exe')
$taskSystemSdk = Get-Command dotnet -ErrorAction SilentlyContinue
$taskHasSdk = $taskSystemSdk -and ((& $taskSystemSdk.Source --list-sdks) -match ('^' + [regex]::Escape($taskVersions.sdk.version) + ' '))
if (-not $taskHasSdk -and -not (Test-Path -LiteralPath (Join-Path $taskTools 'dotnet\dotnet.exe'))) {
  Get-Download $taskVersions.sdk.url $taskSdkZip SHA512 $taskVersions.sdk.sha512
  if ((Get-FileHash -LiteralPath $taskSdkZip -Algorithm SHA512).Hash -ne $taskVersions.sdk.sha512) { throw '.NET SDK checksum mismatch.' }
  Write-Output 'Extracting .NET SDK into the workspace.'
  Expand-Archive -LiteralPath $taskSdkZip -DestinationPath (Join-Path $taskTools 'dotnet') -Force
}
Get-Download $taskVersions.node.url $taskNodeZip SHA256 $taskVersions.node.sha256
if ((Get-FileHash -LiteralPath $taskNodeZip -Algorithm SHA256).Hash -ne $taskVersions.node.sha256) { throw 'Node checksum mismatch.' }
$taskNodeDir = Join-Path $taskTools ('node-' + $taskVersions.node.version + '-win-x64')
if (-not (Test-Path -LiteralPath (Join-Path $taskNodeDir 'node.exe'))) { Expand-Archive -LiteralPath $taskNodeZip -DestinationPath $taskTools -Force }
Get-Download $taskVersions.inno.url $taskInnoExe SHA256 $taskVersions.inno.sha256
if ((Get-AuthenticodeSignature -LiteralPath $taskInnoExe).Status -ne 'Valid') { throw 'Inno Setup Authenticode signature verification failed.' }
$taskInnoDir = Join-Path $taskTools 'inno'
if (-not (Test-Path -LiteralPath (Join-Path $taskInnoDir 'ISCC.exe'))) {
  $taskInstaller = Start-Process -FilePath $taskInnoExe -ArgumentList @('/PORTABLE=1','/CURRENTUSER','/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOICONS',('/DIR="' + $taskInnoDir + '"')) -WindowStyle Hidden -Wait -PassThru
  if ($taskInstaller.ExitCode -ne 0) { throw ('Inno portable extraction failed: ' + $taskInstaller.ExitCode) }
}
Write-Output ('Build tools ready: .NET ' + $taskVersions.sdk.version + ', Node ' + $taskVersions.node.version + ', Inno ' + $taskVersions.inno.version)
