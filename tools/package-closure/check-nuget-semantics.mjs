// Independent local SDK NuGet comparison. No restore/build/network; PowerShell
// loads the SDK's existing NuGet libraries and evaluates their public APIs.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { satisfies, nearestFramework } from '../../packages/csharp-dotnet-adapter/src/nuget-semantics.js';
const toolchain = locateDotnetSdk();
const cases = { ranges: [], frameworks: [] };
for (const requested of ['1.0.0', '[1.0.0]', '[1.0.0,2.0.0)', '(1.0.0,2.0.0]', '(,1.0.0]', '[1.0.0-beta.2,1.0.0)']) {
  for (const selected of ['0.9.0', '1.0.0-beta.1', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0', '1.0.0.1', '2.0.0']) cases.ranges.push({ requested, selected, actual: satisfies(selected, requested) });
}
for (const groups of [['net6.0', 'net8.0', 'net9.0'], ['net6.0', 'net8.0'], ['netstandard2.0', 'netstandard2.1'],
  ['netstandard2.1', 'netcoreapp3.1'], ['net48', 'netstandard2.0'], ['net10.0'], ['netcoreapp2.0', 'netstandard2.1'], ['netstandard1.6', 'netstandard2.0']]) {
  cases.frameworks.push({ target: 'net9.0', groups, actual: nearestFramework('net9.0', groups) });
}
const script = String.raw`
$ErrorActionPreference = 'Stop'
$taskInput = [Console]::In.ReadToEnd() | ConvertFrom-Json
[void][Reflection.Assembly]::LoadFrom($taskInput.frameworksDll)
[void][Reflection.Assembly]::LoadFrom($taskInput.versioningDll)
$taskRows = @()
foreach ($taskCase in $taskInput.cases.ranges) {
  $taskExpected = [NuGet.Versioning.VersionRange]::Parse($taskCase.requested).Satisfies([NuGet.Versioning.NuGetVersion]::Parse($taskCase.selected))
  $taskRows += @{kind='range';requested=$taskCase.requested;selected=$taskCase.selected;expected=$taskExpected;actual=$taskCase.actual;pass=($taskExpected -eq $taskCase.actual)}
}
$taskReducer = [NuGet.Frameworks.FrameworkReducer]::new()
foreach ($taskCase in $taskInput.cases.frameworks) {
  [NuGet.Frameworks.NuGetFramework[]]$taskGroups = @($taskCase.groups | ForEach-Object { [NuGet.Frameworks.NuGetFramework]::ParseFolder($_) })
  $taskNearest = $taskReducer.GetNearest([NuGet.Frameworks.NuGetFramework]::ParseFolder($taskCase.target), $taskGroups)
  $taskExpected = if ($null -ne $taskNearest) { $taskNearest.GetShortFolderName() } else { $null }
  $taskRows += @{kind='framework';groups=$taskCase.groups;expected=$taskExpected;actual=$taskCase.actual;pass=($taskExpected -eq $taskCase.actual)}
}
ConvertTo-Json -InputObject $taskRows -Depth 6 -Compress
`;
let sdkDirectory = toolchain.roslynDir;
while (basename(sdkDirectory) !== toolchain.sdkVersion) {
  const parent = dirname(sdkDirectory); if (parent === sdkDirectory) throw Error('LOCAL_SDK_DIRECTORY_UNPROVEN'); sdkDirectory = parent;
}
const frameworksDll = join(sdkDirectory, 'NuGet.Frameworks.dll'), versioningDll = join(sdkDirectory, 'NuGet.Versioning.dll');
const results = JSON.parse(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  { windowsHide: true, input: JSON.stringify({ frameworksDll, versioningDll, cases }), encoding: 'utf8', timeout: 30000 }));
const receipt = { cases: results.length, passed: results.filter(row => row.pass).length, results };
writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2));
console.log(JSON.stringify({ cases: receipt.cases, passed: receipt.passed }));
if (receipt.passed !== receipt.cases) process.exitCode = 1;
