import {balancedEnd} from './confidence-legacy.js';
import {closingTagOffset} from '../../frontend-instrumenter/src/server-rendered.js';
import {razorMarkupPosition,razorMarkupUnreachable,maskedRazorText,razorSections} from './confidence-razor-conditions.js';
import {analyzeFileLayout} from './confidence-scripts.js';
export const RENDER_SECTION_PATTERN=/@(?:\(\s*)?(?:await\s+)?RenderSection(?:Async)?\s*\(\s*"(\w+)"\s*(?:,\s*(?:required\s*:\s*)?(?:true|false)\s*)?\)(?:\s*\))?/g;

const excluded=(view,offset)=>view.parsed.rawRegions.some(([a,b])=>offset>=a&&offset<b)||
  [...view.text.matchAll(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g)].some(m=>offset>=m.index&&offset<m.index+m[0].length);
const renderSite=(view,offset)=>{
  const masked=maskedRazorText(view);
  return !excluded(view,offset)&&![...masked.matchAll(/@\s*\{/g)].some(m=>{
    if(excluded(view,m.index))return false;
    const open=masked.indexOf('{',m.index),end=balancedEnd(masked,open);
    return open<offset&&(end<0||offset<end);
  });
};
export const scriptElement=(view,offset)=>view.elements.find(e=>e.tagLower==='script'&&e.tagEnd===offset);

export function markupUnreachable(scope,file,offset,stack=[]) {
  const view=scope.reachable.find(r=>r.view.file===file)?.view;
  if(!view||stack.includes(file)||stack.length>12)return false;
  if(razorMarkupUnreachable(view,offset))return true;
  const parents=(scope.renderEdges||[]).filter(e=>e.child===file&&!e.component&&Number.isInteger(e.offset));
  if(parents.length===1&&markupUnreachable(scope,parents[0].parent,parents[0].offset,[...stack,file]))return true;
  const layouts=(scope.layoutEdges||[]).filter(e=>e.root===file);
  if(layouts.length!==1)return false;
  const layout=scope.reachable.find(r=>r.view.file===layouts[0].layout)?.view;
  if(!layout)return false;
  const section=razorSections(view).find(s=>s.open<offset&&offset<s.end);
  const pattern=section?RENDER_SECTION_PATTERN:/@RenderBody\s*\(\s*\)/g;
  const sites=[...layout.text.matchAll(pattern)].filter(m=>renderSite(layout,m.index)&&(!section||m[1]===section.name));
  return sites.length===1&&markupUnreachable(scope,layout.file,sites[0].index,[...stack,file]);
}

// Coordinates describe emitted markup, not the lexical order of Razor files.
// Each partial/section/body insertion adds a coordinate at its render site.
export function renderPosition(scope,file,offset,stack=[]) {
  const view=scope.reachable.find(r=>r.view.file===file)?.view;
  if(!view||stack.includes(file)||stack.length>12||!unconditionalMarkup(view,offset)||scope.warnings?.some(w=>['LAYOUT_DYNAMIC','LAYOUT_UNRESOLVED'].includes(w)))return null;
  const emittedOffset=razorMarkupPosition(view,offset);
  const sections=razorSections(view);
  const section=sections.find(s=>offset>s.open&&offset<s.end);
  const layouts=(scope.layoutEdges||[]).filter(e=>e.root===file);
  const parents=(scope.renderEdges||[]).filter(e=>e.child===file);
  if(layouts.length) {
    if(layouts.length!==1||parents.length)return null;
    const layout=scope.reachable.find(r=>r.view.file===layouts[0].layout)?.view;
    if(!layout)return null;
    if(section&&/\bIsSectionDefined\s*\(/.test(maskedRazorText(layout)))return null;
    const pattern=section ? RENDER_SECTION_PATTERN : /@RenderBody\s*\(\s*\)/g;
    const sites=[...layout.text.matchAll(pattern)].filter(m=>renderSite(layout,m.index)&&(!section||m[1]===section.name));
    if(sites.length!==1||section&&sections.filter(m=>m.name===section.name).length!==1)return null;
    const parent=renderPosition(scope,layout.file,sites[0].index,[...stack,file]);
    return parent&&[...parent,emittedOffset];
  }
  if(section)return null;
  if(parents.length) {
    if(parents.length!==1||parents[0].component||!Number.isInteger(parents[0].offset))return null;
    const parent=renderPosition(scope,parents[0].parent,parents[0].offset,[...stack,file]);
    return parent&&[...parent,emittedOffset];
  }
  if(!(scope.roots||[]).includes(file)&&!(scope.layoutEdges||[]).some(e=>e.layout===file))return null;
  if((scope.layoutEdges||[]).some(e=>e.layout===file)&&!['unspecified','explicit_none'].includes(analyzeFileLayout(view.text).type))return null;
  return [file,emittedOffset];
}

export function unconditionalMarkup(view,offset) {
  if(view.elements.some(e=>e.offset<=offset&&offset<=e.tagEnd&&e.inLoop))return false;
  if(razorMarkupPosition(view,offset)===null)return false;
  // The active hosting environment is not a source fact. Conditional branches
  // cannot establish a universally loaded library or consumer.
  for(const e of view.elements.filter(e=>['environment','template','noscript'].includes(e.tagLower))) {
    const close=closingTagOffset(view.text,e.tagLower,e.tagEnd);
    if(e.offset<offset&&(close<0||offset<close))return false;
  }
  return true;
}

export function comparePositions(a,b) {
  if(!a||!b||a[0]!==b[0])return null;
  for(let i=1;i<Math.min(a.length,b.length);i++)if(a[i]!==b[i])return a[i]<b[i]?-1:1;
  return a.length===b.length?0:null;
}

export function scriptPhase(scope,script) {
  if(script.bundle)return 0;
  const view=scope.reachable.find(r=>r.view.file===script.renderFile)?.view;
  const e=view&&scriptElement(view,script.markupStart);
  if(!e||e.attributes.some(a=>a.name==='async'||a.name==='nomodule'||a.name==='type'&&a.value==='module'))return null;
  return (e.attributes.some(a=>a.name==='src'||a.name==='asp-src-include')&&e.attributes.some(a=>a.name==='defer'))?1:0;
}

// A DOMContentLoaded callback can use a later blocking/deferred library. A
// jQuery ready wrapper itself calls $ immediately and gets no such exemption.
export function domReadyConsumer(script,node,ts) {
  if(script.ast.statements?.length!==1)return false;
  const statement=script.ast.statements[0],call=statement.expression;
  if(!ts.isExpressionStatement(statement)||!call||!ts.isCallExpression(call)||
    !ts.isPropertyAccessExpression(call.expression)||call.expression.expression.getText()!=='document'||call.expression.name.text!=='addEventListener'||
    !ts.isStringLiteral(call.arguments[0])||call.arguments[0].text!=='DOMContentLoaded'||call.arguments.length!==2||
    !ts.isFunctionLike(call.arguments[1]))return false;
  for(let parent=node.parent;parent;parent=parent.parent)if(parent===call.arguments[1])return true;
  return false;
}
