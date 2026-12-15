# Local diagnostics only. No access token or live connection required.
param([int]$Seq = 0, [ValidateRange(1,500)][int]$Last = 30)
$ErrorActionPreference='Stop'
$base = Join-Path (Split-Path $PSScriptRoot) 'local-logs/delivery.jsonl'
$rows = foreach ($path in "$base.1",$base) {
    if (Test-Path -LiteralPath $path) {
        Get-Content -LiteralPath $path -Encoding utf8 | ForEach-Object {
            try { ConvertFrom-Json -InputObject $_ -ErrorAction Stop } catch { Write-Warning 'Skipped incomplete event' }
        }
    }
}
if (!$rows) { Write-Output '暂无诊断事件'; return }
if ($Seq -gt 0) {
    $turns = @($rows | Where-Object { $_.seq -eq $Seq -and $_.turn } | ForEach-Object turn)
    $reqs = @($rows | Where-Object { $_.turn -in $turns -and $_.request } | ForEach-Object request)
    $rows = $rows | Where-Object { $_.turn -and ($_.turn -in $turns -or $_.turn -in $reqs) }
}
$rows | Select-Object -Last $Last | Select-Object @{
    Name='本地时间';Expression={([DateTimeOffset]$_.at).ToLocalTime().ToString('MM-dd HH:mm:ss.fff')}
},phase,seq,site,@{Name='轮次';Expression={if($_.turn){$_.turn.Substring(0,8)}}},
@{Name='角色';Expression={if($_.role){$_.role.Substring(0,8)}}},chars,images,health,clients | Format-Table -AutoSize
