# Synthetic events only. No running browser or gateway required.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/brief.ps1"
$file = [IO.Path]::GetTempFileName()
try {
    function Add-TestEvent($turn,$role,$phase,$seq) {
        @{at='2026-12-13T09:50:00Z'; turn=$turn; role=$role; phase=$phase; seq=$seq
          site='gemini'; text='PRIVATE_MARKER'} | ConvertTo-Json -Compress | Add-Content -LiteralPath $file
    }
    if ((Get-DeliveryBrief @($file)) -ne '暂无可用投递记录') { throw 'empty log' }
    Add-TestEvent a x missing-reply 1
    Add-TestEvent a x rendered 3
    Add-TestEvent a x missing-reply 1
    Add-TestEvent a x rendered 3
    Add-TestEvent a y captured 1
    Add-TestEvent a y rendered 2
    Add-TestEvent b x captured 1
    Add-Content -LiteralPath $file -Value '{"unfinished":'
    $result = (Get-DeliveryBrief @($file)) -join "`n"
    foreach ($expected in '跳过 1 条','有 1 组','未见回复 · 漏回 2 次','已取回且有渲染记录 · 漏回 0 次','已取回 · 漏回 0 次') {
        if (!$result.Contains($expected)) { throw "missing $expected" }
    }
    if ($result.Contains('PRIVATE_MARKER')) { throw 'raw message exposed' }
    Add-TestEvent a x manual-ok 3
    if (!((Get-DeliveryBrief @($file)) -match '已取回 · 漏回 2 次')) { throw 'late recovery' }
    $ux = (Get-TaskBrief 'UX-02') -join "`n"
    if ($ux -notmatch 'XYLA-2' -or $ux -notmatch '草稿' -or $ux -match '候选|Breeze') { throw 'task filtering' }
    if (!((Get-TaskBrief 'BUG-04') -match '暂缓中')) { throw 'paused work' }
    $unknown = $false
    try { Get-TaskBrief 'NONE-999' } catch { $unknown = $_.Exception.Message.Contains('不存在') }
    if (!$unknown) { throw 'unknown task' }
    '简报模拟测试通过'
} finally { Remove-Item -LiteralPath $file }
