import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,utimesSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fixture,put,hash,dlls,zip} from './fixtures/pkg-a2.mjs';
import {buildPackageClosure,assertPackageClosureInputs} from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
const roots=[];
after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const closure=f=>buildPackageClosure(f.root,f.projects);
const target=f=>f.assets.targets['net9.0']['Trace.Test/1.0.0'];
const direct=f=>f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'];
function install(f,id,{files=[['ref/net9.0/VersionedPackage.dll',dlls[0]]],deps='',selected=files.map(([p])=>p)}={}){
 const folder=id.toLowerCase()+'/1.0.0',pkg=join(f.root,'packages',folder),spec=`<package><metadata><id>${id}</id><version>1.0.0</version>${deps?'<dependencies>'+deps+'</dependencies>':''}</metadata></package>`;
 const bytes=zip([[id+'.nuspec',Buffer.from(spec)],...files]),sha512=hash(bytes,'sha512','base64'),base=id.toLowerCase()+'.1.0.0.nupkg';
 put(pkg,base,bytes);put(pkg,base+'.sha512',sha512);put(pkg,'.nupkg.metadata',JSON.stringify({version:2,contentHash:sha512}));
 for(const [p,b]of files){let name;try{name=decodeURIComponent(p);}catch{continue;}if(!name.includes('..')&&!name.includes('\\')&&!name.includes('\0'))put(pkg,name,b);}
 f.assets.libraries[id+'/1.0.0']={type:'package',path:folder,sha512};
 f.assets.targets['net9.0'][id+'/1.0.0']={type:'package',compile:Object.fromEntries(selected.map(p=>[p,{}]))};f.save();return f.assets.targets['net9.0'][id+'/1.0.0'];
}
function fresh(){const f=fixture(roots);if(closure(f).plans[0].status!=='VERIFIED')throw Error('BASELINE_UNPROVEN');return f;}
function run(id,category,setup,mutate,mode='closure') {
 test(`B2 ${id} ${category} fail-closed`, () => {
  const f=setup(); closure(f);
  const old=mode==='stale'?closure(f):null;
  mutate(f);
  if (mode === 'stale') assert.throws(() => assertPackageClosureInputs(old),
    error => error.code==='ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' && error.state==='TRACE_STOPPED');
  else assert.ok(closure(f).plans.some(plan => plan.status === 'PACKAGE_CONTEXT_UNVERIFIED'));
 });
}
const asset='ref/net9.0/VersionedPackage.dll',ph='ref/net9.0/_._';
function chain(){const f=fresh();install(f,'Trace.Test',{files:[],deps:'<dependency id="Trace.Dep" version="1.0.0" />'}).dependencies={'Trace.Dep':'1.0.0'};install(f,'Trace.Dep');f.save();return f;}
for(const [i,mask]of ['include="Runtime,Native"','include="Compile,Runtime" exclude="Compile"','include=" cOmPiLe " exclude=" COMPILE , Build "','exclude="All"'].entries())run('NUS'+i,'nuspec-mask',chain,f=>{install(f,'Trace.Test',{files:[],deps:`<dependency id="Trace.Dep" version="1.0.0" ${mask} />`}).dependencies={'Trace.Dep':'1.0.0'};f.save();});
for(const [i,metadata]of ['IncludeAssets="Runtime;Native"','ExcludeAssets=" COMPILE ; Build "','IncludeAssets="Compile;Runtime" ExcludeAssets="cOmPiLe"','IncludeAssets="Compile,Runtime"','ExcludeAssets="Compile;;Build"'].entries())run('SRC'+i,'source-mask',fresh,f=>{f.setProject(f.project.replace('Version="1.0.0"',`Version="1.0.0" ${metadata}`));const d=direct(f);if(i===0)d.include='Runtime,Native';if(i===1)d.exclude='Compile,Build';if(i===2){d.include='Compile,Runtime';d.exclude='Compile';}f.save();});
function consumer(mask){const f=fresh(),child=f.project.replace('Version="1.0.0"',`Version="1.0.0" PrivateAssets="${mask}"`);put(f.root,'Child/Child.csproj',child);f.projects.set('Child/Child.csproj',Buffer.from(child));const own=structuredClone(f.assets);own.project.restore.projectPath=join(f.root,'Child/Child.csproj');own.project.frameworks['net9.0'].dependencies['Trace.Test'].suppressParent=mask.replaceAll(';',',');put(f.root,'Child/obj/project.assets.json',JSON.stringify(own));f.setProject(f.project.replace('<PackageReference Include="Trace.Test" Version="1.0.0" />','<ProjectReference Include="Child/Child.csproj" />'));f.assets.project.frameworks['net9.0'].dependencies={};f.assets.project.restore.frameworks['net9.0'].projectReferences={[join(f.root,'Child/Child.csproj')]:{}};f.assets.targets['net9.0']['Child/1.0.0']={type:'project',framework:'net9.0',dependencies:{'Trace.Test':'1.0.0'}};f.assets.libraries['Child/1.0.0']={type:'project',msbuildProject:'Child/Child.csproj'};target(f).compile={[ph]:{}};f.save();return f;}
for(const [i,mask]of ['Compile',' cOmPiLe ','Compile;Runtime'].entries())run('PRI'+i,'private-transitive',()=>consumer(mask),f=>{target(f).compile={[asset]:{}};f.save();});
for(const [i,path]of ['ref/net9.0/%2Foutside.dll','ref/net9.0/%2e%2e/Other.dll','ref/net9.0/%C0%AF.dll','ref/net9.0/%56ersionedPackage.dll'].entries())run('URI'+i,'uri-zip',fresh,f=>install(f,'Trace.Test',{files:[[asset,dlls[0]],[path,dlls[1]]],selected:[asset]}));
for(const [i,{files,selected}]of [
 {files:[['ref/net8.0/VersionedPackage.dll',dlls[1]],['lib/net9.0/VersionedPackage.dll',dlls[0]]],selected:['lib/net9.0/VersionedPackage.dll']},
 {files:[['ref/net10.0/VersionedPackage.dll',dlls[1]],['lib/netstandard2.0/VersionedPackage.dll',dlls[0]]],selected:['ref/net10.0/VersionedPackage.dll']},
 {files:[['ref/unknown9.0/VersionedPackage.dll',dlls[1]],['lib/net9.0/VersionedPackage.dll',dlls[0]]],selected:['lib/net9.0/VersionedPackage.dll']},
 {files:[[asset,dlls[0]],['lib/net9.0/VersionedPackage.dll',dlls[1]]],selected:['lib/net9.0/VersionedPackage.dll']}
].entries())run('REF'+i,'ref-lib',fresh,f=>install(f,'Trace.Test',{files,selected}));
for(const [i,selected]of [[asset],['lib/net9.0/VersionedPackage.dll'],['ref/net8.0/_._'],[]].entries())run('PH'+i,'placeholder',fresh,f=>install(f,'Trace.Test',{files:[[ph,Buffer.alloc(0)],['lib/net9.0/VersionedPackage.dll',dlls[1]]],selected}));
function central(){const f=fresh();put(f.root,'Directory.Packages.props','<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>');f.setProject(f.project.replace(' Version="1.0.0"',''));return f;}
for(const [i,mutate]of [
 f=>f.setProject(readFileSync(join(f.root,'App.csproj'),'utf8').replace('Include="Trace.Test"','Include="Trace.Test" VersionOverride="2.0.0"')),
 f=>{put(f.root,'Directory.Packages.props',readFileSync(join(f.root,'Directory.Packages.props'),'utf8').replace('</PropertyGroup>','<CentralPackageVersionOverrideEnabled>false</CentralPackageVersionOverrideEnabled></PropertyGroup>'));f.setProject(readFileSync(join(f.root,'App.csproj'),'utf8').replace('Include="Trace.Test"','Include="Trace.Test" VersionOverride="1.0.0"'));},
 f=>put(f.root,'Directory.Packages.props',readFileSync(join(f.root,'Directory.Packages.props'),'utf8').replace('Version="1.0.0"','Version="3.0.0"')),
 f=>f.setProject(readFileSync(join(f.root,'App.csproj'),'utf8').replace('Include="Trace.Test"','Include="Trace.Test" Version="1.0.0"'))
].entries())run('CPM'+i,'cpm-override',central,mutate);
for(const [i,value]of ['net8.0','net10.0','$(ChosenTfm)','net9.0-windows'].entries())run('TFM'+i,'source-tfm',fresh,f=>f.setProject(f.project.replace('>net9.0<','>'+value+'<')));
run('TAM0','tamper',fresh,f=>put(f.pkg,'trace.test.1.0.0.nupkg',Buffer.from('fake nupkg archive')));
run('TAM1','tamper',fresh,f=>{delete f.assets.targets['net9.0']['Trace.Test/1.0.0'];f.save();});
run('TAM2','tamper',fresh,f=>{install(f,'Trace.Orphan');f.save();});
run('STA0','stale',fresh,f=>f.setProject(f.project.replace('Version="1.0.0"','Version="2.0.0"')),'stale');
run('STA1','stale',central,f=>put(f.root,'Directory.Packages.props','<Project/>'),'stale');
run('STA2','stale',fresh,f=>{target(f).compile={};f.save();},'stale');
