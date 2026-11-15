param(
    [ValidateSet('WEB','API')][string]$Role,
    [string]$Dll,
    [string[]]$ApplicationArguments = @(),
    [switch]$VisualStudio
)
$ErrorActionPreference = 'Stop'
if ($VisualStudio) {
    # Fresh VS/child inheritance and no-build/hot-reload cannot currently be certified.
    Write-Output 'TRACE_STOPPED_RW_S1_VS_ENV_UNVERIFIED'
    exit 1
}
if (-not $Role -or -not $Dll -or -not [IO.Path]::IsPathRooted($Dll)) {
    Write-Output 'TRACE_STOPPED_RW_S1_REPO_WRITE_FORBIDDEN'
    exit 1
}
$runtime = Join-Path $PSScriptRoot '..\runtime\runtime-witness-launch.mjs'
& node $runtime --role $Role -- dotnet $Dll @ApplicationArguments
exit $LASTEXITCODE
