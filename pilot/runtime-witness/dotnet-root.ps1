function Initialize-WitnessDotnet {
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    $explicit = -not [string]::IsNullOrEmpty($env:TRACE_DOTNET_ROOT)
    $root = if ($explicit) { $env:TRACE_DOTNET_ROOT } else { Join-Path ${env:ProgramFiles} 'dotnet' }
    if (-not [IO.Path]::IsPathRooted($root)) { throw 'TRACE_STOPPED_RW_S1_DOTNET_ROOT' }
    $root = [IO.Path]::GetFullPath($root).TrimEnd('\', '/')
    $exe = Join-Path $root 'dotnet.exe'
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'TRACE_STOPPED_RW_S1_DOTNET_ROOT' }
    if (-not $explicit) {
        $command = Get-Command dotnet -CommandType Application -ErrorAction Stop | Select-Object -First 1
        if (-not [string]::Equals([IO.Path]::GetFullPath($command.Source), $exe, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT'
        }
    }
    foreach ($name in @('MSBuildSDKsPath', 'DOTNET_MSBUILD_SDK_RESOLVER_CLI_DIR', 'DOTNET_MSBUILD_SDK_RESOLVER_SDKS_DIR')) {
        if ([Environment]::GetEnvironmentVariable($name)) { throw 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT' }
    }
    # All children, including smoke grandchildren, use the same host and reference packs.
    $env:PATH = $root + [IO.Path]::PathSeparator + $env:PATH
    $env:DOTNET_ROOT = $root; $env:DOTNET_ROOT_X64 = $root
    $env:DOTNET_MULTILEVEL_LOOKUP = '0'; $env:DOTNET_HOST_PATH = $exe
    $env:TRACE_RW_DOTNET_EXE = $exe
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'; $env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE = '1'
    $installed = @(& $exe --list-runtimes)
    if ($LASTEXITCODE -ne 0 -or $installed.Count -eq 0) { throw 'TRACE_STOPPED_RW_S1_DOTNET_ROOT' }
    foreach ($line in $installed) {
        if ($line -notmatch '^(Microsoft\.[A-Za-z.]+) ([0-9.]+) \[(.+)\]$') { throw 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT' }
        $expected = Join-Path (Join-Path $root 'shared') $Matches[1]
        if (-not [string]::Equals([IO.Path]::GetFullPath($Matches[3]).TrimEnd('\'), $expected, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT'
        }
    }
    return [pscustomobject]@{ Exe = $exe; Packs = (Join-Path $root 'packs'); Runtimes = $installed }
}
