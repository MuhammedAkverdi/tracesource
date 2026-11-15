import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import os from 'node:os';

const root = resolve(import.meta.dirname, '..', '..');
const zipPath = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT.zip');

function filesUnder(directory) {
  const result = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else result.push(full);
    }
  };
  visit(directory);
  return result;
}

test('FINDING-001 clean-room portability: self-contained runtime resolution outside monorepo', () => {
  // 1. Build the portable ZIP
  execFileSync(process.execPath, ['scripts/build-real-bank-pilot.mjs'], {
    cwd: root,
    windowsHide: true,
    stdio: 'pipe'
  });
  assert.ok(existsSync(zipPath), 'Portable ZIP must exist');

  // 2. Extract outside repository in isolated temp directory
  const cleanRoomDir = join(os.tmpdir(), `trace-cleanroom-portability-${Date.now()}`);
  mkdirSync(cleanRoomDir, { recursive: true });

  try {
    execFileSync('tar', ['-xf', zipPath, '-C', cleanRoomDir], { windowsHide: true });

    // 3. Ensure 0 external symlinks or junctions exist in the extracted package
    const allExtracted = filesUnder(cleanRoomDir);
    assert.ok(allExtracted.length > 50, 'Package contains extracted files');
    for (const file of allExtracted) {
      const stat = lstatSync(file);
      assert.equal(stat.isSymbolicLink(), false, `No symlinks allowed: ${file}`);
    }

    // 4. Verify node_modules/evidence-model exists as real files
    const evidenceModelPkg = join(cleanRoomDir, 'node_modules', 'evidence-model', 'package.json');
    assert.ok(existsSync(evidenceModelPkg), 'node_modules/evidence-model/package.json must exist in clean-room');

    // 5. Test package integrity verification succeeds in clean-room
    const verifyScript = join(cleanRoomDir, 'pilot', 'runtime', 'verify-integrity.mjs');
    execFileSync(process.execPath, [verifyScript], {
      cwd: cleanRoomDir,
      env: { ...process.env, NODE_PATH: '' },
      windowsHide: true,
      stdio: 'pipe'
    });

    // 6. Invoke actual packaged runtime path with cleared NODE_PATH
    const testScript = 'import "./packages/language-adapter-sdk/src/index.js"; console.log("CLEANROOM_OK");';
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', testScript], {
      cwd: cleanRoomDir,
      env: { ...process.env, NODE_PATH: '' },
      windowsHide: true,
      encoding: 'utf8',
      stdio: 'pipe'
    });
    assert.ok(output.includes('CLEANROOM_OK'), 'language-adapter-sdk must resolve evidence-model without ERR_MODULE_NOT_FOUND');

    // 7. Invoke pilot-cli help/execution path
    const cliScript = join(cleanRoomDir, 'pilot', 'runtime', 'pilot-cli.mjs');
    try {
      execFileSync(process.execPath, [cliScript], {
        cwd: cleanRoomDir,
        env: { ...process.env, NODE_PATH: '' },
        windowsHide: true,
        encoding: 'utf8',
        stdio: 'pipe'
      });
    } catch (err) {
      assert.doesNotMatch(err.stderr || err.message, /ERR_MODULE_NOT_FOUND/u, 'pilot-cli must not fail module resolution');
    }

    // 8. Verify VERSION.json has 0 references to user home or host paths
    const versionJson = readFileSync(join(cleanRoomDir, 'VERSION.json'), 'utf8');
    assert.doesNotMatch(versionJson, /C:\\Users\\|\/Users\//iu, 'VERSION.json must not leak host paths');

  } finally {
    rmSync(cleanRoomDir, { recursive: true, force: true });
  }
});
