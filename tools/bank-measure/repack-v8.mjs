import {readFileSync,writeFileSync,readdirSync,mkdirSync,statSync,existsSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
// Offline V8 repack + extracted manifest verification. Run from the repo root.
// Reuses the pinned V6 Pilot/witness and the already published local Browser;
// stage-pilot validates unchanged engine/extension sources. No build/download.
import {pack,verifyTraceMapInput} from './pack-zip.mjs';
import {verifyPackageIntegrity} from '../../pilot/runtime/verify-integrity.mjs';
const args=process.argv.slice(2);
const options = {};
for (let i=0;i<args.length;i+=2) {
 assert(['--trace-map-dir','--version','--task-dir','--zip-name'].includes(args[i]) && args[i+1] && !options[args[i]]);
 options[args[i]]=args[i+1];
}
const release=options['--version'] || '8';assert(['8','9'].includes(release));
const task=resolve(options['--task-dir'] || '.trace/bank-pack-'+release),base=resolve('../bank-pack-6/.trace/bank-pack-6/pilot-stage-v6');
const witness=resolve('../bank-pack-6/.trace/bank-pack-6/extracted-v6/runtime-witness');
const git=(...a)=>execFileSync('git',a,{encoding:'utf8',stdio:'pipe',windowsHide:true}).trim();
const pilot=join(task,'pilot-stage-'+git('rev-parse','--short=12','HEAD')),out=join(task,'package-'+Date.now()),zip=join(task,options['--zip-name'] || 'bank-measure-v'+release+'.zip');
const root=join(task,existsSync(join(task,'extracted')) ? 'extracted-verify-'+Date.now() : 'extracted');
assert.equal(git('status','--porcelain'),'');
if(!existsSync(pilot))execFileSync(process.execPath,['tools/bank-measure/stage-pilot.mjs','--base',base,'--browser',resolve('pilot/browser'),'--out',pilot,'--version',release],{stdio:'pipe',windowsHide:true});
const version=JSON.parse(readFileSync(join(pilot,'VERSION.json'),'utf8'));
assert.equal(git('diff','--name-only',version.traceSourceCommit,'--','pilot','tools/bank-measure'),'');
pack({pilotDir:pilot,includePilot:true,traceMapDir:resolve(options['--trace-map-dir'] || '../orchestrator/dist-trace-map-main'),witnessDir:witness,
 witnessPin:'65cceef0e7da61d4e6dbfc7d146f60464732f445898f08adec06a20f1100d9e1',runtimeMatrix:join(witness,'runtime-matrix.json'),
 witnessSourceCommit:'5e613c2bb39fb06d48e706b174b6f1ac83f0db97',outDir:out,zipPath:zip});
mkdirSync(root,{recursive:true});execFileSync(join(process.env.SystemRoot,'System32/tar.exe'),['-xf',zip,'-C',root],{stdio:'pipe',windowsHide:true});
const hash=f=>createHash('sha256').update(readFileSync(f)).digest('hex');
const manifest=JSON.parse(readFileSync(join(root,'MANIFEST.json'),'utf8')),files=[];
function walk(dir){for(const e of readdirSync(dir,{withFileTypes:true})){assert(!e.isSymbolicLink());const f=join(dir,e.name);if(e.isDirectory())walk(f);else files.push(relative(root,f).replaceAll('\\','/'));}}walk(root);
assert.deepEqual(files.sort(),[...Object.keys(manifest.files),'MANIFEST.json'].sort());
for(const [file,sha] of Object.entries(manifest.files))assert.equal(hash(join(root,file)),sha,file);
assert.equal(version.implementationState,'CLEAN_COMMIT');assert(verifyPackageIntegrity(root));
assert.equal(version.traceSourceCommit,manifest.source_commit);
const engine=verifyTraceMapInput(join(root,'trace-map'));
const result={verdict:'PASS',sourceCommit:version.traceSourceCommit,extractedDir:relative(process.cwd(),root),files:files.length,zipBytes:statSync(zip).size,zipSha256:hash(zip),
 browserSha256:hash(join(root,'pilot/browser/TRACE_BROWSER.exe')),engineCommit:engine.engineCommit,engineFiles:engine.files.length,
 manifestHashes:'PASS',pilotIntegrity:'PASS',implementationState:version.implementationState};
writeFileSync(join(task,'delivery-result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));
