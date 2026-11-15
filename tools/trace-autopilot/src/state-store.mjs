import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { createInitialState, migrateState, validateState } from './state-machine.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';

export class StateStore {
  constructor(stateDirectory, { memoryKernel = null } = {}) {
    this.stateDirectory = stateDirectory;
    this.statePath = join(stateDirectory, 'state.json');
    this.memoryKernel = memoryKernel || new FileMemoryKernel({ stateDirectory });
  }

  inspect() {
    if (!existsSync(this.statePath)) return { health: 'NOT_INITIALIZED', path: this.statePath };
    try {
      const state = this.load();
      const raw = JSON.parse(readFileSync(this.statePath, 'utf8'));
      return { health: raw.schemaVersion === 2 ? 'HEALTHY' : 'MIGRATION_REQUIRED', path: this.statePath, state };
    } catch (error) {
      return { health: 'CORRUPT', path: this.statePath, error: error.code || 'ERR_AUTOPILOT_STATE_READ' };
    }
  }

  migrate() {
    if (!existsSync(this.statePath)) return { migrated: false, reason: 'NOT_INITIALIZED' };
    const raw = JSON.parse(readFileSync(this.statePath, 'utf8'));
    if (raw.schemaVersion === 2) {
      return { migrated: false, schemaVersion: 2, state: this.load() };
    }
    const migrated = this.load();
    this.save(migrated);
    return { migrated: true, fromVersion: raw.schemaVersion, toVersion: migrated.schemaVersion, state: migrated };
  }

  load({ initialize = false } = {}) {
    if (!existsSync(this.statePath)) {
      if (!initialize) throw new AutopilotError('ERR_AUTOPILOT_STATE_MISSING', 'Autopilot state has not been initialized.');
      return createInitialState();
    }
    try {
      return validateState(migrateState(JSON.parse(readFileSync(this.statePath, 'utf8'))));
    } catch (error) {
      if (error instanceof AutopilotError) throw error;
      throw new AutopilotError('ERR_AUTOPILOT_STATE_READ', 'Autopilot state is unreadable or corrupt.', { cause: error.code });
    }
  }

  save(state) {
    validateState(state);
    mkdirSync(this.stateDirectory, { recursive: true });
    const temporaryPath = join(this.stateDirectory, `state.${process.pid}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const descriptor = openSync(temporaryPath, 'r+');
      try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
      renameSync(temporaryPath, this.statePath);
    } finally {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    }
    this.memoryKernel.persistState(state);
    return state;
  }
}
