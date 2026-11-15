import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { compileOwners, compileMember } from './compile-membership.js';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const normalizePath = value => {
  const normalized = String(value).replace(/\\+/gu, '/').replace(/^\.\//u, '');
  if (normalized === '' || posix.isAbsolute(normalized) || /^[A-Za-z]:\//u.test(normalized) ||
      normalized.split('/').some(segment => segment === '.' || segment === '..')) throw new Error('unsafe project path');
  return normalized;
};

function decodeXmlAttribute(value) {
  if (/&(?!amp;|quot;|apos;|lt;|gt;)/u.test(value)) return null;
  return value.replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
}

function attributesOf(raw) {
  const attributes = new Map();
  let rest = raw.replace(/\/\s*$/u, '').trim();
  const pattern = /^([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*/u;
  while (rest.length > 0) {
    const match = pattern.exec(rest);
    if (!match || attributes.has(match[1])) return null;
    const decoded = decodeXmlAttribute(match[2] ?? match[3]);
    if (decoded === null) return null;
    attributes.set(match[1], decoded);
    rest = rest.slice(match[0].length);
  }
  return attributes;
}

function parseProject(path, bytes) {
  const text = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/u, '');
  if (text.includes('\uFFFD') || /<!DOCTYPE|<!ENTITY|<!\[CDATA\[/iu.test(text)) return { valid: false, reasonCode: 'PROJECT_FILE_UNSUPPORTED' };
  const withoutComments = text.replace(/<!--[\s\S]*?-->/gu, '');
  const root = /^\s*<Project\b([^>]*)>/iu.exec(withoutComments);
  if (!root || !attributesOf(root[1])) return { valid: false, reasonCode: 'PROJECT_FILE_UNSUPPORTED' };
  const sourceExclusions = [];
  const compileTags = [...withoutComments.matchAll(/<Compile\b/giu)].length;
  for (const match of withoutComments.matchAll(/<Compile\b([^>]*)\/\s*>/giu)) {
    const attrs = attributesOf(match[1]);
    if (!attrs || attrs.size !== 1 || !attrs.has('Remove')) return { valid: false, reasonCode: 'PROJECT_COMPILE_ITEMS_UNSUPPORTED' };
    for (const pattern of attrs.get('Remove').replace(/\\/gu, '/').split(';')) {
      if (!pattern.endsWith('/**') || /[$@%?\[\]*]/u.test(pattern.slice(0,-3)) || pattern.startsWith('/') || pattern.split('/').some(p => p === '..' || p === '.')) return { valid: false, reasonCode: 'PROJECT_COMPILE_ITEMS_UNSUPPORTED' };
      sourceExclusions.push(pattern.slice(0,-3));
    }
  }
  if (compileTags !== [...withoutComments.matchAll(/<Compile\b[^>]*\/\s*>/giu)].length || /<EnableDefaultCompileItems>\s*false\s*<\/EnableDefaultCompileItems>/iu.test(withoutComments) ||
      /<DefaultItemExcludes\b/iu.test(withoutComments)) {
    return { valid: false, reasonCode: 'PROJECT_COMPILE_ITEMS_UNSUPPORTED' };
  }
  const references = [];
  const referenceTags = [...withoutComments.matchAll(/<ProjectReference\b/giu)].length;
  for (const match of withoutComments.matchAll(/<ProjectReference\b([^>]*)\/\s*>/giu)) {
    const attributes = attributesOf(match[1]);
    if (!attributes || attributes.size !== 1 || !attributes.has('Include')) {
      return { valid: false, reasonCode: 'PROJECT_REFERENCE_UNRESOLVED' };
    }
    const include = attributes.get('Include').replace(/\\/gu, '/');
    if (include === '' || posix.isAbsolute(include) || /^[A-Za-z]:\//u.test(include)) {
      return { valid: false, reasonCode: 'PROJECT_REFERENCE_UNRESOLVED' };
    }
    const resolved = posix.normalize(posix.join(posix.dirname(path), include));
    if (resolved === '..' || resolved.startsWith('../')) return { valid: false, reasonCode: 'PROJECT_REFERENCE_UNRESOLVED' };
    references.push(normalizePath(resolved));
  }
  if (references.length !== referenceTags) return { valid: false, reasonCode: 'PROJECT_REFERENCE_UNRESOLVED' };
  return { valid: true, sourceExclusions, references: [...new Set(references)].sort((a, b) => a.localeCompare(b, 'en')),
    sha256: sha256(bytes), directory: posix.dirname(path) === '.' ? '' : posix.dirname(path) };
}

function within(file, directory) {
  return directory === '' || file === directory || file.startsWith(`${directory}/`);
}

export async function buildCsharpProjectModel(context, packageClosure = null) {
  const configured = context?.configuration?.projectFiles;
  if (!Array.isArray(configured) || configured.length === 0) return null;
  const projectFiles = [...new Set(configured.map(normalizePath))].sort((a, b) => a.localeCompare(b, 'en'));
  const projects = new Map();
  for (const path of projectFiles) {
    if (!/\.csproj$/iu.test(path)) return Object.freeze({ valid: false, reasonCode: 'PROJECT_FILE_UNSUPPORTED' });
    let bytes;
    try { bytes = Buffer.from(await context.readSource(path)); } catch { return Object.freeze({ valid: false, reasonCode: 'PROJECT_FILE_UNRESOLVED' }); }
    let parsed = parseProject(path, bytes);
    if (packageClosure) {
      const plan = packageClosure.plans.find(plan => plan.project === path);
      parsed = { valid: !!plan?.sourceMembership && (plan.status === 'VERIFIED' || plan.globalCompilation === true),
        sha256: sha256(bytes), directory: posix.dirname(path) === '.' ? '' : posix.dirname(path),
        references: plan?.projectReferences || [], reasonCode: 'PROJECT_MEMBERSHIP_UNPROVEN' };
    }
    if (!parsed.valid) Object.assign(parsed, { sha256: sha256(bytes), directory: posix.dirname(path) === '.' ? '' : posix.dirname(path), references: [] });
    for (const project of projects.values()) if (project.directory === parsed.directory) { project.valid = false; project.reasonCode = 'PROJECT_MEMBERSHIP_AMBIGUOUS'; parsed.valid = false; parsed.reasonCode = 'PROJECT_MEMBERSHIP_AMBIGUOUS'; }
    projects.set(path, { id: path, ...parsed });
  }
  for (const project of projects.values()) {
    if (project.references.some(reference => !projects.has(reference))) {
      project.valid = false; project.reasonCode = 'PROJECT_REFERENCE_UNRESOLVED';
    }
  }

  const projectForFile = file => {
    const normalized = normalizePath(file);
    if (packageClosure) {
      const members = compileOwners(packageClosure, normalized);
      return members.length === 1 && compileMember(members[0], normalized) === true ? projects.get(members[0].project) : null;
    }
    const candidates = [...projects.values()].filter(project => within(normalized, project.directory))
      .sort((left, right) => right.directory.length - left.directory.length || left.id.localeCompare(right.id, 'en'));
    if (candidates.length === 0) return null;
    if (candidates.length > 1 && candidates[0].directory.length === candidates[1].directory.length) return null;
    const owner = candidates[0], path = posix.relative(owner.directory || '.', normalized);
    const fold = v => process.platform === 'win32' ? v.toLowerCase() : v;
    if (owner.sourceExclusions?.some(prefix => fold(path).startsWith(fold(prefix) + '/'))) return null;
    return owner;
  };
  const canReference = (fromId, toId) => {
    if (!fromId || !toId || !projects.get(fromId)?.valid || !projects.get(toId)?.valid) return false;
    const pending = [fromId];
    const visited = new Set();
    while (pending.length > 0) {
      const current = pending.pop();
      if (current === toId) return true;
      if (visited.has(current)) continue;
      visited.add(current);
      if (projects.get(current)?.valid) pending.push(...projects.get(current).references);
    }
    return false;
  };
  const decideRelation = ({ fromFile, toFile, metadata }) => {
    const from = projectForFile(fromFile);
    const to = projectForFile(toFile);
    if (!from || !to) return { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
    if (!from.valid || !to.valid) return { confirmed: fromFile === toFile, proof: fromFile === toFile ? 'SAME_FILE_FAIL_CLOSED' : null, reasonCode: from.reasonCode || to.reasonCode };
    // Entity -> table mappings discovered in a configuration file have the
    // semantic direction opposite the project reference (the DbContext
    // project references the entity project).  The mapping source is the
    // authority, so require that project to reference the entity project and
    // that it is the project containing the table/configuration anchor.
    const mappingFile = metadata?.mappingFile;
    if (mappingFile) {
      let mapping;
      try { mapping = projectForFile(mappingFile); } catch { mapping = null; }
      if (!mapping || mapping.id !== to.id || !canReference(mapping.id, from.id)) {
        return { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
      }
      return { confirmed: true, proof: 'MAPPING_PROJECT_REFERENCE', from, to, authority: mapping };
    }
    const interfaceFile = metadata?.dispatchInterfaceFile;
    if (!interfaceFile) {
      return canReference(from.id, to.id)
        ? { confirmed: true, proof: from.id === to.id ? 'SAME_PROJECT' : 'PROJECT_REFERENCE', from, to }
        : { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
    }
    const abstraction = projectForFile(interfaceFile);
    if (!abstraction || !canReference(from.id, abstraction.id)) {
      return { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
    }
    const authorityFile = metadata?.dispatchAuthorityFile;
    if (!authorityFile) {
      return canReference(from.id, to.id)
        ? { confirmed: true, proof: 'UNIQUE_IMPLEMENTATION_PROJECT_REFERENCE', from, to, abstraction }
        : { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
    }
    const authority = projectForFile(authorityFile);
    if (!authority || !canReference(authority.id, abstraction.id) || !canReference(authority.id, to.id)) {
      return { confirmed: false, reasonCode: 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
    }
    return { confirmed: true, proof: 'DI_COMPOSITION_PROJECT_REFERENCE', from, to, abstraction, authority };
  };
  const identity = [...projects.values()].map(project => ({ id: project.id, sha256: project.sha256, references: project.references, valid: project.valid, sourceExclusions: project.sourceExclusions }));
  return Object.freeze({ valid: true, identitySha256: sha256(JSON.stringify(identity)), projects, projectForFile, canReference, decideRelation });
}

export function projectProvenance(decision) {
  if (!decision?.confirmed) return null;
  return {
    projectProof: decision.proof,
    fromProject: decision.from.id,
    fromProjectSha256: decision.from.sha256,
    toProject: decision.to.id,
    toProjectSha256: decision.to.sha256,
    ...(decision.abstraction ? { abstractionProject: decision.abstraction.id, abstractionProjectSha256: decision.abstraction.sha256 } : {}),
    ...(decision.authority ? { authorityProject: decision.authority.id, authorityProjectSha256: decision.authority.sha256 } : {})
  };
}
