[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$toolRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$entrypoint = Join-Path $toolRoot 'bin\trace-autopilot.mjs'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js is required to run TRACE Autopilot.'
}

# Portable foreground launcher. It does not install a service, modify the registry,
# create a scheduled task, request elevation, or start any model operation.
& node $entrypoint daemon start
exit $LASTEXITCODE
