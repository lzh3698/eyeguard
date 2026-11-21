Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$logPath = Join-Path $PSScriptRoot 'explore-demo.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

$form = New-Object System.Windows.Forms.Form
$form.Text = 'EyeGuard Desktop Explore Demo'
$form.Width = 660
$form.Height = 420
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.BackColor = [System.Drawing.Color]::FromArgb(244, 246, 241)
# Keep the window on top so screen-region screenshots are not covered by other windows
$form.TopMost = $true

$title = New-Object System.Windows.Forms.Label
$title.Text = 'EyeGuard Desktop Exploration Demo'
$title.Font = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(38, 48, 44)
$title.SetBounds(32, 24, 580, 34)
$form.Controls.Add($title)

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Text = 'Project name'
$nameLabel.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$nameLabel.SetBounds(32, 88, 100, 26)
$form.Controls.Add($nameLabel)

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$nameBox.SetBounds(140, 86, 340, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = 'Save'
$saveButton.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$saveButton.SetBounds(140, 134, 120, 36)
$saveButton.Add_Click({
  $safe = if ($nameBox.Text) { $nameBox.Text } else { '(empty)' }
  $statusLabel.Text = 'Saved: ' + $safe
  $line = 'saved ' + $safe + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

# Intentionally no click handler: used to verify dead-control detection
$deadButton = New-Object System.Windows.Forms.Button
$deadButton.Name = 'deadButton'
$deadButton.AccessibleName = 'deadButton'
$deadButton.Text = 'Export'
$deadButton.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$deadButton.SetBounds(274, 134, 120, 36)
$form.Controls.Add($deadButton)

$errorButton = New-Object System.Windows.Forms.Button
$errorButton.Name = 'errorButton'
$errorButton.AccessibleName = 'errorButton'
$errorButton.Text = 'Raise error'
$errorButton.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$errorButton.SetBounds(408, 134, 120, 36)
$errorButton.Add_Click({
  $statusLabel.Text = 'Save failed'
  $line = 'ERROR: save failed (explore demo)' + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($errorButton)

# No AccessibleName: the UIA Name follows the text, so state transitions are detectable
$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Text = 'Ready'
$statusLabel.Font = New-Object System.Drawing.Font('Segoe UI', 10)
$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(78, 96, 88)
$statusLabel.SetBounds(32, 196, 560, 28)
$form.Controls.Add($statusLabel)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = 'Log file: ' + $logPath
$hint.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$hint.ForeColor = [System.Drawing.Color]::FromArgb(126, 132, 120)
$hint.SetBounds(32, 300, 590, 24)
$form.Controls.Add($hint)

[void]$form.ShowDialog()
