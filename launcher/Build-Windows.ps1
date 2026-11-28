param([switch]$GraphicsPreview)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = '1.0.4314.35'
$sdk = Join-Path $env:TEMP "cover-lab-webview2-$version"
$sdkLib = Join-Path $sdk 'lib\net462'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$releaseName = if ($GraphicsPreview) { 'CoverLab-Windows-x64-GraphicsPreview' } else { 'CoverLab-Windows-x64' }
$output = Join-Path $root "release\$releaseName"
$manifest = Join-Path $PSScriptRoot 'CoverLab.manifest'

if (-not (Test-Path -LiteralPath $compiler)) {
    throw 'The Windows x64 .NET Framework C# compiler is required to build the launcher.'
}

Push-Location -LiteralPath $root
try {
    pnpm run build
    if ($LASTEXITCODE -ne 0) { throw 'Game build failed.' }

    if (-not (Test-Path -LiteralPath (Join-Path $sdkLib 'Microsoft.Web.WebView2.WinForms.dll'))) {
        $archive = "$sdk.zip"
        $package = "microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
        Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/$package" -OutFile $archive
        Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
        Remove-Item -LiteralPath $archive
    }

    New-Item -ItemType Directory -Force -Path $output | Out-Null
    $executable = Join-Path $output 'CoverLab.exe'
    $core = Join-Path $sdkLib 'Microsoft.Web.WebView2.Core.dll'
    $forms = Join-Path $sdkLib 'Microsoft.Web.WebView2.WinForms.dll'
    $compilerOptions = @()
    if ($GraphicsPreview) { $compilerOptions += '/define:GRAPHICS_PREVIEW' }
    & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 @compilerOptions "/out:$executable" "/win32manifest:$manifest" `
        /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Net.Http.dll "/reference:$core" "/reference:$forms" `
        (Join-Path $PSScriptRoot 'GameWindow.cs') (Join-Path $PSScriptRoot 'PerformanceMonitor.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Windows launcher build failed.' }

    $loader = Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'
    Copy-Item -LiteralPath $core, $forms, $loader -Destination $output
    Copy-Item -LiteralPath (Join-Path $sdk 'LICENSE.txt') -Destination (Join-Path $output 'WebView2-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $sdk 'NOTICE.txt') -Destination (Join-Path $output 'WebView2-NOTICE.txt')
    if ($GraphicsPreview) {
        Write-Host "Windows project preview: $executable (uses $root\dist)"
        return
    }
    $publishedAssets = Join-Path $output 'dist'
    if (Test-Path -LiteralPath $publishedAssets) {
        $resolvedAssets = (Resolve-Path -LiteralPath $publishedAssets).ProviderPath
        $expectedAssets = [IO.Path]::GetFullPath((Join-Path $root "release\$releaseName\dist"))
        $assetFolder = Get-Item -LiteralPath $resolvedAssets
        if ($resolvedAssets -ne $expectedAssets -or ($assetFolder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Refusing to replace game assets outside the expected release directory.'
        }
        Remove-Item -LiteralPath $resolvedAssets -Recurse -Force
    }
    Copy-Item -LiteralPath (Join-Path $root 'dist') -Destination $output -Recurse -Force
    Write-Host "Windows game: $executable"
}
finally {
    Pop-Location
}
