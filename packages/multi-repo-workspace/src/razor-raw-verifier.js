// Independent operation closure, from pinned source bytes, never analyzer rows.
import { buildTagHelperScope, possibleTagHelpers } from './tag-helper-scope.js';
import { buildRazorRawScope } from './razor-raw-scope.js';
import { sha256, canonicalJson } from './canonical.js';
import { parseTemplateMarkup } from './razor-opt-out.js';

// Independent closed HTML attribute decoder. Do not trust producer digests.
function literalValue(raw) {
  const value=raw.replace(/\r\n?/gu,'\n');
  if(value.includes('\0')) return null;
  let invalid=false;
  const names={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'};
  const decoded=value.replace(/&([^&]*)/gu,(_,tail)=>{
    const named=/^(amp|lt|gt|quot|apos|nbsp);/u.exec(tail);
    if(named) return names[named[1]]+tail.slice(named[0].length);
    const numeric=/^(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6}));/u.exec(tail);
    if(numeric) {
      const point=parseInt(numeric[1]??numeric[2],numeric[1]?10:16);
      if(!point || point>0x10ffff || point>=0x80&&point<=0x9f || point>=0xd800&&point<=0xdfff) {invalid=true;return '';}
      return String.fromCodePoint(point)+tail.slice(numeric[0].length);
    }
    if(/^[A-Za-z0-9#]/u.test(tail)) invalid=true;
    return '&'+tail;
  });
  return invalid?null:decoded;
}

// Independent source/target check for the only admitted identity profiles.
// A repaired receipt cannot relabel Input/Label/custom output as Anchor/Form.
function identityCandidate(candidate, text, scope, snapshotSha256) {
  const {parsed}=parseTemplateMarkup(text,true);
  const element=parsed.elements.find(e=>e.line===candidate.start.line&&e.column===candidate.start.column);
  if(!element || element.tagLower!==candidate.tag || element.optOut || element.dynamicTag || scope.unknown || scope.prefix || !scope.defaultActivation) return false;
  const helpers=possibleTagHelpers(scope,element,null,false);
  const allowed=candidate.tag==='a'?['AnchorTagHelper']:['FormTagHelper','RenderAtEndOfFormTagHelper'];
  if(!helpers.length || !helpers.some(h=>h.type===`Microsoft.AspNetCore.Mvc.TagHelpers.${allowed[0]}`) || helpers.some(h=>
    !h.builtin || !allowed.some(n=>h.type===`Microsoft.AspNetCore.Mvc.TagHelpers.${n}`))) return false;
  const asp=element.attributes.filter(a=>a.name.startsWith('asp-'));
  const dynamic=asp.filter(a=>a.dynamic);
  if(dynamic.length && (candidate.tag!=='a' || !element.attributes.some(a=>a.name==='id'&&!a.dynamic&&a.value&&literalValue(a.value)!==null) ||
    dynamic.some(a=>a.quote===null || !/^asp-route-[A-Za-z0-9_-]+$/u.test(a.name)))) return false;
  if(asp.some(a=>!/^asp-(?:action|controller|area|page|page-handler|route|route-.+|all-route-data|fragment|host|protocol)$/u.test(a.name) &&
    !(candidate.tag==='form'&&a.name==='asp-antiforgery'))) return false;
  const field=candidate.tag==='a'?'href':'action';
  const expected=[];const seen=new Set();
  for(const a of element.attributes) {
    if(seen.has(a.name)) continue;seen.add(a.name);
    if(a.name.startsWith('asp-') || candidate.tag==='a'&&a.name===field) continue;
    const value=a.valueStart===null?'':literalValue(a.value);
    if(a.dynamic || value===null || value.startsWith('~/')) return false;
    expected.push([a.name,sha256(`a\0${a.name}\0${value}`),1]);
  }
  if(candidate.tag==='a') expected.push([field,null,1]);
  else if(!seen.has(field)) expected.push([field,null,0]);
  expected.sort(([a],[b])=>a<b?-1:a>b?1:0);
  const identity=snapshot=>sha256(canonicalJson({schemaVersion:'trace.a3.template-candidate/1',repoId:candidate.repoId,file:candidate.file,
    offset:element.offset,sourceSha256:candidate.sourceSha256,...(snapshot?{snapshotSha256:snapshot}:{})}));
  return [identity(null),identity(snapshotSha256)].includes(candidate.candidateId) && canonicalJson(candidate.attributes)===canonicalJson(expected) && !candidate.openAttributes;
}

export function verifyRazorRawClosure(authority, index, readSource) {
  const vetoes=[];
  for (const repository of authority.repositories) {
    const templates=index.templateFiles.filter(f=>f.repoId===repository.repositoryId && f.templateKind==='RAZOR');
    const expected=repository.files.filter(f=>/\.cshtml$/iu.test(f.relativePath));
    if (expected.length!==templates.length || expected.some(f=>!templates.some(t=>t.file===f.relativePath))) throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
    if (!expected.length) continue;
    // A source-less call can only retain a conservative veto.
    if (typeof readSource!=='function') {
      for (const f of templates) vetoes.push({repoId:f.repoId,file:f.file});
      continue;
    }
    const sources=new Map();
    for (const file of repository.files) {
      const bytes=readSource(repository.repositoryId,file.relativePath);
      if (!Buffer.isBuffer(bytes) || sha256(bytes)!==file.contentSha256) throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
      sources.set(file.relativePath,bytes);
    }
    const packages=repository.packageTagHelperAuthority;
    if (packages && packages.closureSha256 !== repository.packageClosureSha256) throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
    if (packages) for (const plan of packages.projects) for (const binary of plan.binaries) {
      const bytes=readSource(repository.repositoryId,binary.path);
      if (!Buffer.isBuffer(bytes) || sha256(bytes)!==binary.sha256) throw new Error('TEMPLATE_ORIGIN_SOURCE_AUTHORITY_UNVERIFIED');
      sources.set(binary.path,bytes);
    }
    const helpers=buildTagHelperScope(sources,packages??null);
    const verified=buildRazorRawScope(sources,helpers,{verify:true});
    for(const candidate of index.candidates.filter(c=>c.repoId===repository.repositoryId&&c.candidateClass==='IDENTITY_TRANSFORM')) {
      if(!identityCandidate(candidate,sources.get(candidate.file).toString('utf8'),helpers.forView(candidate.file),
        authority.snapshotSha256)) vetoes.push({repoId:candidate.repoId,file:candidate.file});
    }
    for (const f of templates) {
      const row=verified.views.get(f.file);
      // Custom helper constructors/Process are generated execution. Rebuild the
      // activation upper set from source markup, never from candidate classes.
      const scope=helpers.forView(f.file);
      const {parsed}=parseTemplateMarkup(sources.get(f.file).toString('utf8'),true);
      const custom=scope.unknown || parsed.elements.some(e=>possibleTagHelpers(scope,e,null,false).some(h=>!h.builtin));
      if (!row || !row.compiled || row.reasons.size || custom) vetoes.push({repoId:f.repoId,file:f.file});
    }
  }
  return vetoes;
}
