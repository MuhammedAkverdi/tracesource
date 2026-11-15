param(
    [string]$OutputDirectory
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig
$ProjectRoot = $TraceConfig.repositoryRoot
$BackendRoot = $TraceConfig.backend.root
$ConfiguredArtifactsDir = $TraceConfig.artifacts.outputDir

if ($OutputDirectory) {
    if (-not (Test-Path -LiteralPath $ConfiguredArtifactsDir -PathType Container) -or
        -not (Test-Path -LiteralPath $OutputDirectory -PathType Container)) {
        Write-Error "Java index output override must be an existing configured artifact subdirectory."
        exit 1
    }
    $ConfiguredCanonical = (Resolve-Path -LiteralPath $ConfiguredArtifactsDir).Path.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $OutputCanonical = (Resolve-Path -LiteralPath $OutputDirectory).Path
    $ConfiguredPrefix = $ConfiguredCanonical + [IO.Path]::DirectorySeparatorChar
    if ($OutputCanonical -cne $ConfiguredCanonical -and
        -not $OutputCanonical.StartsWith($ConfiguredPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Error "Java index output override is outside the configured artifact directory."
        exit 1
    }
    $ArtifactsDir = $OutputCanonical
} else {
    $ArtifactsDir = $ConfiguredArtifactsDir
}

$Status = git -C $ProjectRoot status --porcelain
if ($Status) {
    Write-Error "Repository is dirty. Cannot generate CONFIRMED Java index."
    exit 1
}

$Commit = git -C $ProjectRoot rev-parse HEAD
Write-Host "Generating Java index for exact HEAD=$Commit"

$BackendPom = Join-Path $BackendRoot "pom.xml"
$IndexerPom = Join-Path $PSScriptRoot "../services/java-indexer/pom.xml"
$IndexerJar = Join-Path $PSScriptRoot "../services/java-indexer/target/java-indexer-1.0.0.jar"
$RuntimePom = Join-Path $PSScriptRoot "../services/spring-runtime/pom.xml"
$DepsDir = Join-Path $BackendRoot "build/deps"
$JavaIndexPath = Join-Path $ArtifactsDir "java-index.json"

& mvn -q -f $IndexerPom package -DskipTests
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not (Test-Path -LiteralPath $IndexerJar -PathType Leaf)) { Write-Error "Standalone Java indexer artifact was not produced."; exit 1 }

if (Test-Path -LiteralPath $RuntimePom -PathType Leaf) {
    & mvn -q -f $RuntimePom install -DskipTests
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

& mvn -q -f $BackendPom dependency:copy-dependencies -DincludeScope=compile -DskipTests "-DoutputDirectory=$DepsDir"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not (Test-Path -LiteralPath $DepsDir)) { Write-Error "Failed to generate backend dependency jars."; exit 1 }

& java -jar $IndexerJar $ProjectRoot $BackendRoot $JavaIndexPath $DepsDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$Content = Get-Content -LiteralPath $JavaIndexPath -Raw | ConvertFrom-Json
if ($Content.git.commitHash -ne $Commit -or $Content.git.isClean -ne $true) {
    Write-Error "Failed to generate Java index with expected Git metadata."
    exit 1
}
Write-Host "Java index generated successfully."
