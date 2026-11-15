# Operator runtime capability evidence; never independent audit/OWNER acceptance.
function Set-WitnessPackageRuntimeAcceptance {
    param([string]$ManifestPath, [string]$RuntimeMatrix, [string]$ExpectedSourceCommit)
    $ErrorActionPreference = 'Stop'
    try {
        if ($ExpectedSourceCommit -notmatch '^[a-f0-9]{40}$') { throw 'source' }
        $manifest = Get-Content -Encoding UTF8 -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
        $root = [IO.Path]::GetFullPath((Split-Path -Parent $ManifestPath)).TrimEnd('\') + '\'
        $hashes = @{}
        foreach ($name in @('hook', 'receiver')) {
            $entry = $manifest.$name
            if (-not $entry.file -or [IO.Path]::IsPathRooted($entry.file)) { throw 'path' }
            $file = [IO.Path]::GetFullPath((Join-Path $root $entry.file))
            if (-not $file.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw 'path' }
            $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($entry.sha256 -cne $hash) { throw 'hash' }
            $hashes[$name] = $hash
        }
        $rows = Get-Content -Encoding UTF8 -Raw -LiteralPath $RuntimeMatrix | ConvertFrom-Json
        if ($rows -isnot [array] -or $rows.Count -ne 5) { throw 'rows' }
        $accepted = @()
        foreach ($row in $rows) {
            if ($row.clr -isnot [int] -or $row.clr -lt 5 -or $row.clr -gt 9 -or
                $row.control -cne ('S1-P0' + ($row.clr - 4)) -or
                $row.sourceCommit -cne $ExpectedSourceCommit -or $row.state -cne 'PASS' -or
                $row.code -cne 'RW_S1_REAL_RUNTIME_SMOKE' -or $row.exit -isnot [int] -or $row.exit -ne 0 -or
                $row.hookSha256 -cne $hashes.hook -or $row.receiverSha256 -cne $hashes.receiver) { throw 'row' }
            $accepted += $row.clr
        }
        if ((($accepted | Sort-Object) -join ',') -cne '5,6,7,8,9') { throw 'coverage' }
        if ($manifest.protocol -ne 1 -or $manifest.hookTfm -cne 'net5.0') { throw 'manifest' }
        $manifest.runtimeAcceptance = @($accepted | Sort-Object)
        $utf8 = New-Object Text.UTF8Encoding($false)
        [IO.File]::WriteAllText($ManifestPath, ($manifest | ConvertTo-Json -Depth 5) + "`n", $utf8)
        return (Get-FileHash -LiteralPath $ManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    } catch { throw 'TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE' }
}
