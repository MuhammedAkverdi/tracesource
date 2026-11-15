param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'), [switch]$LockFixture)
$ErrorActionPreference = 'Stop'
$spikeRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$compiler = (Get-Command g++.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($compiler -match '[^\x00-\x7F]') {
    if (-not ('TraceClrSpikeBuildPath' -as [type])) {
        Add-Type -TypeDefinition 'using System.Text; using System.Runtime.InteropServices; public static class TraceClrSpikeBuildPath { [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern uint GetShortPathName(string path, StringBuilder output, uint length); }'
    }
    $shortDirectory = New-Object Text.StringBuilder 32768
    $shortLength = [TraceClrSpikeBuildPath]::GetShortPathName((Split-Path -LiteralPath $compiler), $shortDirectory, 32768)
    if ($shortLength -eq 0 -or $shortLength -ge 32768 -or $shortDirectory.ToString() -match '[^\x00-\x7F]') {
        throw 'NATIVE_SPIKE_ASCII_TOOLCHAIN_PATH_UNAVAILABLE'
    }
    $compiler = Join-Path $shortDirectory.ToString() ([IO.Path]::GetFileName($compiler))
}
$compilerRoot = Split-Path (Split-Path $compiler)
$compilerVersion = [string](& $compiler -dumpfullversion)
$compilerVersion = $compilerVersion.Trim()
if ($LASTEXITCODE -ne 0 -or $compilerVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'NATIVE_SPIKE_COMPILER_VERSION' }
$relativeCompiler = [Uri]::UnescapeDataString(([Uri]($OutputDirectory + '\')).MakeRelativeUri([Uri]($compilerRoot + '\')).ToString())
if ($relativeCompiler -match '[^\x00-\x7F]|:') { throw 'NATIVE_SPIKE_ASCII_RELATIVE_TOOLCHAIN_UNAVAILABLE' }
$gccLibraries = $relativeCompiler + 'lib/gcc/x86_64-w64-mingw32/' + $compilerVersion + '/'
$systemLibraries = $relativeCompiler + 'x86_64-w64-mingw32/lib/'
$linker = Join-Path $compilerRoot 'x86_64-w64-mingw32\bin\ld.exe'
# Existing offline toolchain only. No restore/download, no customer build.
# GNU ld's ANSI absolute path handling cannot address USERPROFILE's dotted I.
# The Windows cwd stays Unicode; all ld inputs/outputs are relative on one drive.
$relativeSource = [Uri]::UnescapeDataString(([Uri]($OutputDirectory + '\')).MakeRelativeUri([Uri]($spikeRoot + '\')).ToString())
if ([IO.Path]::IsPathRooted($relativeSource) -or $relativeSource -match ':') { throw 'NATIVE_SPIKE_BUILD_DIFFERENT_DRIVE' }
Push-Location -LiteralPath $OutputDirectory
try {
    $sourceFile = if ($LockFixture) { $relativeSource + '../../../tests/runtime-witness/s2-native-lock/LockFixture.cpp' } else { $relativeSource + 'Profiler.cpp' }
    $objectFile = if ($LockFixture) { 'LockFixture.o' } else { 'Profiler.o' }
    $compilerArguments = @('-std=c++17','-O2','-Wall','-Wextra','-Werror','-c',$sourceFile,($relativeSource + 'Hooks.S'))
    $compile = Start-Process -FilePath $compiler -ArgumentList $compilerArguments -WindowStyle Hidden -Wait -PassThru `
        -RedirectStandardOutput (Join-Path $OutputDirectory 'compile.stdout.log') -RedirectStandardError (Join-Path $OutputDirectory 'compile.log')
    $spikeExit = $compile.ExitCode
    if ($spikeExit -eq 0) {
        # GCC canonicalizes even -B/-L paths to Unicode before spawning ld. Link
        # directly with relative, existing CRT/import libraries instead. Static
        # GCC runtime; no C++/pthread DLL is needed. PE timestamp is deterministic.
        $linkArguments = @('-shared','--entry=DllMainCRTStartup','--enable-auto-image-base','--no-insert-timestamp',
            ($systemLibraries + 'dllcrt2.o'),($gccLibraries + 'crtbegin.o'),$objectFile,'Hooks.o',
            "-L$gccLibraries","-L$systemLibraries",'--start-group','-lgcc','-lgcc_eh','-lmingw32','-lmingwex',
            '-lmsvcrt','-lkernel32','-ladvapi32','-lshell32','-luser32','-lrpcrt4','-luuid','--end-group',
            ($gccLibraries + 'crtend.o'),'-o','TraceClrInvocationSpike.dll')
        $link = Start-Process -FilePath $linker -ArgumentList $linkArguments -WindowStyle Hidden -Wait -PassThru `
            -RedirectStandardOutput (Join-Path $OutputDirectory 'build.stdout.log') -RedirectStandardError (Join-Path $OutputDirectory 'build.log')
        $spikeExit = $link.ExitCode
    }
} finally { $ErrorActionPreference = 'Stop'; Pop-Location }
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'build.exit'), [string]$spikeExit)
Write-Output ('native-build_exit=' + $spikeExit)
exit $spikeExit
