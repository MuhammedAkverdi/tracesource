// Optional, process-local emission provenance. WeakMaps never enter legacy JSON.
const states = new WeakMap(), parents = new WeakMap(), contexts = new WeakMap(), origins = new WeakMap();
export const hasIndexLinks = links => states.has(links);
export const indexLinkParent = link => parents.get(link) ?? null;
export const indexContext = link => contexts.get(link) ?? null;
export function setIndexContext(link, context) { contexts.set(link, context); }
export function copyIndexLink(source, copy) {
  if (parents.has(source)) { parents.set(copy, parents.get(source)); origins.set(copy, source); }
  if (contexts.has(source)) contexts.set(copy, contexts.get(source));
  return copy;
}
export function createIndexLinks(enabled) {
  const links = [];
  if (!enabled) return links;
  const state = { parent: null };
  states.set(links, state);
  Object.defineProperty(links, 'push', { value: function (...items) {
    for (const item of items) {
      if (!parents.has(item)) parents.set(item, state.parent);
      state.parent = item.kind === 'TABLE' ? parents.get(item) : item;
      Array.prototype.push.call(this, item);
    }
    return this.length;
  }});
  return links;
}
export const indexParent = links => states.get(links)?.parent ?? null;
export function setIndexParent(links, parent) {
  const state = states.get(links);
  if (state) state.parent = parent;
}
export function indexBranches(links) {
  const positions = new Map(links.map((link, i) => [link, i]));
  for (const [i, link] of links.entries()) for (let origin = origins.get(link); origin; origin = origins.get(origin)) positions.set(origin, i);
  const hasChildren = new Set(links.map(link => positions.get(parents.get(link))).filter(i => i !== undefined));
  return links.filter((link, i) => !hasChildren.has(i)).map(leaf => {
    const path = [], seen = new Set();
    for (let link = leaf; link && positions.has(link) && !seen.has(positions.get(link)); link = parents.get(links[positions.get(link)])) {
      seen.add(positions.get(link)); path.unshift(positions.get(link));
    }
    return path;
  });
}
