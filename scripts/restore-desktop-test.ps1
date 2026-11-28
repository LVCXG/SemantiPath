$ErrorActionPreference = 'Stop'
$taskDesktop = [Environment]::GetFolderPath('DesktopDirectory')
$taskCurrent = Join-Path $taskDesktop '.alias.json'
$taskBackup = Join-Path $taskDesktop '.alias.json.v0-backup'
$taskOriginal = Get-Content -LiteralPath $taskBackup -Raw | ConvertFrom-Json -AsHashtable
$taskLive = Get-Content -LiteralPath $taskCurrent -Raw | ConvertFrom-Json -AsHashtable
$taskExtra = @($taskLive.entries.Keys | Where-Object { -not $taskOriginal.entries.ContainsKey($_) })
if (@($taskExtra | Where-Object { $_ -ne 'SemantiPathAcceptance_c8fda093' }).Count -gt 0) { throw 'Unrelated entries were added; preserving current file.' }
foreach ($taskName in $taskOriginal.entries.Keys) {
  foreach ($taskField in $taskOriginal.entries[$taskName].Keys) {
    if ($taskField -in @('identity','id')) { continue }
    $taskBefore = ConvertTo-Json -InputObject $taskOriginal.entries[$taskName][$taskField] -Depth 20 -Compress
    $taskAfter = ConvertTo-Json -InputObject $taskLive.entries[$taskName][$taskField] -Depth 20 -Compress
    if ($taskBefore -cne $taskAfter) { throw ('Unrelated changes in ' + $taskName + '/' + $taskField + '; preserving current file.') }
  }
}
$taskAttributes = [IO.File]::GetAttributes($taskCurrent)
[IO.File]::SetAttributes($taskCurrent, $taskAttributes -band (-bnot [IO.FileAttributes]::Hidden))
try { [IO.File]::WriteAllBytes($taskCurrent, [IO.File]::ReadAllBytes($taskBackup)) }
finally { [IO.File]::SetAttributes($taskCurrent, $taskAttributes) }
if ((Get-FileHash -LiteralPath $taskCurrent).Hash -ne (Get-FileHash -LiteralPath $taskBackup).Hash) { throw 'Restored manifest checksum mismatch.' }
$taskEvidence = Join-Path $PSScriptRoot '..\docs\desktop-manifest-restoration.json'
[ordered]@{
  restored = $true
  originalRecordCount = $taskOriginal.entries.Count
  restoredSha256 = (Get-FileHash -LiteralPath $taskCurrent).Hash.ToLowerInvariant()
  desktopTestObjectsRemaining = @(Get-ChildItem -LiteralPath $taskDesktop -Filter 'SemantiPathAcceptance_*' -Force).Count
} | ConvertTo-Json | Set-Content -LiteralPath $taskEvidence -Encoding utf8
if ([IO.Path]::GetFullPath($taskBackup) -ne [IO.Path]::Combine($taskDesktop,'.alias.json.v0-backup')) { throw 'Unexpected backup cleanup path.' }
Remove-Item -LiteralPath $taskBackup -Force
Write-Output 'Original desktop manifest restored byte-for-byte; test entry and generated migration backup removed.'
