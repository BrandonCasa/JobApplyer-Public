$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$toolsDirectory = Join-Path $projectRoot '.tools'
New-Item -ItemType Directory -Force $toolsDirectory | Out-Null
$fontDirectory = Join-Path $toolsDirectory 'fonts'
New-Item -ItemType Directory -Force $fontDirectory | Out-Null

if (-not (Test-Path (Join-Path $toolsDirectory 'tectonic.exe'))) {
    $release = Invoke-RestMethod 'https://api.github.com/repos/tectonic-typesetting/tectonic/releases/latest'
    $asset = $release.assets | Where-Object name -Like '*x86_64-pc-windows-msvc.zip' | Select-Object -First 1
    if (-not $asset) { throw 'No Windows Tectonic release asset was found.' }
    $archive = Join-Path $toolsDirectory 'tectonic.zip'
    Invoke-WebRequest $asset.browser_download_url -OutFile $archive
    if ($asset.digest -and $asset.digest.StartsWith('sha256:')) {
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        if ($actual -ne $asset.digest.Substring(7)) { throw 'Tectonic archive checksum mismatch.' }
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $toolsDirectory -Force
}
foreach ($name in @('Roboto-Regular.ttf', 'Roboto-Bold.ttf', 'Roboto-Italic.ttf', 'Roboto-BoldItalic.ttf')) {
    $target = Join-Path $fontDirectory $name
    if (-not (Test-Path -LiteralPath $target)) {
        Invoke-WebRequest "https://raw.githubusercontent.com/googlefonts/roboto/main/src/hinted/$name" -OutFile $target
    }
}
Invoke-WebRequest 'https://raw.githubusercontent.com/googlefonts/roboto/main/LICENSE' -OutFile (Join-Path $fontDirectory 'LICENSE.txt')
Write-Host 'Document tools ready. Run uv sync, then npm run documents.'
Write-Host 'Install/start Ollama separately and run: ollama pull qwen3:14b-q4_K_M'
