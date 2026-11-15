$ErrorActionPreference='Stop'
$buildDir=Join-Path (Get-Location) 'pilot/browser/src/TraceBrowser/bin/Release/net9.0-windows/win-x64'
$publishDir=Join-Path (Get-Location) '.trace/a1key-a2/browser'
$files=@('D3DCompiler_47_cor3.dll','PenImc_cor3.dll','PresentationNative_cor3.dll','vcruntime140_cor3.dll','WebView2Loader.dll','wpfgfx_cor3.dll')
$evidence=@()
foreach($name in $files) {
    $source=Join-Path $buildDir $name
    $destination=Join-Path $publishDir $name
    Copy-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
    $sha=(Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash.ToLowerInvariant()
    if((Get-FileHash -Algorithm SHA256 -LiteralPath $destination).Hash.ToLowerInvariant() -ne $sha){throw 'NATIVE_COPY_HASH_MISMATCH'}
    $evidence+=@{name=$name;sha256=$sha;bytes=(Get-Item -LiteralPath $source).Length}
}
$receipt=@{source='own offline build';files=$evidence}
[IO.File]::WriteAllText((Join-Path (Get-Location) '.trace/a1key-a2/native-package.json'),($receipt|ConvertTo-Json -Depth 5)+"`n",[Text.UTF8Encoding]::new($false))
Write-Output 'NATIVE_PACKAGE_FILES=6 HASH_MATCH=6'
