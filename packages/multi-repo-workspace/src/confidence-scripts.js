import {posix} from 'node:path';
import {createProjectRootLookup} from './confidence-conventions.js';
import {balancedEnd,helperCall,helperContext,helperUnshadowed} from './confidence-legacy.js';
import {buildBundleSyntax} from '../../csharp-dotnet-adapter/src/confidence-bundle-syntax.js';
import {scriptElement,renderPosition,RENDER_SECTION_PATTERN} from './confidence-render-order.js';
import {razorMarkupPosition,razorScriptMarkup,maskedRazorText,razorSections} from './confidence-razor-conditions.js';

const excluded=(view,offset)=>view.parsed.rawRegions.some(([a,b])=>offset>=a&&offset<b);
export function analyzeFileLayout(text) {
  const masked = text.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g, s => s.replace(/[^\r\n]/g, ' '));
  if (!/\bLayout\s*=/.test(masked)) return { type: 'unspecified' };
  let outside = masked;
  let lastAssignment = null;
  let isDynamic = false;
  for (const m of masked.matchAll(/@\s*\{/g)) {
    const open = masked.indexOf('{', m.index), end = balancedEnd(masked, open);
    if (end < 0) {
      if (/\bLayout\s*=/.test(masked.slice(open))) isDynamic = true;
      continue;
    }
    const block = masked.slice(open + 1, end - 1);
    outside = outside.slice(0, m.index) + ' '.repeat(end - m.index) + outside.slice(end);
    const code = block.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, s => ' '.repeat(s.length));
    const assignments = [...code.matchAll(/\bLayout\s*=/g)];
    if (!assignments.length) continue;
    if (/[{}]/.test(code) || /\b(if|else|switch|for|foreach|while|try|catch)\b/.test(code)) {
      isDynamic = true;
      continue;
    }
    for (const assignment of assignments) {
      const previous = code.lastIndexOf(';', assignment.index - 1);
      if (code.slice(previous + 1, assignment.index).trim()) {
        isDynamic = true;
        continue;
      }
      const semicolon = code.indexOf(';', assignment.index);
      if (semicolon < 0) {
        isDynamic = true;
        continue;
      }
      const rawStmt = block.slice(assignment.index, semicolon).trim();
      const eqIdx = rawStmt.indexOf('=');
      const rhs = rawStmt.slice(eqIdx + 1).trim();
      if (/^null$/i.test(rhs)) {
        lastAssignment = { type: 'explicit_none' };
      } else if (/^(?:""|''|"\s*"|'\s*')$/.test(rhs)) {
        lastAssignment = { type: 'explicit_none' };
      } else if (/^(?:string|String)\.Empty$/.test(rhs)) {
        lastAssignment = { type: 'explicit_none' };
      } else if (/^"([^"\\\r\n]*)"$/.test(rhs) || /^'([^'\\\r\n]*)'$/.test(rhs)) {
        const match = /^"([^"\\\r\n]*)"$/.exec(rhs) || /^'([^'\\\r\n]*)'$/.exec(rhs);
        const val = match[1].trim();
        if (!val) {
          lastAssignment = { type: 'explicit_none' };
        } else {
          lastAssignment = { type: 'static', name: val };
        }
      } else {
        isDynamic = true;
      }
    }
  }
  const outsideCode = outside.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  if (/\bLayout\s*=/.test(outsideCode)) {
    isDynamic = true;
  }
  if (isDynamic) return { type: 'dynamic' };
  if (lastAssignment) return lastAssignment;
  return { type: 'unspecified' };
}

export function inspectLayout(texts) {
  let current = { type: 'unspecified' };
  for (const text of texts) {
    const res = analyzeFileLayout(text);
    if (res.type !== 'unspecified') {
      current = res;
    }
  }
  return current;
}

export function layoutSelection(texts) {
  const info = inspectLayout(texts);
  return info.type === 'static' ? info.name : null;
}
export function sectionActive(view,offset,scope) {
  const sections=razorSections(view);
  for(const section of sections) {
    if(section.end<0)return false;
    if(offset>section.open&&offset<section.end) {
      if(sections.filter(m=>m.name===section.name).length!==1)return false;
      if(scope.warnings?.some(w=>['LAYOUT_DYNAMIC','LAYOUT_UNRESOLVED'].includes(w)))return false;
      const layouts=(scope.layoutEdges||[]).filter(e=>e.root===view.file).map(e=>scope.reachable.find(r=>r.view.file===e.layout)?.view).filter(Boolean);
      if(layouts.length!==1)return false;
      const layout=layouts[0];
      if(/\bIsSectionDefined\s*\(/.test(maskedRazorText(layout)))return false;
      const renders=[...layout.text.matchAll(RENDER_SECTION_PATTERN)].filter(m=>!excluded(layout,m.index)&&m[1]===section.name);
      return renders.length===1&&renderPosition(scope,layout.file,renders[0].index)!==null;
    }
  }
  return true;
}
export function scriptActive(view,offset,scope) {
  // Reject generated text before indexing/deduplicating script files, so a
  // string occurrence cannot hide a later genuine include of the same file.
  if(!razorScriptMarkup(view,offset))return false;
  return sectionActive(view,offset,scope);
}

// Preserve offsets while masking only a complete Razor URL helper inside a JS
// string. Other Razor expressions cannot be interpreted as JavaScript facts.
export function prepareRazorScript(text) {
  const urls=new Map();let prepared=text;
  for(const m of text.matchAll(/@(?:\(\s*)?(?:Html\.Raw\s*\(\s*)?Url\.Action\s*\(/g)) {
    const callStart=m.index+m[0].lastIndexOf('Url.Action');
    const open=text.indexOf('(',callStart);let end=balancedEnd(text,open);
    if(end<0)return null;
    const callRaw=text.slice(callStart,end);
    if(/Html\.Raw\s*\(/.test(m[0])){
      const closeRaw=/^\s*\)/.exec(text.slice(end));if(!closeRaw)return null;
      end+=closeRaw[0].length;
    }
    if(/^@\(/.test(m[0])){
      const closeParen=/^\s*\)/.exec(text.slice(end));if(!closeParen)return null;
      end+=closeParen[0].length;
    }
    const quote=text[m.index-1];
    if(!['"',"'",'`'].includes(quote)||![quote,'?'].includes(text[end]))return null;
    if(text[end]==='?'){
      const query=/^\?[^\r\n\\'"`@]*([\s\S])/.exec(text.slice(end));
      if(!query||query[1]!==quote||query[0].includes('${'))return null;
      end+=query[0].length-1;
    }
    const raw=text.slice(m.index,end);
    if(!helperCall(callRaw,'Url.Action')||/[\r\n]/.test(raw))return null;
    const token='R'+String(urls.size).padEnd(raw.length-1,'_');
    if(text.includes(token))return null;
    urls.set(token,raw);prepared=prepared.slice(0,m.index)+token+prepared.slice(end);
  }
  if(prepared.includes('@'))return null;
  return {text:prepared,razorUrls:urls};
}

export function bundleScripts(sources,scope,types,analysis={}) {
  const rootOf=analysis.rootOf||createProjectRootLookup(sources),helpers=analysis.helpers||new WeakMap();
  const output=[],facts=new Map();
  for(const {view} of scope.reachable) {
    if(!view.file.endsWith('.cshtml'))continue;
    if(!helpers.has(view))helpers.set(view,helperUnshadowed(helperContext(view.file,view.text,sources),types,'Scripts'));
    if(!helpers.get(view)||/@(if|foreach|for|while|switch|try)\b/.test(view.text))continue;
    const project=rootOf(view.file);if(project===undefined)continue;
    for(const m of view.text.matchAll(/@Scripts\.Render\s*\(/g)) {
      if(excluded(view,m.index)||!scriptActive(view,m.index,scope))continue;
      const open=view.text.indexOf('(',m.index),end=balancedEnd(view.text,open);if(end<0)continue;
      const before=view.text.slice(view.text.lastIndexOf('\n',m.index-1)+1,m.index).trim();
      const after=view.text.slice(end,view.text.indexOf('\n',end)<0?view.text.length:view.text.indexOf('\n',end)).trim();
      if(before&&!/^@section\s+\w+\s*\{$/.test(before)||after&&after!=='}')continue;
      const args=helperCall(view.text.slice(m.index+1,end),'Scripts.Render');
      if(!args?.length||args.some(a=>!/^"~\/[\w/-]+"$/.test(a)))continue;
      if(!facts.has(project)) {
        const application=sources.get(posix.join(project,'Global.asax'))||'';
        const names=[...application.matchAll(/(\w+)\s*=\s*"/g)].map(m=>m[1].toLowerCase());
        const inherits=new Set(names).size===names.length?/^\s*<%@\s*Application\s+(?:\w+\s*=\s*"[^"<>]*"\s+)*Inherits\s*=\s*"([\w.]+)"(?:\s+\w+\s*=\s*"[^"<>]*")*\s*%>\s*$/.exec(application)?.[1]:null;
        facts.set(project,buildBundleSyntax(new Map([...sources].filter(([f])=>f.endsWith('.cs')&&rootOf(f)===project))).bundles.filter(b=>b.activationType===inherits).flatMap(b=>b.rows.map(r=>({...r,activationFile:b.activationFile}))));
      }
      for(const arg of args) {
        const rows=facts.get(project).filter(r=>r.name===arg.slice(1,-1));if(rows.length!==1)continue;
        const row=rows[0];
        if(row.files.some(f=>!/^~\/Scripts\/[\w./-]+\.js$/.test(f)||f.split('/').some(p=>p==='..'||p==='.')))continue;
        const files=row.files.map(f=>posix.join(project,f.slice(2)));
        const family=file=>file.replace(/\.(?:min|debug)\.js$/i,'.js');
        if(files.some(file=>!sources.has(file)||rootOf(file)!==project||[...sources.keys()].some(other=>other!==file&&family(other)===family(file))))continue;
        for(const file of files)output.push({file,text:sources.get(file),baseLine:1,renderFile:view.file,markupStart:m.index,bundle:{file:row.file,line:row.line,activationFile:row.activationFile,renderFile:view.file,renderLine:view.text.slice(0,m.index).split('\n').length}});
      }
    }
  }
  return output;
}

// A bounded ScriptTagHelper include: one locally present JS file, with the
// built-in helper explicitly enabled by the effective Razor imports. Unknown
// glob ordering or fallback behavior cannot supply a library fact.
export function includedScripts(sources,scope,types,analysis={}) {
  const rootOf=analysis.rootOf||createProjectRootLookup(sources);
  const output=[];
  if(types.some(t=>!t.metadataOnly&&t.name==='ScriptTagHelper'))return output;
  for(const {view} of scope.reachable) {
    const project=rootOf(view.file);if(project===undefined)continue;
    const folders=[];
    for(let folder=posix.dirname(view.file);;folder=posix.dirname(folder)) {
      folders.unshift(folder);if(folder===project||folder==='.')break;
    }
    let enabled=false;
    for(const text of [...folders.map(f=>sources.get(posix.join(f,'_ViewImports.cshtml'))||''),view.text]) {
      for(const directive of text.matchAll(/^\s*@(addTagHelper|removeTagHelper)\s+(\*|Microsoft\.AspNetCore\.Mvc\.TagHelpers\.ScriptTagHelper)\s*,\s*Microsoft\.AspNetCore\.Mvc\.TagHelpers\s*$/gm))enabled=directive[1]==='addTagHelper';
      if(/@tagHelperPrefix\b/.test(text))enabled=false;
    }
    if(!enabled)continue;
    for(const block of view.scripts) {
      const e=scriptElement(view,block.start),include=e?.attributes.find(a=>a.name==='asp-src-include');
      if(block.src||!include||include.dynamic||!block.javascript||!scriptActive(view,block.start,scope)||e.attributes.some(a=>a.name.startsWith('asp-fallback')||a.name==='asp-src-exclude'))continue;
      const pattern=include.value.replace(/^~?\//,'');
      if(!/^[\w./*-]+\.js$/.test(pattern)||pattern.includes('**')||pattern.split('/').some(p=>p==='.'||p==='..')||pattern.split('*').length>2)continue;
      const regex=new RegExp('^'+pattern.split('*').map(p=>p.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('[^/]*')+'$');
      const base=posix.join(project,'wwwroot')+'/';
      const files=[...sources.keys()].filter(file=>file.startsWith(base)&&rootOf(file)===project&&regex.test(file.slice(base.length)));
      if(files.length!==1)continue;
      const file=files[0];output.push({file,text:sources.get(file),baseLine:1,renderFile:view.file,markupStart:block.start,tagHelper:true});
    }
  }
  return output;
}
