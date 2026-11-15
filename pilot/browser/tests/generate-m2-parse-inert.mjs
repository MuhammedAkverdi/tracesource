import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../../packages/multi-repo-workspace/src/canonical.js';
import { buildParseInertPolicy } from '../../../packages/multi-repo-workspace/src/parse-inert-policy.js';
import { buildLiveSourceAuthoritySet, liveSourceAuthorityResponse } from '../../../packages/multi-repo-workspace/src/live-source-authority.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTemplateOriginServedIndex, templateOriginsResponse } from '../../../pilot/runtime/pilot-interaction-index.mjs';

const root = new URL('./fixtures/v127-m2/', import.meta.url);
const jquery = readFileSync(new URL('jquery.min.js', root));
export function m2Cases() {
  const target = '<button id="m2Target" type="button">M2</button>';
  const doc = (head, before = '') => `<!doctype html>\n<html><head><meta charset="utf-8">${head}</head>\n<body>${before}\n${target}\n</body></html>`;
  const inputs = [
    {id:'jquery-inline-ready', html:doc('<script src="/js/jquery.min.js"></script><script>function m2Work(){return 1;} $(m2Work); $(function(){window.m2Ready=true;});</script>'), expected:'confirmed'},
    {id:'onclick-static-prefix', html:doc('', '<button onclick="document.title=\'clicked\'">other</button>'), expected:'confirmed'},
    {id:'function-only', html:doc('<script>function m2Work(){document.open();}</script>'), expected:'confirmed'},
    {id:'literal-declarations', html:doc('<script>const m2Config = {items:[1,2], callback:function(){document.write("later")}};</script>'), expected:'confirmed'},
    {id:'native-ready', html:doc('<script>document.addEventListener("DOMContentLoaded",function(){window.m2Ready=true;});</script>'), expected:'confirmed'},
    {id:'data-json', html:doc('<script type="application/json">{"x":1}</script>'), expected:'confirmed'},
    {id:'external-defer', html:doc('<script src="/js/deferred.js" defer></script>'), expected:'confirmed'},
    {id:'module', html:doc('<script type="module">window.m2Ready=true;</script>'), expected:'confirmed'},
    {id:'jquery-byte-mismatch', html:doc('<script src="/js/jquery.min.js"></script>'), jqueryMismatch:true, expected:'refused'},
    {id:'inline-source-mismatch', html:doc('<script>function m2Work(){}</script>'), inlineMismatch:true, expected:'refused'},
    {id:'raw-razor', html:doc('<script>const x="@Html.Raw(Model.Text)";</script>'), expected:'refused'},
    {id:'top-level-call', html:doc('<script>document.title="changed";</script>'), expected:'refused'},
    {id:'onload', html:doc('', '<img src="/absent" onload="document.title=\'changed\'">'), expected:'refused'},
    {id:'onerror', html:doc('', '<img src="/absent" onerror="document.title=\'changed\'">'), expected:'refused'},
    {id:'autofocus-onfocus', html:doc('', '<input autofocus onfocus="document.title=\'changed\'">'), expected:'refused'},
    {id:'shadow-root', html:doc('', '<div><template shadowrootmode="closed"><script>document.title="changed";</script></template></div>'), expected:'refused'},
    {id:'shadow-root-without-policy', html:doc('', '<div><template shadowrootmode="closed"><script>document.title="changed";</script></template></div>'), noPolicy:true, expected:'refused'},
    {id:'external-async', html:doc('<script src="/js/deferred.js" async></script>'), expected:'refused'},
    {id:'module-async', html:doc('<script type="module" async>window.m2Ready=true;</script>'), expected:'refused'},
    {id:'inline-defer-active', html:doc('<script defer>document.title="changed";</script>'), expected:'refused'},
    {id:'ready-without-jquery', html:doc('<script>$(function(){});</script>'), expected:'refused'},
    {id:'unknown-handler', html:doc('', '<button onfutureevent="document.title=\'changed\'">other</button>'), expected:'refused'},
    {id:'global-setter', html:doc('<script>var name="changed";</script>'), expected:'refused'},
  ];
  return inputs.map(c => {
    const sources = new Map([['case.html', Buffer.from(c.html)], ['wwwroot/js/jquery.min.js', jquery], ['wwwroot/js/deferred.js', Buffer.from('window.m2Deferred=true;')]]);
    const payload = { authorityKind:'LOCAL_WORKTREE_SNAPSHOT', repositories:[{repositoryId:'m2-web',files:[...sources].map(([relativePath, bytes]) =>
      ({relativePath,contentSha256:sha256(bytes),size:bytes.length,gitStatus:'TRACKED_CLEAN'}))}] };
    const snapshot = {...payload,snapshotSha256:sha256(canonicalJson(payload))};
    const index = mergeTemplateOriginIndexes([buildTemplateOriginIndex({repoId:'m2-web',sources,localSnapshot:snapshot})]);
    const evidence = {schemaVersion:'trace.real-bank-pilot/1',workspace:{authority:{schemaVersion:'trace.pilot.local-worktree-authority/1',
      authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:snapshot.snapshotSha256,repositories:snapshot.repositories},templateOriginIndex:index}};
    const setBody = templateOriginsResponse(buildTemplateOriginServedIndex(evidence)).body;
    const read = (_repo,file) => sources.get(file);
    const policyBody = canonicalJson(buildParseInertPolicy(snapshot,read));
    const liveBody = liveSourceAuthorityResponse(buildLiveSourceAuthoritySet(snapshot,read)).body;
    const runtimeHtml = c.inlineMismatch ? c.html.replace('function m2Work(){}', 'document.title="unexpected";') : c.html;
    return {...c,html:runtimeHtml,sourceHtml:c.html,selector:'document.getElementById("m2Target")',setBody,policyBody,liveBody,snapshot:snapshot.snapshotSha256,
      targetLine:c.html.split('\n').findIndex(line=>line.includes(target))+1};
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = JSON.stringify(m2Cases(),null,2)+'\n';
  const output = new URL('m2-cases.json',root);
  if (process.argv.includes('--check')) { if(readFileSync(output,'utf8')!==text) {console.error('M2_FIXTURE_STALE');process.exitCode=1;} }
  else writeFileSync(output,text);
}
