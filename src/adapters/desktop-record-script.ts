export const DESKTOP_RECORDER_SCRIPT = String.raw`param(
  [Parameter(Mandatory=$true)][string]$OutDir,
  [Parameter(Mandatory=$true)][string]$StopFile,
  [Parameter(Mandatory=$true)][string]$MetaOut,
  [Parameter(Mandatory=$true)][string]$ReadyFile,
  [string]$WindowTitle = '',
  [string]$ProcessName = '',
  [int]$IntervalMs = 250,
  [int]$MaxFrames = 600,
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
        if ($titleText -notmatch $WindowTitle) {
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
        if ($titleText -notmatch $WindowTitle) { continue }
      }
      return $el
    }
    Start-Sleep -Milliseconds 150
  }
  return $null
}

try {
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

  $frames = 0
  $truncated = $false
  $captureError = ''
  $startedAt = (Get-Date).ToString('o')
  while ($true) {
    if (Test-Path $StopFile) { break }
    if ($frames -ge $MaxFrames) { $truncated = $true; break }
    $frameStart = Get-Date
    try {
      $bounds = Get-Bounds $win
      if ($bounds.width -lt 1 -or $bounds.height -lt 1) {
        throw '窗口尺寸无效'
      }
      $bmp = New-Object System.Drawing.Bitmap -ArgumentList $width, $height
      $graphics = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $graphics.CopyFromScreen($bounds.x, $bounds.y, 0, 0, (New-Object System.Drawing.Size($width, $height)))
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

  $owned = @{
    ok = ($captureError -eq '')
    frames = $frames
    width = $width
    height = $height
    interval_ms = $IntervalMs
    truncated = $truncated
    started_at = $startedAt
    finished_at = (Get-Date).ToString('o')
    error = $captureError
  }
  Write-Meta $owned
  if ($captureError -ne '') { exit 2 }
} catch {
  Write-Meta @{ ok = $false; frames = 0; error = [string]$_.Exception.Message }
  exit 1
}
`;
