import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildBankBootstrapInputs, prepareBankBootstrap, withApplicationBootstrap, admissionObservation, recipeCaptureFailure } from './s2-application-bootstrap.mjs';
const app='11111111-1111-1111-1111-111111111111';
const boot='22222222-2222-2222-2222-222222222222';
const selected={targets:[{mvid:app,token:0x06000001}],async:{builder:1,kickoffs:[1],dispatchers:[1,1],completion:1}};
const description={mvid:boot,methods:[{type:'Program',name:'LaunchTarget',metadataToken:0x06000001}]};
const pin='a'.repeat(64);

function buildFixture(t) {
  const run=mkdtempSync(join(tmpdir(),'trace-s2-build-selection-'));
  t.after(()=>rmSync(run,{recursive:true,force:true}));
  const pkg=join(run,'package'), bin=join(run,'runtime/src/Bank.Web/bin/Release/net9.0');
  mkdirSync(bin,{recursive:true}); mkdirSync(join(pkg,'bootstrap'),{recursive:true});
  writeFileSync(join(pkg,'bootstrap/TraceRuntimeWitnessS2Bootstrap.dll'),'bootstrap');
  writeFileSync(join(pkg,'s1.dll'),'hook');
  mkdirSync(join(pkg,'receiver')); writeFileSync(join(pkg,'receiver/TraceRuntimeWitnessReceiver.dll'),'receiver');
  const calls=[];
  const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
  const command=(exe,args)=>{
    calls.push(args);
    if(args[0]==='msbuild') {
      writeFileSync(join(bin,'Bank.Web.dll'),'new build PE');writeFileSync(join(bin,'Bank.Web.pdb'),'new build PDB');
      return JSON.stringify({Items:{Compile:[],ReferencePath:[]},Properties:{}});
    }
    if(args[1]==='--s2-target-plan')return JSON.stringify({mvid:app,
      imageSha256:digest(args[2]),symbolsSha256:digest(args[2].replace(/\.dll$/u,'.pdb')),
      methods:[{type:'Bank.Web.AccountsController',metadataToken:0x06000002}]});
    if(args[1]==='--describe')return JSON.stringify(description);
    if(args[1]==='--capture-recipe')return 'captured';
    throw Error('UNEXPECTED_TEST_COMMAND');
  };
  return {run,pkg,bin,calls,command,dotnet:'dotnet',profile:{targets:[{mvid:boot,token:0x06000002}]}};
}

test('one build emits snapshot and selected PE/PDB before description, deployment and capture',t=>{
  const f=buildFixture(t);
  // A stale pre-build image must never become the selected deployment.
  writeFileSync(join(f.bin,'Bank.Web.dll'),'old build PE');
  buildBankBootstrapInputs({...f,restoreSource:'offline-cache'});
  const result=prepareBankBootstrap(f);
  assert.equal(f.calls.filter(a=>a[0]==='msbuild').length,1);
  assert.ok(f.calls[0].includes('-t:Build'));assert.ok(f.calls[0].includes('-restore'));
  assert.ok(f.calls[0].includes('-p:ProvideCommandLineArgs=true'));
  assert.ok(f.calls[0].includes('-p:EmitCompilerGeneratedFiles=true'));
  assert.ok(f.calls[0].includes('-getItem:Compile,ReferencePath,CscCommandLineArgs'));
  assert.equal(f.calls[1][1],'--s2-target-plan');
  assert.equal(readFileSync(join(f.pkg,'application/Bank.Web.dll'),'utf8'),'new build PE');
  assert.equal(readFileSync(join(f.pkg,'application/Bank.Web.pdb'),'utf8'),'new build PDB');
  assert.equal(result.profile.targets[1].mvid,app);
  assert.equal(result.profile.browserBootstrap.mvid,boot);
});

test('changed original PE, PDB or input snapshot is refused before target-plan or recipe capture',t=>{
  for(const field of ['Bank.Web.dll','Bank.Web.pdb','snapshot']) {
    const f=buildFixture(t); buildBankBootstrapInputs({...f,restoreSource:'offline-cache'});
    writeFileSync(field==='snapshot'?join(f.run,'s2-compiler-inputs.json'):join(f.bin,field),'changed');
    assert.throws(()=>prepareBankBootstrap(f),/TWIN_S2_APPLICATION_CHANGED_DURING_CAPTURE/);
    assert.equal(f.calls.length,1);
  }
});

test('target description failures keep the existing bounded refusal and never export tool text',t=>{
  for(const failure of ['tool','json']) {
    const f=buildFixture(t);buildBankBootstrapInputs({...f,restoreSource:'offline-cache'});
    const command=(exe,args)=>{
      if(args[1]==='--s2-target-plan') {
        if(failure==='tool')throw Object.assign(Error('PRIVATE_TOOL_TEXT'),{stdout:'PRIVATE_OUTPUT'});
        return 'PRIVATE_NOT_JSON';
      }
      return f.command(exe,args);
    };
    assert.throws(()=>prepareBankBootstrap({...f,command}),{message:'TWIN_S2_TARGET_PLAN_DESCRIPTION_FAILED'});
  }
});

test('foreign description and mutations during capture cannot reselect or repin a changed build',t=>{
  for(const mode of ['description-pe','description-pdb','deployment-pe','deployment-pdb','original','snapshot']) {
    const f=buildFixture(t); buildBankBootstrapInputs({...f,restoreSource:'offline-cache'});
    const command=(exe,args)=>{
      const result=f.command(exe,args);
      if(args[1]==='--s2-target-plan' && mode.startsWith('description')) {
        const desc=JSON.parse(result);desc[mode==='description-pe'?'imageSha256':'symbolsSha256']='0'.repeat(64);
        return JSON.stringify(desc);
      }
      if(args[1]==='--capture-recipe') {
        const file=mode==='original'?join(f.bin,'Bank.Web.dll'):mode==='snapshot'?join(f.run,'s2-compiler-inputs.json'):
          join(f.pkg,'application',mode==='deployment-pdb'?'Bank.Web.pdb':'Bank.Web.dll');
        writeFileSync(file,'changed');
      }
      return result;
    };
    assert.throws(()=>prepareBankBootstrap({...f,command}),/TWIN_S2_APPLICATION_CHANGED_DURING_CAPTURE/);
    assert.equal(f.calls.filter(a=>a[0]==='msbuild').length,1);
  }
});
test('recipe capture reports only exact safe refusals and never exports tool exception text',()=>{
  for(const code of ['UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS','UNVERIFIED_RW_S2_RECIPE_CAPTURE_LANGUAGE',
    'UNVERIFIED_RW_S2_RECIPE_CAPTURE_OUTPUT']) assert.equal(recipeCaptureFailure({stdout:code+'\n'}),code);
  for(const value of [undefined,'PRIVATE_ARGUMENT_BODY_PATH','CONFIRMED','UNVERIFIED_RW_S2_RECIPE_CAPTURE_UNKNOWN',
    'PRIVATE\nUNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS'])
    assert.equal(recipeCaptureFailure({stdout:value,message:'PRIVATE_EXCEPTION_TEXT'}),'TWIN_S2_RECIPE_CAPTURE_FAILED');
});
test('bootstrap launch marker preserves all selected action and async ordinals',()=>{
  const result=withApplicationBootstrap(selected,description,'application/bootstrap.dll',pin);
  assert.deepEqual(result.targets.slice(0,-1),selected.targets);
  assert.deepEqual(result.async,selected.async);
  assert.deepEqual(result.browserBootstrap,{file:'application/bootstrap.dll',sha256:pin,mvid:boot});
  assert.equal(selected.browserBootstrap,undefined);
});
test('missing/ambiguous marker, foreign path, malformed identity and capacity fail closed',()=>{
  for(const invalid of [{...description,methods:[]},{...description,methods:[...description.methods,...description.methods]},
    {...description,mvid:'invalid'},{...description,methods:[{...description.methods[0],metadataToken:0x02000001}]}])
    assert.throws(()=>withApplicationBootstrap(selected,invalid,'bootstrap.dll',pin),/TWIN_S2_BOOTSTRAP_IDENTITY/);
  for(const file of ['../bootstrap.dll','/bootstrap.dll','C:/bootstrap.dll','application\\bootstrap.dll'])
    assert.throws(()=>withApplicationBootstrap(selected,description,file,pin),/TWIN_S2_BOOTSTRAP_IDENTITY/);
  assert.throws(()=>withApplicationBootstrap(selected,description,'bootstrap.dll','invalid'),/TWIN_S2_BOOTSTRAP_IDENTITY/);
  assert.throws(()=>withApplicationBootstrap({targets:Array(64).fill(selected.targets[0])},description,'bootstrap.dll',pin),/CAPACITY/);
  assert.throws(()=>withApplicationBootstrap({targets:[{mvid:boot,token:0x06000001}]},description,'bootstrap.dll',pin),/CAPACITY/);
});
test('admission diagnostics preserve exact bounded refusal without claiming authority',()=>{
  const value={state:'UNVERIFIED',code:'UNVERIFIED_RW_S2_SOURCE_REBUILD_MISMATCH',authority:'NONE',confirmedClaims:0,pid:1,bootstrapMvid:boot};
  assert.deepEqual(admissionObservation(value,boot),{state:value.state,code:value.code,authority:'NONE',confirmedClaims:0});
  for(const invalid of [{...value,code:'customer exception'},{...value,bootstrapMvid:app},
    {...value,state:'OBSERVED'},{...value,confirmedClaims:1},{...value,authority:'CERTIFIED'},{...value,pid:0}])
    assert.throws(()=>admissionObservation(invalid,boot),/OBSERVATION_INVALID/);
  const ready={...value,state:'OBSERVED',code:'RW_S2_APPLICATION_SOURCE_ADMITTED'};
  assert.equal(admissionObservation(ready,boot).authority,'NONE');
});
