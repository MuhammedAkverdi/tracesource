import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const DATA_PATH = join(REPO_ROOT, 'scripts', 'lib', 'golden-packages-data.json');

const rawPackages = JSON.parse(readFileSync(DATA_PATH, 'utf8'));

export const GOLDEN_REGISTRY = rawPackages.map(pkg => ({
  name: pkg.package,
  file: pkg.file,
  mode: pkg.mode || 'confidence-mapper',
  families: pkg.families || [],
  fixtureHash: pkg.fixtureHash,
  options: pkg.options || { semantic: true },
  cases: pkg.cases || [],
  loadSources: async () => new Map(Object.entries(pkg.sources))
}));

export function getSharedFixtureSets() {
  const byHash = new Map();
  for (const pkg of GOLDEN_REGISTRY) {
    const arr = byHash.get(pkg.fixtureHash) || [];
    arr.push(pkg.name);
    byHash.set(pkg.fixtureHash, arr);
  }
  return [...byHash.entries()]
    .filter(([, pkgs]) => pkgs.length > 1)
    .map(([fixtureHash, packages]) => ({ fixtureHash, packages }));
}

export async function createEngineEvaluator(repoRoot = REPO_ROOT) {
  const resolvedRoot = resolve(repoRoot);
  const confMapUrl = pathToFileURL(join(resolvedRoot, 'packages/multi-repo-workspace/src/confidence-map.js')).href;
  const catUrl = pathToFileURL(join(resolvedRoot, 'packages/csharp-dotnet-adapter/src/confidence-catalog.js')).href;
  const backendUrl = pathToFileURL(join(resolvedRoot, 'packages/multi-repo-workspace/src/confidence-backend.js')).href;

  const { createConfidenceMapper } = await import(confMapUrl);
  const { buildConfidenceCatalog } = await import(catUrl);
  const { createBackendMapper } = await import(backendUrl);

  // Deduplication cache: key = `${fixtureHash}|${mode}|${semantic}|${efModel}`
  const runnerCache = new Map();
  let uniqueEvaluations = 0;
  let dedupHits = 0;

  return {
    getStats: () => ({ uniqueEvaluations, dedupHits }),
    evaluatePackage(pkgDef, sources, fixtureHash, casesToRun = pkgDef.cases) {
      const mode = pkgDef.mode || 'confidence-mapper';
      const opts = pkgDef.options || { semantic: true };
      const cacheKey = `${fixtureHash}|${mode}|${Boolean(opts.semantic)}|${opts.efModel === null ? 'null' : 'auto'}`;

      let runner = runnerCache.get(cacheKey);
      let deduplicated = false;
      if (runner) {
        dedupHits++;
        deduplicated = true;
      } else {
        uniqueEvaluations++;
        if (mode === 'backend-mapper') {
          const catalog = buildConfidenceCatalog(sources, { semantic: Boolean(opts.semantic) });
          const link = (kind, file, line, symbol, confidence, reasons) => ({
            kind,
            file,
            line,
            symbol,
            confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 1000) / 1000,
            reasons: [...new Set(reasons || [])]
          });
          const backendMap = createBackendMapper(catalog, sources, {
            link,
            missing: (kind, reason) => link(kind, null, null, null, 0, [reason])
          });
          runner = (caseInput) => {
            const typeName = caseInput.backendType || 'ProbeController';
            const methodName = caseInput.backendMethod || 'Read';
            const type = catalog.types.find(t => t.name === typeName) || catalog.types[0];
            const method = type?.methods?.find(m => m.name === methodName) || type?.methods?.[0];
            const links = [];
            if (type && method) {
              backendMap({ type, method, verb: caseInput.verb || 'GET' }, links, { controller: true });
            }
            const chainConfidence = links.length > 0
              ? Math.round(Math.min(...links.map(l => l.confidence ?? 0)) * 1000) / 1000
              : 0;
            return {
              id: caseInput.id,
              chainConfidence,
              links
            };
          };
        } else {
          const mapper = createConfidenceMapper(sources, {
            semantic: Boolean(opts.semantic),
            efModel: opts.efModel === null ? null : undefined,
            metadata: { types: [], assemblies: [], semanticBinaries: [] }
          });
          runner = (caseInput) => mapper(caseInput);
        }
        runnerCache.set(cacheKey, runner);
      }

      const outputs = [];
      for (const c of casesToRun) {
        const input = c.input ? { id: c.id, ...c.input } : c;
        const out = runner(input);
        outputs.push({
          id: c.id,
          input: c.input || {
            ...(c.page !== undefined ? { page: c.page } : {}),
            ...(c.selector !== undefined ? { selector: c.selector } : {}),
            ...(c.interaction !== undefined ? { interaction: c.interaction } : {}),
            ...(c.backendType !== undefined ? { backendType: c.backendType, backendMethod: c.backendMethod, verb: c.verb } : {})
          },
          chainConfidence: Math.round((out.chainConfidence ?? 0) * 1000) / 1000,
          links: normalizeLinks(out.links)
        });
      }

      return { outputs, deduplicated };
    }
  };
}

export function normalizeLinks(links) {
  if (!Array.isArray(links)) return [];
  return links.map(l => {
    const norm = {
      kind: l.kind,
      confidence: Math.round((l.confidence ?? 0) * 1000) / 1000
    };
    if (l.symbol) norm.symbol = l.symbol;
    if (l.selector) norm.selector = l.selector;
    if (l.route) norm.route = l.route;
    if (Array.isArray(l.reasons)) {
      norm.reasons = [...new Set(l.reasons)].sort();
    }
    return norm;
  });
}
