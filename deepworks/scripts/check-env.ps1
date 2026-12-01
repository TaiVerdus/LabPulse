[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $scriptDir

$fatal = 0
$optional = 0

function Ok([string]$Message) {
    Write-Host "  [OK]   $Message" -ForegroundColor Green
}

function Fatal([string]$Message) {
    Write-Host "  [必需] $Message" -ForegroundColor Red
    $script:fatal++
}

function Optional-Missing([string]$Message) {
    Write-Host "  [可选] $Message" -ForegroundColor Yellow
    $script:optional++
}

Write-Host ""
Write-Host "LabPulse 环境自检" -ForegroundColor Cyan
Write-Host "包目录：$root"
Write-Host ""

Write-Host "1. 程序文件"
$requiredFiles = @(
    @{ Path = 'LabPulse\server.js'; Name = 'LabPulse\server.js' },
    @{ Path = 'LabPulse\app\index.html'; Name = 'LabPulse\app\index.html' },
    @{ Path = '.opencode\skills\labpulse-review\SKILL.md'; Name = '.opencode\skills\labpulse-review\SKILL.md' },
    @{ Path = 'LabPulse\templates\protocol-template.md'; Name = 'LabPulse\templates\protocol-template.md' }
)
foreach ($item in $requiredFiles) {
    $full = Join-Path $root $item.Path
    if (Test-Path -LiteralPath $full) {
        Ok $item.Name
    } else {
        Fatal "缺少 $($item.Name)，请重新完整解压压缩包"
    }
}

Write-Host ""
Write-Host "2. Node.js（打开界面必需）"
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCommand) {
    $nodeVersion = & node -v 2>$null
    if ("$nodeVersion" -match '^v(\d+)\.') {
        $nodeMajor = [int]$Matches[1]
        if ($nodeMajor -ge 18) {
            Ok "Node.js $nodeVersion"
        } else {
            Fatal "Node.js $nodeVersion 版本过低，需要 18 或更高；winget install OpenJS.NodeJS.LTS"
        }
    } else {
        Ok "Node.js（版本号无法识别：$nodeVersion）"
    }
} else {
    Fatal "未找到 Node.js；安装：winget install OpenJS.NodeJS.LTS（安装后新开命令窗口）"
}

Write-Host ""
Write-Host "3. Python（自己跑复盘时需要）"
$pyExe = $null
$pyPrefix = @()
$pyVersion = $null

if (Get-Command python -ErrorAction SilentlyContinue) {
    $out = & python --version 2>$null
    if ($LASTEXITCODE -eq 0 -and "$out" -match 'Python (\d+)\.(\d+)') {
        $pyExe = 'python'
        $pyVersion = "$out"
        $pyMajor = [int]$Matches[1]
        $pyMinor = [int]$Matches[2]
    }
}

if (-not $pyExe -and (Get-Command py -ErrorAction SilentlyContinue)) {
    $out = & py -3 --version 2>$null
    if ($LASTEXITCODE -eq 0 -and "$out" -match 'Python (\d+)\.(\d+)') {
        $pyExe = 'py'
        $pyPrefix = @('-3')
        $pyVersion = "$out"
        $pyMajor = [int]$Matches[1]
        $pyMinor = [int]$Matches[2]
    }
}

if ($pyExe) {
    if ($pyMajor -gt 3 -or ($pyMajor -eq 3 -and $pyMinor -ge 9)) {
        Ok "$pyVersion（命令：$pyExe $($pyPrefix -join ' ')）"
    } else {
        Optional-Missing "$pyVersion 版本偏低，建议 Python 3.10+；winget install Python.Python.3.12"
    }
} else {
    Optional-Missing "未找到 Python；安装：winget install Python.Python.3.12（安装时勾选 Add Python to PATH）"
}

Write-Host ""
Write-Host "4. numpy 与 scikit-learn（ErrP 分析需要）"
if ($pyExe) {
    $probe = 'import numpy, sklearn; print("numpy", numpy.__version__, "/ scikit-learn", sklearn.__version__)'
    if ($pyExe -eq 'py') {
        $probeOut = & py -3 -c $probe 2>$null
    } else {
        $probeOut = & python -c $probe 2>$null
    }
    if ($LASTEXITCODE -eq 0) {
        Ok "$probeOut"
    } else {
        Optional-Missing "缺少 numpy 或 scikit-learn；运行：python -m pip install numpy scikit-learn"
    }
} else {
    Optional-Missing "Python 不可用，跳过 Python 包检查"
}

Write-Host ""
Write-Host "5. ffmpeg / ffprobe（从录像抽帧需要）"
$ffmpeg = Get-Command ffmpeg -ErrorAction SilentlyContinue
$ffprobe = Get-Command ffprobe -ErrorAction SilentlyContinue
if ($ffmpeg -and $ffprobe) {
    $ffVersion = (& ffmpeg -version 2>$null | Select-Object -First 1)
    Ok "ffmpeg 可用：$ffVersion"
} else {
    if (-not $ffmpeg) { Optional-Missing "未找到 ffmpeg；安装：winget install Gyan.FFmpeg" }
    if (-not $ffprobe) { Optional-Missing "未找到 ffprobe；安装：winget install Gyan.FFmpeg" }
}

Write-Host ""
Write-Host "6. 结果目录写入权限"
$reviews = Join-Path $root 'LabPulse\reviews'
if (-not (Test-Path -LiteralPath $reviews)) {
    try {
        New-Item -ItemType Directory -Force -Path $reviews | Out-Null
    } catch {
        Fatal "无法创建 LabPulse\reviews 目录"
    }
}
if (Test-Path -LiteralPath $reviews) {
    $testFile = Join-Path $reviews ('.write-test-' + [guid]::NewGuid().ToString('N'))
    try {
        [System.IO.File]::WriteAllText($testFile, 'ok')
        Remove-Item -LiteralPath $testFile -Force
        Ok "LabPulse\reviews 可写"
    } catch {
        Fatal "LabPulse\reviews 不可写；请换一个本地目录解压，或检查文件夹权限"
    }
}

Write-Host ""
Write-Host "----------------------------------------"
if ($fatal -eq 0 -and $optional -eq 0) {
    Write-Host "自检通过：可以启动界面，也可以跑完整复盘。" -ForegroundColor Green
} elseif ($fatal -eq 0) {
    Write-Host "界面可以启动，但完整复盘还缺 $optional 项可选依赖（见上方 [可选]）。" -ForegroundColor Yellow
    Write-Host "只回看已有结果可以忽略；要自己抽帧、分析脑电时请补齐。" -ForegroundColor Yellow
} else {
    Write-Host "有 $fatal 项必需依赖缺失，请按上方 [必需] 提示处理后重跑。" -ForegroundColor Red
}
Write-Host "----------------------------------------"

if ($fatal -gt 0) { exit 1 }
exit 0
