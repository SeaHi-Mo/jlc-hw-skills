<#
.SYNOPSIS
    启动嘉立创EDA（EasyEDA Pro）桌面客户端，并为 Agent 准备好一个**可用会话**。
.DESCRIPTION
    幂等：先看有没有 alive 会话，有就复用；没有才启动，启动后轮询直到
    「doctor.connected = true」且「至少一个会话 status = alive」。
    注意：doctor 报 connected=true 也可能没有任何可用会话（窗口关掉后进程还在，
    会话变成 status=closed）——所以判定必须看会话状态，不能只看 doctor。
    不会关闭任何窗口；本次启动的会话可用 -CloseAfter 自清理。
.PARAMETER Mode
    gui（默认，可见窗口）或 headless（隐藏渲染）
.PARAMETER Path
    可选：要打开的 .eprj/.eprj2/.eprj3/.elib 路径；省略则开一个空编辑器
.PARAMETER TimeoutSec
    等待可用的最长秒数，默认 90
.PARAMETER CloseAfter
    启动后用 session close --destroy 关掉本次启动的会话（测试/一次性任务用）
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File launch-eda.ps1 -Text
#>
[CmdletBinding()]
param(
    [ValidateSet('gui', 'headless')][string]$Mode = 'gui',
    [string]$Path,
    [int]$TimeoutSec = 90,
    [switch]$CloseAfter,
    [string]$Exe,
    [switch]$Text
)

$ErrorActionPreference = 'Stop'

# PowerShell 版本自检（本套件脚本需要 5.1+）
if ($PSVersionTable.PSVersion.Major -lt 5) {
    Write-Output ('需要 PowerShell 5.1+（当前 ' + $PSVersionTable.PSVersion + '）。升级：https://aka.ms/powershell')
    exit 1
}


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

function Get-AliveSessions {
    param([string]$FilePath)
    $list = Convert-Envelope (Invoke-Cli -FilePath $FilePath -Arguments @('session', 'list'))
    if ($list -and $list.value) {
        return @($list.value | Where-Object { $_.status -eq 'alive' })
    }
    return @()
}

function Write-Fail {
    param([string]$Message)
    if ($Text) { Write-Output $Message } else { Write-Output (@{ ok = $false; error = $Message } | ConvertTo-Json -Depth 4) }
    exit 1
}

# ── 1. 定位可执行文件 ────────────────────────────────────────────
$exePath = $null
if ($Exe) {
    if (Test-Path -LiteralPath $Exe) { $exePath = $Exe }
} else {
    foreach ($n in @('lceda-pro', 'easyeda-pro')) {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($cmd) { $exePath = $cmd.Source; break }
    }
    if (-not $exePath) {
        $dirs = @(
            "$env:ProgramFiles\lceda-pro", "$env:ProgramFiles\easyeda-pro",
            "${env:ProgramFiles(x86)}\lceda-pro", "${env:ProgramFiles(x86)}\easyeda-pro",
            "$env:LOCALAPPDATA\Programs\lceda-pro", "$env:LOCALAPPDATA\Programs\easyeda-pro"
        )
        foreach ($d in $dirs) {
            foreach ($n in @('lceda-pro', 'easyeda-pro')) {
                $p = Join-Path $d "$n.exe"
                if (Test-Path -LiteralPath $p) { $exePath = $p; break }
            }
            if ($exePath) { break }
        }
    }
}

if (-not $exePath) {
    Write-Fail ('未找到 lceda-pro / easyeda-pro。' + '安装/升级指引：国内 https://lceda.cn/page/download ，国际 https://easyeda.com/page/download 。安装后确认 lceda-pro 在 PATH，或用 -Exe 指定完整路径。本套件不需要 Node.js。')
}

# ── 2. 有 alive 会话就复用 ───────────────────────────────────────
$doctor = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments @('doctor'))
$alive = Get-AliveSessions -FilePath $exePath

$launched = $false
$sessionId = $null
$mode = if ($Mode -eq 'headless') { 'headless' } else { 'gui' }

if ($alive.Count -eq 0) {
    # ── 3. 启动编辑器 ───────────────────────────────────────────
    $openArgs = @('open')
    if ($Path) { $openArgs += @('--path', $Path) }
    if ($Mode -eq 'headless') { $openArgs += @('--headless', 'true') }

    $opened = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments $openArgs)
    if (-not $opened -or -not $opened.ok) {
        $reason = if ($opened -and $opened.error) { $opened.error.message } else { '未知错误' }
        Write-Fail ("启动失败：" + $reason)
    }
    $launched = $true
    if ($opened.value -and $opened.value.sessionId) { $sessionId = $opened.value.sessionId }

    # ── 4. 轮询直到「连通 + 有 alive 会话」─────────────────────
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $lastState = 'unknown'
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 2
        $d = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments @('doctor'))
        $connected = [bool]($d -and $d.ok -and $d.value -and $d.value.connected)
        $alive = Get-AliveSessions -FilePath $exePath
        $lastState = "connected=$connected aliveSessions=$($alive.Count)"
        if ($connected -and $alive.Count -gt 0) { $doctor = $d; break }
    }
    if ($alive.Count -eq 0) {
        Write-Fail "启动后 ${TimeoutSec}s 内没有可用会话（最后状态：$lastState）。客户端可能弹了登录/更新对话框，或窗口被关掉。"
    }
} else {
    if (-not $sessionId) { $sessionId = $alive[0].sessionId }
}

# ── 5.（可选）关掉本次启动的会话 ─────────────────────────────────
$closed = $false
if ($CloseAfter -and $launched -and $sessionId) {
    $r = Convert-Envelope (Invoke-Cli -FilePath $exePath -Arguments @('session', 'close', '--session', $sessionId, '--destroy'))
    $closed = [bool]($r -and $r.ok)
}

$result = [pscustomobject]@{
    ok            = $true
    launched      = $launched
    mode          = $mode
    executable    = $exePath
    sessionId     = $sessionId
    connected     = [bool]($doctor -and $doctor.value -and $doctor.value.connected)
    bridgeVersion = $(if ($doctor -and $doctor.value) { $doctor.value.bridgeVersion } else { $null })
    aliveSessions = @($alive | ForEach-Object { [pscustomobject]@{ sessionId = $_.sessionId; origin = $_.origin; title = $_.title; path = $_.path } })
    closedAfter   = $closed
}

if ($Text) {
    '嘉立创EDA 启动器'
    "  可执行文件 : $($result.executable)"
    "  本次启动   : $($result.launched)  (mode=$($result.mode))"
    "  bridge     : $($result.bridgeVersion)"
    "  alive 会话 : $($result.aliveSessions.Count) 个"
    foreach ($s in $result.aliveSessions) { "    - $($s.sessionId)  origin=$($s.origin)  $($s.title)" }
    if ($result.closedAfter) { '  已按 -CloseAfter 关闭本次会话' }
    if (-not $result.launched -and $result.aliveSessions.Count -gt 0) { '  （已有可用会话，直接复用，没有另开窗口）' }
} else {
    $result | ConvertTo-Json -Depth 5
}
