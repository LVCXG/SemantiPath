param([string]$PreviousBuildRoot, [string]$ReportPath)

$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskQa = Join-Path $taskRoot ('.artifacts\installer-qa-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$taskInstall = Join-Path $taskQa 'installed app'
$taskNode = (Get-Command node -ErrorAction Stop).Source
$env:SEMANTIPATH_HOME = Join-Path $taskQa 'home'
$env:SEMANTIPATH_INSTANCE = 'installer-' + [guid]::NewGuid().ToString('N')
$env:SEMANTIPATH_APP = Join-Path $taskInstall 'SemantiPath.exe'
New-Item -ItemType Directory -Path $taskQa -Force | Out-Null

function Read-ProductionRegistry {
  $taskValues = [ordered]@{}
  foreach ($taskKey in @('Software\Classes\*\shell\SemantiPath','Software\Classes\Directory\shell\SemantiPath')) {
    $taskOpened = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($taskKey)
    try {
      if (-not $taskOpened) { $taskValues[$taskKey]=$null; continue }
      $taskEntry=[ordered]@{}
      foreach ($taskValue in $taskOpened.GetValueNames()) { $taskEntry[$taskValue]=$taskOpened.GetValue($taskValue) }
      $taskChild=$taskOpened.OpenSubKey('command')
      try { if($taskChild) { $taskEntry['command']=$taskChild.GetValue('') } } finally { if($taskChild){$taskChild.Dispose()} }
      $taskValues[$taskKey]=$taskEntry
    } finally { if($taskOpened){$taskOpened.Dispose()} }
  }
  $taskRun=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Run')
  try { $taskValues['autostart']=if($taskRun){$taskRun.GetValue('SemantiPath')}else{$null} } finally { if($taskRun){$taskRun.Dispose()} }
  return ConvertTo-Json -InputObject $taskValues -Depth 6 -Compress
}
function Run-Checked([string]$File,[string[]]$Arguments) {
  $taskProcess=Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -Wait -PassThru
  if($taskProcess.ExitCode -ne 0){throw ('Process failed: '+[IO.Path]::GetFileName($File)+' code '+$taskProcess.ExitCode)}
}
function Assert-DisplayRestored {
  $taskJournal=Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'display-recovery.json') -Raw | ConvertFrom-Json
  if(@($taskJournal.entries).Count -ne 0){throw 'The installer did not finish display recovery.'}
  if(Test-Path -LiteralPath (Join-Path $taskQa 'library\desktop.ini')){throw 'The fixture still has a display metadata file.'}
  if((Get-FileHash -LiteralPath (Join-Path $taskQa 'library\report.txt')).Hash -cne $taskOriginalHash){throw 'The fixture content changed.'}
}
$taskBefore=Read-ProductionRegistry
$taskVersion=(Get-Content -LiteralPath (Join-Path $taskRoot 'package.json') -Raw | ConvertFrom-Json).version
if (-not $ReportPath) { $ReportPath = Join-Path $taskRoot ('docs\installer-acceptance-' + $taskVersion + '.json') }
$taskSetup=Join-Path $taskQa ('SemantiPath-' + $taskVersion + '-QA-setup.exe')
$taskCompiler=Join-Path $taskRoot '.artifacts\tools\inno\ISCC.exe'
& $taskCompiler /Q /DQaInstall ('/DAppSource='+ (Join-Path $taskRoot '.artifacts\app')) ('/DOutputDir='+$taskQa) (Join-Path $taskRoot 'installer\SemantiPath.iss')
if($LASTEXITCODE -ne 0){throw 'QA installer compile failed.'}
$taskInitialSetup=$taskSetup
$taskInitialVersion=$taskVersion
if($PreviousBuildRoot){
  $taskPreviousRoot=(Resolve-Path -LiteralPath $PreviousBuildRoot).Path
  $taskInitialVersion=(Get-Content -LiteralPath (Join-Path $taskPreviousRoot 'package.json') -Raw | ConvertFrom-Json).version
  if([version]$taskInitialVersion -ge [version]$taskVersion){throw 'Expected an older build.'}
  $taskInitialSetup=Join-Path $taskQa ('SemantiPath-' + $taskInitialVersion + '-QA-setup.exe')
  & $taskCompiler /Q /DQaInstall ('/DAppSource='+ (Join-Path $taskPreviousRoot '.artifacts\app')) ('/DOutputDir='+$taskQa) (Join-Path $taskPreviousRoot 'installer\SemantiPath.iss')
  if($LASTEXITCODE -ne 0){throw 'Previous QA installer compile failed.'}
}
$taskArgs=@('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/SP-','/NOICONS','/TASKS=""',('/DIR="'+$taskInstall+'"'),('/LOG="'+(Join-Path $taskQa 'setup.log')+'"'))
$taskPassed=$false
try {
  Write-Output '[installer] Install with a separate QA identity and no menu or shortcut tasks'
  Run-Checked $taskInitialSetup $taskArgs
  if((Get-Item -LiteralPath $env:SEMANTIPATH_APP).VersionInfo.FileVersion -ne ($taskInitialVersion+'.0')){throw 'Unexpected initial app version.'}
  $env:PATH=Join-Path $env:SystemRoot 'System32'
  $env:DOTNET_ROOT=Join-Path $taskQa 'no-global-dotnet'
  & $taskNode (Join-Path $PSScriptRoot 'installer-client.mjs') seed $taskQa
  if($LASTEXITCODE -ne 0){throw 'Installed runtime verification failed.'}
  $taskOriginalHash=(Get-FileHash -LiteralPath (Join-Path $taskQa 'library\report.txt')).Hash
  $taskEndpoint=Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'endpoint.json') -Raw | ConvertFrom-Json
  $taskClr=(Get-Process -Id $taskEndpoint.pid).Modules | Where-Object ModuleName -eq 'coreclr.dll' | Select-Object -ExpandProperty FileName
  if(-not $taskClr.StartsWith($taskInstall,[StringComparison]::OrdinalIgnoreCase)){throw 'App did not load its bundled CLR.'}
  Write-Output '[installer] Upgrade must restore active labels and preserve IDs and data'
  Run-Checked $taskSetup $taskArgs
  if((Get-Item -LiteralPath $env:SEMANTIPATH_APP).VersionInfo.FileVersion -ne ($taskVersion+'.0')){throw 'Unexpected upgraded app version.'}
  Assert-DisplayRestored
  & $taskNode (Join-Path $PSScriptRoot 'installer-client.mjs') verify $taskQa
  if($LASTEXITCODE -ne 0){throw 'Upgrade verification failed.'}
  Write-Output '[installer] Uninstall must restore labels before deleting program files'
  Run-Checked (Join-Path $taskInstall 'unins000.exe') @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART')
  if(Test-Path -LiteralPath $env:SEMANTIPATH_APP){throw 'Uninstall left the app executable.'}
  Assert-DisplayRestored
  if((Read-ProductionRegistry) -cne $taskBefore){throw 'Production app registry values changed.'}
  $taskPassed=$true
  [ordered]@{testedAt=[DateTimeOffset]::UtcNow.ToString('O');passed=$true;fromVersion=$taskInitialVersion;toVersion=$taskVersion;bundledRuntime=$true;upgradeRestored=$true;upgradePreservedId=$true;uninstallRestored=$true;fileContentPreserved=$true;productionRegistryPreserved=$true;cleanVmTested=$false} |
    ConvertTo-Json | Set-Content -LiteralPath $ReportPath -Encoding utf8
  Write-Output '[installer] PASS'
} finally {
  if(-not $taskPassed) {
    $taskLog = Join-Path $taskQa 'setup.log'
    if(Test-Path -LiteralPath $taskLog) { Get-Content -LiteralPath $taskLog -Tail 15 }
    Write-Output ('QA evidence kept for diagnosis: '+$taskQa)
  }
  if(-not $taskPassed -and (Test-Path -LiteralPath $env:SEMANTIPATH_APP)) {
    Run-Checked $env:SEMANTIPATH_APP @('--shutdown')
    Write-Output ('QA install kept for diagnosis: '+$taskQa)
  }
  if($taskPassed) {
    $taskHome = Join-Path $taskRoot '.artifacts'
    $taskResolved = (Resolve-Path -LiteralPath $taskQa).Path
    $taskPrefix = (Resolve-Path -LiteralPath $taskHome).Path.TrimEnd('\') + '\'
    if(-not $taskResolved.StartsWith($taskPrefix,[StringComparison]::OrdinalIgnoreCase)){throw 'Refusing to clean outside this project .artifacts directory.'}
    $taskJournal = Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'display-recovery.json') -Raw | ConvertFrom-Json
    if(@($taskJournal.entries).Count -ne 0){throw 'Refusing to clean QA files while recovery records remain.'}
    Remove-Item -LiteralPath $taskResolved -Recurse -Force
  }
}
