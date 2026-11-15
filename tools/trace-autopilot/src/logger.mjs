import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createRunLayout(stateDirectory, kind, now = new Date()) {
  const timestamp = now.toISOString().replace(/[:.]/gu, '-');
  const runId = `${timestamp}-${randomUUID()}`;
  const runsDirectory = join(stateDirectory, 'runs');
  const directory = join(runsDirectory, runId);
  mkdirSync(runsDirectory, { recursive: true });
  mkdirSync(directory, { recursive: false });
  return {
    runId,
    kind,
    directory,
    eventsPath: join(directory, 'events.jsonl'),
    stdoutPath: join(directory, 'stdout.log'),
    stderrPath: join(directory, 'stderr.log')
  };
}

export function appendRunEvent(layout, level, event, data = {}) {
  const record = {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    runId: layout.runId,
    kind: layout.kind,
    level,
    event,
    data
  };
  if (layout?.eventsPath) {
    appendFileSync(layout.eventsPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', flag: 'a' });
  }
  return record;
}
