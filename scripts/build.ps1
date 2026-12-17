param([switch]$SkipInstaller, [switch]$UseSystemTools)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskTools = Join-Path $taskRoot '.artifacts\tools'
$taskApp = Join-Path $taskRoot '.artifacts\app'
$taskVersions = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-tools.lock.json') -Raw | ConvertFrom-Json

# Optional code signing. Unset variables keep the previous unsigned behaviour, so
# development builds and installer QA are unaffected. See docs/RELEASE.md.
$taskSigning = [bool]($env:SEMANTIPATH_SIGN_PFX -or $env:SEMANTIPATH_SIGN_THUMBPRINT)
$taskSignTool = $null
if ($taskSigning) {
  $taskKitRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
  $taskSignTool = $null
  if (Test-Path -LiteralPath $taskKitRoot) {
    $taskSignTool = Get-ChildItem -LiteralPath $taskKitRoot -Directory | Sort-Object Name -Descending |
      ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
      Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  }
  if (-not $taskSignTool) {
    $taskCommand = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($taskCommand) { $taskSignTool = $taskCommand.Source }
  }
  if (-not $taskSignTool) { throw 'signtool.exe was not found. Install the Windows SDK, or unset SEMANTIPATH_SIGN_PFX and SEMANTIPATH_SIGN_THUMBPRINT.' }
  $taskTimestamp = if ($env:SEMANTIPATH_SIGN_TIMESTAMP_URL) { $env:SEMANTIPATH_SIGN_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }
  Write-Output ('Code signing enabled via ' + $taskSignTool)
}

function Invoke-Sign([string]$Path) {
  $arguments = @('sign', '/fd', 'SHA256')
  if ($env:SEMANTIPATH_SIGN_THUMBPRINT) {
    $arguments += @('/sha1', $env:SEMANTIPATH_SIGN_THUMBPRINT, '/s', $(if ($env:SEMANTIPATH_SIGN_STORE) { $env:SEMANTIPATH_SIGN_STORE } else { 'My' }))
    if ($env:SEMANTIPATH_SIGN_MACHINE_STORE -eq '1') { $arguments += '/sm' }
  } else {
    $arguments += @('/f', $env:SEMANTIPATH_SIGN_PFX)
    if ($env:SEMANTIPATH_SIGN_PASSWORD) { $arguments += @('/p', $env:SEMANTIPATH_SIGN_PASSWORD) }
  }
  # A timestamp keeps the signature valid after the certificate expires.
  $arguments += @('/tr', $taskTimestamp, '/td', 'SHA256', $Path)
  & $taskSignTool @arguments
  if ($LASTEXITCODE -ne 0) { throw "Code signing failed for $Path." }
  Write-Output ('Signed ' + $Path)
}
$taskDotnet = Join-Path $taskTools 'dotnet\dotnet.exe'
$taskUsingSystemDotnet = -not (Test-Path -LiteralPath $taskDotnet)
if ($taskUsingSystemDotnet) { $taskDotnet = (Get-Command dotnet -ErrorAction Stop).Source }
$env:DOTNET_CLI_HOME = Join-Path $taskRoot '.artifacts\dotnet-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
# The project targets net10.0. A system SDK on an older major version would fail
# late with a confusing restore error, so check it up front.
if ($taskUsingSystemDotnet) {
  $taskSdkVersion = (& $taskDotnet --version).Trim()
  if ($taskSdkVersion -notmatch '^(\d+)\.') { throw "Cannot read the dotnet SDK version from $taskDotnet." }
  if ([int]$Matches[1] -lt 10) {
    throw "System dotnet SDK $taskSdkVersion is too old; this project needs .NET 10 or newer. Run .\scripts\bootstrap-build.ps1 to install the pinned toolchain."
  }
}
$taskRunning = Get-Process -Name 'SemantiPath' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $taskApp 'SemantiPath.exe') }
if ($taskRunning) {
  throw 'The build output is running. Exit that app through its restore-and-exit action before rebuilding; the build never force-stops user processes.'
}
& $taskDotnet publish (Join-Path $taskRoot 'src\windows\SemantiPath.Windows.csproj') -c Release -o $taskApp --artifacts-path (Join-Path $taskRoot '.artifacts\dotnet-build') -v minimal
if ($LASTEXITCODE -ne 0) { throw 'Windows app publish failed.' }
# Sign before the installer is compiled so the shipped executable is already signed.
if ($taskSigning) { Invoke-Sign (Join-Path $taskApp 'SemantiPath.exe') }
New-Item -ItemType Directory -Path (Join-Path $taskApp 'runtime'),(Join-Path $taskApp 'app') -Force | Out-Null
$taskNode = Join-Path $taskTools ('node-' + $taskVersions.node.version + '-win-x64')
if ($UseSystemTools) {
  if (-not $SkipInstaller) { throw '-UseSystemTools is for development verification only; omit it for release installers.' }
  $taskNode = Split-Path -Parent (Get-Command node -ErrorAction Stop).Source
}
Copy-Item -LiteralPath (Join-Path $taskNode 'node.exe') -Destination (Join-Path $taskApp 'runtime\node.exe') -Force
if (Test-Path -LiteralPath (Join-Path $taskNode 'LICENSE')) { Copy-Item -LiteralPath (Join-Path $taskNode 'LICENSE') -Destination (Join-Path $taskApp 'runtime\LICENSE.node.txt') -Force }
$taskNotices = Join-Path $taskApp 'licenses\dotnet'
New-Item -ItemType Directory -Path $taskNotices -Force | Out-Null
Get-ChildItem -LiteralPath (Split-Path -Parent $taskDotnet) -File | Where-Object { $_.Name -like '*LICENSE*' -or $_.Name -like '*ThirdPartyNotices*' } |
  Copy-Item -Destination $taskNotices -Force
New-Item -ItemType Directory -Path (Join-Path $taskApp 'app\src') -Force | Out-Null
foreach ($taskPart in @('core','cli','mcp','adapters')) {
  Copy-Item -LiteralPath (Join-Path $taskRoot ('src\' + $taskPart)) -Destination (Join-Path $taskApp 'app\src') -Recurse -Force
}
Copy-Item -LiteralPath (Join-Path $taskRoot 'node_modules') -Destination (Join-Path $taskApp 'app') -Recurse -Force
# Ship runtime dependencies only: dependency test suites are not part of the app payload.
$taskShippedModules = Join-Path $taskApp 'app\node_modules'
Get-ChildItem -LiteralPath $taskShippedModules -Recurse -Directory -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -in @('test', 'tests', '__tests__', 'spec') } |
  Sort-Object -Property @{ Expression = { $_.FullName.Length }; Descending = $true } |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
Get-ChildItem -LiteralPath $taskShippedModules -Recurse -File -Force -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '\.(test|spec)\.(?:c|m)?js$|\.test-d\.[cm]?ts$|^(?:tests|test-core-js)\.js$' } |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
Copy-Item -LiteralPath (Join-Path $taskRoot 'package.json'),(Join-Path $taskRoot 'LICENSE') -Destination (Join-Path $taskApp 'app') -Force
$taskSeed = Join-Path $taskRoot '.artifacts\resource-seed'
& $taskDotnet build (Join-Path $taskRoot 'src\resource-seed\ResourceSeed.csproj') -c Release -o $taskSeed --artifacts-path (Join-Path $taskRoot '.artifacts\dotnet-build') -v minimal
if ($LASTEXITCODE -ne 0) { throw 'Resource seed compile failed.' }
Copy-Item -LiteralPath (Join-Path $taskSeed 'ResourceSeed.dll') -Destination $taskApp -Force
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\USER-GUIDE.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\USER-GUIDE.md') -Destination $taskApp -Force }
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\HOST-PAIRING.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\HOST-PAIRING.md') -Destination $taskApp -Force }
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\THIRD-PARTY.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\THIRD-PARTY.md') -Destination $taskApp -Force }
# The paired MCP clients launch .artifacts\app\app\src\mcp\server.js, not src/.
# A stale copy there silently runs old code, so verify every shipped JS file
# matches its source before declaring the build ready.
$taskStale = @()
foreach ($taskPart in @('core','cli','mcp','adapters')) {
  Get-ChildItem -LiteralPath (Join-Path $taskRoot ('src\' + $taskPart)) -Recurse -File -Include '*.js','*.mjs' | ForEach-Object {
    $taskShipped = Join-Path (Join-Path $taskApp 'app\src') $_.FullName.Substring((Join-Path $taskRoot 'src').Length + 1)
    if (-not (Test-Path -LiteralPath $taskShipped)) { $taskStale += "missing: $taskShipped"; return }
    $taskSourceHash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    $taskShippedHash = (Get-FileHash -LiteralPath $taskShipped -Algorithm SHA256).Hash
    if ($taskSourceHash -ne $taskShippedHash) { $taskStale += "stale: $taskShipped" }
  }
}
if ($taskStale.Count) { throw ("Shipped sources differ from src/:`n  " + ($taskStale -join "`n  ")) }
Write-Output ('Verified shipped sources match src/: ' + $taskApp + '\app\src')
if (-not $SkipInstaller) {
  & (Join-Path $taskTools 'inno\ISCC.exe') /Q ('/DAppSource=' + $taskApp) ('/DOutputDir=' + (Join-Path $taskRoot 'dist')) (Join-Path $taskRoot 'installer\SemantiPath.iss')
  if ($LASTEXITCODE -ne 0) { throw 'Installer compile failed.' }
  if ($taskSigning) {
    $taskVersion = (Get-Content -LiteralPath (Join-Path $taskRoot 'package.json') -Raw | ConvertFrom-Json).version
    $taskSetup = Join-Path (Join-Path $taskRoot 'dist') ('SemantiPath-' + $taskVersion + '-win-x64-setup.exe')
    if (-not (Test-Path -LiteralPath $taskSetup)) { throw "Expected installer not found: $taskSetup" }
    Invoke-Sign $taskSetup
  }
  # Hash after signing: the signature changes the file bytes.
  Get-ChildItem -LiteralPath (Join-Path $taskRoot 'dist') -Filter '*.exe' | Get-FileHash -Algorithm SHA256 |
    ForEach-Object { $_.Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($_.Path) } |
    Set-Content -LiteralPath (Join-Path $taskRoot 'dist\SHA256SUMS.txt') -Encoding ascii
}
Write-Output ('App ready: ' + $taskApp)
