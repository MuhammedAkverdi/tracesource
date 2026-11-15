param([Parameter(Mandatory=$true)][string]$LocatorPath)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
$temporary = $null
try {
    $full = [IO.Path]::GetFullPath($LocatorPath)
    if ($full -match '^\\\\\?\\') { $full = $full -replace '^\\\\\?\\','' }
    $dir = [IO.Path]::GetDirectoryName($full)
    $path = if ($dir -and (Test-Path -LiteralPath $dir)) {
        Join-Path (Get-Item -LiteralPath $dir).FullName ([IO.Path]::GetFileName($full))
    } else {
        $full
    }
    $content = [Console]::In.ReadToEnd()
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = New-Object Security.AccessControl.FileSecurity
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
    if (Test-Path -LiteralPath $path) {
        if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'LOCATOR_ACL' }
    }
    $temporary = Join-Path ([IO.Path]::GetDirectoryName($path)) ([Guid]::NewGuid().ToString('N') + '.locator-tmp')
    # The file has a protected user-only DACL from creation, before any bytes are written.
    $stream = New-Object IO.FileStream($temporary, [IO.FileMode]::CreateNew,
        [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None,
        4096, [IO.FileOptions]::WriteThrough, $acl)
    try {
        $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($content)
        $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    Move-Item -LiteralPath $temporary -Destination $path -Force
    $actual = Get-Acl -LiteralPath $path
    $rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IsInherited -or
        $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or
        $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) { throw 'LOCATOR_ACL' }
    exit 0
} catch {
    [Console]::Error.WriteLine('TRACE_STOPPED_RW_S1_LOCATOR_ACL')
    exit 1
} finally {
    if ($temporary -and (Test-Path -LiteralPath $temporary)) { Remove-Item -LiteralPath $temporary -Force }
}
