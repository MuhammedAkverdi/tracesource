import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { sourceFiles } from '../packages/cli/src/trace-map-io.js';
import { decodeSource } from '../packages/csharp-dotnet-adapter/src/source-decoding.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { projectInteractions } from '../packages/cli/src/conf-map.js';

// Only the three open app1 source sets and projected public interaction inputs.
// No expected answers, scores, blind sets or customer source copies are read/written.
const phase = process.argv[2];
if (!['before', 'after'].includes(phase)) throw Error('phase required');
const sourceHome = resolve(process.argv[3] || '..');
const out = resolve(process.argv[4] || '.trace/conf-map-cov10/probe');
mkdirSync(out, { recursive: true });
const output = [];
for (const [set, app, input, files] of [
  ['conf-general', 'app1-musteri', 'general-inputs.json', ['FaturaController.cs']],
  ['conf-general3', 'app1-enerji', 'general3-inputs.json', ['SayacApiController.cs', 'AboneController.cs', 'DapperSayacRepository.cs']],
  ['conf-general4', 'app1-mevduat', 'general4-inputs.json', ['HesapController.cs', 'FaizApiController.cs']]
]) {
  if (process.argv[5] && process.argv[5] !== set) continue;
  const root = resolve(sourceHome, set, 'tests', set), sources = new Map();
  for (const full of sourceFiles(root, undefined, join(root, app))) {
    if (/\.(?:cs|csproj|cshtml|config|asax|js|html|props|targets)$/.test(full)) {
      const file = relative(root, full).replaceAll('\\', '/');
      sources.set(file, decodeSource(readFileSync(full), file, null));
    }
  }
  let catalog;
  const mapper = createConfidenceMapper(sources, { semantic: true, metadata: discoverConfMapMetadata(root, sources), onCatalog: c => { catalog = c; } });
  const cases = projectInteractions(JSON.parse(readFileSync(join(root, input), 'utf8')))
    .filter(c => /Fatura|Abone|Sayac|Hesap|Faiz|sayac|hesap|faiz/i.test(c.page + ' ' + c.selector));
  const samples = set === 'conf-general' ? [['fatura', 'POST', '/Fatura/Kes']] : set === 'conf-general3' ? [
    ['sayac', 'GET', '/api/v1/sayaclar/1/gecmis', '/api/v1/sayaclar/{id}/gecmis'], ['tarife', 'POST', '/Abone/TarifeHesapla'],
    ['tarife-gecmis', 'GET', '/Abone/TarifeGecmis/1', '/Abone/TarifeGecmis/{id}'], ['odeme', 'POST', '/Abone/FaturaOde']
  ] : [['hesap', 'POST', '/Hesap/HesapAc'], ['faiz', 'POST', '/api/faiz/oran-guncelle']];
  cases.push(...samples.map(([id, method, page, route = page]) => ({id:'cov10-sample-'+id,page,selector:method+' '+route,interaction:'click'})));
  output.push({ set, projects: catalog.semanticProjects, diUnverifiedProjects:catalog.diUnverifiedProjects,
    registrations: catalog.registrations.map(r => ({ file:r.file, line:r.line, contract:r.contract, implementation:r.implementation, uncertain:r.uncertain, bindingUnverified:r.bindingUnverified, mutationUnverified:r.mutationUnverified, activationStatus:r.activationStatus, semantic:r.semantic })),
    types: catalog.types.filter(t => files.some(f => t.file.endsWith('/' + f))).map(t => ({ file:t.file, constructionSafe:t.semantic?.constructionSafe, constructionProofs:t.constructionProofs, constructorBindings:t.constructorBindings,diConstructors:t.diConstructors,
      methods:t.methods.map(m => ({ name:m.name, semantic:m.semantic, calls:m.calls.filter(c => c.receiverType && !['this','base'].includes(c.receiver)).map(c => ({name:c.name,line:c.line,receiver:c.receiver,receiverType:c.receiverType,receiverFlow:c.receiverFlow,semantic:c.semantic})) })) })),
    cases: cases.map(c => ({ id:c.id, links:mapper(c).links.filter(l => ['SERVICE','REPOSITORY','UNRESOLVED'].includes(l.kind)).map(l=>({kind:l.kind,file:l.file,line:l.line,symbol:l.symbol,confidence:l.confidence,reasons:l.reasons})) })) });
}
writeFileSync(join(out, phase + '.json'), JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output.map(s => ({set:s.set,projects:s.projects.map(p=>({file:p.file,status:p.status,errors:p.errors,codes:p.codes})),cases:s.cases.length}))));
