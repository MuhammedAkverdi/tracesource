function Get-TraceProjectConfig {
    $validatorPath = Join-Path $PSScriptRoot "validate-project-config.mjs"
    $configOutput = @(& node $validatorPath --json-base64)
    $validatorExit = $LASTEXITCODE

    if ($validatorExit -ne 0) {
        exit $validatorExit
    }

    try {
        $configBytes = [Convert]::FromBase64String(($configOutput -join ""))
        $strictUtf8 = New-Object System.Text.UTF8Encoding($false, $true)
        $configJson = $strictUtf8.GetString($configBytes)
        return ($configJson | ConvertFrom-Json -ErrorAction Stop)
    } catch {
        [Console]::Error.WriteLine("[ERR_CONFIG_OUTPUT_INVALID] TRACE project configuration command failed.")
        exit 1
    }
}
