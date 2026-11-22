param(
  [string]$Mode = 'window',
  [int]$DelayMs = 4000
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$logPath = Join-Path $PSScriptRoot 'late.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

# window mode: process starts first, the window appears later to exercise helper retries
if ($Mode -eq 'window') {
  Start-Sleep -Milliseconds $DelayMs
}

$form = New-Object System.Windows.Forms.Form
$form.Text = 'EyeGuard Late Demo'
$form.Width = 620
$form.Height = 380
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.BackColor = [System.Drawing.Color]::FromArgb(246, 242, 232)
$form.TopMost = $true

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.SetBounds(140, 82, 330, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = 'Save'
$saveButton.SetBounds(140, 130, 120, 36)
$saveButton.Add_Click({
  $statusLabel.Text = 'Saved: ' + $nameBox.Text
  [System.IO.File]::AppendAllText($logPath, ('saved ' + $nameBox.Text + [Environment]::NewLine), (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Name = 'statusLabel'
$statusLabel.AccessibleName = 'statusLabel'
$statusLabel.Text = 'Ready'
$statusLabel.SetBounds(32, 188, 540, 28)
$form.Controls.Add($statusLabel)

# control mode: the window is visible immediately, but the button joins the control tree after 1.6s
if ($Mode -eq 'control') {
  $lateButton = New-Object System.Windows.Forms.Button
  $lateButton.Name = 'lateButton'
  $lateButton.AccessibleName = 'lateButton'
  $lateButton.Text = 'Late action'
  $lateButton.SetBounds(140, 230, 140, 36)
  $lateButton.Add_Click({
    $statusLabel.Text = 'Late action clicked'
    [System.IO.File]::AppendAllText($logPath, 'late-clicked' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  })
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1600
  $timer.Add_Tick({
    $timer.Stop()
    $form.Controls.Add($lateButton)
    $form.Refresh()
    $statusLabel.Text = 'Late action ready'
    [System.IO.File]::AppendAllText($logPath, 'timer-fired' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  })
  $timer.Start()
}

$form.Add_FormClosed({
  [System.IO.File]::AppendAllText($logPath, 'form-closed' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
})

[void]$form.ShowDialog()
