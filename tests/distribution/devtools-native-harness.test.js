import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { buildTraceOperatorRelease } from '../../scripts/trace-operator-release.mjs';
import {
  CdpWebSocket,
  activateExtensionPanel,
  discoverExtensionPanelKey,
  inspectElementThroughNativePanel,
  isNativeDevToolsTarget,
  isReleasedPanelTarget,
  proveNativePanelBindings,
  waitForTarget
} from './helpers/native-devtools-cdp.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(resolve('apps/demo-frontend/node_modules/@playwright/test'));
const traceRoot = resolve('.');
const fixtureFiles = [
  'distribution/operator-artifacts.json',
  'apps/devtools-extension/package.json',
  'apps/devtools-extension/vite.config.js',
  'apps/devtools-extension/manifest.json',
  'apps/devtools-extension/background.js',
  'apps/devtools-extension/devtools.html',
  'apps/devtools-extension/devtools.js',
  'apps/devtools-extension/panel.html',
  'apps/devtools-extension/panel.js',
  'apps/devtools-extension/panel.css',
  'packages/evidence-model/package.json',
  'packages/evidence-model/src/index.js',
  'packages/evidence-model/src/language-neutral-ir.js',
  'packages/evidence-model/src/provenance.js',
  'apps/trace-server/Dockerfile',
  'apps/trace-server/package.json',
  'apps/trace-server/src/index.js'
];

function write(root, relativePath, contents) {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, 'utf8');
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function makeOwnedTemp(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  return { root, prefix };
}

function removeOwnedTemp(fixture) {
  if (!fixture || !existsSync(fixture.root)) return;
  const canonicalRoot = realpathSync(fixture.root);
  assert.equal(dirname(canonicalRoot).toLocaleLowerCase('en-US'), realpathSync(tmpdir()).toLocaleLowerCase('en-US'));
  assert.ok(basename(canonicalRoot).startsWith(fixture.prefix));
  rmSync(canonicalRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

test('TRACE-016A panel discovery rejects a same-title panel from another extension', async () => {
  const extensionId = 'a'.repeat(32);
  let evaluations = 0;
  const frontendCdp = {
    async evaluate() {
      evaluations += 1;
      return { panelKeys: ['elements', `chrome-extension://${'b'.repeat(32)}TRACE`] };
    }
  };

  await assert.rejects(
    discoverExtensionPanelKey(frontendCdp, extensionId, 'TRACE', { timeoutMs: 5 }),
    (error) => error?.code === 'ERR_NATIVE_DEVTOOLS_PANEL_KEY'
  );
  assert.equal(evaluations, 1);
});

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolvePort(address.port));
    });
  });
}

test('TRACE-016A automates released native DevTools panel activation and Elements selection', async (t) => {
  const source = makeOwnedTemp('TRACE 016A source ');
  const release = makeOwnedTemp('TRACE 016A release ');
  const extension = makeOwnedTemp('TRACE 016A extension ');
  const profile = makeOwnedTemp('TRACE 016A profile ');
  let context;
  let httpServer;
  const cdps = [];

  t.after(async () => {
    for (const cdp of cdps) cdp.close();
    if (context) await context.close().catch(() => {});
    if (httpServer) await new Promise((resolveClose) => httpServer.close(resolveClose));
    removeOwnedTemp(profile);
    removeOwnedTemp(extension);
    removeOwnedTemp(release);
    removeOwnedTemp(source);
  });

  for (const relativePath of fixtureFiles) {
    const destination = join(source.root, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(traceRoot, relativePath), destination);
  }
  const nodeModules = join(traceRoot, 'apps', 'devtools-extension', 'node_modules');
  if (existsSync(nodeModules)) {
    cpSync(nodeModules, join(source.root, 'apps', 'devtools-extension', 'node_modules'), { recursive: true });
  }
  write(source.root, '.gitignore', 'node_modules/\ndist/\nrelease/\n');
  git(source.root, ['init']);
  git(source.root, ['config', 'user.name', 'TRACE 016A Acceptance']);
  git(source.root, ['config', 'user.email', 'trace-016a@trace.invalid']);
  git(source.root, ['add', '.']);
  git(source.root, ['commit', '-m', 'Create clean TRACE-016A release source']);

  const releaseDirectory = join(release.root, 'release');
  const manifest = buildTraceOperatorRelease({ repositoryRoot: source.root, outputDirectory: releaseDirectory });
  const artifact = manifest.artifacts.find((item) => item.name === 'devtools-extension');
  assert.ok(artifact);
  const zipPath = join(releaseDirectory, artifact.artifactFilename);
  assert.equal(createHash('sha256').update(readFileSync(zipPath)).digest('hex'), artifact.sha256);
  const extract = spawnSync('tar', ['-xf', zipPath, '-C', extension.root], { encoding: 'utf8', windowsHide: true });
  assert.equal(extract.status, 0, extract.stderr);
  assert.ok(!realpathSync(extension.root).toLocaleLowerCase('en-US').startsWith(realpathSync(traceRoot).toLocaleLowerCase('en-US')));

  const appPort = await freePort();
  const debuggingPort = await freePort();
  httpServer = createHttpServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body><dl><dt>User</dt><dd id="user-display">consumer123</dd></dl></body></html>');
  });
  await new Promise((resolveListen) => httpServer.listen(appPort, '127.0.0.1', resolveListen));

  context = await chromium.launchPersistentContext(profile.root, {
    headless: false,
    args: [
      '--auto-open-devtools-for-tabs',
      `--remote-debugging-port=${debuggingPort}`,
      `--disable-extensions-except=${extension.root}`,
      `--load-extension=${extension.root}`
    ]
  });
  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 10_000 });
  const extensionId = worker.url().split('/')[2];
  assert.match(extensionId, /^[a-p]{32}$/u);

  const consumerPage = context.pages().find((page) => !page.url().startsWith('devtools://')) ?? await context.newPage();
  await consumerPage.goto(`http://127.0.0.1:${appPort}/`);
  await consumerPage.locator('#user-display', { hasText: 'consumer123' }).waitFor();

  const frontendTarget = await waitForTarget(debuggingPort, isNativeDevToolsTarget, { timeoutMs: 20_000 });
  const frontendCdp = await CdpWebSocket.connect(frontendTarget.webSocketDebuggerUrl);
  cdps.push(frontendCdp);
  await frontendCdp.send('Runtime.enable');
  const panelKey = await discoverExtensionPanelKey(frontendCdp, extensionId, 'TRACE');
  await activateExtensionPanel(frontendCdp, panelKey);

  const panelTarget = await waitForTarget(
    debuggingPort,
    (target) => isReleasedPanelTarget(target, extensionId),
    { timeoutMs: 15_000 }
  );
  const panelCdp = await CdpWebSocket.connect(panelTarget.webSocketDebuggerUrl);
  cdps.push(panelCdp);
  await panelCdp.send('Runtime.enable');

  const bindingProof = await proveNativePanelBindings(panelCdp);
  assert.equal(bindingProof.hasInspectedWindow, true);
  assert.equal(bindingProof.hasSelectionListener, true);
  const selectionProof = await inspectElementThroughNativePanel(panelCdp, '#user-display');
  assert.deepEqual(selectionProof, { eventFired: true, isSelected: true, exception: false });
});
