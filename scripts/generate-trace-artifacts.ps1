$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig

$ProjectRoot = [string]$TraceConfig.repositoryRoot
$FrontendRoot = [string]$TraceConfig.frontend.root
$BackendRoot = [string]$TraceConfig.backend.root
$ArtifactsDir = [string]$TraceConfig.artifacts.outputDir
$ExpectedHead = [string]$TraceConfig.git.commitHash
$ManifestPath = Join-Path $ArtifactsDir "manifest.json"
$JavaIndexPath = Join-Path $ArtifactsDir "java-index.json"
$StagingDir = $null
$ExitCode = 0

$ManagedEnvironment = @(
    "TRACE_ENABLED",
    "TRACE_ACCESS_TOKEN",
    "TRACE_MANIFEST_DIR",
    "TRACE_ARTIFACTS_DIR",
    "TRACE_JAVA_INDEX_PATH",
    "TRACE_BUILD_ID",
    "TRACE_EXPECTED_GIT_COMMIT",
    "TRACE_JAVA_INDEX_SHA256",
    "TRACE_PROVENANCE_REQUIRED"
)
$PreviousEnvironment = @{}
foreach ($Name in $ManagedEnvironment) {
    $PreviousEnvironment[$Name] = [Environment]::GetEnvironmentVariable($Name, "Process")
}

function Throw-TraceGenerationError {
    param(
        [string]$Code,
        [string]$Message
    )

    $Exception = New-Object System.InvalidOperationException($Message)
    $Exception.Data["TraceCode"] = $Code
    throw $Exception
}

function Get-RepositoryHead {
    $HeadOutput = & git -C $ProjectRoot rev-parse HEAD
    if ($LASTEXITCODE -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_GIT_HEAD" "Unable to establish repository HEAD."
    }

    $Head = (($HeadOutput | ForEach-Object { [string]$_ }) -join "`n").Trim()
    if ($Head -cnotmatch "^[0-9a-f]{40}$") {
        Throw-TraceGenerationError "ERR_TRACE_GIT_HEAD" "Repository HEAD is not an exact lowercase commit identity."
    }
    return $Head
}

function Assert-RepositoryIdentity {
    param([string]$Phase)

    $CurrentHead = Get-RepositoryHead
    if ($CurrentHead -cne $ExpectedHead) {
        Throw-TraceGenerationError "ERR_TRACE_HEAD_CHANGED" "Repository HEAD changed during TRACE artifact generation."
    }

    $StatusOutput = & git -C $ProjectRoot status --porcelain --untracked-files=all
    if ($LASTEXITCODE -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_GIT_STATUS" "Unable to establish repository worktree state."
    }
    if ($StatusOutput) {
        Throw-TraceGenerationError "ERR_TRACE_REPOSITORY_DIRTY" "Repository became dirty during TRACE artifact generation."
    }
}

function Read-TraceJson {
    param(
        [string]$Path,
        [string]$MissingCode,
        [string]$MalformedCode
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        Throw-TraceGenerationError $MissingCode "A required TRACE artifact was not generated."
    }

    try {
        $Utf8 = New-Object System.Text.UTF8Encoding($false, $true)
        $JsonText = $Utf8.GetString([IO.File]::ReadAllBytes($Path))
        return $JsonText | ConvertFrom-Json -ErrorAction Stop
    } catch {
        Throw-TraceGenerationError $MalformedCode "A required TRACE artifact is not valid UTF-8 JSON."
    }
}

function Assert-ArtifactIdentity {
    param(
        [object]$Artifact,
        [string]$Kind
    )

    if ($null -eq $Artifact.git -or
        ([string]$Artifact.git.commitHash) -cnotmatch "^[0-9a-f]{40}$" -or
        ([string]$Artifact.git.commitHash) -cne $ExpectedHead) {
        Throw-TraceGenerationError "ERR_TRACE_ARTIFACT_COMMIT_MISMATCH" "$Kind artifact commit identity does not match the generation commit."
    }
    if ($Artifact.git.isClean -ne $true) {
        Throw-TraceGenerationError "ERR_TRACE_ARTIFACT_NOT_CLEAN" "$Kind artifact does not carry clean repository evidence."
    }
}

function Get-TraceFileSha256 {
    param([string]$Path)

    $Stream = [IO.File]::OpenRead($Path)
    $Hasher = [Security.Cryptography.SHA256]::Create()
    try {
        return -join ($Hasher.ComputeHash($Stream) | ForEach-Object { $_.ToString("x2") })
    } finally {
        $Hasher.Dispose()
        $Stream.Dispose()
    }
}

function Remove-FinalArtifactPair {
    foreach ($Path in @($ManifestPath, $JavaIndexPath)) {
        if (Test-Path -LiteralPath $Path) {
            Remove-Item -LiteralPath $Path -Force
        }
    }
}

function Restore-ManagedEnvironment {
    foreach ($Name in $ManagedEnvironment) {
        [Environment]::SetEnvironmentVariable($Name, $PreviousEnvironment[$Name], "Process")
    }
}

try {
    if ($TraceConfig.frontend.strategy -cne "vite" -or $TraceConfig.backend.strategy -cne "maven") {
        Throw-TraceGenerationError "ERR_TRACE_UNSUPPORTED_STRATEGY" "Configured TRACE strategies are not supported by this generator."
    }
    if ($ExpectedHead -cnotmatch "^[0-9a-f]{40}$" -or $TraceConfig.git.isClean -ne $true) {
        Throw-TraceGenerationError "ERR_TRACE_REPOSITORY_DIRTY" "CONFIRMED TRACE artifacts require an exact clean Git identity."
    }

    Assert-RepositoryIdentity "before generation"

    if (-not (Test-Path -LiteralPath $ArtifactsDir -PathType Container)) {
        New-Item -ItemType Directory -Path $ArtifactsDir | Out-Null
    }

    Remove-FinalArtifactPair

    $StagingDir = Join-Path $ArtifactsDir (".trace-generation-" + [Guid]::NewGuid().ToString("N"))
    $ArtifactsFullPath = [IO.Path]::GetFullPath($ArtifactsDir).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $StagingFullPath = [IO.Path]::GetFullPath($StagingDir)
    $RequiredPrefix = $ArtifactsFullPath + [IO.Path]::DirectorySeparatorChar
    if (-not $StagingFullPath.StartsWith($RequiredPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        Throw-TraceGenerationError "ERR_TRACE_STAGING_PATH" "TRACE staging path is outside the configured artifact directory."
    }
    New-Item -ItemType Directory -Path $StagingDir | Out-Null

    $TokenBytes = New-Object byte[] 32
    $Random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $Random.GetBytes($TokenBytes)
    } finally {
        $Random.Dispose()
    }
    $EphemeralToken = -join ($TokenBytes | ForEach-Object { $_.ToString("x2") })

    $BuildIdBytes = New-Object byte[] 32
    $BuildIdRandom = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $BuildIdRandom.GetBytes($BuildIdBytes)
    } finally {
        $BuildIdRandom.Dispose()
    }
    $ExpectedBuildId = -join ($BuildIdBytes | ForEach-Object { $_.ToString("x2") })

    Write-Host "Generating Java TRACE index for exact HEAD=$ExpectedHead"
    & powershell -NoProfile -File (Join-Path $PSScriptRoot "generate-java-index.ps1") -OutputDirectory $StagingDir
    if ($LASTEXITCODE -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_BACKEND_GENERATION" "Java TRACE index generation failed."
    }
    Assert-RepositoryIdentity "after backend generation"

    $StagedJavaIndexPath = Join-Path $StagingDir "java-index.json"
    $JavaIndex = Read-TraceJson $StagedJavaIndexPath "ERR_TRACE_JAVA_INDEX_MISSING" "ERR_TRACE_JAVA_INDEX_MALFORMED"
    Assert-ArtifactIdentity $JavaIndex "Java index"
    if ($null -eq $JavaIndex.records) {
        Throw-TraceGenerationError "ERR_TRACE_JAVA_INDEX_INVALID" "Java index does not contain usable records."
    }
    $JavaIndexSha256 = Get-TraceFileSha256 $StagedJavaIndexPath

    [Environment]::SetEnvironmentVariable("TRACE_ENABLED", "true", "Process")
    [Environment]::SetEnvironmentVariable("TRACE_ACCESS_TOKEN", $EphemeralToken, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_MANIFEST_DIR", $StagingDir, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_ARTIFACTS_DIR", $StagingDir, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_JAVA_INDEX_PATH", $StagedJavaIndexPath, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_BUILD_ID", $ExpectedBuildId, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_EXPECTED_GIT_COMMIT", $ExpectedHead, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_JAVA_INDEX_SHA256", $JavaIndexSha256, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_PROVENANCE_REQUIRED", "true", "Process")

    Write-Host "Generating provenance-bound frontend TRACE manifest for exact HEAD=$ExpectedHead"
    Push-Location -LiteralPath $FrontendRoot
    try {
        & npm run build
        $FrontendExitCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    [Environment]::SetEnvironmentVariable("TRACE_ACCESS_TOKEN", $null, "Process")
    [Environment]::SetEnvironmentVariable("TRACE_ENABLED", $null, "Process")
    if ($FrontendExitCode -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_FRONTEND_GENERATION" "Frontend TRACE manifest generation failed."
    }
    Assert-RepositoryIdentity "after frontend generation"

    $StagedManifestPath = Join-Path $StagingDir "manifest.json"
    $Manifest = Read-TraceJson $StagedManifestPath "ERR_TRACE_MANIFEST_MISSING" "ERR_TRACE_MANIFEST_MALFORMED"
    Assert-ArtifactIdentity $Manifest "Frontend manifest"
    if ($Manifest.git.evidenceLevel -cne "CONFIRMED" -or $null -eq $Manifest.mappings -or $null -eq $Manifest.edges) {
        Throw-TraceGenerationError "ERR_TRACE_MANIFEST_INVALID" "Frontend manifest does not contain CONFIRMED usable evidence."
    }
    if ($Manifest.buildId -cne $ExpectedBuildId -or
        $Manifest.provenance.version -ne 1 -or
        ([string]$Manifest.provenance.javaIndexSha256) -cne $JavaIndexSha256) {
        Throw-TraceGenerationError "ERR_TRACE_PROVENANCE_MISMATCH" "Generated artifact provenance does not match the generation identity."
    }

    & node (Join-Path $PSScriptRoot "verify-runtime-provenance.mjs") --repository-root $ProjectRoot --manifest $StagedManifestPath --java-index $StagedJavaIndexPath
    if ($LASTEXITCODE -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_PROVENANCE_VERIFICATION" "Generated runtime provenance failed verification."
    }

    Move-Item -LiteralPath $StagedManifestPath -Destination $ManifestPath
    Move-Item -LiteralPath $StagedJavaIndexPath -Destination $JavaIndexPath

    $FinalManifest = Read-TraceJson $ManifestPath "ERR_TRACE_MANIFEST_MISSING" "ERR_TRACE_MANIFEST_MALFORMED"
    $FinalJavaIndex = Read-TraceJson $JavaIndexPath "ERR_TRACE_JAVA_INDEX_MISSING" "ERR_TRACE_JAVA_INDEX_MALFORMED"
    Assert-ArtifactIdentity $FinalManifest "Frontend manifest"
    Assert-ArtifactIdentity $FinalJavaIndex "Java index"
    & node (Join-Path $PSScriptRoot "verify-runtime-provenance.mjs") --repository-root $ProjectRoot --manifest $ManifestPath --java-index $JavaIndexPath
    if ($LASTEXITCODE -ne 0) {
        Throw-TraceGenerationError "ERR_TRACE_PROVENANCE_VERIFICATION" "Promoted runtime provenance failed verification."
    }
    Assert-RepositoryIdentity "after promotion"

    Write-Host "TRACE artifacts generated and verified successfully."
} catch {
    $ExitCode = 1
    Remove-FinalArtifactPair
    $TraceCode = $_.Exception.Data["TraceCode"]
    if ([string]::IsNullOrWhiteSpace([string]$TraceCode)) {
        $TraceCode = "ERR_TRACE_ARTIFACT_GENERATION"
    }
    [Console]::Error.WriteLine("[$TraceCode] TRACE artifact generation failed closed.")
} finally {
    Restore-ManagedEnvironment
    if ($null -ne $StagingDir -and (Test-Path -LiteralPath $StagingDir)) {
        $ArtifactsFullPath = [IO.Path]::GetFullPath($ArtifactsDir).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        $StagingFullPath = [IO.Path]::GetFullPath($StagingDir)
        $RequiredPrefix = $ArtifactsFullPath + [IO.Path]::DirectorySeparatorChar
        if ($StagingFullPath.StartsWith($RequiredPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $StagingDir -Recurse -Force
        }
    }
}

exit $ExitCode
