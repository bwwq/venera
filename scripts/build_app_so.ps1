param(
  [switch]$Deploy,
  [switch]$SyncSource
)

$ErrorActionPreference = "Stop"
$srcDir = Split-Path -Parent $PSScriptRoot
$devDir = Split-Path -Parent $srcDir
$appDir = Split-Path -Parent $devDir
$flutterBin = Join-Path $devDir "flutter\bin"
$pubCache = Join-Path $devDir "pub-cache"
$outDir = Join-Path $devDir "out"

if (-not (Test-Path (Join-Path $flutterBin "flutter.bat"))) {
  throw "Portable Flutter SDK not found at $flutterBin"
}

$env:PUB_CACHE = $pubCache
$env:PATH = "$flutterBin;$env:PATH"

Push-Location $srcDir
try {
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  & flutter --no-version-check assemble "--output=$outDir" "-dTargetPlatform=windows-x64" "-dBuildMode=release" "-dTargetFile=lib/main.dart" "release_bundle_windows-x64_assets"
  if ($LASTEXITCODE -ne 0) {
    throw "flutter assemble failed with exit code $LASTEXITCODE"
  }
  $builtSo = Join-Path $outDir "windows\app.so"
  Write-Host "Built: $builtSo ($((Get-Item $builtSo).Length) bytes)"

  if ($Deploy) {
    $proc = Get-Process -Name "venera" -ErrorAction SilentlyContinue
    if ($proc) {
      Write-Host "Stopping running venera.exe..."
      $proc | ForEach-Object { $_.CloseMainWindow() | Out-Null }
      Start-Sleep -Seconds 2
      if (Get-Process -Name "venera" -ErrorAction SilentlyContinue) {
        Stop-Process -Name "venera" -Force
        Start-Sleep -Seconds 1
      }
    }
    $targetSo = Join-Path $appDir "data\app.so"
    Copy-Item $builtSo $targetSo -Force
    Write-Host "Deployed app.so -> $targetSo"
    $builtTl = Join-Path $outDir "flutter_assets\assets\translation.json"
    $targetTl = Join-Path $appDir "data\flutter_assets\assets\translation.json"
    if (Test-Path $builtTl) {
      Copy-Item $builtTl $targetTl -Force
      Write-Host "Deployed translation.json -> $targetTl"
    }
  }

  if ($SyncSource) {
    $srcJs = Join-Path $srcDir "custom_sources\ehentai.js"
    $dstJs = Join-Path $env:APPDATA "com.github.wgh136\venera\comic_source\ehentai.js"
    Copy-Item $srcJs $dstJs -Force
    Write-Host "Synced ehentai.js -> $dstJs"
  }
} finally {
  Pop-Location
  Remove-Item -Recurse -Force $outDir -ErrorAction SilentlyContinue
}
