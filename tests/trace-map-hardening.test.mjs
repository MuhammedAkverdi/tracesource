import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, truncateSync, symlinkSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { sourceFiles, warningCollector, readBoundedFile, MAX_FILE_BYTES } from '../packages/cli/src/trace-map-io.js';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { discoverConfMapMetadata, readMetadataCatalog, METADATA_PROCESS_LIMITS } from '../packages/cli/src/conf-map-metadata.js';
import { writeTraceMapReports } from '../packages/cli/src/trace-map-report.js';
import { heapMb } from '../scripts/trace-map-launch.mjs';

const quiet=()=>{},sha='a'.repeat(40);
const successful=id=>({id,chainConfidence:.95,coreConfidence:.95,dataConfidence:0,dataApplicable:false,reviewRequired:false,evidenceClass:'STATIC_ESTIMATE',links:[{kind:'UI',file:'Web/Views/Home/Index.cshtml',line:1,confidence:.95,reasons:['SELECTOR_UNIQUE']}]});
const emptyMetadata=()=>({types:[],assemblies:[],warnings:[],binaryFiles:[],semanticBinaries:[]});
const stubMapper=()=>row=>successful(row.id);
function fixture(count=2) {
  const base=mkdtempSync(join(tmpdir(),'trace-hardening-')),repo=join(base,'repo');mkdirSync(repo);
  const put=(name,text)=>{const path=join(repo,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);return path;};
  put('Web/Web.csproj','<Project/>');
  put('Web/HomeController.cs','[Route("home")] public class HomeController:Controller { [HttpGet("")] public object Index()=>View(); }');
  put('Web/Views/Home/Index.cshtml',Array.from({length:count},(_,i)=>`<button id="item${i}" onclick="alert(1)">Go</button>`).join('\n'));
  const out=join(base,'out');return {base,repo,out,put};
}
const engineWith=options=>args=>traceConfMap({...args,mapperFactory:stubMapper,metadataReader:emptyMetadata,...options});

for(const ext of ['cs','js','cshtml','csproj'])test('16 MiB: '+ext+' atlanır, çok geçişli okumada tek sayılır',()=>{
  const f=fixture(),path=f.put('Web/Large.'+ext,'');truncateSync(path,20*1024*1024);
  const d=discoverTraceMap({repo:f.repo,progress:quiet});
  assert.equal(d.warnings.filter(c=>c==='CONF_MAP_FILE_LIMIT').length,1);
  let sourceHadLarge=true;
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({mapperFactory:s=>{sourceHadLarge=s.has('Web/Large.'+ext);return stubMapper();}})});
  assert.equal(sourceHadLarge,false);assert.equal(r.total,2);assert.equal(r.highConfidence,0);
  const summary=readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8');
  assert.ok(summary.includes('UYARI_CONF_MAP_FILE_LIMIT=1'));assert.ok(!summary.includes('Large'));
});

test('16 MiB sınırındaki dosya okunur; sınırın bir bayt üstü okunmaz',()=>{
  const f=fixture(),p=f.put('boundary.cs','');truncateSync(p,MAX_FILE_BYTES);
  const warnings=warningCollector();assert.equal(readBoundedFile(p,warnings).length,MAX_FILE_BYTES);
  truncateSync(p,MAX_FILE_BYTES+1);assert.equal(readBoundedFile(p,warnings),null);assert.equal(warnings.values().length,1);
});

for(const name of ['lib/Large.dll','lib/Small.pdb'])test('Metadata boyut sınırı: '+name,()=>{
  const f=fixture();if(name.endsWith('.pdb'))f.put('lib/Small.dll','invalid image');
  const p=f.put(name,'');truncateSync(p,20*1024*1024);
  const meta=discoverConfMapMetadata(f.repo,new Map());
  assert.equal(meta.binaryFiles.length,0);assert.ok(meta.warnings.some(w=>w.code==='CONF_MAP_FILE_LIMIT'));
  assert.deepEqual(meta.incompleteProjects,['*']);
});

for(const extension of ['dll','pdb'])test('İki ayrı dış yerel '+extension+' atlanınca uyarı sayısı iki kalır',()=>{
  const f=fixture(),cache=join(f.base,'cache');mkdirSync(join(cache,'large/1'),{recursive:true});
  for(const name of ['one','two']) {
    writeFileSync(join(cache,'large/1',name+'.dll'),'not executed');
    const big=join(cache,'large/1',name+'.'+extension);writeFileSync(big,'');truncateSync(big,20*1024*1024);
  }
  f.put('Web/obj/project.assets.json',JSON.stringify({targets:{net9:{'Large/1':{compile:{'one.dll':{},'two.dll':{}}}}},
    libraries:{'Large/1':{type:'package',path:'large/1'}},packageFolders:{[cache]:{}}}));
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({metadataReader:discoverConfMapMetadata})});
  assert.equal(r.total,2);assert.equal(r.highConfidence,0);
  const summary=readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8');
  assert.ok(summary.includes('UYARI_CONF_MAP_FILE_LIMIT=2'));assert.ok(!summary.includes(cache));assert.ok(!summary.includes('one'));
});

for(const folder of ['bin','obj','node_modules','.git','packages','Web/wwwroot/lib'])test('Yürüyüş dışlar: '+folder,()=>{
  const f=fixture();f.put(folder+'/Trap.cs','[Route("wrong")] class HomeController {}');f.put(folder+'/trap.dll','invalid');
  const files=[...sourceFiles(f.repo,warningCollector())];
  assert.ok(!files.some(p=>p.endsWith('Trap.cs')||p.endsWith('trap.dll')));
  const meta=discoverConfMapMetadata(f.repo,new Map());assert.equal(meta.binaryFiles.length,0);
  assert.equal(discoverTraceMap({repo:f.repo,progress:quiet}).cases.length,2);
});

for(const target of ['self','outside'])test('Junction '+target+' izlenmez, koşu tamamlanır',()=>{
  const f=fixture(),outside=join(f.base,'outside');mkdirSync(outside);writeFileSync(join(outside,'trap.cs'),'invalid');
  symlinkSync(target==='self'?f.repo:outside,join(f.repo,'junction'),process.platform==='win32'?'junction':'dir');
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({})});
  assert.equal(r.total,2);assert.equal(r.highConfidence,0);
  assert.ok(readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8').includes('UYARI_CONF_MAP_SOURCE_LINK_SKIPPED=1'));
});

for(const value of ['','abc','4096 & echo SECRET','-1','0','1.5','Infinity','99999999999999999999','65537'])test('Geçersiz heap varsayılana döner: '+JSON.stringify(value),()=>assert.equal(heapMb(value),4096));
test('Geçerli heap korunur; alt süreçte NODE_OPTIONS/NODE_PATH temizlenir',()=>{
  assert.equal(heapMb('8192'),8192);
  const f=fixture();copyFileSync('scripts/trace-map-launch.mjs',join(f.base,'trace-map-launch.mjs'));
  writeFileSync(join(f.base,'conf-map.mjs'),'console.log(JSON.stringify({args:process.execArgv,options:process.env.NODE_OPTIONS,path:process.env.NODE_PATH}));');
  const result=JSON.parse(execFileSync(process.execPath,[join(f.base,'trace-map-launch.mjs')],{encoding:'utf8',env:{...process.env,TRACE_MAP_HEAP_MB:'256',NODE_OPTIONS:'--max-old-space-size=128',NODE_PATH:'PRIVATE_PATH'}}));
  assert.deepEqual(result,{args:['--max-old-space-size=256'],options:'',path:''});
});

for(const value of ['abc','4096 & echo PRIVATE_TOKEN'])test('Başlatıcı geçersiz heap ile gerçekten 4096 kullanır: '+value,()=>{
  const f=fixture();copyFileSync('scripts/trace-map-launch.mjs',join(f.base,'trace-map-launch.mjs'));
  writeFileSync(join(f.base,'conf-map.mjs'),'console.log(JSON.stringify(process.execArgv));');
  const result=JSON.parse(execFileSync(process.execPath,[join(f.base,'trace-map-launch.mjs')],{encoding:'utf8',env:{...process.env,TRACE_MAP_HEAP_MB:value}}));
  assert.deepEqual(result,['--max-old-space-size=4096']);
});

for(const status of [0,3])test('RUN başlatıcısı çıkış '+status+' durumunda toplam süreyi verir',()=>{
  const f=fixture();copyFileSync('scripts/trace-map-launch.mjs',join(f.base,'trace-map-launch.mjs'));
  writeFileSync(join(f.base,'trace-map.mjs'),'process.exitCode='+status+';');
  const result=spawnSync(process.execPath,[join(f.base,'trace-map-launch.mjs'),'--timed-run',f.repo,f.out],{encoding:'utf8'});
  assert.equal(result.status,status);assert.match(result.stderr,/Toplam süre: \d+\.\d sn/);
});

for(const mode of ['timeout','buffer','exit','json'])test('Metadata '+mode+': assembly başına uyarı, sonraki aday ve OZET korunur',()=>{
  const f=fixture();f.put('lib/one.dll','not executed');f.put('lib/two.dll','not executed');
  let called=0;
  const run=(exe,args,options)=>{
    called++;assert.equal(options.timeout,METADATA_PROCESS_LIMITS.timeout);assert.equal(options.maxBuffer,METADATA_PROCESS_LIMITS.maxBuffer);
    if(mode==='json')return 'PRIVATE_PATH is invalid JSON';
    if(mode==='timeout')return execFileSync(process.execPath,['-e','setTimeout(()=>{},10000)'],{timeout:50,stdio:['ignore','pipe','pipe']});
    if(mode==='buffer')return execFileSync(process.execPath,['-e','process.stdout.write("x".repeat(8192))'],{maxBuffer:32,stdio:['ignore','pipe','pipe']});
    throw Object.assign(new Error('PRIVATE_PATH PRIVATE_TOKEN'),{status:3});
  };
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({metadataReader:(root,sources)=>discoverConfMapMetadata(root,sources,{run})})});
  assert.equal(called,1);assert.equal(r.total,2);assert.equal(r.highConfidence,0);
  const s=readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8');
  assert.ok(s.includes('UYARI_CONF_MAP_METADATA_INVALID=2'));assert.ok(!s.includes('PRIVATE'));
  assert.equal(JSON.parse(readFileSync(join(f.out,'zincirler.json'),'utf8')).cases.length,2);
});
test('Metadata başarılı yanıt değiştirilmez',()=>{
  const catalog={types:[{name:'One'}],assemblies:[],warnings:[]};
  assert.deepEqual(readMetadataCatalog({executable:'never executed'},{binaries:[],references:[]},()=>JSON.stringify(catalog)),catalog);
});

for(const failing of [0,1])test('Aday '+failing+' hata verir: yalnız o aday İncele, sonraki aday ve OZET yazılır',()=>{
  const f=fixture();let n=0;
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({mapperFactory:()=>row=>{if(n++===failing)throw new Error('PRIVATE_PATH PRIVATE_TOKEN');return successful(row.id);}})});
  assert.equal(r.total,2);assert.equal(r.highConfidence,1);assert.equal(r.wrongConfirmed,0);
  const records=JSON.parse(readFileSync(join(f.out,'zincirler.json'),'utf8')).cases;
  assert.equal(records[failing].reviewRequired,true);assert.equal(records[failing].chainConfidence,0);
  assert.ok(records[failing].links[0].reasons.includes('TRACE_MAP_CANDIDATE_FAILED'));
  assert.ok(readFileSync(join(f.out,'rapor.html'),'utf8').includes('İncele'));
  const s=readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8');assert.ok(s.includes('UYARI_TRACE_MAP_CANDIDATE_FAILED=1'));assert.ok(!s.includes('PRIVATE'));
});

for(const mode of ['empty','negative','over-one','reason'])test('Bozuk aday '+mode+' İncele olur; sonraki aday korunur',()=>{
  const f=fixture();let n=0;
  const r=runTraceMap({...f,progress:quiet,engine:engineWith({mapperFactory:()=>row=>{
    const result=successful(row.id);if(n++)return result;
    if(mode==='empty')result.links=[];
    if(mode==='negative')result.links[0].confidence=-1;
    if(mode==='over-one')result.links[0].confidence=2;
    if(mode==='reason')result.links[0].reasons=[{}];
    return result;
  }})});
  assert.equal(r.total,2);assert.equal(r.highConfidence,1);
  assert.ok(readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8').includes('UYARI_TRACE_MAP_CANDIDATE_FAILED=1'));
});

for(const stop of [25,51])test('Kesinti '+stop+': son checkpoint geçerli JSON ve eldeki sonuçlar kalır',()=>{
  const f=fixture(60);let count=0;
  assert.throws(()=>runTraceMap({...f,progress:quiet,engine:args=>engineWith({})( {...args,onResult:row=>{args.onResult(row);if(++count===stop)throw new Error('INTERRUPTED');}})}),/INTERRUPTED/);
  assert.equal(JSON.parse(readFileSync(join(f.out,'zincirler.json'),'utf8')).cases.length,stop);
});

for(const mode of ['missing','malformed','shape','empty'])test('Rapor '+mode+' adayı fail-closed işler ve OZET yazar',()=>{
  const f=fixture(),discovery=discoverTraceMap({repo:f.repo,progress:quiet}),engineDir=join(f.base,'motor');mkdirSync(engineDir);
  if(mode!=='missing')writeFileSync(join(engineDir,discovery.cases[0].id+'.json'),mode==='malformed'?'INVALID PRIVATE_PATH':JSON.stringify({chainConfidence:.99,links:mode==='empty'?[]:[{confidence:'private'}]}));
  writeFileSync(join(engineDir,discovery.cases[1].id+'.json'),JSON.stringify(successful(discovery.cases[1].id)));
  const r=writeTraceMapReports({...f,discovery,engineDir,engineSha:sha,elapsedMs:()=>1});
  assert.equal(r.total,2);assert.equal(r.highConfidence,1);assert.ok(existsSync(join(f.out,'TRACE-MAP-OZET.txt')));
  assert.ok(!readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8').includes('PRIVATE'));
  assert.ok(readFileSync(join(f.out,'TRACE-MAP-OZET.txt'),'utf8').includes('UYARI_TRACE_MAP_CANDIDATE_FAILED=1'));
});

test('İlerleme kısa Türkçe aşama/aday/süre içerir; müşteri yolu içermez',()=>{
  const f=fixture(),lines=[];runTraceMap({...f,progress:line=>lines.push(line),engine:engineWith({})});
  assert.ok(lines.every(line=>/ \| aday \d+\/\d+ \| geçen \d+\.\d sn$/.test(line)));
  assert.ok(lines.some(line=>line.startsWith('Zincir analizi | aday 2/2')));
  assert.ok(lines.every(line=>!line.includes(f.repo)));
});
