param([switch]$SkipInstaller, [switch]$UseSystemTools)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskTools = Join-Path $taskRoot '.artifacts\tools'
$taskApp = Join-Path $taskRoot '.artifacts\app'
$taskVersions = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'build-tools.lock.json') -Raw | ConvertFrom-Json
$taskDotnet = Join-Path $taskTools 'dotnet\dotnet.exe'
if (-not (Test-Path -LiteralPath $taskDotnet)) { $taskDotnet = (Get-Command dotnet -ErrorAction Stop).Source }
$env:DOTNET_CLI_HOME = Join-Path $taskRoot '.artifacts\dotnet-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$taskRunning = Get-Process -Name 'SemantiPath' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $taskApp 'SemantiPath.exe') }
if ($taskRunning) {
  throw 'The build output is running. Exit that app through its restore-and-exit action before rebuilding; the build never force-stops user processes.'
}
& $taskDotnet publish (Join-Path $taskRoot 'src\windows\SemantiPath.Windows.csproj') -c Release -o $taskApp --artifacts-path (Join-Path $taskRoot '.artifacts\dotnet-build') -v minimal
if ($LASTEXITCODE -ne 0) { throw 'Windows app publish failed.' }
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
Copy-Item -LiteralPath (Join-Path $taskRoot 'package.json'),(Join-Path $taskRoot 'LICENSE') -Destination (Join-Path $taskApp 'app') -Force
& 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe' /nologo /target:library ('/out:' + (Join-Path $taskApp 'ResourceSeed.dll')) (Join-Path $taskRoot 'test\native\ResourceSeed.cs')
if ($LASTEXITCODE -ne 0) { throw 'Resource seed compile failed.' }
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\USER-GUIDE.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\USER-GUIDE.md') -Destination $taskApp -Force }
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\HOST-PAIRING.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\HOST-PAIRING.md') -Destination $taskApp -Force }
if (Test-Path -LiteralPath (Join-Path $taskRoot 'docs\THIRD-PARTY.md')) { Copy-Item -LiteralPath (Join-Path $taskRoot 'docs\THIRD-PARTY.md') -Destination $taskApp -Force }
if (-not $SkipInstaller) {
  & (Join-Path $taskTools 'inno\ISCC.exe') /Q ('/DAppSource=' + $taskApp) ('/DOutputDir=' + (Join-Path $taskRoot 'dist')) (Join-Path $taskRoot 'installer\SemantiPath.iss')
  if ($LASTEXITCODE -ne 0) { throw 'Installer compile failed.' }
  Get-ChildItem -LiteralPath (Join-Path $taskRoot 'dist') -Filter '*.exe' | Get-FileHash -Algorithm SHA256 |
    ForEach-Object { $_.Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($_.Path) } |
    Set-Content -LiteralPath (Join-Path $taskRoot 'dist\SHA256SUMS.txt') -Encoding ascii
}
Write-Output ('App ready: ' + $taskApp)
