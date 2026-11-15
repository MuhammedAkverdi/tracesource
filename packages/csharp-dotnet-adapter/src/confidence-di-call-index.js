// One immutable semantic pass. Keep every witness and its original order;
// consumers still apply their complete binding/ambiguity predicates.
export function createDiCallLookup(sources, calls = []) {
  const byFile = new Map(), prefixes = new Map(), offsets = new Map();
  for (const call of calls) {
    if (!byFile.has(call.file)) byFile.set(call.file, []);
    byFile.get(call.file).push(call);
  }
  return {
    forFile: file => file === file ? byFile.get(file) || [] : [],
    offset(call) {
      if (!offsets.has(call)) {
        if (!prefixes.has(call.file)) {
          const sums = [0];
          for (const line of (sources.get(call.file) || '').split('\n')) sums.push(sums.at(-1) + line.length + 1);
          prefixes.set(call.file, sums);
        }
        const sums = prefixes.get(call.file), length = sums.length - 1;
        // Match split('\n').slice(0, line - 1), including invalid/negative
        // coordinates. This lookup must not make malformed evidence match.
        let end = Math.trunc(call.line - 1) || 0;
        end = end < 0 ? Math.max(0, length + end) : Math.min(length, end);
        offsets.set(call, sums[end] + call.column);
      }
      return offsets.get(call);
    }
  };
}
