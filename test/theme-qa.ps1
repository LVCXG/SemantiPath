param([switch]$KeepArtifacts, [string]$PickerScreenshot)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$taskRoot = Split-Path -Parent $PSScriptRoot
$taskQa = Join-Path $taskRoot ('.artifacts\theme-qa-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$env:SEMANTIPATH_HOME = Join-Path $taskQa 'home'
$env:SEMANTIPATH_INSTANCE = 'theme-' + [guid]::NewGuid().ToString('N')
$env:SEMANTIPATH_UI_THEME = ''
if (-not $env:SEMANTIPATH_APP) { $env:SEMANTIPATH_APP = Join-Path $taskRoot '.artifacts\app\SemantiPath.exe' }

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SpThemeQa {
  public delegate bool EnumProc(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr param);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr window);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
  public static IntPtr FindWindow(int pid, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, param) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != (uint)pid) return true;
      if (GetWindowTextLength(window) == 0) return true;
      var text = new StringBuilder(512);
      GetWindowText(window, text, 512);
      if (text.ToString() == title) { found = window; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
[void][SpThemeQa]::SetThreadDpiAwarenessContext([IntPtr](-4))

$taskProcess = $null
try {
  New-Item -ItemType Directory -Path $env:SEMANTIPATH_HOME -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'tray.json') -Encoding ascii `
    -Value '{"uiTheme":"graphite","reduceMotion":false}'
  & node (Join-Path $PSScriptRoot 'ui-seed.mjs') (Join-Path $taskQa 'library') | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'UI seed failed.' }
  $endpointPath = Join-Path $env:SEMANTIPATH_HOME 'endpoint.json'
  $limit = [DateTime]::UtcNow.AddSeconds(15)
  while (-not (Test-Path -LiteralPath $endpointPath) -and [DateTime]::UtcNow -lt $limit) { Start-Sleep -Milliseconds 120 }
  if (-not (Test-Path -LiteralPath $endpointPath)) { throw 'Application endpoint did not appear.' }
  $endpoint = Get-Content -LiteralPath $endpointPath -Raw -Encoding utf8 | ConvertFrom-Json
  $taskProcess = Get-Process -Id $endpoint.pid
  $limit = [DateTime]::UtcNow.AddSeconds(15)
  do {
    $taskProcess.Refresh()
    if ($taskProcess.MainWindowHandle -ne 0) { break }
    Start-Sleep -Milliseconds 120
  } while ([DateTime]::UtcNow -lt $limit)
  if ($taskProcess.MainWindowHandle -eq 0) { throw 'Main window did not appear.' }
  Start-Sleep -Milliseconds 900

  function Get-LightFraction([IntPtr]$Handle) {
    $rect = [SpThemeQa+Rect]::new()
    [void][SpThemeQa]::GetWindowRect($Handle, [ref]$rect)
    if ($rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { throw 'Invalid window bounds.' }
    $bitmap = [Drawing.Bitmap]::new($rect.Right - $rect.Left, $rect.Bottom - $rect.Top)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $dc = $graphics.GetHdc()
    try { $ok = [SpThemeQa]::PrintWindow($Handle, $dc, 2) }
    finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    if (-not $ok) { $bitmap.Dispose(); throw 'Window capture failed.' }
    try {
      $light = 0; $total = 0
      for ($y = 0; $y -lt $bitmap.Height; $y += 24) {
        for ($x = 0; $x -lt $bitmap.Width; $x += 24) {
          $c = $bitmap.GetPixel($x, $y)
          if (($c.R + $c.G + $c.B) -gt 450) { $light++ }
          $total++
        }
      }
      return $light / [double]$total
    } finally { $bitmap.Dispose() }
  }

  function Save-WindowBitmap([IntPtr]$Handle, [string]$Path) {
    $rect = [SpThemeQa+Rect]::new()
    [void][SpThemeQa]::GetWindowRect($Handle, [ref]$rect)
    $bitmap = [Drawing.Bitmap]::new($rect.Right - $rect.Left, $rect.Bottom - $rect.Top)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $dc = $graphics.GetHdc()
    try { $ok = [SpThemeQa]::PrintWindow($Handle, $dc, 2) }
    finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    if (-not $ok) { $bitmap.Dispose(); throw 'Window capture failed.' }
    $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
  }

  function Read-Tray {
    Get-Content -LiteralPath (Join-Path $env:SEMANTIPATH_HOME 'tray.json') -Raw -Encoding utf8 | ConvertFrom-Json
  }

  function Wait-MainWindow([IntPtr]$Previous) {
    $limit = [DateTime]::UtcNow.AddSeconds(12)
    do {
      $taskProcess.Refresh()
      $handle = $taskProcess.MainWindowHandle
      if ($handle -ne 0 -and $handle -ne $Previous) { return $handle }
      Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $limit)
    throw 'Main window was not rebuilt after applying appearance.'
  }

  function Open-Settings([IntPtr]$WindowHandle) {
    $element = [System.Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
    $desc = [System.Windows.Automation.TreeScope]::Descendants
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, '设置')
    $limit = [DateTime]::UtcNow.AddSeconds(8)
    do {
      $button = $element.FindFirst($desc, $condition)
      if ($button) { break }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $limit)
    if (-not $button) { throw 'Settings button not found.' }
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    $limit = [DateTime]::UtcNow.AddSeconds(8)
    do {
      $dialog = [SpThemeQa]::FindWindow($taskProcess.Id, '设置与恢复')
      if ($dialog -ne [IntPtr]::Zero) { return $dialog }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $limit)
    throw 'Settings dialog did not appear.'
  }

  function Find-InDialog([IntPtr]$DialogHandle, [string]$Name) {
    $dialog = [System.Windows.Automation.AutomationElement]::FromHandle($DialogHandle)
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, $Name)
    $limit = [DateTime]::UtcNow.AddSeconds(6)
    do {
      $item = $dialog.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
      if ($item) { return $item }
      Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $limit)
    throw "Control not found in settings: $Name"
  }

  function Invoke-DialogButton([IntPtr]$DialogHandle, [string]$Name) {
    (Find-InDialog $DialogHandle $Name).GetCurrentPattern(
      [System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 220
  }

  $window = $taskProcess.MainWindowHandle
  $graphite = Get-LightFraction $window
  if ($graphite -gt 0.30) { throw "Graphite window is unexpectedly light: $graphite" }

  $dialog = Open-Settings $window
  Invoke-DialogButton $dialog 'Theme paper'
  $apply = Find-InDialog $dialog 'Apply appearance'
  if (-not $apply.Current.IsEnabled) { throw 'Apply appearance stayed disabled after choosing Paper.' }
  $apply.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $window = Wait-MainWindow $window
  Start-Sleep -Milliseconds 900
  $tray = Read-Tray
  if ($tray.uiTheme -ne 'paper' -or $tray.reduceMotion -ne $false) {
    throw ('Paper preference was not persisted: ' + ($tray | ConvertTo-Json -Compress))
  }
  $paper = Get-LightFraction $window
  if ($paper -lt 0.55) { throw "Paper window is unexpectedly dark: $paper" }

  $dialog = Open-Settings $window
  if ($PickerScreenshot) {
    Start-Sleep -Milliseconds 250
    Save-WindowBitmap $dialog $PickerScreenshot
  }
  $motion = Find-InDialog $dialog 'Reduce motion'
  $motion.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
  Start-Sleep -Milliseconds 220
  $apply = Find-InDialog $dialog 'Apply appearance'
  if (-not $apply.Current.IsEnabled) { throw 'Apply appearance stayed disabled after toggling motion.' }
  $apply.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $window = Wait-MainWindow $window
  Start-Sleep -Milliseconds 700
  $tray = Read-Tray
  if ($tray.reduceMotion -ne $true -or $tray.uiTheme -ne 'paper') {
    throw ('Reduce-motion preference was not persisted: ' + ($tray | ConvertTo-Json -Compress))
  }

  $dialog = Open-Settings $window
  Invoke-DialogButton $dialog 'Theme mist'
  $apply = Find-InDialog $dialog 'Apply appearance'
  if (-not $apply.Current.IsEnabled) { throw 'Apply appearance stayed disabled after choosing Mist.' }
  $apply.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
  $window = Wait-MainWindow $window
  Start-Sleep -Milliseconds 900
  $tray = Read-Tray
  if ($tray.uiTheme -ne 'mist' -or $tray.reduceMotion -ne $true) {
    throw ('Mist preference was not persisted: ' + ($tray | ConvertTo-Json -Compress))
  }
  $mist = Get-LightFraction $window
  if ($mist -lt 0.55) { throw "Mist window is unexpectedly dark: $mist" }

  $dialog = Open-Settings $window
  Invoke-DialogButton $dialog 'Theme graphite'
  Invoke-DialogButton $dialog 'Apply appearance'
  $window = Wait-MainWindow $window
  Start-Sleep -Milliseconds 800
  $tray = Read-Tray
  if ($tray.uiTheme -ne 'graphite') { throw ('Theme switch back was not persisted: ' + ($tray | ConvertTo-Json -Compress)) }
  $back = Get-LightFraction $window
  if ($back -gt 0.30) { throw "Switched-back Graphite window is unexpectedly light: $back" }

  Write-Output "Theme QA verified graphite -> paper (light=$([math]::Round($paper, 2))) -> mist (light=$([math]::Round($mist, 2))) -> graphite with persisted preferences."
} finally {
  try {
    & node (Join-Path $PSScriptRoot 'rpc.mjs') shutdown 2>$null | Out-Null
    if ($taskProcess -and -not $taskProcess.WaitForExit(5000)) { $taskProcess.Kill() }
  } catch {
    if ($taskProcess -and -not $taskProcess.HasExited) { $taskProcess.Kill() }
  }
  Start-Sleep -Milliseconds 500
  if (-not $KeepArtifacts -and (Test-Path -LiteralPath $taskQa)) {
    $journal = Join-Path $env:SEMANTIPATH_HOME 'display-recovery.json'
    $clean = $true
    if (Test-Path -LiteralPath $journal) {
      $entries = (Get-Content -LiteralPath $journal -Raw -Encoding utf8 | ConvertFrom-Json).entries
      if (@($entries).Count -ne 0) { $clean = $false }
    }
    if ($clean) {
      $artifactRoot = (Resolve-Path -LiteralPath (Join-Path $taskRoot '.artifacts')).Path.TrimEnd('\') + '\'
      $resolved = (Resolve-Path -LiteralPath $taskQa).Path
      if ($resolved.StartsWith($artifactRoot, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
      }
    }
  }
}
