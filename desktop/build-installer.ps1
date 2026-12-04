[CmdletBinding()]
param(
    [string] $WebView2Package,
    [string] $NodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source,
    [string] $NodeLicense,
    [string] $OutputPath,
    [version] $Version = '1.0.0'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
if (!$OutputPath) {
    $OutputPath = Join-Path $repo 'dist/LabPulse-Windows-x64.msi'
}
$OutputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
$work = Join-Path $repo ('.tmp/desktop-msi-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'payload'
$node = (Resolve-Path -LiteralPath $NodeExecutable).ProviderPath
$details = & $node -p 'JSON.stringify([process.version, process.arch, process.platform])' | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $details[1] -ne 'x64' -or $details[2] -ne 'win32') {
    throw 'Supply a Windows x64 node.exe.'
}
if (!$NodeLicense) {
    $NodeLicense = Join-Path $PSScriptRoot "installer/Node-$($details[0])-LICENSE.rtf"
}
if (!(Test-Path -LiteralPath $NodeLicense -PathType Leaf)) {
    throw "Supply -NodeLicense with the complete license for Node.js $($details[0])."
}
if ($Version.Build -lt 0 -or $Version.Revision -ne -1 -or $Version.Major -gt 255 -or $Version.Minor -gt 255 -or $Version.Build -gt 65535) {
    throw 'Supply an MSI product version in major.minor.build format.'
}
$null = New-Item -ItemType Directory -Path $payload
try {
    $hostOptions = @{OutputDirectory = $payload}
    if ($WebView2Package) { $hostOptions.WebView2Package = $WebView2Package }
    & (Join-Path $PSScriptRoot 'build-host.ps1') @hostOptions
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'runtime') -Destination $payload -Recurse
    Copy-Item -LiteralPath $node -Destination (Join-Path $payload 'runtime/node.exe')
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $payload 'licenses')
    $notice = 'Node-' + $details[0] + '-LICENSE' + [IO.Path]::GetExtension($NodeLicense)
    Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $payload "licenses/$notice")
    foreach ($file in 'LabPulse.exe','runtime/node.exe','runtime/server.js','runtime/app/index.html') {
        if (!(Test-Path -LiteralPath (Join-Path $payload $file) -PathType Leaf)) { throw "Missing application file $file." }
    }
    $installer = Join-Path $work 'LabPulse.msi'
    & (Join-Path $PSScriptRoot 'installer/New-Package.ps1') -Payload $payload -Work $work -Msi $installer -Version $Version
    $null = New-Item -ItemType Directory -Path (Split-Path $OutputPath -Parent) -Force
    Copy-Item -LiteralPath $installer -Destination $OutputPath -Force
    Get-Item -LiteralPath $OutputPath
} finally {
    $workPath = [IO.Path]::GetFullPath($work)
    $allowed = [IO.Path]::GetFullPath((Join-Path $repo '.tmp')) + [IO.Path]::DirectorySeparatorChar
    if ($workPath.StartsWith($allowed, [StringComparison]::OrdinalIgnoreCase) -and (Split-Path $workPath -Leaf) -match '^desktop-msi-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $workPath -Recurse -Force
    }
}
