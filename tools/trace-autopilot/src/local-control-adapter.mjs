import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { CONTROL_COMMAND_SCHEMA_VERSION } from './control-plane.mjs';

export const DEFAULT_CONTROL_HOST = '127.0.0.1';
export const DEFAULT_CONTROL_PORT = 47635;

export function loadOrCreateLocalControlSecret(stateDirectory) {
  const path = join(stateDirectory, 'control', 'control-secret');
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('base64url'), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const secret = readFileSync(path, 'utf8').trim();
  if (secret.length < 32) throw new AutopilotError('ERR_AUTOPILOT_CONTROL_AUTH', 'Local control secret is invalid.');
  return secret;
}

function isLoopback(address) { return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'; }

export class LocalHttpControlAdapter {
  constructor({ controlPlane, credential, host = DEFAULT_CONTROL_HOST, port = DEFAULT_CONTROL_PORT, maxBodyBytes = 16_384, onShutdown = null } = {}) {
    if (!controlPlane || typeof credential !== 'string') throw new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL', 'controlPlane and credential are required.');
    if (host !== DEFAULT_CONTROL_HOST) throw new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL_BIND', 'TRACE local control may bind only to 127.0.0.1.');
    if (!Number.isInteger(port) || port < 0 || port > 65535 || !Number.isInteger(maxBodyBytes) || maxBodyBytes < 256) throw new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL', 'Local control network configuration is invalid.');
    this.controlPlane = controlPlane; this.credential = credential; this.host = host; this.port = port; this.maxBodyBytes = maxBodyBytes; this.onShutdown = onShutdown; this.server = null;
  }

  async start() {
    if (this.server) return this.address();
    this.server = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json; charset=utf-8');
      if (!isLoopback(request.socket.remoteAddress) || request.method !== 'POST' || !['/v1/command', '/v1/shutdown'].includes(request.url)) { response.statusCode = 404; response.end(JSON.stringify({ error: 'NOT_FOUND' })); return; }
      if (request.url === '/v1/shutdown') {
        try {
          const header = request.headers.authorization;
          const credential = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
          const principal = this.controlPlane.authenticate(credential);
          if (principal.permission !== 'MUTATING') throw new AutopilotError('ERR_AUTOPILOT_CONTROL_FORBIDDEN', 'Mutation permission is required.');
          response.statusCode = 202; response.end(JSON.stringify({ accepted: true }));
          if (this.onShutdown) setImmediate(() => this.onShutdown());
        } catch (error) {
          response.statusCode = error.code === 'ERR_AUTOPILOT_CONTROL_AUTH' ? 401 : 403; response.end(JSON.stringify({ error: error.code || 'ERR_AUTOPILOT_CONTROL' }));
        }
        return;
      }
      let size = 0; const chunks = [];
      request.on('data', (chunk) => {
        size += chunk.length;
        if (size > this.maxBodyBytes) request.destroy(new Error('BODY_TOO_LARGE'));
        else chunks.push(chunk);
      });
      request.on('error', () => { if (!response.headersSent) { response.statusCode = 413; response.end(JSON.stringify({ error: 'INVALID_REQUEST' })); } });
      request.on('end', async () => {
        try {
          const header = request.headers.authorization;
          const credential = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
          const command = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const result = await this.controlPlane.submit(command, { credential });
          response.statusCode = 200; response.end(JSON.stringify(result));
        } catch (error) {
          response.statusCode = error.code === 'ERR_AUTOPILOT_CONTROL_AUTH' ? 401 : error.code === 'ERR_AUTOPILOT_CONTROL_FORBIDDEN' ? 403 : error.code === 'ERR_AUTOPILOT_CONTROL_RATE_LIMIT' ? 429 : 400;
          response.end(JSON.stringify({ error: error.code || 'ERR_AUTOPILOT_CONTROL' }));
        }
      });
    });
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.port, this.host, resolve); });
    return this.address();
  }

  address() { const address = this.server?.address(); return { host: this.host, port: typeof address === 'object' && address ? address.port : this.port }; }
  async stop() { if (!this.server) return; const server = this.server; this.server = null; await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

export function sendLocalControlCommand({ command, credential, host = DEFAULT_CONTROL_HOST, port = DEFAULT_CONTROL_PORT, timeoutMs = 5000 } = {}) {
  if (host !== DEFAULT_CONTROL_HOST) return Promise.reject(new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL_BIND', 'Local client may connect only to 127.0.0.1.'));
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(command);
    const request = httpRequest({ host, port, path: '/v1/command', method: 'POST', timeout: timeoutMs, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), authorization: `Bearer ${credential}` } }, (response) => {
      const chunks = []; response.on('data', (chunk) => chunks.push(chunk)); response.on('end', () => {
        let result; try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL', 'Local control response was invalid.')); }
        if ((response.statusCode || 500) >= 400) return reject(new AutopilotError(result.error || 'ERR_AUTOPILOT_LOCAL_CONTROL', 'Local control command failed.'));
        resolve(result);
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout'))); request.on('error', (error) => reject(new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL', 'Local control request failed.', { cause: error.code || error.message })));
    request.end(body);
  });
}

export function sendLocalShutdown({ credential, host = DEFAULT_CONTROL_HOST, port = DEFAULT_CONTROL_PORT, timeoutMs = 5000 } = {}) {
  if (host !== DEFAULT_CONTROL_HOST) return Promise.reject(new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL_BIND', 'Local client may connect only to 127.0.0.1.'));
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host, port, path: '/v1/shutdown', method: 'POST', timeout: timeoutMs, headers: { authorization: `Bearer ${credential}` } }, (response) => {
      const chunks = []; response.on('data', (chunk) => chunks.push(chunk)); response.on('end', () => {
        let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if ((response.statusCode || 500) >= 400) reject(new AutopilotError(body.error || 'ERR_AUTOPILOT_LOCAL_CONTROL', 'Local daemon shutdown failed.'));
        else resolve(body);
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout'))); request.on('error', (error) => reject(new AutopilotError('ERR_AUTOPILOT_LOCAL_CONTROL', 'Local daemon shutdown request failed.', { cause: error.code || error.message })));
    request.end();
  });
}

export function makeLocalCommand(type, argumentsValue = {}) {
  return { schemaVersion: CONTROL_COMMAND_SCHEMA_VERSION, commandId: `local-${randomUUID()}`, type, arguments: argumentsValue };
}
