Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$logPath = Join-Path $PSScriptRoot 'demo.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

$form = New-Object System.Windows.Forms.Form
$form.Text = 'EyeGuard Desktop Demo'
$form.Width = 640
$form.Height = 430
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.BackColor = [System.Drawing.Color]::FromArgb(246, 242, 232)
# 验收截图按屏幕区域采集，演示窗口置顶避免被其他窗口遮挡
$form.TopMost = $true

$title = New-Object System.Windows.Forms.Label
$title.Text = 'EyeGuard Desktop Acceptance Demo'
$title.Font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(40, 48, 44)
$title.SetBounds(32, 24, 560, 34)
$form.Controls.Add($title)

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Text = 'Project name'
$nameLabel.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$nameLabel.SetBounds(32, 84, 100, 26)
$form.Controls.Add($nameLabel)

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$nameBox.SetBounds(140, 82, 330, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = 'Save'
$saveButton.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$saveButton.SetBounds(140, 130, 120, 36)
$saveButton.Add_Click({
  $statusLabel.Text = 'Saved: ' + $nameBox.Text
  $line = 'saved ' + $nameBox.Text + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

$errorButton = New-Object System.Windows.Forms.Button
$errorButton.Name = 'errorButton'
$errorButton.AccessibleName = 'errorButton'
$errorButton.Text = 'Raise error'
$errorButton.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$errorButton.SetBounds(274, 130, 120, 36)
$errorButton.Add_Click({
  $statusLabel.Text = 'Save failed'
  $line = 'ERROR: save failed (demo)' + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($errorButton)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Name = 'statusLabel'
$statusLabel.AccessibleName = 'statusLabel'
$statusLabel.Text = 'Ready'
$statusLabel.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(78, 96, 88)
$statusLabel.SetBounds(32, 188, 520, 28)
$form.Controls.Add($statusLabel)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = 'Log file: ' + $logPath
$hint.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$hint.ForeColor = [System.Drawing.Color]::FromArgb(128, 132, 120)
$hint.SetBounds(32, 300, 560, 24)
$form.Controls.Add($hint)

[void]$form.ShowDialog()
