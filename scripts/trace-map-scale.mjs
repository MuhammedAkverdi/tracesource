#!/usr/bin/env node
// Synthetic inputs only. Never copies or edits customer/twin sources.
import { mkdtempSync, mkdirSync, writeFileSync, truncateSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';

export function generateScaleRepo(base) {
  const repo=join(base,'repo');mkdirSync(repo,{recursive:true});
  const put=(name,text)=>{const path=join(repo,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);};
  const projectCount=25,csCount=3000,viewCount=120;
  for(let p=0;p<projectCount;p++) {
    const prefix='Project'+String(p).padStart(2,'0'),ns='Scale'+p;
    put(prefix+'/'+prefix+'.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
    put(prefix+'/Program.cs',`var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();`);
    for(let i=0;i<119;i++) {
      let body;
      if(i<5)body=`using Microsoft.AspNetCore.Mvc; namespace ${ns}; [Route("scale/${p}/${i}")] public class Page${i}Controller:Controller { [HttpGet("")] public IActionResult Index()=>View(); [HttpPost("save")] public object Save()=>Ok(); }`;
      else if(i<37)body=`namespace ${ns}; public interface IRemote${i} { `+Array.from({length:i<21?2:1},(_,j)=>`[Refit.Get("/api/${p}/${i}/${j}")] System.Threading.Tasks.Task<object> Load${j}();`).join(' ')+' }';
      else if(i<62)body=`namespace ${ns}; public interface IService${i} {object Load();} public class Service${i}:IService${i} { readonly IRepository${i} repository; public object Load()=>repository.Load(); } public interface IRepository${i} {object Load();}`;
      else if(i<87)body=`namespace ${ns}; public class Repository${i} { readonly ScaleContext context; public object Load()=>context.Items; }`;
      else if(i<95)body=`namespace ${ns}; public class ScaleContext${i}:Microsoft.EntityFrameworkCore.DbContext { public Microsoft.EntityFrameworkCore.DbSet<Item${i}> Items {get;set;} } public class Item${i} {public int Id {get;set;}}`;
      else if(i<103)body=`using Microsoft.AspNetCore.Mvc; namespace ${ns}; public class Widget${i}ViewComponent:ViewComponent {public object Invoke()=>null;}`;
      else body=`namespace ${ns}; public class Model${i} {public int Id {get;set;} public string Label {get;set;} }`;
      put(prefix+'/Sources/Source'+i+'.cs',body);
    }
    for(let v=0;v<5 && p*5+v<viewCount;v++)put(prefix+'/Views/Page'+v+'/Index.cshtml',`<button id="inline${p}_${v}" onclick="alert('ok')">Inline</button><button id="bound${p}_${v}">Bound</button><form id="form${p}_${v}" asp-action="Save"><input id="submit${p}_${v}" type="submit"></form><script>$('#bound${p}_${v}').on('click',function(){alert('ok');});</script>`);
  }
  for(const name of ['Large.cs','Large.js','Large.cshtml','lib/Large.dll']) {put(name,'');truncateSync(join(repo,name),20*1024*1024);}
  symlinkSync(repo,join(repo,'junction-loop'),process.platform==='win32'?'junction':'dir');
  for(const folder of ['bin','obj','node_modules','.git','packages','Project00/wwwroot/lib'])put(folder+'/Ignored.cs','This is deliberately invalid and must never be read.');
  return {repo,projectCount,csCount,viewCount,largeFiles:4,junctionLoops:1,refitMethods:1200,viewComponents:200};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const base=mkdtempSync(join(tmpdir(),'trace-map-scale-')),fixture=generateScaleRepo(base),out=join(base,'out'),stages=[];
  const start=performance.now();
  let stage='',stageStart=start;
  const result=runTraceMap({repo:fixture.repo,out,progress:line=>{
    process.stderr.write(line+'\n');
    const current=line.split(' | ')[0].replace(/: dosya \d+$/,'');
    if(current!==stage){if(stage)stages.push({stage,ms:Math.round(performance.now()-stageStart)});stage=current;stageStart=performance.now();}
  }});
  stages.push({stage,ms:Math.round(performance.now()-stageStart)});
  const measurements={...fixture,...result,totalMs:Math.round(performance.now()-start),maxRSSKiB:process.resourceUsage().maxRSS,
    heapUsedBytes:process.memoryUsage().heapUsed,heapLimitMB:4096,stages,out};
  writeFileSync(join(base,'measurements.json'),JSON.stringify(measurements,null,2)+'\n');
  const summary=readFileSync(join(out,'TRACE-MAP-OZET.txt'),'utf8');
  if(result.total!==480 || result.wrongConfirmed!==0 || !summary.includes('UYARI_CONF_MAP_FILE_LIMIT=4') || !summary.includes('UYARI_CONF_MAP_SOURCE_LINK_SKIPPED=1') || measurements.totalMs>=1800000 || measurements.heapUsedBytes>=4096*1024*1024)process.exitCode=1;
  console.log(JSON.stringify(measurements));
}
