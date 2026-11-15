import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Synthetic bytes exercise packaging/negative checks only; they are never real CLR evidence.
export function witnessFixture(root, { accepted = false } = {}) {
  const witnessDir = path.join(root, 'synthetic-witness');
  const files = {
    'Hook/TraceRuntimeWitnessHook.dll': 'SYNTHETIC_HOOK_NOT_EXECUTABLE',
    'Receiver/TraceRuntimeWitnessReceiver.dll': 'SYNTHETIC_RECEIVER_NOT_EXECUTABLE',
    'Receiver/TraceRuntimeWitnessReceiver.deps.json': '{}\n',
    'Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json': '{"runtimeOptions":{"tfm":"net9.0","framework":{"name":"Microsoft.NETCore.App","version":"9.0.0"}}}\n'
  };
  for (const [name, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(witnessDir, name)), { recursive: true });
    fs.writeFileSync(path.join(witnessDir, name), bytes);
  }
  const integrity = { protocol: 1, hookTfm: 'net5.0',
    hook: { file: 'Hook/TraceRuntimeWitnessHook.dll', sha256: digest(files['Hook/TraceRuntimeWitnessHook.dll']), mvid: '11111111-1111-1111-1111-111111111111' },
    receiver: { file: 'Receiver/TraceRuntimeWitnessReceiver.dll', sha256: digest(files['Receiver/TraceRuntimeWitnessReceiver.dll']), mvid: '22222222-2222-2222-2222-222222222222' },
    runtimeAcceptance: accepted ? [5, 6, 7, 8, 9] : [] };
  const bytes = JSON.stringify(integrity);
  fs.writeFileSync(path.join(witnessDir, 'integrity.json'), bytes);
  const options = { witnessDir, witnessPin: digest(bytes) };
  if (accepted) {
    options.witnessSourceCommit = 'a'.repeat(40);
    options.runtimeMatrix = path.join(root, 'synthetic-matrix.json');
    fs.writeFileSync(options.runtimeMatrix, JSON.stringify(integrity.runtimeAcceptance.map(clr => ({
      clr, control: `S1-P0${clr - 4}`, sourceCommit: options.witnessSourceCommit, state: 'PASS',
      code: 'RW_S1_REAL_RUNTIME_SMOKE', exit: 0, hookSha256: integrity.hook.sha256, receiverSha256: integrity.receiver.sha256
    }))));
  }
  return options;
}
export function relativeFiles(root, prefix = '') {
  return fs.readdirSync(path.join(root, prefix)).flatMap(name => {
    const rel = prefix ? `${prefix}/${name}` : name;
    return fs.statSync(path.join(root, rel)).isDirectory() ? relativeFiles(root, rel) : [rel];
  }).sort();
}
