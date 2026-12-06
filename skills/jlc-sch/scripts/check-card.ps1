<#
.SYNOPSIS
    参考卡片体检：jlc-sch 开画前的门禁。检查 jlc-ref 产出的卡片是否填够、能不能作为画图依据。
.DESCRIPTION
    只读。逐项检查：
      1. 模板的 8 个章节是否齐全
      2. 来源 ≥2 条，且至少一条不是 T4（社区只作线索）
      3. 连接表每行有「出处」，且不是占位符
      4. 主器件表非空（LCSC 为空只警告，自建件允许）
      5. 「待验证」里未勾选的条目数量（>0 不阻断，但必须显式接受 -AllowPending）
    退出码：0 = 通过；1 = 有阻断项（不能开画）。
.PARAMETER Path
    卡片 markdown 路径
.PARAMETER AllowPending
    允许「待验证」未清空也通过（仅当用户书面接受时使用）
.EXAMPLE
    pwsh -NoProfile -File check-card.ps1 -Path .\cards\ldo.md
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [switch]$AllowPending,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Path)) { Write-Output ("✗ 找不到卡片：" + $Path); exit 1 }

$lines = Get-Content -LiteralPath $Path -Encoding UTF8

# ── 一次遍历：把每个 ## 章节的行收集起来 ──────────────────────────
$sections = [ordered]@{}
$current = $null
foreach ($l in $lines) {
    if ($l -match '^##\s+(.+)$') {
        $current = $Matches[1].Trim()
        if (-not $sections.Contains($current)) { $sections[$current] = New-Object System.Collections.ArrayList }
        continue
    }
    if ($null -ne $current) { [void]$sections[$current].Add($l) }
}

function Get-SectionByKeyword {
    param([string]$Keyword)
    foreach ($k in $sections.Keys) { if ($k -like "*$Keyword*") { return $sections[$k] } }
    return $null
}

function Get-TableRows {
    param($SectionLines)
    $rows = @()
    if ($null -eq $SectionLines) { return , $rows }
    foreach ($l in $SectionLines) {
        $t = ([string]$l).Trim()
        if (-not $t.StartsWith('|')) { continue }
        if ($t -match '^\|[\s\-:|]+\|$') { continue }
        $cells = @(($t.Trim('|') -split '\|') | ForEach-Object { $_.Trim() })
        if ($cells.Count -le 1) { continue }
        if ($cells[0] -eq '#' -or $cells[0] -eq '层' -or $cells[0] -eq '位号' -or $cells[0] -eq '网络' -or $cells[0] -eq '项' -or $cells[0] -eq '方案') { continue }
        $rows += , $cells
    }
    return , $rows
}

# ── 章节 ──────────────────────────────────────────────────────────
$required = @('目标', '主器件', '来源', '连接表', '与本项目的差异', '未采纳', '待验证', '交给下游')
$missing = @()
foreach ($r in $required) { if ($null -eq (Get-SectionByKeyword $r)) { $missing += $r } }

# ── 来源 ──────────────────────────────────────────────────────────
$sourceRows = Get-TableRows (Get-SectionByKeyword '来源')
$tiers = @()
foreach ($r in $sourceRows) {
    $tier = @($r | Where-Object { $_ -match '^T[0-4]$' }) | Select-Object -First 1
    if ($tier) { $tiers += $tier }
}
$nonT4 = @($tiers | Where-Object { $_ -ne 'T4' }).Count

# ── 连接表 ────────────────────────────────────────────────────────
$netRows = Get-TableRows (Get-SectionByKeyword '连接表')
$netMissingSource = 0
foreach ($r in $netRows) {
    $src = $r[-1]
    if ([string]::IsNullOrWhiteSpace($src) -or $src -match '^<.*>$') { $netMissingSource++ }
}

# ── 主器件 ────────────────────────────────────────────────────────
$partRows = Get-TableRows (Get-SectionByKeyword '主器件')
$partNoLcsc = 0
foreach ($r in $partRows) {
    if (-not (@($r | Where-Object { $_ -match '^C\d{3,}$' }).Count)) { $partNoLcsc++ }
}

# ── 待验证 ────────────────────────────────────────────────────────
$verify = Get-SectionByKeyword '待验证'
$pending = 0; $done = 0
if ($null -ne $verify) {
    foreach ($l in $verify) {
        $t = ([string]$l)
        if ($t -match '^\s*-\s*\[\s\]\s*\S') { $pending++ }
        elseif ($t -match '^\s*-\s*\[[xX]\]\s*\S') { $done++ }
    }
}

# ── 判定 ──────────────────────────────────────────────────────────
$blockers = @()
if ($missing.Count -gt 0) { $blockers += ('缺章节：' + ($missing -join '、')) }
if ($sourceRows.Count -lt 2) { $blockers += ('来源只有 ' + $sourceRows.Count + ' 条，要求 ≥2') }
elseif ($nonT4 -lt 1) { $blockers += '来源全部是 T4（社区），不能作为设计依据' }
if ($netRows.Count -eq 0) { $blockers += '连接表为空' }
elseif ($netMissingSource -gt 0) { $blockers += ($netMissingSource.ToString() + ' 行连接缺「出处」') }
if ($partRows.Count -eq 0) { $blockers += '主器件表为空' }
if ($pending -gt 0 -and -not $AllowPending) { $blockers += ('还有 ' + $pending + ' 项「待验证」未清（用户已书面接受则加 -AllowPending）') }

$warnings = @()
if ($partNoLcsc -gt 0) { $warnings += ($partNoLcsc.ToString() + ' 行主器件没有 LCSC 号（自建件可以，但下单前要确认）') }
if ($pending -eq 0 -and $done -eq 0) { $warnings += '「待验证」章节没有勾选项，确认不是漏填' }

$ok = ($blockers.Count -eq 0)

if ($Json) {
    [pscustomobject]@{
        ok = $ok; path = $Path; sections = @($sections.Keys); missingSections = $missing
        sources = $sourceRows.Count; tiers = $tiers
        netRows = $netRows.Count; netMissingSource = $netMissingSource
        partRows = $partRows.Count; partNoLcsc = $partNoLcsc
        pendingVerify = $pending; verified = $done
        blockers = $blockers; warnings = $warnings
    } | ConvertTo-Json -Depth 5
    if ($ok) { exit 0 } else { exit 1 }
}

Write-Output ('参考卡片体检：' + (Split-Path $Path -Leaf))
Write-Output ('  章节      : ' + @($sections.Keys).Count + ' 个' + $(if ($missing.Count) { '（缺：' + ($missing -join '、') + '）' } else { '' }))
Write-Output ('  来源      : ' + $sourceRows.Count + ' 条' + $(if ($tiers.Count) { '（' + ($tiers -join ',') + '）' } else { '' }))
Write-Output ('  连接表    : ' + $netRows.Count + ' 行' + $(if ($netMissingSource) { '，缺出处 ' + $netMissingSource + ' 行' } else { '' }))
Write-Output ('  主器件    : ' + $partRows.Count + ' 行' + $(if ($partNoLcsc) { '，无 LCSC ' + $partNoLcsc + ' 行' } else { '' }))
Write-Output ('  待验证    : 未清 ' + $pending + ' 项 / 已勾 ' + $done + ' 项')
foreach ($w in $warnings) { Write-Output ('  ⚠ ' + $w) }
Write-Output ''
if ($ok) { Write-Output '结论：通过 —— 可以作为画图依据'; exit 0 }
Write-Output '结论：不通过（不能开画）'
foreach ($b in $blockers) { Write-Output ('  ✗ ' + $b) }
exit 1
