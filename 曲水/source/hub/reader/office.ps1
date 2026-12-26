# 用本机装好的 Office 在后台转格式。只开自己的文件，不碰你正在编辑的。
param([string]$Kind, [string]$In, [string]$Out, [string]$PidFile)
$ErrorActionPreference = 'Stop'
function Ids($n) { @(Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }
$name = @{ word = 'WINWORD'; ppt = 'POWERPNT'; excel = 'EXCEL' }[$Kind]
$before = Ids $name
$app = $null; $no = 0
function Mark { $mine = @(Ids $name | Where-Object { $before -notcontains $_ }); if ($mine.Count -eq 1) { Set-Content -Path $PidFile -Value $mine[0] } }
try {
  if ($Kind -eq 'word') {
    $app = New-Object -ComObject Word.Application; Mark
    $app.Visible = $false; $app.DisplayAlerts = 0; $app.AutomationSecurity = 3
    $doc = $app.Documents.Open($In, $false, $true, $false, 'x')
    try { $doc.ExportAsFixedFormat($Out, 17) } finally { $doc.Close([ref]$no) }
  }
  elseif ($Kind -eq 'ppt') {
    # PowerPoint 只有一个进程，可能正是你在用的那个：只关自己打开的这份
    $app = New-Object -ComObject PowerPoint.Application; Mark
    $sec = $app.AutomationSecurity; $app.AutomationSecurity = 3
    try {
      $doc = $app.Presentations.Open($In, -1, 0, 0)
      try { $doc.SaveAs($Out, 32) } finally { $doc.Close() }
    }
    finally { $app.AutomationSecurity = $sec }
  }
  else {
    $app = New-Object -ComObject Excel.Application; Mark
    $app.Visible = $false; $app.DisplayAlerts = $false; $app.AutomationSecurity = 3
    $doc = $app.Workbooks.Open($In, 0, $true, 5, 'x')
    try { $doc.SaveAs($Out, 51) } finally { $doc.Close($false) }
  }
}
finally {
  # 自己拉起来的、而且里面没有别的文件，才退出
  if ($app -and (Test-Path $PidFile)) {
    if ($Kind -eq 'word') { if ($app.Documents.Count -eq 0) { $app.Quit([ref]$no) } else { $app.Visible = $true } }
    elseif ($Kind -eq 'excel') { if ($app.Workbooks.Count -eq 0) { $app.Quit() } else { $app.Visible = $true } }
    elseif ($app.Presentations.Count -eq 0) { $app.Quit() }
  }
  if ($app) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }
}
