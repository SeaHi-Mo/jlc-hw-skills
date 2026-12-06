<#
.SYNOPSIS
    一体体检：客户端可用性 + 工程创建结果（板 / 原理图 / PCB / 图页 / 图纸设置）。
.DESCRIPTION
    1) doctor：找可执行文件、探端点
    2) session list：必须有 status=alive 的会话（没有就提示先跑 launch-eda.ps1）
    3) invoke check-project.js：逐项核对命名、归属、板数、游离文档、图纸四项与尺寸
    退出码：0 = 全部通过；1 = 有失败项（失败明细会打印）。
.PARAMETER ExpectName
    期望的工程名/板名；省略则用当前打开的工程名
.PARAMETER ProjectUuid
    目标工程；与当前不同时会先 openProject 过去
.PARAMETER Json
    输出机器可读 JSON（默认人读）
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File check-project.ps1 -Text
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File check-project.ps1 -ExpectName "电源模块 V2"
#>
[CmdletBinding()]
param(
    [string]$ExpectName,
    [string]$ProjectUuid,
    [switch]$Json,
    [switch]$Text,
    [string]$Exe
)

$ErrorActionPreference = 'Stop'

# PowerShell 版本自检（本套件脚本需要 5.1+）
if ($PSVersionTable.PSVersion.Major -lt 5) {
    Write-Output ('需要 PowerShell 5.1+（当前 ' + $PSVersionTable.PSVersion + '）。升级：https://aka.ms/powershell')
    exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$checkJs = Join-Path $scriptDir 'check-project.js'

function Invoke-Cli {
    param([string]$FilePath, [string[]]$Arguments)
    # 原生命令的 stderr 在 $ErrorActionPreference=Stop 下会变成终止错误，
    # 导致整段输出被 catch 吞掉 —— 这里临时放宽，并保留输出（含错误行）。
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { return (& $FilePath @Arguments 2>&1 | Out-String).Trim() }
    catch { return $null }
    finally { $ErrorActionPreference = $prev }
}
function Convert-Envelope {
    param([string]$Raw)
    if (-not $Raw) { return $null }
    # CLI 的报错文本与 JSON 走同一流、顺序不定 —— 按行找第一个 JSON 行解析
    foreach ($line in ($Raw -split "`r?`n")) {
        $s = $line.Trim()
        if ($s.StartsWith("{")) {
            try { return ($s | ConvertFrom-Json) } catch { }
        }
    }
    return $null
}
function Fail {
    param([string]$Message, [object]$Detail)
    if ($Json) {
        [pscustomobject]@{ ok = $false; error = $Message; detail = $Detail } | ConvertTo-Json -Depth 6
    } else {
        Write-Output ("✗ " + $Message)
        if ($Detail) { Write-Output ("  " + ($Detail | Out-String).Trim()) }
    }
    exit 1
}

if (-not (Test-Path -LiteralPath $checkJs)) { Fail "找不到检查脚本：$checkJs" }

# ── 1. 定位可执行文件 ────────────────────────────────────────────
$exePath = $null
if ($Exe) {
    if (Test-Path -LiteralPath $Exe) { $exePath = $Exe }
} else {
    foreach ($n in @('lceda-pro', 'easyeda-pro')) {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($cmd) { $exePath = $cmd.Source; break }
    }
}
if (-not $exePath) { Fail ('未找到 lceda-pro / easyeda-pro。' + '安装/升级指引：国内 https://lceda.cn/page/download ，国际 https://easyeda.com/page/download 。安装后确认 lceda-pro 在 PATH，或用 -Exe 指定完整路径。本套件不需要 Node.js。') }

# ── 2. 端点 + 会话 ───────────────────────────────────────────────
$doctor = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments @('doctor'))
if (-not ($doctor -and $doctor.ok -and $doctor.value.connected)) {
    Fail '客户端端点未连通 —— 先运行 launch-eda.ps1'
}

$list = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments @('session', 'list'))
$alive = @()
if ($list -and $list.value) { $alive = @($list.value | Where-Object { $_.status -eq 'alive' }) }
if ($alive.Count -eq 0) {
    Fail '没有 status=alive 的会话（窗口可能被关了，进程还在）—— 先运行 launch-eda.ps1'
}
$sessionId = $alive[0].sessionId

# ── 3. 工程体检 ──────────────────────────────────────────────────
$argObj = @{}
$isCore = $PSVersionTable.PSVersion.Major -ge 6
if (-not $isCore -and ($ExpectName -or $ProjectUuid)) {
    # Windows PowerShell 5.1 传给原生程序时会吞掉 JSON 里的引号（实测 --args is not valid JSON），
    # 因此 5.1 下不走 --args，退回"按当前打开的工程检查"。
    Write-Warning 'Windows PowerShell 5.1 无法安全传递 --args；已忽略 -ExpectName / -ProjectUuid，按当前工程检查。需要指定目标请用 pwsh 7 运行。'
    $ExpectName = $null
    $ProjectUuid = $null
}
if ($ExpectName) { $argObj['expectName'] = $ExpectName }
if ($ProjectUuid) { $argObj['projectUuid'] = $ProjectUuid }

$invokeArgs = @('invoke', '--session', $sessionId, '--code-file', $checkJs, '--timeout', '120000')
if ($argObj.Count) {
    $argJson = $argObj | ConvertTo-Json -Compress
    $invokeArgs += @('--args', $argJson)
}

$raw = Invoke-Cli -FilePath $exePath -Arguments $invokeArgs
$envelope = Convert-Envelope $raw
if (-not $envelope) { Fail '检查脚本没有返回可解析的 JSON' $raw }
if (-not $envelope.ok) {
    $msg = if ($envelope.error) { $envelope.error.message } else { '未知错误' }
    Fail ("检查脚本执行失败：" + $msg)
}

$report = $envelope.value
if ($Json) {
    $report | ConvertTo-Json -Depth 6
    if ($report.ok) { exit 0 } else { exit 1 }
}

$mark = { param($ok) if ($ok) { '✓' } else { '✗' } }
Write-Output '嘉立创EDA 工程体检'
if ($report.editorVersion) { Write-Output ("  编辑器 : " + $report.editorVersion) }
Write-Output ("  工程   : " + $report.project.friendlyName + "  (" + $report.project.uuid + ")")
if ($report.board) {
    Write-Output ("  板     : " + $report.board.name)
    Write-Output ("  原理图 : " + $report.board.schematic + "    PCB: " + $report.board.pcb)
}
if ($report.sheet) {
    Write-Output ("  图页   : " + $report.sheet.name + "  图纸: " + $report.sheet.symbol + " / " + $report.sheet.pageSize +
        " / 边框=" + $report.sheet.border + " / 明细表=" + $report.sheet.showTitleBlock)
}
Write-Output '  ---- 检查项 ----'
foreach ($c in $report.checks) {
    $line = "  " + (& $mark $c.ok) + " " + $c.id.PadRight(26)
    if (-not $c.ok) { $line += " 期望=" + $c.expected + " 实际=" + $c.actual }
    Write-Output $line
}
Write-Output ''
if ($report.ok) {
    Write-Output '结果：全部通过'
    exit 0
} else {
    Write-Output ("结果：失败 " + $report.failures.Count + " 项 -> " + ($report.failures -join ', '))
    exit 1
}
