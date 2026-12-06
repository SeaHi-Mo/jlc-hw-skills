<#
.SYNOPSIS
    参考卡片体检：jlc-sch 开画前的门禁。
.DESCRIPTION
    只读。检查 jlc-ref 产出的参考卡片是否填够、能不能作为画图依据：
      1. 8 个章节齐全**且非空**
      2. 来源 ≥2 条，至少一条不是 T4；层值可容忍 `T1（datasheet）` 这类写法
      3. 连接表：按表头定位「出处」列，每行必须有非占位符的出处
      4. 主器件表非空
      5. 「待验证」未勾选项计数（>0 阻断，除非 -AllowPending）
    退出码：0 = 通过；1 = 有阻断项。
.PARAMETER Path
    卡片 markdown 路径
.PARAMETER AllowPending
    「待验证」未清空也放行（仅当用户书面接受）
.PARAMETER Json
    输出 JSON（错误也输出 JSON）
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

function Fail-Json {
    param([string]$Message)
    if ($Json) {
        [pscustomobject]@{ ok = $false; error = $Message; path = $Path } | ConvertTo-Json -Depth 4
    } else {
        Write-Output ('✗ ' + $Message)
    }
    exit 1
}

# ── 读文件（错误在 JSON 模式下也用 JSON 报）─────────────────────────
if (-not (Test-Path -LiteralPath $Path)) { Fail-Json ('找不到卡片：' + $Path) }
if (Test-Path -LiteralPath $Path -PathType Container) { Fail-Json ('给的是目录，不是卡片文件：' + $Path) }
try { $lines = @(Get-Content -LiteralPath $Path -Encoding UTF8) }
catch { Fail-Json ('读不了文件：' + $_.Exception.Message) }

# ── 一次遍历：章节 → 行 ──────────────────────────────────────────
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
    foreach ($k in $sections.Keys) { if ($k -like "*$Keyword*") { return , $sections[$k] } }
    return $null
}

function Test-SectionHasContent {
    param($SectionLines)
    if ($null -eq $SectionLines) { return $false }
    foreach ($l in $SectionLines) {
        $t = ([string]$l).Trim()
        if ($t -and $t -notmatch '^\[.*\]$') { return $true }
    }
    return $false
}

# 表格解析：首行=表头，次行必须是分隔行，其余为数据行
function Get-Table {
    param($SectionLines)
    $result = [pscustomobject]@{ header = @(); rows = @(); badSeparator = $false }
    if ($null -eq $SectionLines) { return $result }
    $table = @($SectionLines | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_.StartsWith('|') })
    if ($table.Count -eq 0) { return $result }

    $cells = {
        param($line)
        return @(($line.Trim('|') -split '\|') | ForEach-Object { $_.Trim() })
    }

    $result.header = & $cells $table[0]
    $hasSep = ($table.Count -ge 2) -and ($table[1] -match '^\|[\s\-:|]+\|$')
    if (-not $hasSep) { $result.badSeparator = $true }
    $start = if ($hasSep) { 2 } else { 1 }
    $rows = @()
    for ($i = $start; $i -lt $table.Count; $i++) { $rows += , (& $cells $table[$i]) }
    $result.rows = $rows
    return $result
}

function Get-ColIndex {
    param([string[]]$Header, [string]$Name)
    for ($i = 0; $i -lt $Header.Count; $i++) { if ($Header[$i] -like "*$Name*") { return $i } }
    return -1
}

# ── 章节齐全且非空 ────────────────────────────────────────────────
$required = @('目标', '主器件', '来源', '连接表', '与本项目的差异', '未采纳', '待验证', '交给下游')
$missing = @(); $empty = @()
foreach ($r in $required) {
    $sec = Get-SectionByKeyword $r
    if ($null -eq $sec) { $missing += $r }
    elseif (-not (Test-SectionHasContent $sec)) { $empty += $r }
}

# ── 来源 ──────────────────────────────────────────────────────────
$srcTable = Get-Table (Get-SectionByKeyword '来源')
$srcTierCol = Get-ColIndex $srcTable.header '层'
$tiers = @(); $unparsed = 0
foreach ($r in $srcTable.rows) {
    $raw = if ($srcTierCol -ge 0 -and $srcTierCol -lt $r.Count) { $r[$srcTierCol] } else { ($r -join ' ') }
    $m = [regex]::Match([string]$raw, 'T([0-4])')
    if ($m.Success) { $tiers += ('T' + $m.Groups[1].Value) } else { $unparsed++ }
}
$nonT4 = @($tiers | Where-Object { $_ -ne 'T4' }).Count

# ── 连接表：按表头定位「出处」列 ──────────────────────────────────
$netTable = Get-Table (Get-SectionByKeyword '连接表')
$netSrcCol = Get-ColIndex $netTable.header '出处'
# 占位/含糊出处：用**包含匹配**，不锚定整串——"参考网上的""类似设计"这类必须拦住
$placeholder = '(<\s*.+\s*>|网上|参考|类似|大概|可能|待补|待定|TBD|TODO|不知道)'
$netMissingSource = 0
if ($netSrcCol -ge 0) {
    foreach ($r in $netTable.rows) {
        $v = if ($netSrcCol -lt $r.Count) { [string]$r[$netSrcCol] } else { '' }
        if ([string]::IsNullOrWhiteSpace($v) -or ($v.Trim() -match $placeholder) -or ($v.Trim() -like '<*')) { $netMissingSource++ }
    }
}

# ── 主器件 ────────────────────────────────────────────────────────
$partTable = Get-Table (Get-SectionByKeyword '主器件')
$partNoLcsc = 0
foreach ($r in $partTable.rows) {
    if (-not (@($r | Where-Object { $_ -match '^C\d{3,}$' }).Count)) { $partNoLcsc++ }
}

# ── 待验证 ────────────────────────────────────────────────────────
$verify = Get-SectionByKeyword '待验证'
$pending = 0; $doneCnt = 0
if ($null -ne $verify) {
    foreach ($l in $verify) {
        $t = [string]$l
        if ($t -match '^\s*-\s*\[\s\]\s*\S') { $pending++ }
        elseif ($t -match '^\s*-\s*\[[xX]\]\s*\S') { $doneCnt++ }
    }
}

# ── 判定 ──────────────────────────────────────────────────────────
$blockers = @()
if ($missing.Count -gt 0) { $blockers += ('缺章节：' + ($missing -join '、')) }
if ($empty.Count -gt 0) { $blockers += ('空章节（只有标题没内容）：' + ($empty -join '、')) }
if ($srcTable.rows.Count -lt 2) { $blockers += ('来源只有 ' + $srcTable.rows.Count + ' 条，要求 ≥2') }
elseif ($nonT4 -lt 1) {
    if ($tiers.Count -eq 0) { $blockers += '来源的「层」列无法识别（应写 T0–T4）' }
    else { $blockers += '来源全部是 T4（社区），不能作为设计依据' }
}
if ($netTable.rows.Count -eq 0) { $blockers += '连接表为空' }
elseif ($netSrcCol -lt 0) { $blockers += '连接表没有「出处」列（表头找不到）' }
elseif ($netMissingSource -gt 0) { $blockers += ($netMissingSource.ToString() + ' 行连接缺有效出处（空/占位符/“参考/网上”等不算）') }
if ($partTable.rows.Count -eq 0) { $blockers += '主器件表为空' }
if ($pending -gt 0 -and -not $AllowPending) { $blockers += ('还有 ' + $pending + ' 项「待验证」未清（用户书面接受则加 -AllowPending）') }

$warnings = @()
if ($partNoLcsc -gt 0) { $warnings += ($partNoLcsc.ToString() + ' 行主器件没有 LCSC 号（自建件可以，下单前确认）') }
if ($unparsed -gt 0) { $warnings += ($unparsed.ToString() + ' 条来源的层无法识别（已按未知处理）') }
if ($srcTable.badSeparator) { $warnings += '来源表缺少 markdown 分隔行，表头可能被当成数据' }
if ($pending -eq 0 -and $doneCnt -eq 0) { $warnings += '「待验证」章节没有勾选项，确认不是漏填' }

$ok = ($blockers.Count -eq 0)

if ($Json) {
    [pscustomobject]@{
        ok = $ok; path = $Path; sections = @($sections.Keys)
        missingSections = $missing; emptySections = $empty
        sources = $srcTable.rows.Count; tiers = $tiers; tierUnparsed = $unparsed
        netRows = $netTable.rows.Count; netSourceColumn = $netSrcCol; netMissingSource = $netMissingSource
        partRows = $partTable.rows.Count; partNoLcsc = $partNoLcsc
        pendingVerify = $pending; verified = $doneCnt
        blockers = $blockers; warnings = $warnings
    } | ConvertTo-Json -Depth 5
    if ($ok) { exit 0 } else { exit 1 }
}

Write-Output ('参考卡片体检：' + (Split-Path $Path -Leaf))
Write-Output ('  章节      : ' + @($sections.Keys).Count + ' 个' + $(if ($missing.Count -or $empty.Count) { '（缺 ' + $missing.Count + ' / 空 ' + $empty.Count + '）' } else { '' }))
Write-Output ('  来源      : ' + $srcTable.rows.Count + ' 条' + $(if ($tiers.Count) { '（' + ($tiers -join ',') + '）' } else { '' }))
Write-Output ('  连接表    : ' + $netTable.rows.Count + ' 行' + $(if ($netSrcCol -lt 0) { '，无「出处」列' } elseif ($netMissingSource) { '，缺有效出处 ' + $netMissingSource + ' 行' } else { '' }))
Write-Output ('  主器件    : ' + $partTable.rows.Count + ' 行' + $(if ($partNoLcsc) { '，无 LCSC ' + $partNoLcsc + ' 行' } else { '' }))
Write-Output ('  待验证    : 未清 ' + $pending + ' 项 / 已勾 ' + $doneCnt + ' 项')
foreach ($w in $warnings) { Write-Output ('  ⚠ ' + $w) }
Write-Output ''
if ($ok) { Write-Output '结论：通过 —— 可以作为画图依据'; exit 0 }
Write-Output '结论：不通过（不能开画）'
foreach ($b in $blockers) { Write-Output ('  ✗ ' + $b) }
exit 1
