import {balancedEnd} from './confidence-legacy.js';
import {closingTagOffset} from '../../frontend-instrumenter/src/server-rendered.js';
import {declarationText} from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';

const cache=new WeakMap();
const NOT_FUNCTION=new Set(['if','else','while','for','foreach','switch','using','lock','catch','when','fixed','return','new','typeof','nameof','sizeof','checked','unchecked','default','await','throw','do','try','finally','case','is','as','in','out','ref','base','this','not','and','or','yield','goto','unsafe']);
// Deferred bodies (local function, lambda, anonymous method, @helper and
// template delegates such as @<text>) are not part of the view's main execution
// flow: their markup is not rendered unless a call is proven, and a return/throw
// inside them returns from the delegate only. Unbalanced bodies are not
// recognised here (exits stay visible) except template delegates, which extend
// to the end of the text so later markup is never counted (fail-closed).
function deferredSpans(text) {
  const spans=[];
  for(const m of text.matchAll(/=>\s*\{|\bdelegate\s*(?:\([^()]*\))?\s*\{/g)){
    const open=m.index+m[0].length-1,end=balancedEnd(text,open);if(end>0)spans.push([open,end]);
  }
  for(const m of text.matchAll(/(?:(\b\w+)|[>\])?])\s+(\w+)\s*(?:<[^<>;{}()]*>)?\s*\(/g)){
    if(NOT_FUNCTION.has(m[2])||(m[1]&&NOT_FUNCTION.has(m[1])))continue;
    const paren=m.index+m[0].length-1,close=balancedEnd(text,paren);if(close<0)continue;
    const after=/^\s*(?:where\s[^{;=]*)?\{/.exec(text.slice(close));if(!after)continue;
    const open=close+after[0].length-1,end=balancedEnd(text,open);if(end>0)spans.push([open,end]);
  }
  for(const m of text.matchAll(/@helper\s+\w+\s*\([^()]*\)\s*\{/g)){
    const open=m.index+m[0].length-1,end=balancedEnd(text,open);if(end>0)spans.push([open,end]);
  }
  for(const m of text.matchAll(/@<([A-Za-z][\w:.-]*)(?=[\s/>])[^>]*>/g)){
    const start=m.index,opened=start+m[0].length;
    if(/\/\s*>$/.test(m[0])){spans.push([start,opened]);continue;}
    const tag=m[1].replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),pattern=new RegExp('<(/?)'+tag+'(?=[\\s/>])[^>]*>','gi');
    pattern.lastIndex=opened;let depth=1,end=text.length;
    for(let t=pattern.exec(text);t;t=pattern.exec(text)){
      if(t[1])depth--;else if(!/\/\s*>$/.test(t[0]))depth++;
      if(!depth){end=t.index+t[0].length;break;}
    }
    spans.push([start,end]);
  }
  return spans;
}
function blankDeferredBodies(text) {
  const spans=deferredSpans(text);
  let out=text;
  for(const [a,b] of spans)out=out.slice(0,a)+out.slice(a,b).replace(/[^\r\n]/g,' ')+out.slice(b);
  return out;
}
// Positive script boundary: C# code/expression contents are never HTML script
// evidence, even when the tolerant HTML parser finds a tag in a string. Keep
// this independent of the list of deferred-body syntaxes above. Unsupported
// code blocks deliberately lose confidence rather than interpreting output.
function codeSpans(masked,raw) {
  const spans=[];
  for(const m of masked.matchAll(/@\s*(?=[{(])|@functions\s*(?=\{)|@(?:await\s+)?[A-Za-z_]\w*(?:[?.]+\w+)*(?:<[^;{}()]*>)?\s*(?=[([])/g)){
    const open=m.index+m[0].length;let end=balancedEnd(masked,open);
    while(end>0){
      const next=/^\s*(?:(?:\?\.|\.)\w+(?:<[^;{}()]*>)?\s*)?(?=[([])/.exec(masked.slice(end));
      if(!next)break;
      end=balancedEnd(masked,end+next[0].length);
    }
    spans.push([m.index,end<0?masked.length:end]);
  }
  // Nested quotes inside interpolations exceed declarationText's flat string
  // mask. In a mixed C#/markup body, conservatively exclude that whole body.
  for(const m of raw.matchAll(/\$+@?"|@\$+"/g)){
    if(spans.some(([a,b])=>m.index>=a&&m.index<b))continue;
    for(let open=masked.lastIndexOf('{',m.index);open>=0;open=masked.lastIndexOf('{',open-1)){
      const end=balancedEnd(masked,open);
      if(end<0||m.index<end){spans.push([open,end<0?masked.length:end]);break;}
      if(open===0)break;
    }
  }
  return spans;
}
function regions(view) {
  if(cache.has(view))return cache.get(view);
  const raw=view.text,masked=declarationText(raw.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g,s=>s.replace(/[^\r\n]/g,' ')));
  const result=[],exits=[],caught=[];
  const functionRegions=[...masked.matchAll(/@functions\s*\{/g)].map(m=>{
    const open=m.index+m[0].length-1,end=balancedEnd(masked,open);return end>0?[open,end]:null;
  }).filter(Boolean);
  const deferred=[...functionRegions,...deferredSpans(masked)];
  const excluded=offset=>view.parsed.rawRegions.some(([a,b])=>offset>=a&&offset<b)||
    deferred.some(([a,b])=>offset>=a&&offset<b)||
    view.elements.some(e=>e.tagLower==='script'&&e.offset<offset&&offset<raw.indexOf('</script',e.tagEnd));
  const skipSpace=p=>{while(p<masked.length&&/\s/.test(masked[p]))p++;return p;};
  function emptyWhileBody(at) {
    let p=skipSpace(at);
    if(masked[p]!=='(')return false;
    p=balancedEnd(masked,p);if(p<0)return false;
    return masked[skipSpace(p)]===';';
  }
  function block(at,kind) {
    let p=at;
    while(/\s/.test(masked[p]||'')&&p<masked.length)p++;
    if(kind!=='else'&&kind!=='code'&&kind!=='try'&&kind!=='do'){
      if(masked[p]!=='(')return null;
      p=balancedEnd(masked,p);if(p<0)return null;
      while(/\s/.test(masked[p]||'')&&p<masked.length)p++;
    }
    if(masked[p]!=='{')return null;
    const end=balancedEnd(masked,p);return end<0?null:{open:p,end};
  }
  function collect(text,start=0,code=false) {
    const pattern=code?/\b(if|for|foreach|while|switch|try|do)\b/g:/@(if|for|foreach|while|switch|try|do|using|lock)\b|@\s*(?=\{)/g;
    for(const m of text.matchAll(pattern)){
      const at=start+m.index;if(excluded(at))continue;
      const kind=m[1]||'code';
      // `@using Namespace;` / `@using Alias = Type;` are directives, not blocks.
      if(kind==='using'&&!/^\s*\(/.test(masked.slice(at+m[0].length)))continue;
      const first=block(at+m[0].length,kind);
      if(!first){
        // Both an empty while body and a do/while tail carry no markup.
        if(kind==='do'||(kind==='while'&&emptyWhileBody(at+m[0].length)))continue;
        result.push({start:at,end:raw.length,branches:[],complete:false});continue;
      }
      collectExits(first);
      // The body of code, using, lock and do blocks runs unconditionally, in order.
      if(kind==='code'||kind==='using'||kind==='lock'||kind==='do'){collect(masked.slice(first.open+1,first.end-1),first.open+1,true);continue;}
      if(kind==='try') {
        // try and finally bodies run unless an exception/exit is proven;
        // only catch bodies are conditional.
        collect(masked.slice(first.open+1,first.end-1),first.open+1,true);
        let tryEnd=first.end;const catches=[];
        while(true){
          const next=/^\s*(catch|finally)\b/.exec(masked.slice(tryEnd));if(!next)break;
          const open=masked.indexOf('{',tryEnd+next[0].length),close=open<0?-1:balancedEnd(masked,open);
          if(close<0){result.push({start:tryEnd,end:raw.length,branches:[],complete:false});break;}
          const branch={open,end:close};collectExits(branch,next[1]==='catch');
          if(next[1]==='finally')collect(masked.slice(open+1,close-1),open+1,true);
          else {
            result.push({start:tryEnd,end:close,branches:[branch],complete:false});
            catches.push(masked.slice(tryEnd,open).trim());
          }
          tryEnd=close;
        }
        caught.push({open:first.open,end:first.end,resume:tryEnd,catches});
        continue;
      }
      let branches=[first],end=first.end,complete=false;
      if(kind==='switch'){
        const labels=[...masked.slice(first.open+1,first.end-1).matchAll(/\bcase\b[^:;{}]*:|\bdefault\s*:/g)].filter(label=>{
          const at=first.open+1+label.index;if(excluded(at))return false;
          const prefix=masked.slice(first.open+1,at);let depth=0;
          for(let i=0;i<prefix.length;i++){if(excluded(first.open+1+i))continue;if(prefix[i]==='{')depth++;if(prefix[i]==='}')depth--;}
          return depth===0;
        });
        complete=labels.some(label=>/^default\b/.test(label[0]));
        branches=labels.map((label,i)=>({open:first.open+label.index+label[0].length,end:i+1<labels.length?first.open+2+labels[i+1].index:first.end}));
      }
      if(kind==='if')while(true){
        const next=/^\s*else\b\s*(if\b\s*)?/.exec(masked.slice(end));if(!next)break;
        const branch=block(end+next[0].length,next[1]?'if':'else');
        if(!branch){end=raw.length;break;}
        branches.push(branch);end=branch.end;
        collectExits(branch);
        if(!next[1]){complete=true;break;}
      }
      result.push({start:at,end,branches,complete});
    }
  }
  function collectExits({open,end},conditional=false) {
    let body=masked.slice(open+1,end-1);
    // HTML is emitted text. Explicit Razor blocks nested in it are collected
    // separately, so words in a paragraph/attribute/JS are not C# exits.
    for(const element of view.elements.filter(e=>e.offset>open&&e.offset<end)){
      const close=closingTagOffset(raw,element.tagLower,element.tagEnd);
      const last=close<end&&close>=0?raw.indexOf('>',close)+1:element.tagEnd;
      const a=element.offset-open-1,b=Math.min(last,end-1)-open-1;
      body=body.slice(0,a)+' '.repeat(b-a)+body.slice(b);
    }
    body=blankDeferredBodies(body);
    for(const exit of body.matchAll(/\b(?:return\s*;|throw\b)/g)){
      const at=open+1+exit.index;if(!excluded(at))exits.push({at,direct:!conditional&&!/[{}]/.test(body.slice(0,exit.index))});
    }
  }
  collect(masked);
  const sections=[...masked.matchAll(/@section\s+(\w+)\s*\{/g)].filter(m=>!excluded(m.index)).map(m=>({name:m[1],index:m.index,open:masked.indexOf('{',m.index),end:balancedEnd(masked,masked.indexOf('{',m.index))}));
  const data={groups:result,deferred,masked,sections,code:codeSpans(masked,raw),exits:exits.map(e=>{
    const thrown=/^throw\s+new\s+((?:global::)?[\w.]+)\s*\(/.exec(masked.slice(e.at));
    const type=thrown?.[1].replace(/^global::/,'');
    const handler=type&&caught.filter(t=>t.open<e.at&&e.at<t.end&&t.catches.some(c=>{
      if(c==='catch')return true;
      const match=/^catch\s*\(\s*((?:global::)?[\w.]+)(?:\s+\w+)?\s*\)$/.exec(c);
      const caughtType=match?.[1].replace(/^global::/,'');
      return caughtType&&(caughtType===type||caughtType==='System.Exception'||caughtType==='Exception');
    })).sort((a,b)=>b.resume-a.resume)[0];
    return {...e,caughtEnd:handler?.resume,section:sections.find(s=>s.open<e.at&&(s.end<0||e.at<s.end))};
  })};
  cache.set(view,data);return data;
}

const exitBefore=(exit,offset)=>exit.at<offset&&(!exit.caughtEnd||offset<exit.caughtEnd)&&(!exit.section||offset>exit.section.open&&(exit.section.end<0||offset<exit.section.end));
export const maskedRazorText=view=>regions(view).masked;
export const razorSections=view=>regions(view).sections;

// Observing an interaction can establish conditional UI presence, but cannot
// make markup after a definite, direct Razor exit executable.
export function razorMarkupUnreachable(view,offset) {
  const {groups,exits}=regions(view);
  return exits.some(e=>exitBefore(e,offset)&&e.direct&&!groups.some(g=>g.start<e.at&&e.at<g.end));
}

export function razorScriptMarkup(view,offset) {
  const {masked,code,deferred}=regions(view);
  const script=view.elements.find(e=>e.tagLower==='script'&&e.tagEnd===offset);
  return !!script&&masked[script.offset]==='<'&&
    ![...code,...deferred].some(([a,b])=>script.offset>=a&&script.offset<b);
}

// Only an identical, direct script in every if/else branch is universal. Its
// position is the whole branch group; branch-local ordering is not guessed.
export function razorMarkupPosition(view,offset) {
  const {groups,exits,deferred}=regions(view);
  const script=view.elements.find(e=>e.tagLower==='script'&&e.tagEnd===offset);
  if(script&&!razorScriptMarkup(view,offset))return null;
  // Markup inside a deferred body (template delegate, lambda, local function,
  // @helper, @functions) is not in the main flow; no call is proven here.
  if(deferred.some(([a,b])=>offset>=a&&offset<b))return null;
  // A prior exit may stop this view (or this section delegate). A conditional
  // exit still prevents proof of universal emission after the branch ends.
  if(exits.some(e=>exitBefore(e,offset)))return null;
  let position=offset;
  for(const group of groups){
    if(offset<=group.start||offset>=group.end)continue;
    const branch=group.branches.find(b=>offset>b.open&&offset<b.end);
    if(!branch||!group.complete)return null;
    const scripts=b=>[...view.text.slice(b.open+1,b.end-1).matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi)];
    const target=scripts(branch).find(s=>offset>=branch.open+1+s.index&&offset<=branch.open+1+s.index+s[0].length);
    if(!target||group.branches.some(b=>{
      const body=view.text.slice(b.open+1,b.end-1);
      // Nested Razor, early exits, or code effects can suppress this script.
      const outside=body.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
      return /@|<!--|<(?:template|noscript|environment)\b|\b(?:if|else|for|foreach|while|switch|try|return|throw|goto)\b|[{}]/i.test(outside)||scripts(b).filter(s=>s[0]===target[0]).length!==1;
    }))return null;
    position=Math.min(position,group.start);
  }
  return position;
}
