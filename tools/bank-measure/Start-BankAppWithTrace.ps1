# Windows PowerShell 5.1. All customer output stays in memory and is discarded.
# The pinned S1 receiver owns the application and injects witness environment only into it.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

function Stop-BankLaunch([string]$Code, [string]$Message, [int]$ExitCode = 1) {
    [Console]::Error.WriteLine($Code + ': ' + $Message)
    exit $ExitCode
}
function Usage {
    Stop-BankLaunch 'BANK_TRACE_ARGUMENT_ERROR' 'Kullanim: START_BANK_APP_WITH_TRACE.cmd [--package-pin SHA256] --role WEB|API --project Web.csproj [--profile ad | --urls <adres> [--environment ad]] veya -- dotnet uygulama.dll [argumanlar] veya --vs-f5' 2
}
function Get-NormalizedPath([string]$Path) {
    if (-not $Path) { return $Path }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full -match '^\\\\\?\\') { $full = $full -replace '^\\\\\?\\','' }
    if (Test-Path -LiteralPath $full) {
        return (Get-Item -LiteralPath $full).FullName
    }
    $parts = [System.Collections.Generic.List[string]]::new()
    $curr = $full
    while ($curr -and -not (Test-Path -LiteralPath $curr)) {
        $parts.Add([IO.Path]::GetFileName($curr))
        $curr = [IO.Path]::GetDirectoryName($curr)
    }
    if ($curr -and (Test-Path -LiteralPath $curr)) {
        $norm = (Get-Item -LiteralPath $curr).FullName
        for ($i = $parts.Count - 1; $i -ge 0; $i--) {
            $norm = [IO.Path]::Combine($norm, $parts[$i])
        }
        return $norm
    }
    return $full
}

function Quote-ChildArgument([string]$Value) {
    # CommandLineToArgvW escaping, including empty values and terminal backslashes.
    return '"' + ([regex]::Replace([regex]::Replace($Value, '(\\*)"', '$1$1\"'), '(\\+)$', '$1$1')) + '"'
}
function Run-PrivateChild([string]$Executable, [string[]]$Arguments, [System.Collections.IDictionary]$Environment = @{}, [string]$WorkingDirectory = $null) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = Get-NormalizedPath $Executable
    $info.Arguments = (($Arguments | ForEach-Object { Quote-ChildArgument $_ }) -join ' ')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    if ($WorkingDirectory) {
        $info.WorkingDirectory = Get-NormalizedPath $WorkingDirectory
    } else {
        $info.WorkingDirectory = Get-NormalizedPath (Get-Location).Path
    }
    # No SetEnvironmentVariable / $env assignment, machine or user environment mutation.
    foreach ($key in @($info.EnvironmentVariables.Keys)) {
        if ($key -like 'TRACE_RW_*' -or $key -eq 'DOTNET_STARTUP_HOOKS') { $info.EnvironmentVariables.Remove($key) }
    }
    $info.EnvironmentVariables['DOTNET_CLI_TELEMETRY_OPTOUT'] = '1'
    $info.EnvironmentVariables['DOTNET_SKIP_FIRST_TIME_EXPERIENCE'] = '1'
    if ($info.EnvironmentVariables.ContainsKey('TEMP')) {
        $info.EnvironmentVariables['TEMP'] = Get-NormalizedPath $info.EnvironmentVariables['TEMP']
    }
    if ($info.EnvironmentVariables.ContainsKey('TMP')) {
        $info.EnvironmentVariables['TMP'] = Get-NormalizedPath $info.EnvironmentVariables['TMP']
    }
    if ($Environment) {
        foreach ($k in $Environment.Keys) {
            $val = [string]$Environment[$k]
            if ($k -in @('TEMP', 'TMP')) { $val = Get-NormalizedPath $val }
            $info.EnvironmentVariables[$k] = $val
        }
    }
    $child = New-Object Diagnostics.Process
    $child.StartInfo = $info
    try {
        if (-not $child.Start()) { throw 'launch' }
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        if (-not $child.WaitForExit(10000)) {
            $child.Kill()
            $child.WaitForExit()
            throw 'timeout'
        }
        # Arbitrary stderr never reaches the operator or a log.
        $null = $stderr.GetAwaiter().GetResult()
        return [pscustomobject]@{ ExitCode = $child.ExitCode; Output = $stdout.GetAwaiter().GetResult() }
    } finally { $child.Dispose() }
}
function Hash([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Read-PackageFile([string]$Relative) {
    if ($Relative -notin @('runtime-witness/integrity.json', 'runtime-witness/Hook/TraceRuntimeWitnessHook.dll',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.dll',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.deps.json',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json',
        'runtime-witness/runtime-matrix.json')) { throw 'package' }
    $current = $PSScriptRoot
    foreach ($part in $Relative.Split('/')) {
        $current = Join-Path $current $part
        if ((Get-Item -LiteralPath $current -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'package' }
    }
    return $current
}

$inputArgs = @($args)
$pin = [Environment]::GetEnvironmentVariable('TRACE_RW_PACKAGE_PIN')
if ($inputArgs.Count -gt 0 -and $inputArgs[0] -ceq '--package-pin') {
    if ($inputArgs.Count -lt 3) { Usage }
    $pin = $inputArgs[1]
    $inputArgs = @($inputArgs | Select-Object -Skip 2)
}
if ($inputArgs.Count -eq 1 -and $inputArgs[0] -ceq '--vs-f5') {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_VS_ENV_UNVERIFIED' 'S1 alicisi VS F5 surecini ve ortam mirasini dogrulayamiyor. Onceden derlenmis DLL ile --role WEB veya API kullanin.' 3
}
if ($inputArgs.Count -lt 4 -or $inputArgs[0] -cne '--role' -or $inputArgs[1] -cnotin @('WEB','API')) { Usage }
if ($inputArgs.Count -gt 37 -or @($inputArgs | Where-Object { $_.Length -gt 1024 -or $_ -match '[\x00\r\n]' }).Count) { Usage }

$role = $inputArgs[1]
$command = $null
$dll = $null
$applicationArgs = @()
$extractedEnv = [ordered]@{}

if ($inputArgs[2] -ceq '--project') {
    if ($inputArgs.Count -lt 4) { Usage }
    $projectArg = $inputArgs[3]
    $remaining = @($inputArgs | Select-Object -Skip 4)
    $profileArg = $null
    $urlsArg = $null
    $envArg = $null

    for ($i = 0; $i -lt $remaining.Count; $i++) {
        $flag = $remaining[$i]
        if ($flag -ceq '--profile') {
            if ($i + 1 -ge $remaining.Count) { Usage }
            $i++
            $profileArg = $remaining[$i]
        } elseif ($flag -ceq '--urls') {
            if ($i + 1 -ge $remaining.Count) { Usage }
            $i++
            $urlsArg = $remaining[$i]
        } elseif ($flag -ceq '--environment') {
            if ($i + 1 -ge $remaining.Count) { Usage }
            $i++
            $envArg = $remaining[$i]
        } else {
            Usage
        }
    }

    if ($profileArg -and $urlsArg) { Usage }

    if ($projectArg -notmatch '(?i)\.csproj$') {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PROJECT_INVALID' 'Belirtilen proje dosyasi .csproj uzantili olmalidir.' 2
    }
    $projectFullPath = Get-NormalizedPath $projectArg
    if (-not (Test-Path -LiteralPath $projectFullPath -PathType Leaf)) {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PROJECT_NOT_FOUND' 'Belirtilen .csproj dosyasi bulunamadi.' 3
    }
    $projectDir = Get-NormalizedPath ([IO.Path]::GetDirectoryName($projectFullPath))
    $launchSettingsPath = Join-Path $projectDir 'Properties\launchSettings.json'

    if ($urlsArg) {
        $applicationUrl = $urlsArg
        $extractedEnv['ASPNETCORE_URLS'] = [string]$applicationUrl
        $extractedEnv['ASPNETCORE_CONTENTROOT'] = $projectDir
        $extractedEnv['DOTNET_CONTENTROOT'] = $projectDir
        $applicationArgs += @('--urls', $applicationUrl)
        $applicationArgs += @('--contentRoot', $projectDir)
        if ($envArg) {
            $extractedEnv['ASPNETCORE_ENVIRONMENT'] = [string]$envArg
            $applicationArgs += @('--environment', $envArg)
            Write-Output ("Profil olmadan baslatiliyor: urls=" + $applicationUrl + ", environment=" + $envArg)
        } else {
            Write-Output "UYARI: Ortam belirtilmedi (--environment); ASP.NET varsayılani kullanilacak."
            Write-Output ("Profil olmadan baslatiliyor: urls=" + $applicationUrl)
        }
    } else {
        if (-not (Test-Path -LiteralPath $launchSettingsPath -PathType Leaf)) {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_NOT_FOUND' 'Properties/launchSettings.json dosyasi bulunamadi. Profil olmadan baslatmak icin --urls <adres> [--environment <ortam>] secenegini kullanin.' 3
        }
        try {
            $launchSettings = Get-Content -LiteralPath $launchSettingsPath -Encoding UTF8 -Raw | ConvertFrom-Json
        } catch {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_INVALID' 'Properties/launchSettings.json dosyasi gecersiz JSON.' 3
        }
        $profiles = $launchSettings.profiles
        if (-not $profiles) {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_NO_PROFILES' 'launchSettings.json icinde profiles tanimi bulunamadi.' 3
        }
        $selectedProfile = $null
        if ($profileArg) {
            foreach ($prop in $profiles.PSObject.Properties) {
                if ([string]::Equals($prop.Name, $profileArg, [StringComparison]::OrdinalIgnoreCase)) {
                    $selectedProfile = $prop.Value
                    break
                }
            }
            if (-not $selectedProfile) {
                Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PROFILE_NOT_FOUND' "Belirtilen profil ($profileArg) launchSettings.json icinde bulunamadi." 3
            }
        } else {
            foreach ($prop in $profiles.PSObject.Properties) {
                if ($prop.Value.commandName -ceq 'Project') {
                    $selectedProfile = $prop.Value
                    break
                }
            }
            if (-not $selectedProfile) {
                Stop-BankLaunch 'TRACE_STOPPED_RW_S1_NO_PROJECT_PROFILE' 'launchSettings.json icinde commandName=Project olan profil bulunamadi.' 3
            }
        }
        if ($selectedProfile.commandName -in @('IISExpress', 'IIS')) {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_IIS_EXPRESS_UNSUPPORTED' 'IIS Express profili desteklenmiyor; commandName=Project profili kullanin.' 3
        }
        if ($selectedProfile.commandName -cne 'Project') {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PROFILE_COMMAND_UNSUPPORTED' ('Yalniz commandName=Project profili desteklenir; ' + $selectedProfile.commandName + ' profili desteklenmez.') 3
        }

        $envKeyCount = 0
        if ($selectedProfile.environmentVariables) {
            foreach ($prop in $selectedProfile.environmentVariables.PSObject.Properties) {
                $extractedEnv[$prop.Name] = [string]$prop.Value
                $envKeyCount++
            }
        }
        $applicationUrl = $selectedProfile.applicationUrl
        if (-not [string]::IsNullOrEmpty($applicationUrl)) {
            $extractedEnv['ASPNETCORE_URLS'] = [string]$applicationUrl
        }
        $extractedEnv['ASPNETCORE_CONTENTROOT'] = $projectDir
        $extractedEnv['DOTNET_CONTENTROOT'] = $projectDir
        Write-Output ("Profil ortami yuklendi (anahtar sayisi: " + $envKeyCount + ").")
        if ($envKeyCount -gt 0) {
            Write-Output ("UYARI: " + $envKeyCount + " değişken yapılandırma argümanı olarak aktarıldı; uygulama kodu ortamdan doğrudan okuyorsa göremez.")
        }

        if (-not [string]::IsNullOrEmpty($applicationUrl)) {
            $applicationArgs += @('--urls', $applicationUrl)
        }
        $applicationArgs += @('--contentRoot', $projectDir)
        foreach ($entry in $extractedEnv.GetEnumerator()) {
            $key = $entry.Key
            $val = [string]$entry.Value
            if ($key -in @('ASPNETCORE_URLS', 'DOTNET_URLS', 'URLS')) {
                if ([string]::IsNullOrEmpty($applicationUrl)) {
                    $applicationArgs += @('--urls', $val)
                }
            } elseif ($key -in @('ASPNETCORE_CONTENTROOT', 'DOTNET_CONTENTROOT', 'CONTENTROOT')) {
                # Zaten --contentRoot olarak eklendi
            } elseif ($key -in @('ASPNETCORE_ENVIRONMENT', 'DOTNET_ENVIRONMENT', 'ENVIRONMENT')) {
                $applicationArgs += @('--environment', $val)
            } elseif ($key -match '^(ASPNETCORE|DOTNET)_(.+)$') {
                $configKey = $Matches[2] -replace '__', ':'
                $applicationArgs += ('--' + $configKey + '=' + $val)
            } else {
                $configKey = $key -replace '__', ':'
                $applicationArgs += ('--' + $configKey + '=' + $val)
            }
        }
    }

    try {
        $projectXml = [xml](Get-Content -LiteralPath $projectFullPath -Encoding UTF8 -Raw)
        $assemblyName = $null
        $tfm = $null
        foreach ($pg in $projectXml.Project.PropertyGroup) {
            if (-not $assemblyName -and $pg.AssemblyName) { $assemblyName = $pg.AssemblyName.Trim() }
            if (-not $tfm -and $pg.TargetFramework) { $tfm = $pg.TargetFramework.Trim() }
        }
    } catch { throw 'csproj' }
    if (-not $assemblyName) {
        $assemblyName = [IO.Path]::GetFileNameWithoutExtension($projectFullPath)
    }

    $binDir = Join-Path $projectDir 'bin'
    if (-not (Test-Path -LiteralPath $binDir -PathType Container)) {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_BUILD_OUTPUT_NOT_FOUND' "Derleme ciktisi bulunamadi. Once Visual Studio'da Build yapin." 3
    }
    $candidates = @(Get-ChildItem -LiteralPath $binDir -Recurse -Filter ($assemblyName + '.dll') -File | Where-Object {
        $rel = $_.FullName.Substring($binDir.Length).TrimStart('\', '/')
        $parts = $rel -split '[\\/]'
        if ($parts.Count -lt 3) { return $false }
        if ($tfm -and $parts[1] -cne $tfm) { return $false }
        $configPath = [IO.Path]::ChangeExtension($_.FullName, '.runtimeconfig.json')
        Test-Path -LiteralPath $configPath -PathType Leaf
    })
    if ($candidates.Count -eq 0) {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_BUILD_OUTPUT_NOT_FOUND' "Derleme ciktisi bulunamadi. Once Visual Studio'da Build yapin." 3
    }
    if ($candidates.Count -gt 1) {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_MULTIPLE_BUILD_OUTPUTS' ('Birden cok derleme ciktisi bulundu (aday sayisi: ' + $candidates.Count + '). Once Visual Studio ile temizleyin veya tek profil secin.') 3
    }
    $dll = Get-NormalizedPath $candidates[0].FullName
    $command = 'dotnet'
} elseif ($inputArgs[2] -ceq '--') {
    if ($inputArgs.Count -lt 5) { Usage }
    $command = $inputArgs[3]
    $dll = Get-NormalizedPath $inputArgs[4]
    $applicationArgs = @($inputArgs | Select-Object -Skip 5)
    if ($command -notmatch '^(dotnet|dotnet\.exe|.+[\\/]dotnet(\.exe)?)$' -or $dll -notmatch '\.dll$') {
        Stop-BankLaunch 'TRACE_STOPPED_RW_S1_REPO_WRITE_FORBIDDEN' 'Yalniz onceden derlenmis dotnet uygulama.dll desteklenir; run, build, restore ve keyfi komutlar desteklenmez.' 3
    }
} else {
    Usage
}

if ($applicationArgs.Count -gt 32) {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_ARGUMENT_LIMIT' ('Uygulama arguman sayisi alici sinirini asti (en fazla 32 arguman, bulunan: ' + $applicationArgs.Count + ').') 3
}
if (@($applicationArgs | Where-Object { $_.Length -gt 1024 }).Count -gt 0) {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_ARGUMENT_LIMIT' 'Uygulama arguman uzunlugu alici sinirini asti (en fazla 1024 karakter).' 3
}

if ($pin -cnotmatch '^[a-f0-9]{64}$') {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PACKAGE_PIN' 'Bagimsiz paket SHA256 pini gerekli; --package-pin kullanin.'
}

try {
    $package = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'MANIFEST.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    if ($package.witnessPackage.integritySha256 -cne $pin) { throw 'package' }
    foreach ($relative in @('runtime-witness/integrity.json', 'runtime-witness/Hook/TraceRuntimeWitnessHook.dll',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.dll',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.deps.json',
        'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json', 'runtime-witness/runtime-matrix.json')) {
        $file = Read-PackageFile $relative
        if ($package.files.$relative -cnotmatch '^[a-f0-9]{64}$' -or (Hash $file) -cne $package.files.$relative) { throw 'package' }
    }
    $integrityPath = Read-PackageFile 'runtime-witness/integrity.json'
    if ((Hash $integrityPath) -cne $pin) { throw 'package' }
    $integrity = Get-Content -LiteralPath $integrityPath -Encoding UTF8 -Raw | ConvertFrom-Json
    if ($integrity.protocol -ne 1 -or $integrity.hookTfm -cne 'net5.0' -or
        $integrity.hook.file -cne 'Hook/TraceRuntimeWitnessHook.dll' -or
        $integrity.receiver.file -cne 'Receiver/TraceRuntimeWitnessReceiver.dll' -or
        (Hash (Read-PackageFile ('runtime-witness/' + $integrity.hook.file))) -cne $integrity.hook.sha256 -or
        (Hash (Read-PackageFile ('runtime-witness/' + $integrity.receiver.file))) -cne $integrity.receiver.sha256) { throw 'package' }
} catch {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_PACKAGE_PIN' 'Hook veya alici paket pini dogrulanamadi; uygulama baslatilmadi.'
}
if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable('DOTNET_STARTUP_HOOKS'))) {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_EXISTING_HOOK_UNVERIFIED' 'Mevcut startup hook ortami dogrulanamadi; temiz bir konsol kullanin.'
}
if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable('DOTNET_MODIFIABLE_ASSEMBLIES'))) {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_HOT_RELOAD' 'Hot Reload kapatilmadan izleyici baslatilamaz.' 3
}
try {
    $dotnet = Get-NormalizedPath ((Get-Command $command -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source)
    $runtime = Run-PrivateChild $dotnet @('--list-runtimes')
    if ($runtime.ExitCode -ne 0 -or $runtime.Output -notmatch '(?m)^Microsoft.NETCore.App ([5-9]|[1-9][0-9]+)\.[0-9]+\.[0-9]+ ') { throw 'runtime' }
} catch {
    Stop-BankLaunch 'UNVERIFIED_RW_S1_NET5_RUNTIME_NOT_FOUND' '.NET 5 veya ustu calisma zamani bulunamadi. Statik olcum RUN.cmd ile surdurulebilir.' 3
}
try {
    $receiverConfig = Get-Content -LiteralPath (Read-PackageFile 'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json') -Encoding UTF8 -Raw | ConvertFrom-Json
    $framework = $receiverConfig.runtimeOptions.framework
    if ($framework.name -cne 'Microsoft.NETCore.App' -or $framework.version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'runtime' }
    $requiredVersion = [version]$framework.version
    $compatible = $false
    foreach ($line in ($runtime.Output -split '\r?\n')) {
        if ($line -cmatch '^Microsoft.NETCore.App ([0-9]+\.[0-9]+\.[0-9]+) ') {
            $installedVersion = [version]$Matches[1]
            if ($installedVersion.Major -eq $requiredVersion.Major -and $installedVersion.Minor -eq $requiredVersion.Minor -and
                $installedVersion -ge $requiredVersion) { $compatible = $true }
        }
    }
    if (-not $compatible) { throw 'runtime' }
} catch {
    Stop-BankLaunch 'UNVERIFIED_RW_S1_RECEIVER_RUNTIME_NOT_FOUND' 'Pinli S1 alicisinin gerekli .NET runtime surumu bulunamadi. Banka BT ekibi alici runtime uyumunu kontrol etmeli; statik olcum devam edebilir.' 3
}
try {
    $dll = Get-NormalizedPath $dll
    if (-not (Test-Path -LiteralPath $dll -PathType Leaf)) { throw 'application' }
    $config = Get-Content -LiteralPath ([IO.Path]::ChangeExtension($dll, '.runtimeconfig.json')) -Encoding UTF8 -Raw | ConvertFrom-Json
    if ($config.runtimeOptions.tfm -notmatch '^net([5-9]|[1-9][0-9]+)\.[0-9]+$') { throw 'runtime' }
    $clr = [int]$Matches[1]
} catch {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_TFM_INCOMPATIBLE' 'Uygulama .NET 5+ framework-dependent DLL olmali; runtimeconfig okunamadi veya uyumsuz.' 3
}
if ($clr -notin $integrity.runtimeAcceptance) {
    Stop-BankLaunch 'UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED' 'Bu CLR icin paketlenen DLL ile gercek runtime matrisi henuz dogrulanmadi; uygulama baslatilmadi.' 3
}
try {
    $frameworks = @($config.runtimeOptions.frameworks)
    if ($config.runtimeOptions.framework) { $frameworks = @($config.runtimeOptions.framework) }
    if (-not @($frameworks | Where-Object { $_.name -ceq 'Microsoft.AspNetCore.App' }).Count) { throw 'runtime' }
    foreach ($framework in $frameworks) {
        if ($framework.name -cnotin @('Microsoft.NETCore.App', 'Microsoft.AspNetCore.App') -or
            $framework.version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'runtime' }
        $requiredVersion = [version]$framework.version
        if ($requiredVersion.Major -ne $clr) { throw 'runtime' }
        $compatible = $false
        foreach ($line in ($runtime.Output -split '\r?\n')) {
            if ($line -cmatch '^([A-Za-z.]+) ([0-9]+\.[0-9]+\.[0-9]+) ') {
                $name = $Matches[1]; $installedVersion = [version]$Matches[2]
                if ($name -ceq $framework.name -and $installedVersion.Major -eq $requiredVersion.Major -and
                    $installedVersion.Minor -eq $requiredVersion.Minor -and $installedVersion -ge $requiredVersion) { $compatible = $true }
            }
        }
        if (-not $compatible) { throw 'runtime' }
    }
} catch {
    Stop-BankLaunch 'UNVERIFIED_RW_S1_APP_RUNTIME_NOT_FOUND' 'Uygulamanin gerekli .NET/ASP.NET runtime surumu yok veya framework-dependent host desteklenmiyor; uygulama baslatilmadi.' 3
}
try {
    $localAppData = [Environment]::GetFolderPath('LocalApplicationData')
    $locatorPath = [Environment]::GetEnvironmentVariable('TRACE_BANK_WITNESS_LOCATOR')
    if ([string]::IsNullOrEmpty($locatorPath)) { $locatorPath = Join-Path $localAppData 'TRACE\runtime-witness\current.json' }
    $locatorPath = Get-NormalizedPath $locatorPath
    if (-not [IO.Path]::IsPathRooted($locatorPath)) { throw 'locator' }
    if ((Get-Item -LiteralPath $locatorPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'locator' }
    $locator = Get-Content -LiteralPath $locatorPath -Encoding UTF8 -Raw | ConvertFrom-Json
    $normRecPath = Get-NormalizedPath $locator.receiverPath
    if ($locator.protocol -ne 1 -or $locator.packagePin -cne $pin -or
        $locator.receiverSha256 -cne $integrity.receiver.sha256 -or
        $locator.controlPipe -cnotmatch '^trace-rw-control-[a-f0-9]{32}$' -or
        $locator.receiverPid -isnot [int] -or $locator.receiverPid -le 0 -or
        $locator.receiverTicks -cnotmatch '^\d{18}$' -or
        -not [IO.Path]::IsPathRooted($normRecPath) -or (Hash $normRecPath) -cne $integrity.receiver.sha256) { throw 'locator' }
    $receiverProcess = Get-Process -Id $locator.receiverPid -ErrorAction Stop
    if ($receiverProcess.StartTime.ToUniversalTime().Ticks.ToString() -cne $locator.receiverTicks) { throw 'locator' }
    # The S1 receiver launches through its own dotnet host; do not silently substitute another command host.
    $normProcPath = Get-NormalizedPath $receiverProcess.Path
    if (-not [string]::Equals($dotnet, $normProcPath, [StringComparison]::OrdinalIgnoreCase)) { throw 'locator' }
} catch {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_SERVER_IDENTITY' 'Ayni pinli paketle TRACE Pilot once baslatilmali; yerel alici kimligi dogrulanamadi.'
}

$locatorDir = Split-Path -Parent $locatorPath
$statusFiles = @(
    (Join-Path $locatorDir ('status-' + $role.ToLowerInvariant() + '.json')),
    (Join-Path $locatorDir 'status.json')
)
$launchStartTimeUtc = [DateTime]::UtcNow.AddSeconds(-1)
foreach ($sf in $statusFiles) {
    if (Test-Path -LiteralPath $sf -PathType Leaf) {
        Remove-Item -LiteralPath $sf -Force -ErrorAction SilentlyContinue
    }
}

try {
    $clientArgs = @($normRecPath, '--launch', $locator.controlPipe, [string]$locator.receiverPid,
        $locator.receiverTicks, $locator.receiverSha256, $role, $dll) + $applicationArgs
    $result = Run-PrivateChild $dotnet $clientArgs $extractedEnv
    $code = $result.Output.Trim()
    if ($result.ExitCode -eq 0 -and $code -ceq 'RW_S1_LAUNCHED') {
        Write-Output 'RW_S1_LAUNCHED: Baslatma istegi iletildi. Izleyici handshake bekleniyor...'
        $deadline = [DateTime]::UtcNow.AddSeconds(8)
        $handshakeReported = $false
        while ([DateTime]::UtcNow -lt $deadline) {
            Start-Sleep -Milliseconds 100
            foreach ($sf in $statusFiles) {
                if (Test-Path -LiteralPath $sf -PathType Leaf) {
                    try {
                        $st = Get-Content -LiteralPath $sf -Encoding UTF8 -Raw | ConvertFrom-Json
                        $statusTimeUtc = [DateTime]::MinValue
                        $hasValidTime = $false
                        if ($st.updatedAtUtc -and [DateTime]::TryParse([string]$st.updatedAtUtc, [ref]$statusTimeUtc)) {
                            if ($statusTimeUtc.ToUniversalTime() -ge $launchStartTimeUtc) {
                                $hasValidTime = $true
                            }
                        }
                        if (-not $hasValidTime) { continue }
                        if ($st.protocol -eq 1 -and $st.receiverPid -eq $locator.receiverPid -and
                            ($st.role -ceq $role -or $st.role -ceq 'ALL')) {
                            if ($st.status -ceq 'CONNECTED') {
                                Write-Output 'İzleyici bağlandı'
                                $handshakeReported = $true
                                exit 0
                            } elseif ($st.status -ceq 'STOPPED') {
                                $stopCode = $st.code
                                if ([string]::IsNullOrEmpty($stopCode)) { $stopCode = 'TRACE_STOPPED_RW_S1_HANDSHAKE_REQUIRED' }
                                Stop-BankLaunch $stopCode ('İzleyici bağlanamadı: ' + $stopCode) 1
                            }
                        }
                    } catch { }
                }
            }
        }
        if (-not $handshakeReported) {
            Stop-BankLaunch 'TRACE_STOPPED_RW_S1_HANDSHAKE_TIMEOUT' 'İzleyici bağlanamadı: TRACE_STOPPED_RW_S1_HANDSHAKE_TIMEOUT' 1
        }
    }
    if ($code -cmatch '^TRACE_STOPPED_RW_S1_[A-Z_]+$') {
        Stop-BankLaunch $code 'Alici uygulamayi reddetti; izleyici baslatilmadi.'
    }
    throw 'launch'
} catch {
    Stop-BankLaunch 'TRACE_STOPPED_RW_S1_LAUNCH_REFUSED' 'Hook baslatma istegi tamamlanamadi; alici, paket ve .NET uyumunu kontrol edin.'
}
