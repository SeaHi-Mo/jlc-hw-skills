#Requires -Version 5.1
<#
.SYNOPSIS
    探测本机嘉立创EDA专业版（EasyEDA Pro）桌面客户端及其内置 CLI。
.DESCRIPTION
    只读：不安装、不启动、不关闭编辑器。
    1. 找可执行文件（PATH 优先，其次常见安装目录）
    2. 读版本（<exe> --help | Out-String 的首行）
    3. 探端点（<exe> doctor），报告编辑器是否连着
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File detect-eda-cli.ps1 -Text
#>
[CmdletBinding()]
param(
    [switch]$Text,
    [string]$Exe
)

$ErrorActionPreference = 'Stop'

function Invoke-EdaCli {
    param([string]$Path, [string[]]$Arguments)
    # 这个程序的 stdout 用 $x = & exe 或 > file 都抓不到，必须管道
    try {
        return (& $Path @Arguments 2>&1 | Out-String).Trim()
    } catch {
        return $null
    }
}

# ---- 1. 定位可执行文件 --------------------------------------------------
$candidates = if ($Exe) { @($Exe) } else {
    $names = @('lceda-pro', 'easyeda-pro')
    $list = @()
    foreach ($n in $names) {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($cmd) { $list += $cmd.Source }
    }
    # 常见安装位置（不保证覆盖，找不到就靠 PATH 或 -Exe）
    $dirs = @(
        "$env:ProgramFiles\lceda-pro", "$env:ProgramFiles\easyeda-pro",
        "${env:ProgramFiles(x86)}\lceda-pro", "${env:ProgramFiles(x86)}\easyeda-pro",
        "$env:LOCALAPPDATA\Programs\lceda-pro", "$env:LOCALAPPDATA\Programs\easyeda-pro"
    )
    foreach ($d in $dirs) {
        foreach ($n in $names) {
            $p = Join-Path $d "$n.exe"
            if (Test-Path -LiteralPath $p) { $list += $p }
        }
    }
    $list
}

$found = @($candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique)

if ($found.Count -eq 0) {
    $msg = '未找到 lceda-pro / easyeda-pro。' + '安装/升级指引：国内 https://lceda.cn/page/download ，国际 https://easyeda.com/page/download 。安装后确认 lceda-pro 在 PATH，或用 -Exe 指定完整路径。本套件不需要 Node.js。'
    if ($Text) { Write-Output $msg } else { Write-Output (@{ ok = $false; error = $msg } | ConvertTo-Json -Depth 4) }
    exit 1
}

# ---- 2. 逐个探测 --------------------------------------------------------
$results = foreach ($exePath in $found) {
    $help = Invoke-EdaCli -Path $exePath -Arguments @('--help')
    $version = $null
    if ($help) {
        $m = [regex]::Match($help, '(\d+\.\d+\.\d+(?:\.[0-9a-f]+)?)')
        if ($m.Success) { $version = $m.Groups[1].Value }
    }

    $edition = if ((Split-Path $exePath -Leaf) -like 'lceda*') { 'lceda-pro (mainland)' } else { 'easyeda-pro (international)' }

    $doctorRaw = Invoke-EdaCli -Path $exePath -Arguments @('doctor')
    $doctor = $null
    if ($doctorRaw) {
        try { $doctor = $doctorRaw | ConvertFrom-Json } catch { }
    }

    [pscustomobject]@{
        edition   = $edition
        executable = $exePath
        version   = $version
        cliUsable = [bool]$help
        reachable = if ($doctor) { [bool]$doctor.ok } else { $false }
        connected = if ($doctor -and $doctor.value) { [bool]$doctor.value.connected } else { $false }
        endpoint  = if ($doctor -and $doctor.value) { $doctor.value.endpoint } else { $null }
    }
}

$results = @($results)

# ---- 3. 输出 ------------------------------------------------------------
if ($Text) {
    "嘉立创EDA CLI 探测"
    "  找到 {0} 个安装" -f $results.Count
    foreach ($r in $results) {
        ""
        "  edition    : {0}" -f $r.edition
        "  executable : {0}" -f $r.executable
        "  version    : {0}" -f $(if ($r.version) { $r.version } else { '(未知)' })
        "  CLI 可用   : {0}" -f $r.cliUsable
        "  端点可达   : {0}" -f $r.reachable
        "  编辑器已连 : {0}" -f $r.connected
        if ($r.endpoint) { "  endpoint   : {0}" -f $r.endpoint }
    }
    ""
    if (-not ($results | Where-Object { $_.connected })) {
        "  提示：connected=false 表示端点活着但编辑器没开 —— 下一步用 `lceda-pro open` 开工程或裸编辑器。"
    }
} else {
    $results | ConvertTo-Json -Depth 5
}
