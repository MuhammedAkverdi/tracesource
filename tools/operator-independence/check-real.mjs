import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { assemble, operator } from './assemble.mjs';

if (!process.env.OPERATOR_ACCEPTANCE_INPUT) throw new Error('Explicit real release/source inputs required.');
const input = JSON.parse(readFileSync(process.env.OPERATOR_ACCEPTANCE_INPUT, 'utf8'));
const traceRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const hash = b => createHash('sha256').update(b).digest('hex');
const readJson = p => JSON.parse(readFileSync(p,'utf8'));
const checks = [];
let firstReport, firstRoot, secondRoot;
const outside = path => { const rel = relative(traceRoot,path); return isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\'); };
function reject(root, reason, changes) {
  const result = operator(root,input,changes);
  assert.equal(result.status,1,result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`"reason":"${reason}"`),result.stderr);
  checks.push({ reason, state: 'TRACE_STOPPED', exitCode: result.status });
}
test('first original Conductor acceptance through actual isolated packaged public APIs', () => {
  firstRoot=assemble(input); assert.ok(outside(firstRoot));
  const result=operator(firstRoot,input); assert.equal(result.status,0,result.stdout+result.stderr);
  firstReport=readJson(join(firstRoot,'output/report.json'));
  assert.equal(firstReport.external.commitHash,input.external.expectedHead);
  assert.equal(firstReport.javaIndex.records.length,4);
  assert.equal(firstReport.typescriptEvidence.length,1);
  assert.equal(firstReport.wrongConfirmed,0);
  assert.deepEqual(firstReport.javaIR.edges.map(e=>e.kind),['declares','declares','declares','declares']);
  assert.ok(firstReport.boundaries.every(b=>['UNVERIFIED','TRACE_STOPPED'].includes(b.state)));
});
test('second fresh operator directory reconstructs identical deterministic report', () => {
  secondRoot=assemble(input); assert.ok(outside(secondRoot)); assert.notEqual(firstRoot,secondRoot);
  const result=operator(secondRoot,input); assert.equal(result.status,0,result.stdout+result.stderr);
  assert.deepEqual(readJson(join(secondRoot,'output/report.json')),firstReport);
});
test('all Node runtime origins are enumerated packed files; Java classes bind to released JAR', () => {
  assert.ok(firstReport.moduleOrigins.length >= 5);
  for(const origin of firstReport.moduleOrigins) {
    assert.equal(origin.category,'PACKAGED_ARTIFACT'); assert.ok(origin.file.startsWith('node_modules/'));
    assert.equal(hash(readFileSync(join(firstRoot,origin.file))),origin.sha256);
  }
  assert.equal(firstReport.javaClassOrigin.category,'RELEASED_JAR');
  assert.ok(firstReport.javaClassOrigin.loadedTraceClassCount > 0);
  assert.equal(firstReport.isolation.resolverRewrites,false);
});
test('exact original source hashes and tracked blobs reconstruct independently', () => {
  for(const item of firstReport.sourceAuthority) {
    const bytes=execFileSync(input.gitExecutable,['--no-replace-objects','-c',`safe.directory=${input.externalRoot}`,'-C',input.externalRoot,'show',`${input.external.expectedHead}:${item.file}`],{windowsHide:true});
    assert.equal(hash(bytes),item.sourceSha256); assert.equal(item.commitHash,input.external.expectedHead);
  }
});
test('missing packaged artifact rejects without source fallback', () => {
  const root=assemble(input); unlinkSync(join(root,'artifacts/trace-frontend-instrumenter-1.0.0.tgz')); reject(root,'PACKAGED_ARTIFACT_MISSING');
});
test('tampered released JAR checksum rejects before execution', () => {
  const root=assemble(input),path=join(root,'artifacts/java-indexer-1.0.0.jar');
  writeFileSync(path,Buffer.concat([readFileSync(path),Buffer.from('tampered')])); reject(root,'PACKAGED_ARTIFACT_HASH_MISMATCH');
});
test('tampered extracted runtime content rejects before import', () => {
  const root=assemble(input); writeFileSync(join(root,'node_modules/evidence-model/src/index.js'),'throw Error("tampered")'); reject(root,'PACKAGED_CONTENT_HASH_MISMATCH');
});
test('prohibited developer module cannot resolve/load through operator boundary', () => {
  const root=assemble(input); writeFileSync(join(root,'expected.json'),JSON.stringify({...input.external,prohibitedModule:pathToFileURL(join(traceRoot,'packages/evidence-model/src/index.js')).href})); reject(root,'MODULE_ORIGIN_FORBIDDEN');
});
test('absent Java executable discovered from supported PATH fails explicitly', () => {
  const root=assemble(input); reject(root,'RUNTIME_JAVA_UNAVAILABLE',{env:{PATH:dirname(input.gitExecutable)}});
});
test('test-only authority environment and NODE_PATH source influence both reject', () => {
  const root=assemble(input); reject(root,'AUTHORITY_ENVIRONMENT_FORBIDDEN',{env:{TRACE_TEST_AUTHORITY:'1'}});
  reject(root,'AUTHORITY_ENVIRONMENT_FORBIDDEN',{env:{NODE_PATH:join(traceRoot,'node_modules')}});
});
test('wrong expected external HEAD rejects through isolated released path', () => {
  const root=assemble(input); writeFileSync(join(root,'expected.json'),JSON.stringify({...input.external,expectedHead:'0'.repeat(40)})); reject(root,'EXTERNAL_HEAD_MISMATCH');
});
test('original external final identity/status and portable report remain clean', () => {
  const git=args=>execFileSync(input.gitExecutable,['--no-replace-objects','-c',`safe.directory=${input.externalRoot}`,'-C',input.externalRoot,...args],{windowsHide:true,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).toString().trim();
  assert.equal(git(['rev-parse','HEAD']),input.external.expectedHead); assert.equal(git(['remote','get-url','origin']),input.external.expectedOrigin); assert.equal(git(['status','--porcelain=v1','--untracked-files=all']),'');
  const text=JSON.stringify(firstReport); assert.equal(text.includes(traceRoot)||text.includes(firstRoot)||text.includes(secondRoot),false);
  const portable={operatorReport:firstReport,independenceChecks:{freshOperatorDirectories:2,reportsIdentical:true,negativeChecks:checks},acceptanceDriver:{category:'ACCEPTANCE_CONSUMER_PUBLIC_API_CALLER',sha256:hash(readFileSync(join(firstRoot,'operator-consumer.mjs')))}};
  // Envelope hash covers the compact JSON before adding closureSha256.
  writeFileSync(input.portableResultFile,JSON.stringify({...portable,closureSha256:hash(JSON.stringify(portable))},null,2)+'\n');
});
