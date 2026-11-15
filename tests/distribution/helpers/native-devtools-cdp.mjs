const DEVTOOLS_URL_PREFIX = 'devtools://devtools/bundled/devtools_app.html';

export class NativeDevToolsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NativeDevToolsError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new NativeDevToolsError(code, message);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function waitForDebuggerTargets(debuggingPort, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;
  const endpoint = `http://127.0.0.1:${debuggingPort}/json/list`;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        const targets = await response.json();
        if (Array.isArray(targets)) return targets;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }

  fail(
    'ERR_NATIVE_DEVTOOLS_DISCOVERY',
    `Chromium debugger targets were not available on loopback.${lastError ? ` ${lastError.message}` : ''}`
  );
}

export async function waitForTarget(debuggingPort, predicate, options = {}) {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const targets = await waitForDebuggerTargets(debuggingPort, {
      timeoutMs: Math.min(2_000, Math.max(1, deadline - Date.now()))
    });
    const target = targets.find(predicate);
    if (target) {
      if (typeof target.webSocketDebuggerUrl !== 'string') {
        fail('ERR_NATIVE_DEVTOOLS_TARGET', 'Matched Chromium target has no debugger WebSocket URL.');
      }
      return target;
    }
    await delay(100);
  }

  fail('ERR_NATIVE_DEVTOOLS_TARGET', 'Required Chromium debugger target was not discovered.');
}

export function isNativeDevToolsTarget(target) {
  return target?.type === 'page' && typeof target.url === 'string' && target.url.startsWith(DEVTOOLS_URL_PREFIX);
}

export function isReleasedPanelTarget(target, extensionId) {
  return target?.type === 'iframe'
    && target.url === `chrome-extension://${extensionId}/panel.html`;
}

export class CdpWebSocket {
  #socket;
  #nextId = 1;
  #pending = new Map();

  static async connect(webSocketDebuggerUrl, options = {}) {
    if (!/^ws:\/\/127\.0\.0\.1:/u.test(webSocketDebuggerUrl)) {
      fail('ERR_NATIVE_DEVTOOLS_WEBSOCKET', 'Debugger WebSocket must be bound to IPv4 loopback.');
    }

    const timeoutMs = options.timeoutMs ?? 10_000;
    const socket = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Debugger WebSocket connection timed out.')), timeoutMs);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Debugger WebSocket connection failed.'));
      }, { once: true });
    }).catch((error) => fail('ERR_NATIVE_DEVTOOLS_WEBSOCKET', error.message));

    return new CdpWebSocket(socket);
  }

  constructor(socket) {
    this.#socket = socket;
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!message.id) return;
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message || 'CDP command failed.'));
      else pending.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const pending of this.#pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Debugger WebSocket closed.'));
      }
      this.#pending.clear();
    });
  }

  async send(method, params = {}, options = {}) {
    if (this.#socket.readyState !== WebSocket.OPEN) {
      fail('ERR_NATIVE_DEVTOOLS_WEBSOCKET', 'Debugger WebSocket is not open.');
    }
    const id = this.#nextId++;
    const timeoutMs = options.timeoutMs ?? 10_000;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
    });
    this.#socket.send(JSON.stringify({ id, method, params }));
    return result.catch((error) => fail('ERR_NATIVE_DEVTOOLS_CDP', error.message));
  }

  async evaluate(expression, options = {}) {
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: options.awaitPromise ?? true,
      returnByValue: options.returnByValue ?? true,
      userGesture: true
    }, options);
    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description
        || response.exceptionDetails.text
        || 'Runtime evaluation failed.';
      fail('ERR_NATIVE_DEVTOOLS_EVALUATION', detail);
    }
    return response.result?.value;
  }

  close() {
    if (this.#socket.readyState === WebSocket.OPEN || this.#socket.readyState === WebSocket.CONNECTING) {
      this.#socket.close();
    }
  }
}

export async function discoverExtensionPanelKey(frontendCdp, extensionId, title = 'TRACE', options = {}) {
  if (!/^[a-p]{32}$/u.test(extensionId) || typeof title !== 'string' || title.length === 0) {
    fail('ERR_NATIVE_DEVTOOLS_PANEL_KEY', 'Panel discovery requires an exact extension ID and non-empty title.');
  }

  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;
  const expectedKey = `chrome-extension://${extensionId}${title.replace(/\s/gu, '')}`;
  let panels;
  while (Date.now() < deadline) {
    panels = await frontendCdp.evaluate(`(() => {
    const registry = globalThis.UI?.panels;
    return {
      panelKeys: registry && typeof registry === 'object'
        ? Object.getOwnPropertyNames(registry).sort()
        : []
    };
  })()`);

    const matches = panels?.panelKeys?.filter((panelKey) => panelKey === expectedKey) ?? [];
    if (matches.length === 1) return matches[0];
    await delay(100);
  }
  fail(
    'ERR_NATIVE_DEVTOOLS_PANEL_KEY',
    `Expected the released ${title} panel registry key. Observed: ${JSON.stringify(panels)}`
  );
}

export async function activateExtensionPanel(frontendCdp, panelKey) {
  const result = await frontendCdp.evaluate(`(async () => {
    if (typeof globalThis.InspectorFrontendAPI?.showPanel !== 'function') {
      return { ok: false, reason: 'NO_SHOW_PANEL_API' };
    }
    await globalThis.InspectorFrontendAPI.showPanel(${JSON.stringify(panelKey)});
    return { ok: true };
  })()`);
  if (result?.ok !== true) {
    fail('ERR_NATIVE_DEVTOOLS_PANEL_ACTIVATION', 'InspectorFrontendAPI.showPanel is unavailable.');
  }
}

export async function proveNativePanelBindings(panelCdp) {
  const proof = await panelCdp.evaluate(`(() => ({
    protocol: location.protocol,
    hasInspectedWindow: typeof chrome?.devtools?.inspectedWindow?.eval === 'function',
    hasSelectionListener: typeof chrome?.devtools?.panels?.elements?.onSelectionChanged?.addListener === 'function',
    inspectedWindowEvalSource: Function.prototype.toString.call(chrome.devtools.inspectedWindow.eval)
  }))()`);
  if (
    proof?.protocol !== 'chrome-extension:'
    || proof.hasInspectedWindow !== true
    || proof.hasSelectionListener !== true
  ) {
    fail(
      'ERR_NATIVE_DEVTOOLS_BINDING',
      `Native chrome.devtools bindings were not proven in the released panel target. Observed: ${JSON.stringify(proof)}`
    );
  }
  return proof;
}

export async function inspectElementThroughNativePanel(panelCdp, selector) {
  const result = await panelCdp.evaluate(`new Promise((resolve) => {
    let completed = false;
    const finish = (value) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      resolve(value);
    };
    const listener = () => {
      chrome.devtools.inspectedWindow.eval(
        '$0 === document.querySelector(' + ${JSON.stringify(JSON.stringify(selector))} + ')',
        (isSelected, exceptionInfo) => finish({
          eventFired: true,
          isSelected: isSelected === true,
          exception: Boolean(exceptionInfo?.isException)
        })
      );
    };
    chrome.devtools.panels.elements.onSelectionChanged.addListener(listener);
    const timer = setTimeout(() => finish({ eventFired: false, isSelected: false, timeout: true }), 10000);
    chrome.devtools.inspectedWindow.eval(
      'inspect(document.querySelector(' + ${JSON.stringify(JSON.stringify(selector))} + '))',
      (_value, exceptionInfo) => {
        if (exceptionInfo?.isException) finish({ eventFired: false, isSelected: false, exception: true });
      }
    );
  })`, { timeoutMs: 15_000 });

  if (result?.eventFired !== true || result.isSelected !== true || result.exception === true) {
    fail('ERR_NATIVE_DEVTOOLS_SELECTION', 'Native inspect() did not select the requested element as DevTools $0.');
  }
  return result;
}
