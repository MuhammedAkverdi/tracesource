// Compile contracts only: discover installed packs without restore or input execution.
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { parsePackVersion, comparePackVersions, selectAspNetCoreReferencePack } from './dotnet-sdk-backend.js';
import { resolveReferencePacksRoot, isReferencePackCorrupt } from '../../cli/src/conf-map-package-versions.js';

export function confidenceReferenceSets(toolchain, roots = [dirname(dirname(dirname(dirname(dirname(toolchain.facadeDir))))), process.env.DOTNET_ROOT, join(homedir(), '.dotnet')], referencePacksRoot = null) {
  const result=[];
  for(const root of new Set(roots.filter(Boolean))){
    const pack=join(root,'packs','Microsoft.NETCore.App.Ref');
    let versions;try{versions=readdirSync(pack).filter(parsePackVersion).sort((a,b)=>comparePackVersions(b,a));}catch{continue;}
    for(const version of versions){
      const parsed=parsePackVersion(version);if(parsed.prerelease.length)continue;
      const framework=`net${parsed.major}.${parsed.minor}`,dir=join(pack,version,'ref',framework);
      if(result.some(r=>r.framework===framework)||!existsSync(join(dir,'System.Runtime.dll')))continue;
      const asp=selectAspNetCoreReferencePack(root,version,framework);
      const dlls=folder=>folder?readdirSync(folder).filter(f=>f.endsWith('.dll')).sort().map(f=>join(folder,f)):[];
      result.push({framework,references:dlls(dir),aspNetReferences:dlls(asp?.dir)});
    }
  }
  // Installed exact contracts win. Bundled contracts are eligible only after
  // the complete package inventory and every file pass the existing manifest gate.
  const bundled = resolveReferencePacksRoot(referencePacksRoot);
  const valid = id => bundled && existsSync(join(bundled, 'MANIFEST.json')) &&
    !isReferencePackCorrupt(bundled, id, null, true);
  const aspValid = valid('microsoft.aspnetcore.app.ref');
  const dlls = folder => folder ? readdirSync(folder).filter(f=>f.endsWith('.dll')).sort().map(f=>join(folder,f)) : [];
  if (aspValid) for (const set of result.filter(r=>!r.aspNetReferences.length)) {
    const version = set.framework.slice(3) + '.0';
    const asp = selectAspNetCoreReferencePack(null, version, set.framework, join(bundled,'microsoft.aspnetcore.app.ref'));
    if (asp) { set.aspNetReferences = dlls(asp.dir); set.source = 'TARGET_FRAMEWORK_REFERENCE_PACK'; }
  }
  if (valid('microsoft.netcore.app.ref')) {
    const pack = join(bundled, 'microsoft.netcore.app.ref');
    let versions; try { versions = readdirSync(pack).filter(parsePackVersion).sort((a,b)=>comparePackVersions(b,a)); } catch { return result; }
    for (const version of versions) {
      const parsed = parsePackVersion(version);
      if (parsed.prerelease.length) continue;
      const framework = `net${parsed.major}.${parsed.minor}`, dir = join(pack, version, 'ref', framework);
      if (result.some(r=>r.framework===framework) || !existsSync(join(dir,'System.Runtime.dll'))) continue;
      const asp = aspValid ? selectAspNetCoreReferencePack(null, version, framework, join(bundled,'microsoft.aspnetcore.app.ref')) : null;
      result.push({framework, references:dlls(dir), aspNetReferences:dlls(asp?.dir), source:'TARGET_FRAMEWORK_REFERENCE_PACK'});
    }
  }
  return result;
}
