import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, openSync, closeSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { recomputeUiSourceSet } from '../../pilot/runtime/ui-source-verifier.mjs';

test('UI_SOURCE native document bytes, loader, drift, encoding, URI ambiguity and recovery', () => {
  const task = resolve('.trace/uisrc-a');
  mkdirSync(task, { recursive: true });
  const bytes = Buffer.from('<!DOCTYPE html><html><head></head><body><button id="target"></button></body></html>');
  const sourcePath = 'Web/wwwroot/qualified.html';
  const manifest = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: '5'.repeat(64), repositories: [{ repositoryId: 'bank-web',
    files: [{ relativePath: sourcePath, size: bytes.length, contentSha256: createHash('sha256').update(bytes).digest('hex') }] }] };
  const response = recomputeUiSourceSet({ repositories: [{ repoId: 'bank-web', root: 'synthetic-only' }] }, manifest, () => bytes);
  const setPath = resolve(task, 'native-source-set.json');
  writeFileSync(setPath, response.body);
  const executable = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || (existsSync('dist/browser/publish/TRACE_BROWSER.exe')
    ? 'dist/browser/publish/TRACE_BROWSER.exe' : 'pilot/browser/src/TraceBrowser/bin/Release/net9.0-windows/win-x64/TRACE_BROWSER.exe'));
  const logPath = resolve(task, 'native-source.log');
  const descriptor = openSync(logPath, 'w');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^TRACE_.*(?:FOCUS|TRACE_UI_SOURCE_NATIVE_SET_PATH)$/u.test(key)) delete env[key];
  try {
    execFileSync(executable, ['--self-test'], { windowsHide: true, timeout: 180000, stdio: ['ignore', descriptor, descriptor], env: {
      ...env, TRACE_UI_SOURCE_WEBVIEW_FOCUS: '1', TRACE_UI_SOURCE_NATIVE_SET_PATH: setPath
    } });
  } finally { closeSync(descriptor); }
  const log = readFileSync(logPath, 'utf8');
  assert.match(log, /FAILED=0/u);
  assert.match(log, /SELF_TEST_PASS/u);
  assert.match(log, /PASS\s+direct uncompressed UTF8 HTML source verdict/u);
  assert.match(log, /PASS\s+new document restores narrow source authority source verdict/u);
});
