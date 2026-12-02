Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System.Windows.Forms;
public sealed class EyeGuardOffscreenForm : Form
{
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams
  {
    get
    {
      CreateParams cp = base.CreateParams;
      cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE：不抢用户焦点
      return cp;
    }
  }
}
"@ -ReferencedAssemblies System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()

$logPath = Join-Path $PSScriptRoot 'demo.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

$form = New-Object EyeGuardOffscreenForm
$form.Text = '火眼桌面验收演示'
$form.Width = 640
$form.Height = 430
# 窗口留在屏幕内但完全透明且不抢焦点：验收截图走 PrintWindow 渲染窗口自身内容，不遮挡用户桌面
# 注意：不能用 -32000 屏幕外坐标，UI Automation 会把窗口标记为 IsOffscreen 导致找不到
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(40, 40)
$form.Opacity = 0
$form.ShowInTaskbar = $false
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.BackColor = [System.Drawing.Color]::FromArgb(246, 242, 232)

$title = New-Object System.Windows.Forms.Label
$title.Text = '火眼桌面验收演示'
$title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 14, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(40, 48, 44)
$title.SetBounds(32, 24, 560, 34)
$form.Controls.Add($title)

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Text = '项目名称'
$nameLabel.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$nameLabel.SetBounds(32, 84, 100, 26)
$form.Controls.Add($nameLabel)

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$nameBox.SetBounds(140, 82, 330, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = '保存'
$saveButton.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$saveButton.SetBounds(140, 130, 120, 36)
$saveButton.Add_Click({
  $statusLabel.Text = '已保存：' + $nameBox.Text
  $line = '已保存 ' + $nameBox.Text + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

$errorButton = New-Object System.Windows.Forms.Button
$errorButton.Name = 'errorButton'
$errorButton.AccessibleName = 'errorButton'
$errorButton.Text = '触发错误'
$errorButton.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$errorButton.SetBounds(274, 130, 120, 36)
$errorButton.Add_Click({
  $statusLabel.Text = '保存失败'
  $line = '错误：保存失败（演示）' + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($errorButton)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Name = 'statusLabel'
$statusLabel.AccessibleName = 'statusLabel'
$statusLabel.Text = '就绪'
$statusLabel.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(78, 96, 88)
$statusLabel.SetBounds(32, 188, 520, 28)
$form.Controls.Add($statusLabel)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = '日志文件：' + $logPath
$hint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$hint.ForeColor = [System.Drawing.Color]::FromArgb(128, 132, 120)
$hint.SetBounds(32, 300, 560, 24)
$form.Controls.Add($hint)

[void]$form.ShowDialog()
