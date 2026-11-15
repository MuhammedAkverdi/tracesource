// Existing disposable local runtime only. Application stdout is filtered in memory.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
export const privateDir = join(tmpdir(), 'trace-nopcommerce-e1-private');
export const dotnet = join(process.env.LOCALAPPDATA, 'Microsoft/dotnet/dotnet.exe');
export const runtimeRoot = 'C:/Users/ALİ/Desktop/trace-external/nopCommerce-4.90.8-runtime/src/Presentation/Nop.Web';
export const sourceRoot = 'C:/Users/ALİ/Desktop/trace-external/nopCommerce-4.90.8-source';
export const origin = 'http://127.0.0.1:5088';
export const offline = { ...process.env, GIT_OPTIONAL_LOCKS: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', NuGetAudit: 'false', TRACE_ANALYSIS_CACHE: 'off' };
export async function ready(url, headers = {}, timeoutMs = 60000, child = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw new Error('E1_LOCAL_SERVICE_EXITED');
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(3000) }); if (r.status === 200) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('E1_LOCAL_SERVICE_NOT_READY');
}
export async function startRuntime(eventFile) {
  const child = spawn(dotnet, [join(runtimeRoot, 'bin/Release/net9.0/Nop.Web.dll'), '--urls', origin], {
    cwd: runtimeRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...offline, ASPNETCORE_ENVIRONMENT: 'Development', Logging__Console__FormatterName: 'json',
      Logging__Console__FormatterOptions__IncludeScopes: 'true', Logging__LogLevel__Default: 'Warning',
      Logging__LogLevel__Microsoft_AspNetCore_Hosting_Diagnostics: 'Information',
      'Logging__LogLevel__Microsoft.AspNetCore.Hosting.Diagnostics': 'Information',
      'Logging__LogLevel__Microsoft.AspNetCore.Routing.EndpointMiddleware': 'Information' }
  });
  let pending = '';
  child.stdout.on('data', chunk => {
    pending += chunk.toString('utf8'); const lines = pending.split(/\r?\n/u); pending = lines.pop();
    for (const line of lines) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      const state = e.State ?? {}; const scopes = e.Scopes ?? [];
      const requestId = scopes.find(s => typeof s.RequestId === 'string')?.RequestId;
      if (!requestId || !/^[A-Z0-9:]{1,80}$/iu.test(requestId)) continue;
      const row = { requestId, eventId: e.EventId, at: Date.now() };
      if (e.Category === 'Microsoft.AspNetCore.Hosting.Diagnostics') {
        if (typeof state.Method === 'string' && /^[A-Z]{1,12}$/u.test(state.Method)) row.method = state.Method;
        // Query and user values never leave the logger. Routes here are sanitized again by metrics.
        if (typeof state.Path === 'string') {
          const path = state.Path.split('?')[0];
          row.pathId = createHash('sha256').update(path).digest('hex');
          row.path = /^\/r2marker-(start|end)-(G\d\d|A\d\d|SETUP_[A-Z_]+)$/u.test(path) ? path
            : path.split('/').map(s => /^\d+$/u.test(s) ? '{n}' : /^(?:|admin|product|category|customer|order|search|login|logout|cart|wishlist|compareproducts|checkout|onepagecheckout|register|subscribenewsletter|shoppingcart|addproducttocart|catalog|removeproduct|updatecart|products|list|create|edit|opcsavebilling|opcsaveshippingmethod|opcsavepaymentmethod|productdetails_attributechange)$/iu.test(s) ? s : '{segment}').join('/');
        }
        if (Number.isInteger(state.StatusCode)) row.status = state.StatusCode;
      } else if (e.Category === 'Microsoft.AspNetCore.Routing.EndpointMiddleware') {
        const name = state.EndpointName;
        if (typeof name === 'string' && /^[A-Za-z0-9_.+ ()]+$/u.test(name)) row.endpoint = name;
      } else continue;
      // Avoid dynamic route values and PII: only route shapes known from the pinned source are retained.
      if (row.path && !/^\/(?:r2marker-(?:start|end)-(?:G\d\d|A\d\d|SETUP_[A-Z_]+)|[A-Za-z0-9_{}\/-]*)$/u.test(row.path)) delete row.path;
      appendFileSync(eventFile, JSON.stringify(row) + '\n');
    }
  });
  child.stderr.on('data', () => {});
  try { await ready(origin + '/'); }
  catch (error) { await stopChild(child); throw error; }
  return child;
}
export function loadPrivate() { return JSON.parse(readFileSync(join(privateDir, 'private.json'), 'utf8')); }
// A reversible setting on the task-owned disposable DB enables payment choice
// if checkout reaches it; a missing shipping method still blocks G38.
// Credentials, database identity and SQL output remain private and never reach logs.
export function preparePaymentSelection() {
  const local = loadPrivate();
  const sql = text => {
    try { return execFileSync('docker', ['exec', '-i', 'trace-nopcommerce-e1-db', 'psql', '-U', local.dbUser, '-d', local.dbName,
      '-tA', '-v', 'ON_ERROR_STOP=1'], { input: text, env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000 }).trim(); }
    catch { throw new Error('E1_PAYMENT_SELECTION_SETUP_FAILED'); }
  };
  const previous = sql('SELECT "Value" FROM "Setting" WHERE lower("Name") = \'paymentsettings.bypasspaymentmethodselectionifonlyone\';');
  if (!/^(True|False)$/iu.test(previous)) throw new Error('E1_PAYMENT_SELECTION_SETTING_UNKNOWN');
  sql('UPDATE "Setting" SET "Value" = \'False\' WHERE lower("Name") = \'paymentsettings.bypasspaymentmethodselectionifonlyone\';');
  return () => sql('UPDATE "Setting" SET "Value" = \'' + previous + '\' WHERE lower("Name") = \'paymentsettings.bypasspaymentmethodselectionifonlyone\';');
}
// The disposable demo store disables product zoom; G25/G26 require its ordinary
// thumbnail links. Restore the exact boolean after the run.
export function prepareGalleryZoom() {
  const local = loadPrivate();
  const sql = text => {
    try { return execFileSync('docker', ['exec', '-i', 'trace-nopcommerce-e1-db', 'psql', '-U', local.dbUser, '-d', local.dbName,
      '-tA', '-v', 'ON_ERROR_STOP=1'], { input: text, env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000 }).trim(); }
    catch { throw new Error('E1_GALLERY_ZOOM_SETUP_FAILED'); }
  };
  const previous = sql('SELECT "Value" FROM "Setting" WHERE lower("Name") = \'mediasettings.defaultpicturezoomenabled\';');
  if (!/^(True|False)$/iu.test(previous)) throw new Error('E1_GALLERY_ZOOM_SETTING_UNKNOWN');
  sql('UPDATE "Setting" SET "Value" = \'True\' WHERE lower("Name") = \'mediasettings.defaultpicturezoomenabled\';');
  return () => sql('UPDATE "Setting" SET "Value" = \'' + previous + '\' WHERE lower("Name") = \'mediasettings.defaultpicturezoomenabled\';');
}
export function prepareShippingSelection() {
  const local = loadPrivate();
  const sql = text => {
    try { return execFileSync('docker', ['exec', '-i', 'trace-nopcommerce-e1-db', 'psql', '-U', local.dbUser, '-d', local.dbName,
      '-tA', '-v', 'ON_ERROR_STOP=1'], { input: text, env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000 }).trim(); }
    catch { throw new Error('E1_SHIPPING_SELECTION_SETUP_FAILED'); }
  };
  const previous = sql('SELECT "Value" FROM "Setting" WHERE lower("Name") = \'shippingsettings.bypassshippingmethodselectionifonlyone\';');
  if (!/^(True|False)$/iu.test(previous)) throw new Error('E1_SHIPPING_SELECTION_SETTING_UNKNOWN');
  sql('UPDATE "Setting" SET "Value" = \'False\' WHERE lower("Name") = \'shippingsettings.bypassshippingmethodselectionifonlyone\';');
  return () => sql('UPDATE "Setting" SET "Value" = \'' + previous + '\' WHERE lower("Name") = \'shippingsettings.bypassshippingmethodselectionifonlyone\';');
}
export async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise(r => child.once('exit', r)); child.kill();
  await Promise.race([ended, new Promise(r => setTimeout(r, 5000))]);
}
