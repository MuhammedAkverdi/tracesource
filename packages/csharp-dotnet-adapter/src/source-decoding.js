import { provenCompileOwners } from './compile-membership.js';

// The analyzer and verifier each reconstruct this option from their own proven
// project inputs. Source hashes always cover the original bytes, never this text.
export function decodeSource(bytes, path, closure) {
  bytes = Buffer.from(bytes);
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return bytes.subarray(3).toString('utf8');
  if (bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]))) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  const owners = provenCompileOwners(closure, path);
  const owner = owners.find(plan => plan.globalUsings?.status === 'VERIFIED');
  const option = owner?.globalUsings?.status === 'VERIFIED' && owner.globalUsings.targets.length === 1
    ? owner.globalUsings.targets[0].parseOptions.codePage : null;
  return option === 1254 ? new TextDecoder('windows-1254').decode(bytes) : bytes.toString('utf8');
}
