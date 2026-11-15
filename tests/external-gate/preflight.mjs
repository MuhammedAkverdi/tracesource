// Read-only customer repository identity; reports hashes/counts, never source bodies.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pinned = '918444773367deb734b93d3ad80e17325d6c147a';
const git = (root, ...args) => execFileSync('git', ['-c', `safe.directory=${root}`, '-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }).trim();
export function identity(root) {
  const files = git(root, 'ls-files', '-z').split('\0').filter(Boolean).sort();
  const rows = files.map(file => [file, hash(readFileSync(join(root, file)))]);
  const index = git(root, 'rev-parse', '--git-path', 'index');
  const status = git(root, 'status', '--porcelain=v1', '--untracked-files=all');
  const head = git(root, 'rev-parse', 'HEAD');
  const count = predicate => files.filter(predicate).length;
  const patterns = {
    formTags:/<form\b/gi, jqueryAjax:/\$\.ajax\s*\(/g, directFetch:/\bfetch\s*\(/g,
    xhrConstructors:/\bnew\s+XMLHttpRequest\s*\(/g, jqueryOn:/\.on\s*\(/g,
    inlineEventAttributes:/\bon(?:click|change|submit|mouseover)\s*=/gi,
    dynamicDomAPIs:/\b(?:createElement|appendChild|insertAdjacentHTML)\s*\(/g,
    navigationAPIs:/\b(?:location\.(?:href|assign|replace)|window\.open)\b/g,
    asyncTaskDeclarations:/\basync\s+(?:Task|ValueTask)\b/g,
  };
  const patternOccurrences=Object.fromEntries(Object.keys(patterns).map(k=>[k,0]));
  for(const file of files.filter(p=>/\.(?:js|cshtml|cs)$/.test(p))) {
    const text=readFileSync(join(root,file),'utf8');
    for(const [key,regex] of Object.entries(patterns)) {
      if(key==='asyncTaskDeclarations'?!file.endsWith('.cs'):file.endsWith('.cs')) continue;
      patternOccurrences[key]+=[...text.matchAll(regex)].length;
    }
  }
  return { head, tree: git(root, 'rev-parse', 'HEAD^{tree}'), tagCommit: git(root, 'rev-list', '-n', '1', 'release-4.90.8'),
    remote: git(root, 'remote', 'get-url', 'origin'), clean: status === '', trackedDiffEmpty: git(root, 'diff', 'HEAD', '--') === '',
    trackedBytesSha256: hash(JSON.stringify(rows)), indexSha256: hash(readFileSync(resolve(root, index))),
    indexEntriesSha256: hash(git(root, 'ls-files', '--stage', '-z')),
    inventory: { tracked: files.length, csharp: count(p => p.endsWith('.cs')), razor: count(p => p.endsWith('.cshtml')),
      javascript: count(p => p.endsWith('.js')), projects: count(p => p.endsWith('.csproj')),
      controllerNamedCsharp: count(p => p.endsWith('Controller.cs')), serviceNamedCsharp: count(p => p.endsWith('Service.cs')),
      nopDataCsharp:count(p=>p.startsWith('src/Libraries/Nop.Data/')&&p.endsWith('.cs')),
      repositoryNamedCsharp:count(p=>p.endsWith('Repository.cs')), patternOccurrences,patternInterpretation:'Lexical occurrences, not executed behavior or coverage' },
    pinned: head === pinned };
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const stage = process.argv[2];
  if (!['before', 'after'].includes(stage)) throw new Error('PREFLIGHT_STAGE_REQUIRED');
  const external = 'C:/Users/ALİ/Desktop/trace-external';
  const productFiles = git(process.cwd(), 'ls-files', '-z', '--', 'pilot', 'packages', 'apps').split('\0').filter(Boolean).sort();
  const productSources = { fileCount: productFiles.length, sha256: hash(JSON.stringify(productFiles.map(file => [file, hash(readFileSync(file))]))) };
  if (git(process.cwd(), 'diff', 'HEAD', '--', 'pilot', 'packages', 'apps') !== '') throw new Error('E1_PRODUCT_SOURCE_CHANGED');
  const result = { schema: 'trace.external.nopcommerce.integrity/1', stage,
    traceHead: git(process.cwd(), 'rev-parse', 'HEAD'), traceTree: git(process.cwd(), 'rev-parse', 'HEAD^{tree}'),
    implementation: traceImplementationSha256(), productSources, source: identity(join(external, 'nopCommerce-4.90.8-source')),
    runtime: identity(join(external, 'nopCommerce-4.90.8-runtime')) };
  if (![result.source, result.runtime].every(r => r.pinned && r.tagCommit === pinned && r.clean && r.trackedDiffEmpty && r.remote === 'https://github.com/nopSolutions/nopCommerce.git'))
    throw new Error('NO_GO_EXTERNAL_REPO_INTEGRITY');
  if (stage === 'after') {
    const baseline = JSON.parse(readFileSync('dist/nopcommerce-e1/integrity-before.json', 'utf8'));
    result.unchanged = ['source', 'runtime'].every(key => ['head','tree','trackedBytesSha256','indexEntriesSha256','clean'].every(field => result[key][field] === baseline[key][field]));
    result.indexMetadataUnchanged = ['source', 'runtime'].every(key => result[key].indexSha256 === baseline[key].indexSha256);
    result.productSourcesUnchanged = result.productSources.sha256 === baseline.productSources.sha256;
    if (!result.productSourcesUnchanged) throw new Error('E1_PRODUCT_SOURCE_CHANGED');
    if (!result.unchanged) throw new Error('NO_GO_EXTERNAL_REPO_INTEGRITY');
  }
  writeFileSync(`dist/nopcommerce-e1/integrity-${stage}.json`, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
}
