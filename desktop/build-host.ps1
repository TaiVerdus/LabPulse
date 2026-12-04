[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$WebView2Package
)
$ErrorActionPreference = 'Stop'
$version = '1.0.2535.41'
$expectedHash = 'C9C5518E4D7EFA9079AD87BAFB64F3C8E8EDCA0E95D34DF878034B880A7AF56B'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$output = [IO.Path]::GetFullPath($OutputDirectory)
$sdk = $WebView2Package
if (!$sdk) {
    $sdk = Join-Path ([IO.Path]::GetTempPath()) "microsoft.web.webview2.$version.nupkg"
    if (!(Test-Path -LiteralPath $sdk)) {
        $uri = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
        Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $sdk
    }
}
if ((Get-FileHash -LiteralPath $sdk -Algorithm SHA256).Hash -ne $expectedHash) {
    throw "WebView2 SDK checksum mismatch. Supply the official Microsoft.Web.WebView2 $version package."
}

$licenses = Join-Path $output 'licenses'
[void][IO.Directory]::CreateDirectory($licenses)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $sdk).Path)
try {
    $files = @{
        'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
        'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
        'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll'
        'LICENSE.txt' = 'licenses/WebView2-LICENSE.txt'
        'NOTICE.txt' = 'licenses/WebView2-NOTICE.txt'
    }
    foreach ($file in $files.GetEnumerator()) {
        $destination = Join-Path $output $file.Value
        [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($file.Key), $destination, $true)
    }
} finally { $archive.Dispose() }

# Build a multi-resolution icon from the same artwork as the application window.
Add-Type -AssemblyName System.Drawing
$art = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot 'runtime/app/labpulse-icon.png'))
$iconFile = Join-Path $output 'LabPulse.ico'
try {
    $frames = foreach ($size in @(16, 32, 48, 256)) {
        $bitmap = New-Object Drawing.Bitmap ($size, $size)
        $canvas = [Drawing.Graphics]::FromImage($bitmap)
        $stream = New-Object IO.MemoryStream
        try {
            $canvas.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $canvas.DrawImage($art, 0, 0, $size, $size)
            $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
            [pscustomobject]@{ Size = $size; Data = $stream.ToArray() }
        } finally { $stream.Dispose(); $canvas.Dispose(); $bitmap.Dispose() }
    }
    $writer = New-Object IO.BinaryWriter ([IO.File]::Create($iconFile))
    try {
        $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$frames.Count)
        $offset = 6 + 16 * $frames.Count
        foreach ($frame in $frames) {
            $dimension = [byte]($frame.Size % 256)
            $writer.Write($dimension); $writer.Write($dimension); $writer.Write([uint16]0)
            $writer.Write([uint16]1); $writer.Write([uint16]32)
            $writer.Write([uint32]$frame.Data.Length); $writer.Write([uint32]$offset)
            $offset += $frame.Data.Length
        }
        foreach ($frame in $frames) { $writer.Write([byte[]]$frame.Data) }
    } finally { $writer.Dispose() }
} finally { $art.Dispose() }

$sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'host') -Filter '*.cs' | ForEach-Object FullName)
& $compiler /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ `
    "/out:$output\LabPulse.exe" "/win32manifest:$PSScriptRoot\host\LabPulse.manifest" "/win32icon:$iconFile" `
    /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
    "/reference:$output\Microsoft.Web.WebView2.Core.dll" "/reference:$output\Microsoft.Web.WebView2.WinForms.dll" @sources
if ($LASTEXITCODE -ne 0) { throw "LabPulse host compilation failed ($LASTEXITCODE)." }
