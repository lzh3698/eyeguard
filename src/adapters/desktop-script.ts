export const DESKTOP_HELPER_SCRIPT = String.raw`param(
  [Parameter(Mandatory=$true)][string]$Action,
  [Parameter(Mandatory=$true)][string]$Out,
  [string]$WindowTitle = '',
  [string]$ProcessName = '',
  [string]$ControlName = '',
  [string]$Value = '',
  [string]$Keys = '',
  [string]$ScreenshotOut = '',
  [int]$SettleMs = 0,
  [int]$TimeoutMs = 8000,
  [int]$ControlTimeoutMs = 2000
)
$ErrorActionPreference = 'Stop'
$script:LastErrorCode = ''
$script:RunStarted = Get-Date
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class EyeGuardWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@
[EyeGuardWin32]::SetProcessDPIAware() | Out-Null

function Write-Result($payload) {
  if ($payload -is [hashtable] -and -not $payload.ContainsKey('elapsed_ms')) {
    $payload.elapsed_ms = [int]((Get-Date) - $script:RunStarted).TotalMilliseconds
  }
  $json = $payload | ConvertTo-Json -Depth 8
  [System.IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Get-Bounds($element) {
  try {
    $rect = $element.Current.BoundingRectangle
    if (-not $rect.IsEmpty -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
      return @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
    }
  } catch { }
  try {
    $hwnd = [IntPtr]$element.Current.NativeWindowHandle
    $r = New-Object 'EyeGuardWin32+RECT'
    if ([EyeGuardWin32]::GetWindowRect($hwnd, [ref]$r)) {
      return @{ x = $r.Left; y = $r.Top; width = ($r.Right - $r.Left); height = ($r.Bottom - $r.Top) }
    }
  } catch { }
  return @{ x = 0; y = 0; width = 0; height = 0 }
}

function Find-Window() {
  $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
  $titlePattern = if ($WindowTitle -ne '') { [regex]::Escape($WindowTitle) } else { '' }
  $titleRegexOk = $false
  if ($WindowTitle -ne '') {
    try { [void][regex]::new($WindowTitle); $titleRegexOk = $true } catch { }
  }
  function Test-WindowTitle([string]$text) {
    if ($titleRegexOk -and ($text -match $WindowTitle)) { return $true }
    return ($text -match $titlePattern)
  }
  while ((Get-Date) -lt $deadline) {
    $children = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
      [System.Windows.Automation.TreeScope]::Children,
      [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $children) {
      try {
        $name = [string]$el.Current.Name
        $procId = [int]$el.Current.ProcessId
        $offscreen = [bool]$el.Current.IsOffscreen
      } catch { continue }
      if ($offscreen) { continue }
      if ($ProcessName -ne '') {
        try { $p = Get-Process -Id $procId -ErrorAction Stop } catch { continue }
        if ($p.ProcessName -notlike $ProcessName) { continue }
      }
      if ($WindowTitle -ne '') {
        $titleText = $name
        if (-not (Test-WindowTitle $titleText)) {
          try {
            $hwnd = [IntPtr]$el.Current.NativeWindowHandle
            if ($hwnd -ne [IntPtr]::Zero) {
              $len = [EyeGuardWin32]::GetWindowTextLength($hwnd)
              if ($len -gt 0) {
                $sb = New-Object System.Text.StringBuilder ($len + 1)
                [void][EyeGuardWin32]::GetWindowText($hwnd, $sb, $sb.Capacity)
                $titleText = $sb.ToString()
              }
            }
          } catch { }
        }
        if (-not (Test-WindowTitle $titleText)) { continue }
      }
      return $el
    }
    Start-Sleep -Milliseconds 150
  }
  return $null
}

function Get-ControlList($win) {
  $items = @()
  $found = $win.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)
  $count = 0
  foreach ($el in $found) {
    if ($count -ge 400) { break }
    try {
      $current = $el.Current
      $patterns = @()
      foreach ($pattern in $el.GetSupportedPatterns()) {
        $patterns += [string]$pattern.ProgrammaticName
      }
      $typeName = ([string]$current.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      $value = ''
      $isPassword = $false
      try { $isPassword = [bool]$current.IsPassword } catch { }
      try {
        $valuePattern = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)) {
          $value = [string]$valuePattern.Current.Value
        }
      } catch { }
      if ($isPassword) { $value = '***' }
      $items += @{
        name = [string]$current.Name
        type = $typeName
        automation_id = [string]$current.AutomationId
        class_name = [string]$current.ClassName
        bounds = Get-Bounds $el
        enabled = [bool]$current.IsEnabled
        offscreen = [bool]$current.IsOffscreen
        patterns = @($patterns)
        value = $value
      }
      $count += 1
    } catch { }
  }
  return @($items)
}

function Describe-Window($win) {
  $current = $win.Current
  $responding = $false
  $procName = ''
  $procPid = 0
  $mainTitle = ''
  $alive = $false
  try {
    $p = Get-Process -Id $current.ProcessId -ErrorAction Stop
    $procName = [string]$p.ProcessName
    $procPid = [int]$p.Id
    $mainTitle = [string]$p.MainWindowTitle
    try { $responding = [bool]$p.Responding } catch { $responding = $true }
    $alive = $true
  } catch { }
  $winInfo = @{
    title = [string]$current.Name
    class_name = [string]$current.ClassName
    process_id = [int]$current.ProcessId
    bounds = Get-Bounds $win
    enabled = [bool]$current.IsEnabled
    offscreen = [bool]$current.IsOffscreen
  }
  $procInfo = @{
    name = $procName
    pid = $procPid
    responding = $responding
    main_window_title = $mainTitle
    alive = $alive
  }
  return @{ window = $winInfo; process = $procInfo }
}

function Test-BlankBitmap($bmp) {
  $points = @(
    @(0, 0),
    @(($bmp.Width - 1), 0),
    @(0, ($bmp.Height - 1)),
    @(($bmp.Width - 1), ($bmp.Height - 1)),
    @([int]($bmp.Width / 2), [int]($bmp.Height / 2))
  )
  $first = $null
  foreach ($point in $points) {
    $color = $bmp.GetPixel($point[0], $point[1])
    if ($first -eq $null) {
      $first = $color
    } elseif ($color.ToArgb() -ne $first.ToArgb()) {
      return $false
    }
  }
  return $true
}

function Save-WindowScreenshot($win) {
  $bounds = Get-Bounds $win
  if ($bounds.width -le 0 -or $bounds.height -le 0) {
    throw '窗口尺寸无效，无法截图'
  }
  $hwnd = [IntPtr]::Zero
  try { $hwnd = [IntPtr]$win.Current.NativeWindowHandle } catch { }
  if ($hwnd -ne [IntPtr]::Zero) {
    try {
      if ([EyeGuardWin32]::IsIconic($hwnd)) {
        [EyeGuardWin32]::ShowWindow($hwnd, 9) | Out-Null
        Start-Sleep -Milliseconds 250
      }
    } catch { }
    $bmp = $null
    $graphics = $null
    try {
      $bmp = New-Object System.Drawing.Bitmap($bounds.width, $bounds.height)
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      $hdc = $graphics.GetHdc()
      $printed = $false
      try { $printed = [EyeGuardWin32]::PrintWindow($hwnd, $hdc, 2) } finally { $graphics.ReleaseHdc($hdc) }
      if ($printed -and -not (Test-BlankBitmap $bmp)) {
        $bmp.Save($ScreenshotOut, [System.Drawing.Imaging.ImageFormat]::Png)
        return 'printwindow'
      }
    } catch {
    } finally {
      if ($graphics -ne $null) { $graphics.Dispose() }
      if ($bmp -ne $null) { $bmp.Dispose() }
    }
  }
  Focus-Window $win
  $bmp = New-Object System.Drawing.Bitmap($bounds.width, $bounds.height)
  $graphics = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $graphics.CopyFromScreen($bounds.x, $bounds.y, 0, 0, (New-Object System.Drawing.Size($bounds.width, $bounds.height)))
    $bmp.Save($ScreenshotOut, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $graphics.Dispose()
    $bmp.Dispose()
  }
  return 'screen'
}

function Find-Control($win, $name) {
  $deadline = (Get-Date).AddMilliseconds([Math]::Max(0, $ControlTimeoutMs))
  do {
    $exact = $null
    $partial = $null
    $found = $win.FindAll(
      [System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $found) {
      try { $n = [string]$el.Current.Name } catch { continue }
      if ($exact -eq $null -and $n -eq $name) { $exact = $el }
      if ($partial -eq $null -and $n -like ('*' + $name + '*')) { $partial = $el }
      if ($exact -ne $null) { break }
    }
    if ($exact -ne $null) { return $exact }
    if ($partial -ne $null) { return $partial }
    if ((Get-Date) -ge $deadline) { break }
    Start-Sleep -Milliseconds 150
  } while ($true)
  return $null
}

function Focus-Window($win) {
  try { [EyeGuardWin32]::SetForegroundWindow([IntPtr]$win.Current.NativeWindowHandle) | Out-Null } catch { }
  Start-Sleep -Milliseconds 120
}

function Invoke-Control($win) {
  $el = Find-Control $win $ControlName
  if ($el -eq $null) {
    $script:LastErrorCode = 'control_not_found'
    throw ('找不到控件：' + $ControlName)
  }
  Focus-Window $win
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
    return 'invoke'
  }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
    $pattern.Toggle()
    return 'toggle'
  }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
    $pattern.Select()
    return 'select'
  }
  if ($el.TryGetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern, [ref]$pattern)) {
    $pattern.DoDefaultAction()
    return 'legacy'
  }
  $bounds = Get-Bounds $el
  if ($bounds.width -le 0 -or $bounds.height -le 0) {
    $script:LastErrorCode = 'control_not_clickable'
    throw ('控件不可点击：' + $ControlName)
  }
  $cx = [int]($bounds.x + $bounds.width / 2)
  $cy = [int]($bounds.y + $bounds.height / 2)
  [EyeGuardWin32]::SetCursorPos($cx, $cy) | Out-Null
  Start-Sleep -Milliseconds 60
  [EyeGuardWin32]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  [EyeGuardWin32]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  return 'mouse'
}

function ConvertTo-SendKeysLiteral([string]$text) {
  $builder = New-Object System.Text.StringBuilder
  foreach ($ch in $text.ToCharArray()) {
    switch ([int][char]$ch) {
      123 { [void]$builder.Append('{{}') }
      125 { [void]$builder.Append('{}}') }
      43 { [void]$builder.Append('{+}') }
      94 { [void]$builder.Append('{^}') }
      37 { [void]$builder.Append('{%}') }
      126 { [void]$builder.Append('{~}') }
      40 { [void]$builder.Append('{(}') }
      41 { [void]$builder.Append('{)}') }
      91 { [void]$builder.Append('{[}') }
      93 { [void]$builder.Append('{]}') }
      10 { [void]$builder.Append('{ENTER}') }
      9 { [void]$builder.Append('{TAB}') }
      13 { }
      default { [void]$builder.Append($ch) }
    }
  }
  return $builder.ToString()
}

function Set-ControlValue($win) {
  $el = Find-Control $win $ControlName
  if ($el -eq $null) {
    $script:LastErrorCode = 'control_not_found'
    throw ('找不到控件：' + $ControlName)
  }
  Focus-Window $win
  $pattern = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
    $pattern.SetValue($Value)
    return 'value'
  }
  try {
    $el.SetFocus()
    Start-Sleep -Milliseconds 80
    [System.Windows.Forms.SendKeys]::SendWait('^a')
    [System.Windows.Forms.SendKeys]::SendWait((ConvertTo-SendKeysLiteral $Value))
    return 'keys'
  } catch {
    $script:LastErrorCode = 'control_write_failed'
    throw ('控件不支持写入：' + $ControlName)
  }
}

function Send-Keys($win) {
  Focus-Window $win
  [System.Windows.Forms.SendKeys]::SendWait($Keys)
}

function Get-ActionResult($win) {
  if ($SettleMs -gt 0) { Start-Sleep -Milliseconds $SettleMs }
  $captureMethod = ''
  if ($ScreenshotOut -ne '') {
    $captureMethod = Save-WindowScreenshot $win
  }
  $info = Describe-Window $win
  $info.controls = Get-ControlList $win
  if ($ScreenshotOut -ne '') {
    $info.screenshot = $ScreenshotOut
    $info.capture_method = $captureMethod
  }
  return $info
}

try {
  $win = Find-Window
  if ($win -eq $null) {
    Write-Result @{ ok = $false; action = $Action; code = 'window_not_found'; error = ('在超时时间内未找到窗口（' + $TimeoutMs + 'ms，检查 desktop.window_title / desktop.process_name）') }
    exit 2
  }
  if ($Action -eq 'snapshot') {
    $info = Describe-Window $win
    $info.controls = Get-ControlList $win
    $info.ok = $true
    $info.action = $Action
    Write-Result $info
  } elseif ($Action -eq 'screenshot') {
    $captureMethod = Save-WindowScreenshot $win
    $info = Describe-Window $win
    $info.controls = Get-ControlList $win
    $info.ok = $true
    $info.action = $Action
    $info.capture_method = $captureMethod
    $info.screenshot = $ScreenshotOut
    Write-Result $info
  } elseif ($Action -eq 'click') {
    $method = Invoke-Control $win
    Start-Sleep -Milliseconds 180
    $info = Get-ActionResult $win
    $info.ok = $true
    $info.action = $Action
    $info.method = $method
    Write-Result $info
  } elseif ($Action -eq 'fill') {
    $method = Set-ControlValue $win
    Start-Sleep -Milliseconds 120
    $info = Get-ActionResult $win
    $info.ok = $true
    $info.action = $Action
    $info.method = $method
    Write-Result $info
  } elseif ($Action -eq 'keys') {
    Send-Keys $win
    Start-Sleep -Milliseconds 120
    $info = Get-ActionResult $win
    $info.ok = $true
    $info.action = $Action
    Write-Result $info
  } else {
    $script:LastErrorCode = 'unknown_action'
    throw ('未知动作：' + $Action)
  }
} catch {
  $code = 'action_failed'
  if ($script:LastErrorCode -ne '') { $code = $script:LastErrorCode }
  Write-Result @{ ok = $false; action = $Action; code = $code; error = [string]$_.Exception.Message }
  exit 1
}
`;
