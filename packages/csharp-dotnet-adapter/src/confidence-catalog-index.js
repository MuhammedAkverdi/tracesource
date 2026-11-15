// Preserve Array.find/filter order and strict field equality, including every
// duplicate witness. An index never chooses between conflicting declarations.
export function exactCatalogIndex(rows, fields) {
  const root = new Map();
  const leaf = Symbol('rows');
  for (const row of rows) {
    let map = root;
    for (const field of fields) {
      const value = row[field];
      if (!map.has(value)) map.set(value, new Map());
      map = map.get(value);
    }
    if (!map.has(leaf)) map.set(leaf, []);
    map.get(leaf).push(row);
  }
  return row => {
    let map = root;
    for (const field of fields) {
      const value = row[field];
      if (value !== value || !map.has(value)) return [];
      map = map.get(value);
    }
    return map.get(leaf) || [];
  };
}
