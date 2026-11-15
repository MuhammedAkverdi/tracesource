param([ValidateSet('Build','FocusAndHost','FinalWebView')][string]$Phase='FocusAndHost')
$ErrorActionPreference='Stop'
$gate=Join-Path $PSScriptRoot 'run-gate.ps1'
Get-ChildItem Env: | Where-Object Name -Match '^(TRACE_.*FOCUS|KEY_A2_)' | ForEach-Object {Remove-Item -LiteralPath ('Env:'+$_.Name)}
function Gate([string]$name,[string]$command,[string[]]$argv,[switch]$browser) {
    $existing=Join-Path $PSScriptRoot ($name+'.json')
    if(Test-Path -LiteralPath $existing) {
        $receipt=Get-Content -Raw -LiteralPath $existing | ConvertFrom-Json
        if($receipt.exitCode -eq 0 -and $receipt.candidate -eq (git rev-parse HEAD)){Write-Output "REUSE_GATE=$name EXIT=0";return}
        $name=$name+'-retry'
    }
    & $gate -Name $name -Command $command -CommandArguments $argv -WebView:$browser
    if($LASTEXITCODE -ne 0){throw "REQUIRED_GATE_FAILED=$name EXIT=$LASTEXITCODE"}
}
$exe='.trace/a1key-a2/browser/TRACE_BROWSER.exe'
$browserArgs=@('.trace/a1key-a2/exec-browser.mjs',$exe)
if($Phase -eq 'Build') {
    Gate 'candidate-publish' dotnet @('publish','pilot/browser/src/TraceBrowser/TraceBrowser.csproj','-c','Release','-o','.trace/a1key-a2/browser','--configfile','.trace/a1key-a2/NuGet.Config','-p:NuGetAudit=false','-v:q')
    exit $LASTEXITCODE
}
if($Phase -eq 'FinalWebView') {
    if(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'full-webview.log')){throw 'FINAL_WEBVIEW_ALREADY_RUN'}
    Gate 'full-webview' node ($browserArgs+@('--self-test')) -browser
    exit $LASTEXITCODE
}
$focus=@('tests/pilot-browser/key-blur.test.js','tests/pilot-browser/select-change.test.js',
  'tests/pilot-browser/event-registration.test.js','tests/pilot-browser/event-registration-b1-fix1.test.js',
  'tests/pilot-browser/event-registration-b2-fix2.test.js','tests/pilot-browser/event-registration-integrity.test.js',
  'tests/pilot-browser/handler-execution.test.js','tests/pilot-browser/handler-execution-fix1.test.js',
  'tests/pilot-browser/handler-execution-v1-adversarial.test.js')
Gate 'a1-a2-node-focus' node (@('--test','--test-reporter=tap','--test-concurrency=1')+$focus)
$env:TRACE_A1_KEY_BLUR_FOCUS='1'
Gate 'a1-a2-host-focus' node ($browserArgs+@('--test-suite'))
Gate 'a1-key-blur-webview-focus' node ($browserArgs+@('--self-test')) -browser
Remove-Item Env:TRACE_A1_KEY_BLUR_FOCUS
Gate 'a1-key-real-regression' node @('.trace/a1key-a2/exec-browser.mjs','tests/pilot-browser/key-blur-a2/bin/Release/net9.0-windows/win-x64/KEY_A2_REGRESSION.exe','.') -browser
$env:TRACE_A1_SELECT_FOCUS='1'
Gate 'a1-select-webview-focus' node ($browserArgs+@('--self-test')) -browser
Remove-Item Env:TRACE_A1_SELECT_FOCUS
$env:TRACE_A2_V1_FOCUS='ACCEPTANCE'
Gate 'a2-webview-focus' node ($browserArgs+@('--self-test')) -browser
Remove-Item Env:TRACE_A2_V1_FOCUS
$broad=$focus+@('tests/multi-repo-workspace/v12-7-a3-template-origin-index.test.js',
  'tests/pilot-package/v12-7-a3-template-origin-transport.test.js','tests/pilot-browser/template-origin-fixture.test.js',
  'tests/multi-repo-workspace/v12-7-a4-attribute-origin-index.test.js','tests/pilot-package/v12-7-a4-attribute-origin-transport.test.js',
  'tests/multi-repo-workspace/v12-7-a5-dynamic-dom-origin-index.test.js','tests/pilot-package/v12-7-a5-dynamic-dom-origin-transport.test.js',
  'tests/multi-repo-workspace/v12-7-a6-network-causality-index.test.js','tests/pilot-browser/v12-7-a7-browser-cdp-verification.test.js',
  'tests/pilot-package/v12-7-a6-network-causality-transport.test.js','tests/multi-repo-workspace/v12-7-a8-live-source-authority.test.js',
  'tests/pilot-browser/v12-7-a8-live-source-authority.test.js','tests/pilot-package/v12-7-a8-live-source-authority-transport.test.js',
  'tests/multi-repo-workspace/a3-m2-parse-inert-policy.test.js')
Gate 'a1-a8-node' node (@('--test','--test-reporter=tap','--test-concurrency=1')+$broad)
Gate 'csharp-adapter' node @('--test','--test-reporter=tap','--test-concurrency=1','tests/csharp-dotnet-adapter/csharp-dotnet-adapter.test.js','tests/csharp-dotnet-adapter/dotnet-sdk-backend.test.js','tests/csharp-dotnet-adapter/bank-hotfix-011-downstream-chain.test.js','tests/csharp-dotnet-adapter/bank-hotfix-012-reference-assemblies.test.js','tests/csharp-dotnet-adapter/bank-hotfix-014-generic-interface-dispatch.test.js','tests/csharp-dotnet-adapter/bank-hotfix-015-endpoint-identity.test.js','tests/csharp-dotnet-adapter/worker-lifecycle.test.js','tests/csharp-dotnet-adapter/bank-v12-2-worker-startup.test.js','tests/csharp-dotnet-adapter/bank-v12-3-analysis-performance.test.js')
Gate 'full-host' node ($browserArgs+@('--test-suite'))
Gate 'test-plan' node @('--test','--test-reporter=tap','tests/test-runner/test-plan.test.js')
