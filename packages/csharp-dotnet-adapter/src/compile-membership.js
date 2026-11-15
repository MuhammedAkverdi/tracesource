// Actual MSBuild membership for restored projects; bounded pinned-SDK fallback
// for unrestored source graphs. Unknown fallback expressions imply no proof.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, posix } from 'node:path';

// Private name-only mirror: MSBuild sees the real glob/Exists universe without
// copying customer file contents or following junctions. Names never leave the
// process; only their digest becomes compiler evidence.
export function compilerSourceInventory(root) {
  const entries = [];
  const scan = directory => {
    for (const item of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = posix.join(directory, item.name);
      if (item.isSymbolicLink()) throw Error('PROJECT_SOURCE_LINK_UNPROVEN');
      if (!item.isFile() && !item.isDirectory()) throw Error('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
      entries.push([path, item.isDirectory() ? 'D' : 'F']);
      if (entries.length > 100000) throw Error('PROJECT_SOURCE_INVENTORY_LIMIT');
      if (item.isDirectory()) scan(path);
    }
  };
  scan('.'); entries.sort(([a], [b]) => a.localeCompare(b));
  return { entries, sha256: createHash('sha256').update(JSON.stringify(entries)).digest('hex') };
}

const pins = {
  'Microsoft.NET.Sdk.DefaultItems.props': '1b0cac8b336fe4c890924f0495330714542ec6c2706cf578151c8ce163d010fd',
  'Microsoft.NET.Sdk.DefaultItems.targets': '4f48af47d8f9eca33bc781fc6e942bea383e15dbd06f1175fc7773035c578ab9',
  'Microsoft.NET.Sdk.DefaultItems.Shared.targets': '42114bd24a86ef71bfc1a0c0b2e1f282ed9f078acd260b5b54492005fd7e6e78'
};
let sdk;
export function compileSdkInputs() {
  if (!sdk) {
    const listing = execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } });
    const locations = [...listing.matchAll(/^9\.0\.318\s+\[([^\]\r\n]+)\]\s*$/gmu)];
    if (locations.length !== 1) throw Error('COMPILE_SDK_UNPROVEN');
    sdk = join(locations[0][1], '9.0.318/Sdks/Microsoft.NET.Sdk/targets');
  }
  return Object.entries(pins).map(([name, expected]) => {
    const path = join(sdk, name), sha256 = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (sha256 !== expected) throw Error('COMPILE_SDK_UNPROVEN');
    return { path: `sdk/9.0.318/${name}`, sha256 };
  });
}

export const compileProperty = /^(?:EnableDefaultItems|EnableDefaultCompileItems|DefaultItemExcludes|DefaultItemExcludesInProjectFolder|DefaultExcludesInProjectFolder)$/iu;
// Custom output paths change the SDK's exclusions; until modeled they stop the
// affected project, instead of silently removing arbitrary nested projects.
export const unsupportedCompileProperty = /^(?:BaseOutputPath|OutputPath|BaseIntermediateOutputPath|IntermediateOutputPath|DefaultLanguageSourceExtension|OverrideDefaultCompileItems|EnableDefaultCompileItems.*|DefaultItemExcludes.*)$/iu;
const fold = path => process.platform === 'win32' ? path.toLowerCase() : path;
export function compilePatterns(value) {
  if (typeof value !== 'string' || /[$@%\[\]{}<>:"\0]/u.test(value)) throw Error('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
  return value.replace(/\\/gu, '/').split(';').map(item => item.trim()).filter(Boolean).map(pattern => {
    if (pattern.startsWith('/') || pattern.split('/').some(part => part === '') || pattern.includes('***') ||
        pattern.split('/').some(part => part.includes('**') && part !== '**')) throw Error('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
    return pattern;
  });
}
function matches(path, pattern) {
  let source = '';
  const parts = fold(pattern).split('/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '**') source += i === parts.length - 1 ? '.*' : '(?:[^/]+/)*';
    else source += part.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '[^/]*').replace(/\?/gu, '[^/]') + (i < parts.length - 1 ? '/' : '');
  }
  return new RegExp(`^${source}$`, 'u').test(fold(path));
}
export function compileMember(plan, path) {
  const count = compileCount(plan, path);
  return count === null ? null : count > 0;
}
function compileCount(plan, path) {
  const model = plan.sourceMembership;
  const relative = posix.relative(posix.dirname(plan.project), path);
  if (!model) return relative !== '..' && !relative.startsWith('../') ? null : false;
  if (model.authority === 'MSBUILD_COMPILE') return model.files.filter(file => fold(file) === fold(path)).length;
  const inside = relative !== '..' && !relative.startsWith('../');
  let member = 0;
  const apply = operations => {
    for (const item of operations) {
      if (!item.patterns.some(pattern => matches(relative, pattern))) continue;
      if (item.operation === 'Remove') member = 0;
      else if (!item.excludes.some(pattern => matches(relative, pattern))) member++;
    }
  };
  apply(model.before);
  if (model.defaults && inside && fold(relative).endsWith('.cs') &&
      !model.excludes.some(pattern => matches(relative, pattern))) member++;
  apply(model.after);
  return member;
}
export function compileOwners(closure, path) {
  return (closure?.plans || []).filter(plan => compileMember(plan, path) !== false);
}
export function provenCompileOwners(closure, path) {
  return compileOwners(closure, path).filter(plan => compileMember(plan, path) === true &&
    (plan.status === 'VERIFIED' || plan.globalCompilation === true) && plan.globalUsings?.status === 'VERIFIED' && plan.globalUsings.targets.length === 1);
}

// Inventory is bound independently of the caller's configured source subset.
// A missing nested/linked source must never manufacture a smaller compilation.
export function compileInventory(root, plan) {
  const model = plan.sourceMembership, result = new Set();
  if (!model) return null;
  if (model.authority === 'MSBUILD_COMPILE') {
    if (compilerSourceInventory(root).sha256 !== model.inventorySha256) throw Error('PROJECT_SOURCE_MEMBERSHIP_CHANGED');
    return [...model.files];
  }
  const noLink = path => {
    let current = root;
    for (const part of path.split('/').filter(part => part !== '.')) {
      current = join(current, part);
      let entry;
      try { entry = lstatSync(current); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
      if (entry.isSymbolicLink()) throw Error('PROJECT_SOURCE_LINK_UNPROVEN');
    }
    return true;
  };
  const scan = (directory, relative, explicit = false) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = posix.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw Error('PROJECT_SOURCE_LINK_UNPROVEN');
      if (entry.isDirectory()) {
        // Only these unconditional SDK exclusions are safe to prune. Explicit
        // Includes are scanned independently below, including obj/bin inputs.
        const local = posix.relative(posix.dirname(plan.project), path);
        if (!explicit && (local === 'bin' || local === 'obj' || local.split('/').some(part => part.startsWith('.')))) continue;
        scan(join(directory, entry.name), path, explicit);
      } else if (entry.isFile() && compileMember(plan, path)) result.add(path);
    }
  };
  if (model.defaults) scan(join(root, posix.dirname(plan.project)), posix.dirname(plan.project));
  for (const item of [...model.before, ...model.after].filter(item => item.operation === 'Include')) {
    for (const pattern of item.patterns) {
      const absolute = posix.normalize(posix.join(posix.dirname(plan.project), pattern));
      if (absolute === '..' || absolute.startsWith('../')) throw Error('PROJECT_SOURCE_ESCAPE_UNPROVEN');
      const prefix = absolute.split('/').findIndex(part => /[*?]/u.test(part));
      if (prefix < 0) {
        // readFileSync also proves existence; Include of a missing file is not a
        // silently ignored item in csc's actual input list.
        noLink(absolute); readFileSync(join(root, absolute));
        if (compileMember(plan, absolute)) result.add(absolute);
      } else {
        const directory = absolute.split('/').slice(0, prefix).join('/') || '.';
        if (noLink(directory)) scan(join(root, directory), directory, true);
      }
    }
  }
  if ([...result].some(path => compileCount(plan, path) > 1)) throw Error('PROJECT_SOURCE_DUPLICATE_UNPROVEN');
  return [...result].sort();
}
