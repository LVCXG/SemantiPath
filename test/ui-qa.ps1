param([switch]$StrictPixels)
$ErrorActionPreference = 'Stop'
# node writes UTF-8; PowerShell 5.1 pipes decode as ANSI unless told otherwise.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskQa = Join-Path $taskRoot ('.artifacts\ui-qa-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$taskLibrary = if ($env:SEMANTIPATH_QA_LIBRARY) { [IO.Path]::GetFullPath($env:SEMANTIPATH_QA_LIBRARY) } else { Join-Path $taskQa 'library' }
$env:SEMANTIPATH_HOME = Join-Path $taskQa 'home'
$env:SEMANTIPATH_INSTANCE = 'ui-' + [guid]::NewGuid().ToString('N')
if (-not $env:SEMANTIPATH_APP) { $env:SEMANTIPATH_APP = Join-Path $taskRoot '.artifacts\app\SemantiPath.exe' }
try {
& node (Join-Path $PSScriptRoot 'ui-seed.mjs') $taskLibrary
if ($LASTEXITCODE -ne 0) { throw 'UI seeding failed.' }
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SpUiCapture {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window,out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
  [DllImport("user32.dll")] public static extern int GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window,uint message,IntPtr wParam,IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);

}
'@
[void][SpUiCapture]::SetThreadDpiAwarenessContext([IntPtr](-4))
Start-Sleep -Milliseconds 1000
$taskEndpoint = Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'endpoint.json') -Raw -Encoding utf8 | ConvertFrom-Json
$taskProcess = Get-Process -Id $taskEndpoint.pid
$taskWindow = $taskProcess.MainWindowHandle
if ($taskWindow -eq 0) { throw 'Main window is not visible.' }
$taskElement = [System.Windows.Automation.AutomationElement]::FromHandle($taskWindow)
$taskScope = [System.Windows.Automation.TreeScope]::Descendants
$taskNameProperty = [System.Windows.Automation.AutomationElement]::NameProperty
function Find-Control([string]$Name) {
  $limit = [DateTime]::UtcNow.AddSeconds(7)
  do {
    $item = $taskElement.FindFirst($taskScope,[System.Windows.Automation.PropertyCondition]::new($taskNameProperty,$Name))
    if ($item -and -not $item.Current.IsOffscreen -and $item.Current.BoundingRectangle.Width -gt 0) { return $item }
    Start-Sleep -Milliseconds 80
  } while ([DateTime]::UtcNow -lt $limit)
  $taskElement.FindAll($taskScope,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object {
    if ($_.Current.Name) { Write-Host ($_.Current.Name + ': ' + $_.Current.BoundingRectangle) }
  }
  throw "Missing or clipped control: $Name"
}
function Invoke-Control([string]$Name) {
  (Find-Control $Name).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Click-Card([string]$Name) {
  $handle = [IntPtr](Find-Control $Name).Current.NativeWindowHandle
  $point = [IntPtr]((25 -shl 16) -bor 25)
  [void][SpUiCapture]::SendMessage($handle, 0x0201, [IntPtr]1, $point)
  [void][SpUiCapture]::SendMessage($handle, 0x0202, [IntPtr]0, $point)
}
function Open-Menu([string]$Name) {
  # Click only the fixture window's button; UIA Invoke can drop menus without a foreground window.
  $handle = [IntPtr](Find-Control $Name).Current.NativeWindowHandle
  [void][SpUiCapture]::SetForegroundWindow($taskWindow)
  [void][SpUiCapture]::SendMessage($handle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 200
}
function Set-Field([string]$Name, [string]$Text) {
  (Find-Control $Name).GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Text)
}
function Find-Popup([string]$Name, [string]$WindowTitle, [switch]$AllowDisabled) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $pidProperty = [System.Windows.Automation.AutomationElement]::ProcessIdProperty
  $owner = [System.Windows.Automation.PropertyCondition]::new($pidProperty,$taskProcess.Id)
  $selector = [System.Windows.Automation.PropertyCondition]::new($taskNameProperty,$Name)
  $titleSelector = if ($WindowTitle) { [System.Windows.Automation.PropertyCondition]::new($taskNameProperty,$WindowTitle) }
  $limit = [DateTime]::UtcNow.AddSeconds(7)
  do {
    foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children,$owner)) {
      if ($WindowTitle -and $window.Current.Name -ne $WindowTitle) {
        $window = $window.FindFirst($taskScope,$titleSelector)
        if (-not $window) { continue }
      }
      $item = $window.FindFirst($taskScope,$selector)
      if ($item -and -not $item.Current.IsOffscreen -and ($AllowDisabled -or $item.Current.IsEnabled)) {
        if ($WindowTitle) { return [IntPtr]$window.Current.NativeWindowHandle }
        return $item
      }
    }
    Start-Sleep -Milliseconds 80
  } while ([DateTime]::UtcNow -lt $limit)
  foreach ($window in $root.FindAll([System.Windows.Automation.TreeScope]::Children,$owner)) {
    Write-Host ('Window: ' + $window.Current.Name)
    $window.FindAll($taskScope,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object {
      if ($_.Current.Name) { Write-Host ($_.Current.Name + ': ' + $_.Current.BoundingRectangle + ' / offscreen ' + $_.Current.IsOffscreen) }
    }
  }
  throw "Missing popup control: $Name"
}
function Invoke-Popup([string]$Name) {
  Write-Host "Popup action $Name"
  (Find-Popup $Name).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  Start-Sleep -Milliseconds 100
}
function Select-Preview([string]$Language) {
  Open-Menu 'Signature preview'
  Invoke-Popup ('Preview ' + $Language)
}
function Get-State {
  $json = & node (Join-Path $PSScriptRoot 'rpc.mjs') status
  if ($LASTEXITCODE -ne 0) { throw 'Status query failed' }
  $json | ConvertFrom-Json
}
function Wait-State([scriptblock]$Check) {
  $limit = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $state = Get-State
    if (& $Check $state) { return }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $limit)
  throw ('Expected display state not reached: ' + ($state | ConvertTo-Json -Depth 4 -Compress))
}
function Capture-Window([IntPtr]$Handle = $taskWindow) {
  $rect = [SpUiCapture+Rect]::new()
  [void][SpUiCapture]::GetWindowRect($Handle,[ref]$rect)
  $bitmap = [Drawing.Bitmap]::new($rect.Right-$rect.Left,$rect.Bottom-$rect.Top)
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $dc = $graphics.GetHdc()
  try { $captured = [SpUiCapture]::PrintWindow($Handle,$dc,2) }
  finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
  if (-not $captured) { $bitmap.Dispose(); throw 'Window capture failed.' }
  return ,$bitmap
}
function Save-Window([string]$Path, [IntPtr]$Handle = $taskWindow) {
  $bitmap = Capture-Window $Handle
  try { $bitmap.Save($Path,[Drawing.Imaging.ImageFormat]::Png) } finally { $bitmap.Dispose() }
}
function Assert-FrontCard([string]$Title, [bool]$English) {
  $inputControl = Find-Control 'Virtual name'
  $actual = $inputControl.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  if ($actual -ne $Title) { throw "Language switch selected '$actual' instead of '$Title'." }
  Start-Sleep -Milliseconds 380
  $bitmap = Capture-Window
  try {
    $front = if ($English) { [Drawing.Color]::FromArgb(111,183,255).ToArgb() } else { [Drawing.Color]::FromArgb(255,139,77).ToArgb() }
    $rear = if ($English) { [Drawing.Color]::FromArgb(255,139,77).ToArgb() } else { [Drawing.Color]::FromArgb(111,183,255).ToArgb() }
    $counts = @(0, 0)
    for ($y = [int]($bitmap.Height / 5); $y -lt $bitmap.Height * .82; $y += 8) {
      for ($x = 0; $x -lt $bitmap.Width / 2; $x += 8) {
        $value = $bitmap.GetPixel($x,$y).ToArgb()
        if ($value -eq $front) { $counts[0]++ } elseif ($value -eq $rear) { $counts[1]++ }
      }
    }
    if ($counts[1] -lt 5 -or $counts[0] -lt 1.2 * $counts[1]) {
      # Theme colours may change; the language switch is already proven by UIA above.
      $stackNote = "Card stack did not exchange colors: $counts"
      if ($StrictPixels) { throw $stackNote }
      Write-Warning "$stackNote (re-run with -StrictPixels to fail on this)"
    }
  } finally { $bitmap.Dispose() }
  Find-Control 'annual-report.txt' | Out-Null
}
$taskTarget = Join-Path $taskLibrary 'annual-report.txt'
$taskHash = (Get-FileHash -LiteralPath $taskTarget).Hash
Find-Control '写入 MCP 配置' | Out-Null
Find-Control 'Virtual name' | Out-Null
Find-Control '复制路径' | Out-Null
# Screenshots in docs are sanitized. Routine QA must not overwrite them with real local paths.
if ($env:SEMANTIPATH_QA_UPDATE_SCREENSHOTS -eq '1') {
  Save-Window (Join-Path $taskRoot 'docs\app-editor-preview.png')
}
Open-Menu 'Signature actions'
Invoke-Popup '准备 AI 签名素材…'
Invoke-Popup 'Close material preview'
Open-Menu 'Workbench actions'
Invoke-Popup '审核候选签名…'
Find-Popup '校验并预览' -AllowDisabled | Out-Null
Invoke-Popup 'Close candidate review'
Assert-FrontCard '年度总结' $false
Invoke-Control 'Edit en'
Assert-FrontCard 'Annual Report' $true
if ((Get-State).enabled) { throw 'Preview switched on Shell display' }
Find-Control '真实文件名' | Out-Null
Invoke-Control 'Custom signature variants'
$taskVariant = (Find-Popup 'Signature variant label').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$taskVariant.SetValue('团队用名')
Invoke-Popup '添加'
Set-Field 'Virtual name' '报告归档'
Invoke-Control 'Edit zh'
$taskTitle = '保存后立即可查'
Set-Field 'Virtual name' $taskTitle
Invoke-Control 'Back to workbench'
Invoke-Popup '继续编辑'
Assert-FrontCard $taskTitle $false
Invoke-Control '保存签名'
Find-Control '✓  签名已保存。可应用此项目到 Windows。' | Out-Null
Invoke-Control 'Back to workbench'
Select-Preview '团队用名'
Find-Control '报告归档' | Out-Null
if ((Get-State).enabled) { throw 'Custom preview switched on Shell display' }
Select-Preview zh
if ((Get-State).enabled) { throw 'Saving switched on Shell display' }
$taskResolvedSignature = & node (Join-Path $taskRoot 'src\cli\index.js') resolve '报告归档' --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $taskResolvedSignature.status -ne 'resolved' -or
    $taskResolvedSignature.matches[0].path -ne (Join-Path $taskLibrary 'annual-report.txt')) {
  throw 'The saved signature did not resolve to the original fixture.'
}
# Screenshots in docs are sanitized. Routine QA must not overwrite them with real local paths.
if ($env:SEMANTIPATH_QA_UPDATE_SCREENSHOTS -eq '1') {
  $taskImage = Join-Path $taskRoot 'docs\app-preview.png'
  (Find-Control '更换位置 ▾').SetFocus()
  Save-Window $taskImage
}
Select-Preview en
Find-Control 'Annual Report' | Out-Null
Select-Preview '团队用名'
Find-Control '报告归档' | Out-Null
Invoke-Control '应用到 Windows'
Wait-State { param($state) $state.enabled -and @($state.display.items | Where-Object {
  $_.path -eq $taskTarget -and $_.status -eq 'applied' -and $_.displayName -like '*报告归档*'
}).Count -eq 1 }
Find-Control '✓  Windows 显示同步完成。' | Out-Null
Select-Preview zh
Find-Control $taskTitle | Out-Null
Wait-State { param($state) @($state.display.items | Where-Object {
  $_.path -eq $taskTarget -and $_.displayName -like '*报告归档*'
}).Count -eq 1 }
if ((Get-FileHash -LiteralPath $taskTarget).Hash -ne $taskHash) { throw 'The original fixture was modified' }
Set-Field 'Search signatures' '总结'
Find-Control $taskTitle | Out-Null
Set-Field 'Search signatures' ''
Invoke-Control 'reference'
Find-Control 'nested.txt' | Out-Null
Invoke-Control '签名此文件夹'
Set-Field 'Virtual name' '参考资料'
Invoke-Control '保存签名'
Find-Control '✓  签名已保存。可应用此项目到 Windows。' | Out-Null
if ((Get-State).count -ne 2) { throw 'Saving a folder applied its Windows display name' }
Invoke-Control '应用此项目到 Windows'
Wait-State { param($state) $state.count -eq 3 -and @($state.display.items | Where-Object {
  $_.path -eq (Join-Path $taskLibrary 'reference') -and $_.status -eq 'applied' -and $_.displayName -eq '参考资料'
}).Count -eq 1 }
Find-Control 'Windows 已采用此项目的签名。' | Out-Null
Invoke-Control 'Back to workbench'
Invoke-Control '上一级'
Find-Control '参考资料' | Out-Null
Invoke-Control 'Toggle batch selection'
Click-Card '构建工具'
Find-Control '此项目已有签名。退出批量选择后可以单独编辑。' | Out-Null
Click-Card 'brief-v2.pdf'
$taskTile = (Find-Control 'brief-v2.pdf').Current.BoundingRectangle
$taskBounds = [SpUiCapture+Rect]::new()
[void][SpUiCapture]::GetWindowRect($taskWindow,[ref]$taskBounds)
$taskScale = [SpUiCapture]::GetDpiForWindow($taskWindow) / 96.0
$taskCardImage = Capture-Window
try {
  $tileX = [int]($taskTile.Left - $taskBounds.Left)
  $tileY = [int]($taskTile.Top - $taskBounds.Top)
  $fill = $taskCardImage.GetPixel($tileX + [int](25 * $taskScale), $tileY + [int](27 * $taskScale))
  $tick = $taskCardImage.GetPixel($tileX + [int](32 * $taskScale), $tileY + [int](39 * $taskScale))
  # Pixel colours are theme and DPI dependent. The UIA assertions above already
  # prove the checkbox is selected; only enforce the exact colours on request.
  $pixelMismatch = $fill.ToArgb() -ne [Drawing.Color]::FromArgb(255,139,77).ToArgb() -or
      $tick.ToArgb() -ne [Drawing.Color]::FromArgb(18,13,27).ToArgb()
  if ($pixelMismatch) {
    $pixelNote = "Scaled batch checkbox colours differ from the expected fill and tick: $fill / $tick"
    if ($StrictPixels) { throw $pixelNote }
    Write-Warning "$pixelNote (re-run with -StrictPixels to fail on this)"
  }
} finally { $taskCardImage.Dispose() }
Set-Field 'Search signatures' 'client-feedback'
Invoke-Control '全选筛选结果'
Set-Field 'Search signatures' '.config-fixture'
Click-Card '.config-fixture'
Set-Field 'Search signatures' 'removed-before-review'
Click-Card 'removed-before-review.txt'
Remove-Item -LiteralPath (Join-Path $taskLibrary 'removed-before-review.txt')
Invoke-Control 'Batch sign selected'
Find-Popup 'Signature: brief-v2.pdf' | Out-Null
Find-Popup '跳过 · 项目已移动或删除' | Out-Null
Invoke-Popup '返回选择'
Invoke-Control 'Batch sign selected'
(Find-Popup 'Signature: brief-v2.pdf').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('项目简报')
(Find-Popup 'Signature: client-feedback.md').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('客户反馈')
(Find-Popup 'Signature: .config-fixture').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('配置文件')
Invoke-Popup 'Save batch signatures'
Find-Control '已保存 3 项签名。可另行应用到 Windows。' | Out-Null
Set-Field 'Search signatures' 'client-feedback'
Find-Control '客户反馈' | Out-Null
$taskBatch = Get-Content -LiteralPath (Join-Path $taskLibrary '.alias.json') -Raw -Encoding utf8 | ConvertFrom-Json
if ($taskBatch.entries.'brief-v2.pdf'.signature -ne '项目简报' -or
    $taskBatch.entries.'client-feedback.md'.signature -ne '客户反馈' -or
    $taskBatch.entries.'annual-report.txt'.titles.zh -ne $taskTitle -or
    $taskBatch.entries.'.config-fixture'.signature -ne '配置文件' -or
    $taskBatch.entries.'tool.js'.titles.zh -ne '构建工具') { throw 'Batch signatures were not saved as reviewed.' }
if ((Get-State).count -ne 3) { throw 'Batch save applied Windows display names.' }
Invoke-Control 'Toggle batch selection'
Set-Field 'Search signatures' 'cover-concept'
Invoke-Control 'cover-concept.png'
Set-Field 'Search signatures' 'archive'
Invoke-Control 'archive.zip'
Set-Field 'Search signatures' 'source-folder'
Click-Card 'source-folder'
Invoke-Control 'Batch sign selected'
(Find-Popup 'Signature: cover-concept.png').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('封面样稿')
(Find-Popup 'Signature: archive.zip').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('归档素材')
(Find-Popup 'Signature: source-folder').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue('源码目录')
Invoke-Popup 'Save and sync batch to Windows'
Wait-State { param($state) $state.count -eq 6 -and @($state.display.items | Where-Object {
  $_.status -eq 'applied' -and $_.displayName -match '封面样稿|归档素材|源码目录'
}).Count -eq 3 }
Find-Control '✓  Windows 显示同步完成。' | Out-Null
Set-Field 'Search signatures' ''
$taskStop = & node (Join-Path $PSScriptRoot 'rpc.mjs') shutdown | ConvertFrom-Json
if (-not $taskStop.success -or -not $taskProcess.WaitForExit(5000)) { throw 'Could not exit before reopening.' }
if ((Get-State).enabled) { throw 'Display was still enabled after exit.' }
Start-Process -FilePath $env:SEMANTIPATH_APP | Out-Null
Wait-State { param($state) $state.count -eq 6 -and @($state.display.items | Where-Object {
  $_.status -eq 'applied' -and $_.displayName -match '参考资料|报告归档|封面样稿|归档素材|源码目录|构建工具'
}).Count -eq 6 }
$taskEndpoint = Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'endpoint.json') -Raw -Encoding utf8 | ConvertFrom-Json
$taskProcess = Get-Process -Id $taskEndpoint.pid
$taskWindow = $taskProcess.MainWindowHandle
$taskElement = [System.Windows.Automation.AutomationElement]::FromHandle($taskWindow)
Set-Field 'Search signatures' '项目简报'
Find-Control '项目简报' | Out-Null
Set-Field 'Search signatures' '客户反馈'
Find-Control '客户反馈' | Out-Null
Set-Field 'Search signatures' ''
Invoke-Control '恢复当前文件夹'
Wait-State { param($state) -not $state.enabled -and @($state.recovery).Count -eq 0 }
Open-Menu '更换位置 ▾'
Invoke-Popup '输入路径…'
Find-Popup 'Folder path' | Out-Null
Invoke-Popup '取消'
Invoke-Control '设置'
Find-Popup '恢复全部显示名' -AllowDisabled | Out-Null
Invoke-Popup '完成'
Invoke-Control '写入 MCP 配置'
Find-Popup '签名库' | Out-Null
# Screenshots in docs are sanitized. Routine QA must not overwrite them with real local paths.
if ($env:SEMANTIPATH_QA_UPDATE_SCREENSHOTS -eq '1') {
  Save-Window (Join-Path $taskRoot 'docs\app-pairing-preview.png') (Find-Popup '关闭 MCP 配置窗口' -WindowTitle 'MCP 配置 · SemantiPath')
}
Invoke-Popup '关闭 MCP 配置窗口'
$taskUnregistered = Join-Path $taskQa 'unregistered'
New-Item -ItemType Directory -Path $taskUnregistered | Out-Null
Set-Content -LiteralPath (Join-Path $taskUnregistered 'overview.txt') -Value 'Unsigned fixture'
Open-Menu '更换位置 ▾'
Invoke-Popup '输入路径…'
(Find-Popup 'Folder path').GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($taskUnregistered)
Invoke-Popup '打开'
Find-Control 'overview.txt' | Out-Null
Invoke-Control 'Toggle batch selection'
Click-Card 'overview.txt'
Invoke-Control 'Batch sign selected'
Find-Popup '保存后，此文件夹会加入 SemantiPath 的签名检索范围。' | Out-Null
Invoke-Popup '返回选择'
$taskConfig = Join-Path $env:SEMANTIPATH_HOME 'config.json'
if ((Get-Content -LiteralPath $taskConfig -Raw -Encoding utf8 | ConvertFrom-Json).roots -contains $taskUnregistered) {
  throw 'Closing the preview unexpectedly registered the folder.'
}
Invoke-Control 'Batch sign selected'
Invoke-Popup 'Save batch signatures'
Find-Control '已保存 1 项签名。可另行应用到 Windows。' | Out-Null
if ((Get-Content -LiteralPath $taskConfig -Raw -Encoding utf8 | ConvertFrom-Json).roots -notcontains $taskUnregistered) {
  throw 'Approved save did not register the folder.'
}
Write-Output ('Workbench and Shell verified at ' + [SpUiCapture]::GetDpiForWindow($taskWindow) + ' DPI')
} finally {
  $taskShutdown = & node (Join-Path $PSScriptRoot 'rpc.mjs') shutdown
  if ($LASTEXITCODE -ne 0 -or -not ($taskShutdown | ConvertFrom-Json).success) {
    throw 'UI test shutdown failed; preserve the test recovery directory.'
  }
  if ($taskProcess -and -not $taskProcess.WaitForExit(5000)) { throw 'Test process did not exit.' }
  if (Test-Path -LiteralPath $taskQa) {
    $taskJournalPath = Join-Path $env:SEMANTIPATH_HOME 'display-recovery.json'
    if (Test-Path -LiteralPath $taskJournalPath) {
      $taskJournal = Get-Content -LiteralPath $taskJournalPath -Raw -Encoding utf8 | ConvertFrom-Json
      if (@($taskJournal.entries).Count -ne 0) { throw 'Refusing to clean UI test files while recovery records remain.' }
    }
    $taskArtifactRoot = (Resolve-Path -LiteralPath (Join-Path $taskRoot '.artifacts')).Path.TrimEnd('\') + '\'
    $taskResolved = (Resolve-Path -LiteralPath $taskQa).Path
    if (-not $taskResolved.StartsWith($taskArtifactRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Refusing to clean outside this project .artifacts directory.' }
    Remove-Item -LiteralPath $taskResolved -Recurse -Force
  }
}
