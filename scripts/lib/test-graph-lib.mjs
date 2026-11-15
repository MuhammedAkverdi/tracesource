import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export const ALL_FAMILIES = Object.freeze([
  'DI',
  'HTTP/Refit',
  'ROUTE',
  'DATA/EF/Dapper',
  'RAZOR/UI',
  'JS',
  'PACKAGE/METADATA',
  'CLI/IO'
]);

export const FAMILY_PATTERNS = {
  DI: [
    /\b(?:SERVICE|DI_ACTIVATION)\b/,
    /\b(?:DI_|LIFETIME_|INJECTION_|FACTORY_|SERVICE_PROVIDER_|CONTAINER_|MEDIATOR_|DEPENDENCY_)\w+/
  ],
  'HTTP/Refit': [
    /\b(?:HTTP_CALL|REFIT_CALL|EXTERNAL_SERVICE)\b/,
    /\b(?:REFIT_|HTTP_|CLIENT_|CORS_|REST_|WEB_CLIENT_)\w+/
  ],
  ROUTE: [
    /\b(?:API_ACTION|MVC_ACTION|PAGE_HANDLER|ENDPOINT)\b/,
    /\b(?:ROUTE_|ACTION_|MINIMAL_API_|MAP_|CONTROLLER_|MVC5_|ENDPOINT_|METHOD_GROUP_|REQUEST_DELEGATE_|AREA_)\w+/
  ],
  'DATA/EF/Dapper': [
    /\b(?:REPOSITORY|DBSET|ENTITY_CONFIG|TABLE|ADO_COMMAND|DAPPER_QUERY)\b/,
    /\b(?:EF_|DB_|DBSET_|TABLE_|DAPPER_|ADO_|INCLUDE_|NAVIGATION_|CONTEXT_|SQL_|MIGRATION_)\w+/
  ],
  'RAZOR/UI': [
    /\b(?:RAZOR_PAGE|RAZOR_COMPONENT|VIEW_COMPONENT|LAYOUT|VIEW)\b/,
    /\b(?:RAZOR_|TAG_HELPER_|VIEW_|COMPONENT_|BLAZOR_|PAGE_MODEL_|HTML_HELPER_)\w+/
  ],
  JS: [
    /\b(?:UI_EVENT|LOCAL_UI_EFFECT)\b/,
    /\b(?:JQUERY_|DOM_|SCRIPT_|EVENT_|JS_|LOCAL_UI_)\w+/
  ],
  'PACKAGE/METADATA': [
    /\b(?:PACKAGE_|ASSEMBLY_|METADATA_|REFERENCE_|CLOSURE_|SDK_|NUGET_|VERSION_)\w+/
  ],
  'CLI/IO': [
    /\b(?:CLI_|IO_|OUTPUT_|STDOUT_|CONFIG_|ENV_)\w+/
  ]
};

/**
 * Deterministic hash of engine source files affecting confidence mapping.
 */
export function computeEngineHash(customFiles = null, repoRoot = REPO_ROOT) {
  const filesToHash = customFiles || findEngineFiles(repoRoot);
  filesToHash.sort();
  const hash = createHash('sha256');
  for (const f of filesToHash) {
    const full = join(repoRoot, f);
    if (existsSync(full)) {
      hash.update(f).update(':').update(readFileSync(full)).update('\n');
    }
  }
  return hash.digest('hex');
}

export function findEngineFiles(repoRoot = REPO_ROOT) {
  const dirs = [
    'packages/multi-repo-workspace/src',
    'packages/csharp-dotnet-adapter/src',
    'packages/cli/src'
  ];
  const result = [];
  for (const d of dirs) {
    const fullDir = join(repoRoot, d);
    if (!existsSync(fullDir)) continue;
    for (const f of readdirSync(fullDir, { withFileTypes: true })) {
      if (f.isFile() && (f.name.endsWith('.js') || f.name.endsWith('.cs'))) {
        result.push(join(d, f.name).replace(/\\/g, '/'));
      }
    }
  }
  return result;
}

/**
 * Deterministic hash of fixture sources Map.
 */
export function computeSourcesHash(sourcesMap) {
  const keys = [...sourcesMap.keys()].sort();
  const hash = createHash('sha256');
  for (const k of keys) {
    hash.update(k).update(':').update(sourcesMap.get(k)).update('\n');
  }
  return hash.digest('hex');
}

/**
 * Classify a test package or test content into families automatically.
 */
export function classifyContentFamilies(content) {
  const matched = new Set();
  for (const [fam, patterns] of Object.entries(FAMILY_PATTERNS)) {
    if (patterns.some(p => p.test(content))) {
      matched.add(fam);
    }
  }
  return matched.size > 0 ? [...matched] : [...ALL_FAMILIES];
}

/**
 * Map reason code string to its primary family.
 */
export function mapReasonToFamily(reasonCode) {
  for (const [fam, patterns] of Object.entries(FAMILY_PATTERNS)) {
    if (patterns.some(p => p.test(reasonCode))) {
      return fam;
    }
  }
  return null;
}

/**
 * Map a changed source file in repository to families.
 * If file is unknown or foundational, fail-closed to ALL_FAMILIES.
 */
export function mapFileToFamilies(repoRelativePath) {
  const norm = repoRelativePath.replace(/\\/g, '/');
  
  // Foundational / orchestrator files -> fail-closed to ALL
  if (norm.endsWith('confidence-map.js') || norm.endsWith('ConfidenceCatalog.cs') || norm.includes('packages/evidence-model/')) {
    return new Set(ALL_FAMILIES);
  }

  const families = new Set();
  
  if (/confidence-di|di-activation|confidence-mapper-recipe|confidence-receiver-flow/i.test(norm)) families.add('DI');
  if (/confidence-cors|confidence-refit|confidence-webapi|confidence-api-version|confidence-api-query/i.test(norm)) families.add('HTTP/Refit');
  if (/confidence-minimal|confidence-route|confidence-conventions|confidence-hosting|confidence-api-version|confidence-api-query/i.test(norm)) families.add('ROUTE');
  if (/ConfidenceDataSyntax|confidence-backend|confidence-ef|confidence-ado|confidence-data|conf-efmodel|confidence-mapper-recipe|known-api-model/i.test(norm)) families.add('DATA/EF/Dapper');
  if (/confidence-razor|confidence-pages|tag-helper|server-rendered|confidence-child-actions|confidence-legacy/i.test(norm)) families.add('RAZOR/UI');
  if (/confidence-jquery|confidence-scripts|confidence-render-order|confidence-known-libraries/i.test(norm)) families.add('JS');
  if (/compiler|conf-map-package|conf-map-metadata|reference-pack|confidence-import-inventory|confidence-references/i.test(norm)) families.add('PACKAGE/METADATA');
  if (/packages\/cli\/(?:src\/index|src\/analyze|src\/pilot|src\/trace-map|src\/conf-map)/i.test(norm)) families.add('CLI/IO');

  // If no family could be mapped and it's in packages/ or scripts/, fail-closed to ALL
  if (families.size === 0 && (norm.startsWith('packages/') || norm.startsWith('scripts/'))) {
    return new Set(ALL_FAMILIES);
  }

  return families;
}

/**
 * Compare golden output vs current output.
 * Output difference classes: AYNI / DUSUS / ARTIS / YAPI
 */
export function compareOutputs(goldenCases, currentCases) {
  const keyOf = c => c.input !== undefined ? `${c.id}|${JSON.stringify(c.input)}` : c.id;
  const currentByKey = new Map(currentCases.map(c => [keyOf(c), c]));
  const currentById = new Map(currentCases.map(c => [c.id, c]));
  let hasDusus = false;
  let hasArtis = false;
  let hasYapi = false;
  const differences = [];

  for (const gCase of goldenCases) {
    const cCase = gCase.input !== undefined ? currentByKey.get(keyOf(gCase)) : currentById.get(gCase.id);
    if (!cCase) {
      hasDusus = true;
      differences.push({ caseId: gCase.id, type: 'MISSING_CASE', message: `Case ${gCase.id} missing in current output` });
      continue;
    }

    const gConf = Math.round(gCase.chainConfidence * 1000) / 1000;
    const cConf = Math.round(cCase.chainConfidence * 1000) / 1000;

    if (cConf < gConf) {
      hasDusus = true;
      differences.push({ caseId: gCase.id, type: 'CONFIDENCE_DROP', before: gConf, after: cConf });
    } else if (cConf > gConf) {
      hasArtis = true;
      differences.push({ caseId: gCase.id, type: 'CONFIDENCE_RISE', before: gConf, after: cConf });
    }

    // Compare links
    const gLinks = gCase.links || [];
    const cLinks = cCase.links || [];

    if (gLinks.length !== cLinks.length) {
      // Check if links dropped or added
      if (cLinks.length < gLinks.length) {
        hasDusus = true;
        differences.push({ caseId: gCase.id, type: 'LINKS_LOST', before: gLinks.length, after: cLinks.length });
      } else {
        hasArtis = true;
        differences.push({ caseId: gCase.id, type: 'LINKS_ADDED', before: gLinks.length, after: cLinks.length });
      }
    } else {
      // Same count: check kinds and confidences
      for (let i = 0; i < gLinks.length; i++) {
        const gl = gLinks[i];
        const cl = cLinks[i];
        if (gl.kind !== cl.kind) {
          hasYapi = true;
          differences.push({ caseId: gCase.id, index: i, type: 'KIND_MISMATCH', before: gl.kind, after: cl.kind });
        } else {
          const glConf = Math.round(gl.confidence * 1000) / 1000;
          const clConf = Math.round(cl.confidence * 1000) / 1000;
          if (clConf < glConf) {
            hasDusus = true;
            differences.push({ caseId: gCase.id, kind: gl.kind, type: 'LINK_CONFIDENCE_DROP', before: glConf, after: clConf });
          } else if (clConf > glConf) {
            hasArtis = true;
            differences.push({ caseId: gCase.id, kind: gl.kind, type: 'LINK_CONFIDENCE_RISE', before: glConf, after: clConf });
          }
        }
      }
    }
  }

  // Final class resolution: DUSUS and YAPI take highest priority
  let status = 'AYNI';
  if (hasDusus) status = 'DUSUS';
  else if (hasYapi) status = 'YAPI';
  else if (hasArtis) status = 'ARTIS';

  return {
    status,
    differences
  };
}
