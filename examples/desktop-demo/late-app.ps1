param(
  [string]$Mode = 'window',
  [int]$DelayMs = 4000
)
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

$logPath = Join-Path $PSScriptRoot 'late.log'
[System.IO.File]::WriteAllText($logPath, '', (New-Object System.Text.UTF8Encoding($false)))

# window 模式：进程先启动，窗口稍后才出现，用于验证助手重试
if ($Mode -eq 'window') {
  Start-Sleep -Milliseconds $DelayMs
}

$form = New-Object EyeGuardOffscreenForm
$form.Text = '火眼晚启动演示'
$form.Width = 620
$form.Height = 380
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

$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Name = 'nameBox'
$nameBox.AccessibleName = 'nameBox'
$nameBox.SetBounds(140, 82, 330, 28)
$form.Controls.Add($nameBox)

$saveButton = New-Object System.Windows.Forms.Button
$saveButton.Name = 'saveButton'
$saveButton.AccessibleName = 'saveButton'
$saveButton.Text = '保存'
$saveButton.SetBounds(140, 130, 120, 36)
$saveButton.Add_Click({
  $statusLabel.Text = '已保存：' + $nameBox.Text
  [System.IO.File]::AppendAllText($logPath, ('已保存 ' + $nameBox.Text + [Environment]::NewLine), (New-Object System.Text.UTF8Encoding($false)))
})
$form.Controls.Add($saveButton)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Name = 'statusLabel'
$statusLabel.AccessibleName = 'statusLabel'
$statusLabel.Text = '就绪'
$statusLabel.SetBounds(32, 188, 540, 28)
$form.Controls.Add($statusLabel)

# control 模式：窗口立即可见，但按钮 1.6 秒后才加入控件树
if ($Mode -eq 'control') {
  $lateButton = New-Object System.Windows.Forms.Button
  $lateButton.Name = 'lateButton'
  $lateButton.AccessibleName = 'lateButton'
  $lateButton.Text = '晚动作'
  $lateButton.SetBounds(140, 230, 140, 36)
  $lateButton.Add_Click({
    $statusLabel.Text = '晚动作已点击'
    [System.IO.File]::AppendAllText($logPath, '晚加载控件点击' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  })
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1600
  $timer.Add_Tick({
    $timer.Stop()
    $form.Controls.Add($lateButton)
    $form.Refresh()
    $statusLabel.Text = '晚动作已就绪'
    [System.IO.File]::AppendAllText($logPath, '定时器已触发' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  })
  $timer.Start()
}

$form.Add_FormClosed({
  [System.IO.File]::AppendAllText($logPath, '窗口已关闭' + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
})

[void]$form.ShowDialog()
