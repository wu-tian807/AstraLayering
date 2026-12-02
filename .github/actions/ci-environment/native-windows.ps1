$ErrorActionPreference = 'Stop'
$cache = $env:ASTRA_CI_NATIVE
$ffmpegBin = Join-Path $cache 'ffmpeg'
$kritaRoot = Join-Path $cache 'krita'

if ($env:ASTRA_CI_NATIVE_HIT -ne 'true') {
    choco install ffmpeg --version=8.0.1 --no-progress --yes
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    choco install krita --version=5.3.1 --no-progress --yes
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $ffmpegTools = Join-Path $env:ChocolateyInstall 'lib\ffmpeg\tools'
    $ffmpegSources = @(Get-ChildItem -LiteralPath $ffmpegTools -Filter ffmpeg.exe -Recurse -File)
    if ($ffmpegSources.Count -ne 1) { throw "Expected one FFmpeg binary in $ffmpegTools" }

    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    Copy-Item -LiteralPath ($ffmpegSources[0].DirectoryName) -Destination $ffmpegBin -Recurse
    $kritaInstall = Join-Path $env:ProgramFiles 'Krita (x64)'
    Copy-Item -LiteralPath $kritaInstall -Destination $kritaRoot -Recurse
}

$ffmpeg = Join-Path $ffmpegBin 'ffmpeg.exe'
$krita = Join-Path $kritaRoot 'bin\krita.exe'
$python = (Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
foreach ($path in @($ffmpeg, $krita, $python)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing native test tool: $path" }
}
& $ffmpeg -version
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $python -c 'import sys; print(sys.executable)'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
"ASTRA_STUDIO_FFMPEG=$ffmpeg" >> $env:GITHUB_ENV
"ASTRA_TEST_KRITA=$krita" >> $env:GITHUB_ENV
"ASTRA_TEST_PYTHON=$python" >> $env:GITHUB_ENV
$ffmpegBin >> $env:GITHUB_PATH
