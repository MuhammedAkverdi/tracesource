// A syntax request is independent of binary/semantic reference variants. Keep
// one successful byte snapshot per source Map, and parse a fresh object for
// every consumer: downstream catalog annotation must never cross universes.
export function createSyntaxResultCache() {
  const snapshots = new WeakMap();
  return (sources, executable, input, run) => {
    const previous = snapshots.get(sources);
    if (previous?.executable === executable && previous.input === input) return JSON.parse(previous.output);
    const output = run();
    const result = JSON.parse(output);
    snapshots.set(sources, { executable, input, output });
    return result;
  };
}
