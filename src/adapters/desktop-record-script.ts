export const DESKTOP_RECORDER_SCRIPT = String.raw`param(
  [Parameter(Mandatory=$true)][string]$OutDir,
  [Parameter(Mandatory=$true)][string]$StopFile,
  [Parameter(Mandatory=$true)][string]$MetaOut,
  [Parameter(Mandatory=$true)][string]$ReadyFile,
  [string]$WindowTitle = '',
  [string]$ProcessName = '',
  [int]$IntervalMs = 66,
  [int]$MaxFrames = 1800,
  [int]$MaxDurationMs = 120000,
  [int]$TimeoutMs = 8000
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class EyeGuardRecWin32 {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint uPeriod);
  [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint uPeriod);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@
[EyeGuardRecWin32]::SetProcessDPIAware() | Out-Null

function Write-Meta($payload) {
  $json = $payload | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($MetaOut, $json, (New-Object System.Text.UTF8Encoding($false)))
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
    $r = New-Object 'EyeGuardRecWin32+RECT'
    if ([EyeGuardRecWin32]::GetWindowRect($hwnd, [ref]$r)) {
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
              $len = [EyeGuardRecWin32]::GetWindowTextLength($hwnd)
              if ($len -gt 0) {
                $sb = New-Object System.Text.StringBuilder ($len + 1)
                [void][EyeGuardRecWin32]::GetWindowText($hwnd, $sb, $sb.Capacity)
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

try {
  [EyeGuardRecWin32]::timeBeginPeriod(1) | Out-Null
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $win = Find-Window
  if ($win -eq $null) {
    Write-Meta @{ ok = $false; frames = 0; error = '在超时时间内未找到窗口' }
    exit 2
  }
  $initial = Get-Bounds $win
  $width = [int]$initial.width
  $height = [int]$initial.height
  if ($width -lt 1 -or $height -lt 1) {
    Write-Meta @{ ok = $false; frames = 0; error = '窗口尺寸无效，无法录屏' }
    exit 2
  }

  $hwnd = [IntPtr]::Zero
  try { $hwnd = [IntPtr]$win.Current.NativeWindowHandle } catch { }
  if ($hwnd -ne [IntPtr]::Zero) {
    try {
      if ([EyeGuardRecWin32]::IsIconic($hwnd)) {
        [EyeGuardRecWin32]::ShowWindow($hwnd, 9) | Out-Null
        Start-Sleep -Milliseconds 250
      }
    } catch { }
  }

  $frames = 0
  $windowFrames = 0
  $truncated = $false
  $truncatedBy = ''
  $captureError = ''
  $loopStarted = Get-Date
  $startedAt = $loopStarted.ToString('o')
  while ($true) {
    if (Test-Path $StopFile) { break }
    if ($MaxFrames -gt 0 -and $frames -ge $MaxFrames) { $truncated = $true; $truncatedBy = 'max_frames'; break }
    if ($MaxDurationMs -gt 0 -and ((Get-Date) - $loopStarted).TotalMilliseconds -ge $MaxDurationMs) {
      $truncated = $true
      $truncatedBy = 'max_duration'
      break
    }
    $frameStart = Get-Date
    try {
      $bmp = New-Object System.Drawing.Bitmap -ArgumentList $width, $height
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $printed = $false
        if ($hwnd -ne [IntPtr]::Zero) {
          $hdc = $graphics.GetHdc()
          try { $printed = [EyeGuardRecWin32]::PrintWindow($hwnd, $hdc, 2) } finally { $graphics.ReleaseHdc($hdc) }
          if ($printed -and (Test-BlankBitmap $bmp)) { $printed = $false }
        }
        if (-not $printed) {
          $bounds = Get-Bounds $win
          if ($bounds.width -lt 1 -or $bounds.height -lt 1) {
            throw '窗口尺寸无效'
          }
          $graphics.CopyFromScreen($bounds.x, $bounds.y, 0, 0, (New-Object System.Drawing.Size($width, $height)))
        } else {
          $windowFrames += 1
        }
        $target = Join-Path $OutDir ('frame-' + ($frames + 1).ToString('00000') + '.jpg')
        $bmp.Save($target, [System.Drawing.Imaging.ImageFormat]::Jpeg)
      } finally {
        $graphics.Dispose()
        $bmp.Dispose()
      }
      $frames += 1
      if ($frames -eq 1) {
        [System.IO.File]::WriteAllText($ReadyFile, 'ready', (New-Object System.Text.UTF8Encoding($false)))
      }
    } catch {
      $captureError = [string]$_.Exception.Message
      break
    }
    $spent = [int]((Get-Date) - $frameStart).TotalMilliseconds
    $wait = $IntervalMs - $spent
    if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }
  }

  $finished = Get-Date
  $owned = @{
    ok = ($captureError -eq '')
    frames = $frames
    window_frames = $windowFrames
    width = $width
    height = $height
    interval_ms = $IntervalMs
    duration_ms = [int]($finished - $loopStarted).TotalMilliseconds
    truncated = $truncated
    truncated_by = $truncatedBy
    started_at = $startedAt
    finished_at = $finished.ToString('o')
    error = $captureError
  }
  Write-Meta $owned
  if ($captureError -ne '') { exit 2 }
} catch {
  Write-Meta @{ ok = $false; frames = 0; error = [string]$_.Exception.Message }
  exit 1
} finally {
  try { [EyeGuardRecWin32]::timeEndPeriod(1) | Out-Null } catch { }
}
`;
