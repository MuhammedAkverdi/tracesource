param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $repo '.trace\rw-s2-impl\native-lock' }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $OutputDirectory) { throw 'NATIVE_LOCK_OUTPUT_NOT_FRESH' }
New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
$head = (& git -C $repo rev-parse HEAD).Trim()
if (@(& git -C $repo status --porcelain).Count) { throw 'NATIVE_LOCK_DIRTY_CANDIDATE' }
$ErrorActionPreference = 'Continue'
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $repo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $OutputDirectory -LockFixture *> (Join-Path $OutputDirectory 'build-focus.log')
$buildExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($buildExit -ne 0) { Write-Output ('native-lock-build_exit=' + $buildExit); exit 1 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativeLockFixture {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr LoadLibrary(string path);
    [DllImport("kernel32.dll", CharSet=CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);
    [DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr module);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint Run();
    public static uint Test(string path) {
        IntPtr module=LoadLibrary(path); if(module==IntPtr.Zero)throw new InvalidOperationException("LOCK_FIXTURE_LOAD");
        try {return ((Run)Marshal.GetDelegateForFunctionPointer(GetProcAddress(module,"TestNativeLocks"),typeof(Run)))();}
        finally {FreeLibrary(module);}
    }
}
'@
$failed = [NativeLockFixture]::Test((Join-Path $OutputDirectory 'TraceClrInvocationSpike.dll'))
$result = @{sourceCommit=$head;state=$(if($failed -eq 0){'PASS'}else{'FAIL'});profiles=29;failed=$failed;wrongConfirmed=0;confirmedClaims=0;scope='OWNED_NATIVE_LOCK_FIXTURE'}
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'summary.json'),($result|ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
$exitCode = if($failed -eq 0){0}else{1}
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'focus.exit'),[string]$exitCode)
Write-Output ('NATIVE_LOCK: 29 profiles / ' + $failed + ' failed / claims0; exit=' + $exitCode)
exit $exitCode
