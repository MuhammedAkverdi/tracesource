import { createHash } from 'node:crypto';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { GraphAssembler, legacyCaseToFacts, nativeUijsShadowPolicy, evaluateClaim, toConfMapV1,
  uijsFacts, computeShadowDiff } from '../packages/evidence-graph/index.js';
import { buildCov59Sources } from './fixtures/conf-map-cov59.mjs';

export const input={id:'uijs',page:'/pano/liste',selector:'#go',interaction:'click'};
export function fixture(markup='<button id="go" type="button">Go</button>',script="$('#go').on('click',function(){fetch('/pano/detay');});") {
  const sources=buildCov59Sources({extraMarkup:markup});
  sources.set('Pano.Web/wwwroot/js/pano.js',script);
  return sources;
}
export function run(sources,interaction=input,options={}) {
  const uijs=[],http=[],render=[],data=[];let di;
  const legacy=createConfidenceMapper(sources,{onUijsAnalysis:r=>uijs.push(r),onHttpAnalysis:r=>http.push(r),
    onRenderAnalysis:r=>render.push(r),onDataAnalysis:r=>data.push(r),onCatalog:r=>di=r})(interaction);
  const sha=s=>createHash('sha256').update(s).digest('hex');
  const sourceFiles=[...sources].map(([file,text])=>({file,sha256:sha(text)})).sort((a,b)=>a.file.localeCompare(b.file));
  const snapshot={snapshotHash:sha(JSON.stringify(sourceFiles)),sourceFiles,projectIds:['Pano.Web']};
  const facts=legacyCaseToFacts(snapshot,legacy,{nativeUijs:true,uijsAnalysis:uijs,nativeHttp:true,httpAnalysis:http,
    nativeRender:true,renderAnalysis:render,...options});
  const graph=GraphAssembler.ingest(facts),policy=nativeUijsShadowPolicy(facts,legacy);
  const root=facts.find(f=>f.type==='NODE'&&f.node.attributes.legacyLinkIndex===0).node.id;
  const promotion=evaluateClaim(legacy.id,root,graph,policy),out=toConfMapV1(promotion,graph);
  const diff=computeShadowDiff(snapshot,legacy,promotion,out,{graph,policy});
  return {sources,legacy,uijs,http,render,data,di,snapshot,facts,graph,policy,promotion,out,diff,native:uijsFacts(snapshot,uijs)};
}
