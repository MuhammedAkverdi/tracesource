// An allowlist of ASP.NET inline constraints; regex and application constraints stay unverified.
export function inlineConstraints(parameter) {
  const body = parameter.slice(1, -1).replace(/\?$/, '').split('=')[0];
  const parts = body.split(':').slice(1);
  return parts.every(p => /^(?:int|long|guid|bool|alpha)$|^(?:minlength|maxlength|length)\(\d+(?:,\s*\d+)?\)$|^(?:min|max|range)\([+-]?\d+(?:,\s*[+-]?\d+)?\)$/i.test(p)) ? parts : null;
}

export function inlineValueMatches(parameter, value) {
  const constraints = inlineConstraints(parameter);
  if (!constraints) return false;
  if (!value) return true; // absent optional/catch-all segment
  if (value.startsWith('{')) return constraints.every(c => /^(?:int|long|guid)$/i.test(c));
  return constraints.every(spec => {
    const [, rawName, rawArgs] = /^(\w+)(?:\((.*)\))?$/.exec(spec);
    const name = rawName.toLowerCase(), rawValues = rawArgs?.split(',').map(s => s.trim()) || [], args = rawValues.map(Number);
    if (name === 'int' || name === 'long') {
      if (!/^[+-]?\d+$/.test(value)) return false;
      const number = BigInt(value), bits = name === 'int' ? 31n : 63n;
      return number >= -(1n << bits) && number < (1n << bits);
    }
    if (name === 'guid') return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    if (name === 'bool') return /^(?:true|false)$/i.test(value);
    if (name === 'alpha') return /^[a-z]+$/i.test(value);
    if (['minlength','maxlength','length'].includes(name) && args.some(n => !Number.isSafeInteger(n) || n < 0 || n > 2147483647)) return false;
    if (name === 'minlength') return args.length === 1 && value.length >= args[0];
    if (name === 'maxlength') return args.length === 1 && value.length <= args[0];
    if (name === 'length') return args.length === 1 ? value.length === args[0] : args.length === 2 && value.length >= args[0] && value.length <= args[1];
    if (!/^[+-]?\d+$/.test(value)) return false;
    const number = BigInt(value), bounds = rawValues.map(BigInt);
    if ([number,...bounds].some(n => n < -(1n << 63n) || n >= (1n << 63n))) return false;
    if (name === 'min') return bounds.length === 1 && number >= bounds[0];
    if (name === 'max') return bounds.length === 1 && number <= bounds[0];
    return name === 'range' && bounds.length === 2 && number >= bounds[0] && number <= bounds[1];
  });
}
