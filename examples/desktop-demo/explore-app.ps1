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

$logPath = Join-Path $PSScriptRoot 'explore-demo.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

$form = New-Object EyeGuardOffscreenForm
$form.Text = '火眼桌面探索演示'
$form.Width = 660
$form.Height = 420
# 窗口留在屏幕内但完全透明且不抢焦点：验收截图走 PrintWindow 渲染窗口自身内容，不遮挡用户桌面
# 注意：不能用 -32000 屏幕外坐标，UI Automation 会把窗口标记为 IsOffscreen 导致找不到
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(40, 40)
$form.Opacity = 0
$form.ShowInTaskbar = $false
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::Dpi
$form.BackColor = [System.Drawing.Color]::FromArgb(244, 246, 241)

$title = New-Object System.Windows.Forms.Label
$title.Text = '火眼桌面探索演示'
$title.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 14, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(38, 48, 44)
$title.SetBounds(32, 24, 580, 34)
$form.Controls.Add($title)

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Text = '项目名称'
$nameLabel.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$nameLabel.SetBounds(32, 88, 100, 26)
$form.Controls.Add($nameLabel)

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$nameBox.SetBounds(140, 86, 340, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = '保存'
$saveButton.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$saveButton.SetBounds(140, 134, 120, 36)
$saveButton.Add_Click({
  $safe = if ($nameBox.Text) { $nameBox.Text } else { '(空)' }
  $statusLabel.Text = '已保存：' + $safe
  $line = '已保存 ' + $safe + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

# 故意不绑定事件：用于验证死控件检出
$deadButton = New-Object System.Windows.Forms.Button
$deadButton.Name = 'deadButton'
$deadButton.AccessibleName = 'deadButton'
$deadButton.Text = '导出'
$deadButton.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$deadButton.SetBounds(274, 134, 120, 36)
$form.Controls.Add($deadButton)

$errorButton = New-Object System.Windows.Forms.Button
$errorButton.Name = 'errorButton'
$errorButton.AccessibleName = 'errorButton'
$errorButton.Text = '触发错误'
$errorButton.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$errorButton.SetBounds(408, 134, 120, 36)
$errorButton.Add_Click({
  $statusLabel.Text = '保存失败'
  $line = '错误：保存失败（探索演示）' + [Environment]::NewLine
  [System.IO.File]::AppendAllText($logPath, $line, (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($errorButton)

# 不设 AccessibleName：UIA 名称跟随文本，状态变化可被探索识别
$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Text = '就绪'
$statusLabel.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10)
$statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(78, 96, 88)
$statusLabel.SetBounds(32, 196, 560, 28)
$form.Controls.Add($statusLabel)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = '日志文件：' + $logPath
$hint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$hint.ForeColor = [System.Drawing.Color]::FromArgb(126, 132, 120)
$hint.SetBounds(32, 300, 590, 24)
$form.Controls.Add($hint)

[void]$form.ShowDialog()
