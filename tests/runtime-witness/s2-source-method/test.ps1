param([string]$OutputDirectory='.trace/rw-s2-impl/source-method-focus')
$ErrorActionPreference='Continue'
$methodRepo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
Push-Location $methodRepo
try {
 if(@(& git status --porcelain).Count){throw 'SOURCE_METHOD_DIRTY_CANDIDATE'}
 $methodHead="$(& git rev-parse HEAD)".Trim()
 $methodOutput=[IO.Path]::GetFullPath($OutputDirectory)
 if(Test-Path -LiteralPath $methodOutput){throw 'SOURCE_METHOD_OUTPUT_NOT_FRESH'}
 New-Item -ItemType Directory -Path $methodOutput | Out-Null
 $env:TRACE_DOTNET_ROOT=Join-Path $env:LOCALAPPDATA 'trace-dotnet'
 . (Join-Path $methodRepo 'pilot/runtime-witness/dotnet-root.ps1')
 $methodTool=Initialize-WitnessDotnet
 & $methodTool.Exe build tests/runtime-witness/s2-source-method/SourceMethod.csproj -c Release --configfile pilot/runtime-witness/NuGet.Config -p:UseSharedCompilation=false *> (Join-Path $methodOutput 'build.log')
 if($LASTEXITCODE -ne 0){throw 'SOURCE_METHOD_BUILD_FAILED'}
 & $methodTool.Exe tests/runtime-witness/s2-source-method/bin/Release/net9.0/SourceMethod.dll (Join-Path $methodOutput 'fixture') *> (Join-Path $methodOutput 'summary.json')
 $methodExit=$LASTEXITCODE
 $methodSummary=Get-Content -Raw -Encoding UTF8 (Join-Path $methodOutput 'summary.json') | ConvertFrom-Json
 if($methodExit -ne 0 -or $methodSummary.failed -ne 0 -or $methodSummary.wrongConfirmed -ne 0 -or $methodSummary.confirmedClaims -ne 0){throw 'SOURCE_METHOD_FOCUS_FAILED'}
 if("$(& git rev-parse HEAD)".Trim() -ne $methodHead -or @(& git status --porcelain).Count){throw 'SOURCE_METHOD_CANDIDATE_CHANGED'}
 $methodReceipt=@{sourceCommit=$methodHead;passed=$methodSummary.passed;failed=$methodSummary.failed;wrongConfirmed=$methodSummary.wrongConfirmed;confirmedClaims=0;exit=$methodExit;scope=$methodSummary.scope}
 [IO.File]::WriteAllText((Join-Path $methodOutput 'receipt.json'),($methodReceipt|ConvertTo-Json -Compress))
 Write-Output ('SOURCE_METHOD '+$methodSummary.passed+'/0 WRONG0 claims0 exit0');exit 0
}catch{Write-Output $_.Exception.Message;exit 1}finally{Pop-Location}
