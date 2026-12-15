# Read-only project handoff. Never display raw diagnostic records.
param([switch]$Check, [ValidatePattern('^[A-Z]+-[0-9]+$')][string]$Task)
$ErrorActionPreference = 'Stop'

function Get-TaskBrief([string]$Id) {
    $rows = @(Get-Content -Encoding utf8 "$PSScriptRoot/../docs/需求和问题.md" |
        Where-Object { $_ -match "^\| $([regex]::Escape($Id)) \|" })
    if ($rows.Count -ne 1) { throw "任务 $Id 不存在或编号重复，请核对需求和问题" }
    $fields = $rows[0].Split('|').Trim()
    "本机参考 · $Id · $($fields[2]) · $($fields[3])"
    "验收 · $($fields[4])"
    if ($fields[2] -eq '暂缓') { '暂缓中，只记录证据，不启动修复或重发。' }
    foreach ($line in Get-Content -Encoding utf8 "$PSScriptRoot/../docs/技术与设计决策.md") {
        if ($line -match '^- \[([A-Z0-9, -]+)\] (.+)$' -and ($Matches[1] -split ', *') -contains $Id) {
            $Matches[2]
        }
    }
    if ($Id -eq 'ART-01') {
        $root = "$PSScriptRoot/.."
        foreach ($folder in 'work/openteam/public/stickers/nainai','work/openteam/dist/stickers/nainai','ui-preview/stickers-next/png') {
            $path = Join-Path $root $folder
            if (Test-Path -LiteralPath $path) {
                $count = @(Get-ChildItem -LiteralPath $path -File -Filter '*.png').Count
                "奈奈 · $folder · $count PNG"
            } else { "目录未找到 · $folder" }
        }
    }
}

function Get-DeliveryBrief([string[]]$Paths) {
    $turns = [ordered]@{}
    $invalid = 0
    foreach ($path in $Paths) {
        if (!(Test-Path -LiteralPath $path)) { continue }
        foreach ($line in (Get-Content -LiteralPath $path -Encoding utf8 -Tail 2000)) {
            try {
                $row = ConvertFrom-Json -InputObject $line -ErrorAction Stop
                if (!$row.turn -or !$row.role) { continue }
                $time = ([DateTimeOffset]$row.at).ToLocalTime()
                $seq = [int]$row.seq
            } catch { $invalid++; continue }
            $key = "$($row.turn)/$($row.role)"
            if (!$turns.Contains($key)) {
                $turns[$key] = @{ Failures=0; Site='未知'; Seq=0; Result='等待记录'; Time=$time }
            }
            $item = $turns[$key]
            if ($row.site -in 'chatgpt','gemini') { $item.Site = $row.site }
            switch ($row.phase) {
                'dispatch' { $item.Seq=$seq; $item.Result='已派发'; $item.Time=$time }
                'missing-reply' { $item.Seq=$seq; $item.Failures++; $item.Result='未见回复'; $item.Time=$time }
                { $_ -in 'received','captured','manual-ok','auto-ok' } {
                    if ($_ -in 'received','captured') { $item.Seq=$seq }
                    $item.Result='已取回'; $item.Time=$time
                }
                'rendered' {
                    # Error cards also get rendered.
                    if ($item.Result -eq '已取回') { $item.Result='已取回且有渲染记录'; $item.Time=$time }
                }
            }
        }
    }
    if ($invalid) { "跳过 $invalid 条损坏或尚未写完的记录" }
    if (!$turns.Count) { '暂无可用投递记录'; return }
    $items = @($turns.Values | Sort-Object { $_.Time } -Descending)
    $recent = @($items | Where-Object Seq -gt 0 | Select-Object -First 4)
    $failed = @($items | Where-Object Failures -gt 0)
    "近期日志中有 $($failed.Count) 组漏回记录，按轮次和角色合并重试。最多展示最近四条投递和三组异常。"
    foreach ($item in ($recent + @($failed | Where-Object { $_ -notin $recent } | Select-Object -First 3))) {
        '{0:MM-dd HH:mm} 第 {1} 条 · {2} · {3} · 漏回 {4} 次' -f $item.Time,$item.Seq,$item.Site,$item.Result,$item.Failures
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }
Push-Location (Split-Path $PSScriptRoot)
try {
    $page = Get-Content -Encoding utf8 'docs/项目现状.md' -Raw
    $handoff = @((($page -split '(?m)^## 最近交接\s*$',2)[1] -split '(?m)^## ',2)[0] -split '\r?\n' | Where-Object { $_.Trim() })
    if ($handoff.Count -ne 3 -or ($handoff -join "`n") -notmatch '^1\. .+\n2\. .+\n3\. .+$') {
        throw '请在项目现状的最近交接下填写三行，按 1. 变更、2. 验证、3. 下一步排列'
    }
    $handoff
    if ($Task) { Get-TaskBrief $Task }
    git log -2 --oneline
    if ($LASTEXITCODE) { throw '读取提交失败' }
    $changes = @(git -c core.quotepath=false status --porcelain)
    if ($LASTEXITCODE) { throw '读取工作区失败' }
    if ($changes.Count) {
        "有 $($changes.Count) 项未提交，先核对归属。以下最多列出 12 项"
        $changes | Select-Object -First 12
    } else { 'Git 工作区干净，忽略目录另查' }
    if ($Check) {
        git diff --check
        if ($LASTEXITCODE) { throw '未暂存差异检查失败' }
        git diff --cached --check
        if ($LASTEXITCODE) { throw '暂存差异检查失败' }
        '交接格式与 Git 差异空白检查通过，功能测试另计'
    }
    if ($Task -and $Task -notlike 'BUG-*') { return }
    $folder = 'ui-preview/stickers-next/png'
    if (!$Task -and (Test-Path $folder)) {
        $count = @(Get-ChildItem $folder -Recurse -File -Filter '*.png').Count
        "Anti 候选区有 $count 个 PNG 文件，验收与上线另查"
    }
    Get-DeliveryBrief -Paths 'local-logs/delivery.jsonl.1','local-logs/delivery.jsonl'
} finally { Pop-Location }
