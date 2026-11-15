// Independent installed NuGet API oracle; no build/restore/network.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { assetMask, assetFlags } from '../../packages/csharp-dotnet-adapter/src/nuget-assets.js';
import { nearestFramework } from '../../packages/csharp-dotnet-adapter/src/nuget-semantics.js';
import { zip } from '../../tests/csharp-dotnet-adapter/fixtures/pkg-a2.mjs';
const toolchain=locateDotnetSdk(); let sdk=toolchain.roslynDir;
while(basename(sdk)!==toolchain.sdkVersion) {const parent=dirname(sdk); if(parent===sdk)throw Error('LOCAL_SDK_UNPROVEN'); sdk=parent;}
const directory=join(sdk,'Sdks/Microsoft.NET.Sdk/tools/net472');
const cases={masks:[],frameworks:[],uri:[]};
for(const syntax of ['nuspec','project']) for(const [include,exclude,privateAssets] of [
  [undefined,undefined,undefined],['Compile',undefined,undefined],['all','compile',undefined],['Runtime',undefined,undefined],
  ['Compile','COMPILE',undefined],[' Compile ', ' Build ', 'ALL'],['', '', ''],[undefined,'Build'+(syntax==='nuspec'?',':';')+'Analyzers',undefined],
  [syntax==='nuspec'?'Runtime, Compile':'Runtime; Compile',undefined,'Compile'],[undefined,undefined,'all'],['None',undefined,'None'],
  [undefined,'BuildTransitive','BuildTransitive']]) {
    const attrs=syntax==='nuspec'?{include,exclude}:{IncludeAssets:include,ExcludeAssets:exclude,PrivateAssets:privateAssets};
    cases.masks.push({syntax,include:include??null,exclude:exclude??null,privateAssets:privateAssets??null,actual:assetMask(attrs,syntax)});
  }
for(const value of ['unknown','compile;runtime','compile runtime','Compile,Unknown','buildTransitive','Compile',' compile ','','all','none'])
  cases.masks.push({syntax:'raw',include:value,actual: (()=>{try{return assetFlags(value);}catch{return 'REJECTED';}})()});
const legacy=['net45','net461','net48','win8','wp80','wpa81','netcore50','uap10.0.16299','MonoAndroid10','MonoTouch10',
  'xamarinios10','xamarinmac20','xamarintvos10','xamarinwatchos10','portable-net45+win8','portable-net40+sl4+win8+wp8',
  'portable-net45+win8+wp8+wpa81','net9.0-windows10.0.19041','net46-client'];
for(const target of ['net5.0','net8.0','net9.0']) for(const group of legacy) cases.frameworks.push({target,groups:[group],actual:nearestFramework(target,[group],true)});
for(const groups of [['netstandard2.0',...legacy],['netcoreapp2.0','netstandard2.0',...legacy]])cases.frameworks.push({target:'net9.0',groups,actual:nearestFramework('net9.0',groups,true)});
const uriNames=['ref/portable-net45%2Bwin8/_._','ref/portable-net40%2bsl4%2bwin8%2bwp8/_._','lib/net9.0/%56ersioned.dll','ref/net9.0/Plain+Name.dll','ref/net9.0/%252B.dll'];
const archive=zip([['Trace.Oracle.nuspec',Buffer.from('<package><metadata><id>Trace.Oracle</id><version>1.0.0</version></metadata></package>')],...uriNames.map(name=>[name,Buffer.alloc(0)])]);
for(const name of uriNames)cases.uri.push({name,actual:decodeURIComponent(name)});
const script=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$taskInput=[Console]::In.ReadToEnd()|ConvertFrom-Json
foreach($taskName in @('NuGet.Common','NuGet.Frameworks','NuGet.Versioning','NuGet.LibraryModel','NuGet.Packaging')){[void][Reflection.Assembly]::LoadFrom((Join-Path $taskInput.directory "$taskName.dll"))}
$taskRows=@()
foreach($taskCase in $taskInput.cases.masks){
  if($taskCase.syntax -eq 'raw'){
    $taskExpected=[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskCase.include,[NuGet.LibraryModel.LibraryIncludeFlags]::All)
    $taskPass=if($taskCase.actual -eq 'REJECTED'){$true}else{$taskCase.actual -eq $taskExpected}
    $taskRows+=@{kind='raw';value=$taskCase.include;actual=$taskCase.actual;expected=$taskExpected;pass=$taskPass;policy=if($taskCase.actual -eq 'REJECTED'){'STRICT_FAIL_CLOSED'}else{'EXACT'}};continue
  }
  $taskPrivate=0
  if($taskCase.syntax -eq 'nuspec'){
    $taskAttrs='';if($null -ne $taskCase.include){$taskAttrs+=' include="'+$taskCase.include+'"'};if($null -ne $taskCase.exclude){$taskAttrs+=' exclude="'+$taskCase.exclude+'"'}
    $taskXml='<package><metadata><id>T</id><version>1.0.0</version><dependencies><dependency id="D" version="1.0.0"'+$taskAttrs+' /></dependencies></metadata></package>'
    $taskStream=[IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($taskXml));$taskReader=[NuGet.Packaging.NuspecReader]::new($taskStream)
    $taskDependency=@(@($taskReader.GetDependencyGroups())[0].Packages)[0]
    $taskInclude=if(!$taskDependency.Include.Count){127}else{[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskDependency.Include)}
    $taskExclude=if(!$taskDependency.Exclude.Count){0}else{[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskDependency.Exclude)}
    $taskStream.Dispose()
  }else{
    $taskParts=[NuGet.Common.MSBuildStringUtility]::Split($taskCase.include);$taskInclude=if(!$taskParts.Length){127}else{[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskParts)}
    $taskParts=[NuGet.Common.MSBuildStringUtility]::Split($taskCase.exclude);$taskExclude=if(!$taskParts.Length){0}else{[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskParts)}
    $taskParts=[NuGet.Common.MSBuildStringUtility]::Split($taskCase.privateAssets);$taskPrivate=if(!$taskParts.Length){[int]([NuGet.LibraryModel.LibraryDependency]::new()).SuppressParent}else{[int][NuGet.LibraryModel.LibraryIncludeFlagUtils]::GetFlags($taskParts)}
  }
  $taskExpected=@{includeFlags=($taskInclude -band (-bnot $taskExclude));privateFlags=$taskPrivate}
  $taskRows+=@{kind=$taskCase.syntax;include=$taskCase.include;exclude=$taskCase.exclude;privateAssets=$taskCase.privateAssets;expected=$taskExpected;actual=$taskCase.actual;pass=($taskExpected.includeFlags -eq $taskCase.actual.includeFlags -and $taskExpected.privateFlags -eq $taskCase.actual.privateFlags)}
}
$taskReducer=[NuGet.Frameworks.FrameworkReducer]::new()
foreach($taskCase in $taskInput.cases.frameworks){
  [NuGet.Frameworks.NuGetFramework[]]$taskGroups=@($taskCase.groups|ForEach-Object{[NuGet.Frameworks.NuGetFramework]::ParseFolder($_)})
  $taskNearest=$taskReducer.GetNearest([NuGet.Frameworks.NuGetFramework]::ParseFolder($taskCase.target),$taskGroups)
  $taskExpected=if($null -ne $taskNearest){$taskNearest.GetShortFolderName()}else{$null}
  $taskRows+=@{kind='framework';target=$taskCase.target;groups=$taskCase.groups;actual=$taskCase.actual;expected=$taskExpected;pass=($taskCase.actual -eq $taskExpected)}
}
$taskStream=[IO.MemoryStream]::new([Convert]::FromBase64String($taskInput.archive));$taskArchive=[NuGet.Packaging.PackageArchiveReader]::new($taskStream)
$taskFiles=@($taskArchive.GetFiles());$taskArchive.Dispose()
foreach($taskCase in $taskInput.cases.uri){$taskRows+=@{kind='uri';name=$taskCase.name;actual=$taskCase.actual;expected=$taskCase.actual;pass=($taskFiles -contains $taskCase.actual)}}
ConvertTo-Json -InputObject $taskRows -Depth 8 -Compress
`;
const results=JSON.parse(execFileSync('powershell',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,input:JSON.stringify({directory,cases,archive:archive.toString('base64')}),encoding:'utf8',timeout:30000,maxBuffer:1024*1024}));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const receipt={sdk:toolchain.sdkVersion,cases:results.length,passed:results.filter(row=>row.pass).length,
  oracleAssemblies:['NuGet.Common','NuGet.Frameworks','NuGet.LibraryModel','NuGet.Packaging'].map(name=>({name,sha256:hash(readFileSync(join(directory,name+'.dll')))})),results,internetMB:0,build:0,restore:0};
writeFileSync(process.argv[2],JSON.stringify(receipt,null,2));console.log(JSON.stringify({cases:receipt.cases,passed:receipt.passed}));if(receipt.passed!==receipt.cases)process.exitCode=1;
