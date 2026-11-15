import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, put } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { getSharedWorker, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
const roots=[];
after(()=>{disposeSharedWorker();for(const root of roots)rmSync(root,{recursive:true,force:true});});

function graphFixture(pattern='x') {
  const f=fixture(roots);
  const dependencyProject=f.project.replace('</PropertyGroup>','<DefineConstants>REGEX_ON</DefineConstants></PropertyGroup>');
  const parentProject=f.project.replace('</Project>','<ItemGroup><Compile Remove="Core/**" /><ProjectReference Include="Core/Core.csproj" /></ItemGroup></Project>');
  f.setProject(parentProject);
  put(f.root,'Core/Core.csproj',dependencyProject);
  const source=`public partial class Generated {\n#if REGEX_ON\n[System.Text.RegularExpressions.GeneratedRegex("${pattern}")] public static partial System.Text.RegularExpressions.Regex Match();\n#endif\n}`;
  put(f.root,'Core/Core.cs',source); put(f.root,'App.cs','public class App { public bool Run() => Generated.Match().IsMatch("x"); }');
  const assets=structuredClone(f.assets);
  assets.project.restore.projectPath=join(f.root,'Core/Core.csproj');
  put(f.root,'Core/obj/project.assets.json',JSON.stringify(assets));
  f.assets.project.restore.frameworks['net9.0'].projectReferences={[join(f.root,'Core/Core.csproj')]:{}};
  f.assets.targets['net9.0']['Core/1.0.0']={type:'project',framework:'net9.0',dependencies:{'Trace.Test':'1.0.0'}};
  f.assets.libraries['Core/1.0.0']={type:'project',msbuildProject:'Core/Core.csproj'}; f.save();
  f.projects.set('Core/Core.csproj',readFileSync(join(f.root,'Core/Core.csproj')));
  return f;
}

test('SDK Regex uses dependency defines and generated implementation in its own compilation',async()=>{
  const f=graphFixture(), c=buildPackageClosure(f.root,f.projects);
  assert.ok(c.plans.every(p=>p.status==='VERIFIED'),JSON.stringify(c.plans.map(p=>({status:p.status,reason:p.reason}))));
  const core=c.plans.find(p=>p.project==='Core/Core.csproj');
  assert.equal(core.generatedSources.length,1);
  const files=['App.cs','Core/Core.cs'].map(path=>({path,content:readFileSync(join(f.root,path),'utf8')}));
  const plan=compilationPlan(c,'App.cs',files); assert.ok(plan);
  const model=await getSharedWorker().send('reference_model',{files:plan.files,packageClosureSha256:plan.sha256,
    packageTargetFramework:plan.tfm,projectCompilation:{root:plan.project,projects:plan.graph}});
  assert.deepEqual(model.sourceErrorDiagnostics,{});
});

test('invalid SDK Regex stops its graph while an unrelated restored project keeps value',()=>{
  const f=graphFixture('[');
  put(f.root,'Good/Good.csproj',f.project); put(f.root,'Good/Good.cs','public class Good {}');
  const assets=structuredClone(f.assets);
  delete assets.targets['net9.0']['Core/1.0.0']; delete assets.libraries['Core/1.0.0'];
  assets.project.restore.frameworks['net9.0'].projectReferences={};
  assets.project.restore.projectPath=join(f.root,'Good/Good.csproj');
  put(f.root,'Good/obj/project.assets.json',JSON.stringify(assets));
  f.projects.set('Good/Good.csproj',readFileSync(join(f.root,'Good/Good.csproj')));
  // Keep physical source ownership disjoint across the three projects.
  f.setProject(readFileSync(join(f.root,'App.csproj'),'utf8').replace('Core/**','Core/**;Good/**'));
  const c=buildPackageClosure(f.root,f.projects);
  assert.equal(c.plans.find(p=>p.project==='Core/Core.csproj').reason,'REFERENCE_PATH_GENERATION_UNSUPPORTED');
  const good=c.plans.find(p=>p.project==='Good/Good.csproj');
  assert.equal(good.status,'VERIFIED',good.reason);
  assert.ok(compilationPlan(c,'Good/Good.cs',[{path:'Good/Good.cs',content:'public class Good {}'}]));
  assert.equal(compilationPlan(c,'App.cs',[{path:'App.cs',content:'public class App {}'}]),null);
});
