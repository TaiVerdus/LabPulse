[CmdletBinding()]
param(
    [int]$PreferredPort = 8765
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $scriptDir
$server = Join-Path $root 'LabPulse\server.js'
$appIndex = Join-Path $root 'LabPulse\app\index.html'

function Write-Info([string]$Message) {
    Write-Host "[LabPulse] $Message"
}

function Write-Err([string]$Message) {
    Write-Host "[LabPulse] $Message" -ForegroundColor Red
}

function Test-LabPulse([int]$Port) {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/api/status" -TimeoutSec 2
        if ($response.StatusCode -ne 200) { return $false }
        $json = $response.Content | ConvertFrom-Json
        return ($null -ne $json.version)
    } catch {
        return $false
    }
}

function Test-PortInUse([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $result = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $result.AsyncWaitHandle.WaitOne(300)) { return $false }
        $client.EndConnect($result)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

if (-not (Test-Path -LiteralPath $server)) {
    Write-Err "找不到 LabPulse\server.js。请确认压缩包已完整解压，并且没有只解压其中一部分。"
    exit 1
}

if (-not (Test-Path -LiteralPath $appIndex)) {
    Write-Err "找不到 LabPulse\app\index.html。请重新完整解压压缩包。"
    exit 1
}

if (Test-LabPulse $PreferredPort) {
    Write-Info "LabPulse 已经在运行：http://127.0.0.1:$PreferredPort"
    Start-Process "http://127.0.0.1:$PreferredPort"
    Start-Sleep -Seconds 1
    exit 0
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    Write-Err "未找到 Node.js。"
    Write-Err "请先安装 Node.js 18 或更高版本，例如：winget install OpenJS.NodeJS.LTS"
    Write-Err "安装后请新开一个命令窗口，再双击 Start-LabPulse.bat。"
    exit 1
}

$nodeExe = $nodeCommand.Source

$port = $PreferredPort
$limit = $PreferredPort + 20
while (Test-PortInUse $port) {
    $port++
    if ($port -gt $limit) {
        Write-Err "端口 $PreferredPort 到 $limit 都被占用了。请关闭占用端口的程序后重试。"
        exit 1
    }
}

if ($port -ne $PreferredPort) {
    Write-Info "端口 $PreferredPort 已被其他程序占用，改用 $port。"
}

Write-Info "正在启动 LabPulse：http://127.0.0.1:$port"
$env:PORT = [string]$port

$process = Start-Process -FilePath $nodeExe -ArgumentList "`"$server`"" -WorkingDirectory $root -NoNewWindow -PassThru

$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if ($process.HasExited) { break }
    if (Test-LabPulse $port) {
        $ready = $true
        break
    }
}

if ($ready) {
    Write-Info "服务已就绪，正在打开浏览器..."
    Start-Process "http://127.0.0.1:$port"
    Write-Info "不要关闭本窗口；关闭窗口就会停止 LabPulse。"
    exit 0
}

Write-Err "LabPulse 未能启动（端口 $port）。"
if ($process.HasExited) {
    Write-Err "Node 进程已退出，退出码：$($process.ExitCode)。"
}
Write-Err "请在包根目录手动运行以查看完整报错：node LabPulse\server.js"
exit 1
