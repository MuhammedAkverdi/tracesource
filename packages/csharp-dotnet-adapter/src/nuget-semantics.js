// Deliberately bounded NuGet semantics for literal, non-floating versions and
// modern .NET projects. Unsupported frameworks/ranges stop; no nearest fallback.
const unsupported = () => { throw Error('NUGET_CONTEXT_UNSUPPORTED'); };
export function version(value) {
  const match = /^(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value);
  if (!match) unsupported();
  const numbers = match[1].split('.').map(Number);
  if (numbers.some(n => !Number.isSafeInteger(n) || n > 2147483647)) unsupported();
  while (numbers.length < 4) numbers.push(0);
  return { numbers, prerelease: match[2]?.toLowerCase().split('.') || [] };
}
function compare(a, b) {
  for (let i = 0; i < 4; i++) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] < b.numbers[i] ? -1 : 1;
  if (!a.prerelease.length || !b.prerelease.length) return Number(!a.prerelease.length) - Number(!b.prerelease.length);
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    const left = a.prerelease[i], right = b.prerelease[i];
    if (left === right) continue;
    if (left === undefined || right === undefined) return left === undefined ? -1 : 1;
    const ln = /^\d+$/u.test(left), rn = /^\d+$/u.test(right);
    if (ln && rn) { const l = BigInt(left), r = BigInt(right); if (l !== r) return l < r ? -1 : 1; continue; }
    if (ln !== rn) return ln ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return 0;
}
export function range(value) {
  value = value.trim();
  if (!/^[[(]/u.test(value)) return { min: version(value), max: null, includeMin: true, includeMax: false };
  if (/^\[[^,\]]+\]$/u.test(value)) { const v = version(value.slice(1, -1).trim()); return { min: v, max: v, includeMin: true, includeMax: true }; }
  const match = /^([[(])\s*([^,]*)\s*,\s*([^\])]*)([\])])$/u.exec(value);
  if (!match) unsupported();
  const min = match[2].trim() ? version(match[2].trim()) : null, max = match[3].trim() ? version(match[3].trim()) : null;
  if (!min && !max || !min && match[1] !== '(' || !max && match[4] !== ')' || min && max && compare(min, max) > 0) unsupported();
  return { min, max, includeMin: match[1] === '[', includeMax: match[4] === ']' };
}
export function satisfies(selected, requested) {
  const v = version(selected), r = range(requested);
  return (!r.min || compare(v, r.min) > 0 || r.includeMin && compare(v, r.min) === 0) &&
    (!r.max || compare(v, r.max) < 0 || r.includeMax && compare(v, r.max) === 0);
}
export function sameRange(a, b) { return JSON.stringify(range(a)) === JSON.stringify(range(b)); }
function framework(value) {
  value = value.toLowerCase();
  let match = /^(netstandard|netcoreapp|net)(\d+)\.(\d+)$/u.exec(value) ||
    /^\.(netstandard|netcoreapp)(\d+)\.(\d+)$/u.exec(value);
  if (match) {
    const major = Number(match[2]), minor = Number(match[3]);
    if (match[1] === 'net' && major < 5) unsupported();
    return { family: match[1] === 'net' ? 'netcoreapp' : match[1], major, minor };
  }
  if (/^(?:net\d{2,3}|\.netframework\d+(?:\.\d+){1,2})$/u.test(value)) return { family: 'netframework', major: 0, minor: 0 };
  // Long-form nuspec frameworks emitted by NuGet.
  match = /^\.(netstandard|netcoreapp|netframework),version=v(\d+)\.(\d+)(?:\.\d+)?$/u.exec(value);
  if (match) return { family: match[1], major: Number(match[2]), minor: Number(match[3]) };
  // Legacy/platform groups cannot outrank a compatible modern managed group
  // on a generic .NET target. Using them as the only fallback is unsupported.
  if (/^(?:monoandroid|monotouch|xamarinios|xamarinmac|xamarintvos|xamarinwatchos|win|wp|wpa|netcore|uap)\d+(?:\.\d+)*$/u.test(value) ||
      /^(?:xamarin\.(?:ios|mac|tvos|watchos)|windows|windowsphone|windowsphoneapp|\.netcore)\d+(?:\.\d+)*$/u.test(value) ||
      /^(?:\.netportable\d+(?:\.\d+)*-profile\d+|portable-(?:net\d+|sl\d+|win\d+|wp\d+|wpa\d+)(?:\+(?:net\d+|sl\d+|win\d+|wp\d+|wpa\d+))*|net\d+\.?\d*-client|\.netframework\d+(?:\.\d+)*-client|net\d+\.\d+-(?:android|ios|macos|maccatalyst|tizen|tvos|windows)\d+(?:\.\d+)*)$/u.test(value)) return { family: 'legacy', major: 0, minor: 0 };
  unsupported();
}
export function nearestFramework(target, candidates, incompatibleIsEmpty = false) {
  const t = framework(target);
  if (!['netcoreapp', 'netstandard'].includes(t.family)) unsupported();
  const standardMajor = t.family === 'netstandard' ? t.major : t.major >= 2 ? 2 : 1;
  const standardMinor = t.family === 'netstandard' ? t.minor : t.major >= 3 ? 1 : t.major >= 2 ? 0 : 6;
  const parsed = candidates.map(name => ({ name, ...framework(name) }));
  const eligible = parsed.filter(f =>
    t.family === 'netcoreapp' && f.family === 'netcoreapp' && (f.major < t.major || f.major === t.major && f.minor <= t.minor) ||
    f.family === 'netstandard' && (f.major < standardMajor || f.major === standardMajor && f.minor <= standardMinor));
  eligible.sort((a, b) => Number(b.family === 'netcoreapp') - Number(a.family === 'netcoreapp') || b.major - a.major || b.minor - a.minor);
  if (eligible.length > 1 && eligible[0].family === eligible[1].family && eligible[0].major === eligible[1].major && eligible[0].minor === eligible[1].minor) unsupported();
  if (!eligible.length && parsed.some(f => f.family === 'legacy') && !incompatibleIsEmpty) unsupported();
  return eligible[0]?.name || null;
}
export function compileAssets(entries, tfm) {
  if ([...entries.keys()].some(name => /^(?:ref|lib)\/[^/]+\.dll$/iu.test(name))) unsupported();
  for (const kind of ['ref', 'lib']) {
    const groups = new Map();
    for (const name of entries.keys()) {
      const match = new RegExp(`^${kind}/([^/]+)/([^/]+)$`, 'iu').exec(name);
      if (!match || !/(?:\.dll|^_\._)$/iu.test(match[2])) continue;
      if (!groups.has(match[1])) groups.set(match[1], []);
      groups.get(match[1]).push(name);
    }
    // A ref directory with only known incompatible platform/legacy groups
    // does not suppress a compatible lib group on a generic modern .NET TFM.
    // Unknown labels still stop in framework(), even in this bounded mode.
    const nearest = nearestFramework(tfm, [...groups.keys()], /^net(?:[5-9]|[1-9]\d+)\.\d+$/u.test(tfm));
    if (nearest) {
      const assets = groups.get(nearest).sort();
      if (assets.some(path => path.endsWith('/_._')) && assets.length !== 1) unsupported();
      return assets;
    }
  }
  return [];
}
