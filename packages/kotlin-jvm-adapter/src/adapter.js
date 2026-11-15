import { KOTLIN_ADAPTER_DESCRIPTOR } from './descriptors.js';
import { createCompiler } from './compiler.js';
import { candidatesFromRecords } from './candidates.js';

export function createKotlinAdapter(options) {
  const compiler = createCompiler(options);
  return Object.freeze({
    descriptor: KOTLIN_ADAPTER_DESCRIPTOR,
    async analyze(context) {
      const snapshot = await compiler.snapshot(context);
      const candidates = candidatesFromRecords(compiler.compile(snapshot), snapshot);
      return { candidates, metadata: { semanticInputSha256: snapshot.key, compilerIdentity: snapshot.environment } };
    }
  });
}
