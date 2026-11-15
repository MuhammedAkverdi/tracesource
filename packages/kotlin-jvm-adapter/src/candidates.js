import { sha256, canonicalJson, safePath } from './compiler.js';
import { KOTLIN_ERROR_CODES as E, fail } from './errors.js';

// Encoding identities is not symbol resolution: only FIR symbol identity forms calls.
const keyFor = (key) => `kotlin:${sha256(key)}`;
export function candidatesFromRecords(records, snapshot) {
  const sources = new Map(snapshot.sources.map(s => [s.file, s]));
  const candidates = [];
  const keys = new Set();
  for (const row of records) {
    if (row.length !== 10 || !['NODE', 'RELATION'].includes(row[0])) fail(E.SEMANTIC_REJECTED);
    const [tag, rawKey, kind, nameOrFrom, symbolOrTo, file, rawLine, rawColumn, rawStart, rawEnd] = row;
    safePath(file, '.kt');
    const source = sources.get(file);
    const [line, column, startOffset, endOffset] = [rawLine, rawColumn, rawStart, rawEnd].map(Number);
    if (!source || ![line, column, startOffset, endOffset].every(Number.isInteger)
      || line < 1 || column < 0 || startOffset < 0 || endOffset < startOffset
      || endOffset > source.bytes.toString('utf8').length) fail(E.SEMANTIC_REJECTED);
    const sourceAnchor = { file, line, column, sourceSha256: source.sha256, commitHash: snapshot.environment.commitHash };
    const candidateKey = keyFor(rawKey);
    if (keys.has(candidateKey)) fail(E.SEMANTIC_REJECTED);
    keys.add(candidateKey);
    const metadata = { startOffset, endOffset, semanticInputSha256: snapshot.key };
    if (tag === 'NODE') {
      if (!['module', 'type', 'callable', 'member'].includes(kind)) fail(E.SEMANTIC_REJECTED);
      candidates.push({ candidateKey, candidateType: 'NODE', languageId: 'kotlin', nodeKind: kind,
        name: nameOrFrom, canonicalSymbol: symbolOrTo, sourceAnchor, verificationState: 'CONFIRMED',
        evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor }], metadata });
    } else {
      if (!['contains', 'calls'].includes(kind)) fail(E.SEMANTIC_REJECTED);
      candidates.push({ candidateKey, candidateType: 'RELATION', languageId: 'kotlin', relationKind: kind,
        from: keyFor(nameOrFrom), to: keyFor(symbolOrTo), verificationState: 'CONFIRMED',
        evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED', sourceAnchor,
          proof: kind === 'calls' ? 'K2_FIR_RESOLVED_KOTLIN_DECLARATION' : 'K2_FIR_DIRECT_CONTAINMENT' }], metadata });
    }
  }
  return candidates.sort((a, b) => a.candidateKey < b.candidateKey ? -1 : a.candidateKey > b.candidateKey ? 1 : 0);
}
export function assertion(candidate) {
  const { verificationState, ...fields } = candidate;
  return { ...fields, assertedVerificationState: verificationState };
}
export function endpointIdentity(candidate) {
  const { candidateKey, languageId, nodeKind, name, canonicalSymbol, sourceAnchor } = candidate;
  return { candidateKey, languageId, nodeKind, name, canonicalSymbol, sourceAnchor };
}
export const same = (a, b) => canonicalJson(a) === canonicalJson(b);
