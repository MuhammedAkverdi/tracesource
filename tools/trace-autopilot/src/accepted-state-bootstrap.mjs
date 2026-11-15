import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AutopilotError } from './errors.mjs';
import { normalizeStageId } from './roadmap-resolver.mjs';

export const ACCEPTED_STATE_AUTHORITY_SCHEMA_VERSION = '1.0.0';

function fail(code, message, details = {}) {
  throw new AutopilotError(code, message, details);
}

export function parseCanonicalAcceptedState(content) {
  if (typeof content !== 'string') fail('ERR_AUTOPILOT_ACCEPTED_STATE_AUTHORITY', 'Canonical roadmap is unreadable.');
  const start = content.indexOf('## 4. Current Product & Infrastructure State');
  const end = content.indexOf('## 5. Canonical Roadmap Invariants', start + 1);
  if (start < 0) return null;
  if (end < 0 || end <= start) fail('ERR_AUTOPILOT_ACCEPTED_STATE_AUTHORITY', 'Canonical current-state section is malformed or ambiguous.');
  const section = content.slice(start, end);
  const records = [];
  const pattern = /^\* \*\*(TRACE-\d+[A-Z]):\*\* `LOCKED_PASS`[^\r\n]*\r?\n\s+- Accepted Milestone Commit: `([0-9a-f]{7,40})`/gmu;
  for (const match of section.matchAll(pattern)) {
    records.push({ stage: normalizeStageId(match[1]), acceptedCommit: match[2] });
  }
  if (records.length > 1) fail('ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT', 'Canonical current-state section contains multiple accepted stage records.');
  return records[0] || null;
}

function git(spawn, repositoryRoot, args) {
  return spawn('git', ['-c', 'core.quotePath=false', '-C', repositoryRoot, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10_000, shell: false
  });
}

export function resolveAuthoritativeAcceptedState({ repositoryRoot, roadmap, memoryKernel, spawn = spawnSync } = {}) {
  const canonicalPath = join(repositoryRoot, 'docs', 'TRACE-000-100-CANONICAL.md');
  if (!existsSync(canonicalPath)) return null;
  const canonical = parseCanonicalAcceptedState(readFileSync(canonicalPath, 'utf8'));
  if (!canonical) return null;

  const canonicalIndex = roadmap.findIndex((entry) => entry.id === canonical.stage);
  if (canonicalIndex < 0) fail('ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT', 'Canonical accepted stage is absent from the parsed roadmap.');

  let memory;
  try {
    memory = memoryKernel.loadState({ initialize: false });
  } catch (error) {
    fail('ERR_AUTOPILOT_ACCEPTED_STATE_AUTHORITY', 'Canonical acceptance exists but durable MemoryKernel authority is missing.', { cause: error.code || error.message });
  }
  const acceptedHead = memory.acceptedHead;
  const checkpoint = memory.lastSuccessfulCheckpoint;
  const memoryStage = normalizeStageId(memory.currentMilestone);
  if (memory.status !== 'COMPLETED' || memoryStage !== canonical.stage
    || !/^[0-9a-f]{40}$/u.test(acceptedHead || '') || checkpoint !== acceptedHead) {
    fail('ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT', 'Canonical and durable accepted-state authorities do not agree.');
  }

  const resolved = git(spawn, repositoryRoot, ['rev-parse', '--verify', `${canonical.acceptedCommit}^{commit}`]);
  const resolvedHead = resolved.status === 0 ? String(resolved.stdout || '').trim() : null;
  if (resolvedHead !== acceptedHead) fail('ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT', 'Canonical accepted commit does not match durable accepted HEAD.');

  const current = git(spawn, repositoryRoot, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const currentHead = current.status === 0 ? String(current.stdout || '').trim() : null;
  if (!/^[0-9a-f]{40}$/u.test(currentHead || '')) fail('ERR_AUTOPILOT_ACCEPTED_STATE_AUTHORITY', 'Current Git HEAD cannot be established.');
  const ancestry = git(spawn, repositoryRoot, ['merge-base', '--is-ancestor', acceptedHead, currentHead]);
  if (ancestry.status !== 0) fail('ERR_AUTOPILOT_ACCEPTED_STATE_STALE', 'Accepted HEAD is not an ancestor of current HEAD.');

  return Object.freeze({
    schemaVersion: ACCEPTED_STATE_AUTHORITY_SCHEMA_VERSION,
    stage: canonical.stage,
    milestone: canonical.stage.replace(/[A-Z]$/u, ''),
    acceptedHead,
    checkpoint,
    currentHead,
    canonicalRoadmap: 'docs/TRACE-000-100-CANONICAL.md',
    durableState: '.trace-autopilot/memory/state.json',
    gitAncestryVerified: true
  });
}
