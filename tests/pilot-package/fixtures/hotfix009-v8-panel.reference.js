import { resolveTrace } from '../../packages/evidence-model/src/index.js';

let currentSelection = null;
let currentTraceId = null;
let nextInteractionTimer = null;
let nextInteractionTimeoutTimer = null;
let nextInteractionNonce = 0;

export function renderStatus(level, reason) {
  const statusEl = document.getElementById('header-status');
  statusEl.textContent = level;
  statusEl.className = 'status ' + level.toLowerCase().replace('_', '-');
  
  if (reason) {
    statusEl.title = reason;
  } else {
    statusEl.removeAttribute('title');
  }
}

function renderMessage(msg) {
  document.getElementById('graph').classList.add('hidden');
  document.getElementById('meta').classList.add('hidden');
  const msgEl = document.getElementById('message');
  msgEl.textContent = msg;
  msgEl.classList.remove('hidden');
}

function handleContextInvalidated() {
  stopNextInteractionPolling();
  renderStatus('EXTENSION_RELOAD_REQUIRED', '');
  renderMessage('TRACE extension context invalidated. Close and reopen DevTools.');
}

function stopNextInteractionPolling() {
  if (nextInteractionTimer !== null) {
    clearInterval(nextInteractionTimer);
    nextInteractionTimer = null;
  }
  if (nextInteractionTimeoutTimer !== null) {
    clearTimeout(nextInteractionTimeoutTimer);
    nextInteractionTimeoutTimer = null;
  }
}

function setNextInteractionButton(armed) {
  const button = document.getElementById('next-interaction-btn');
  if (!button) return;
  button.classList.toggle('armed', armed);
  button.textContent = armed ? 'CANCEL NEXT INTERACTION' : 'TRACE NEXT INTERACTION';
}

export function nextInteractionInstallExpression(nonce) {
  return `(() => {
    try {
      if (typeof window !== 'undefined' && window.top && window.top !== window) {
        return JSON.stringify({ status: 'UNSUPPORTED_FRAME_CONTEXT' });
      }
      const previous = window.__traceNextInteractionListener;
      if (previous) document.removeEventListener('click', previous, true);
      const docId = document.__traceDocId || (document.__traceDocId = 'doc-' + Math.random().toString(36).slice(2));
      const state = { nonce: ${JSON.stringify(nonce)}, status: 'ARMED', docId, result: null };
      const listener = (event) => {
        document.removeEventListener('click', listener, true);
        window.__traceNextInteractionListener = null;
        if (event.target && event.target.ownerDocument && event.target.ownerDocument !== document) {
          state.status = 'FRAME_REJECTED';
          state.result = { error: 'UNSUPPORTED_FRAME_CONTEXT' };
          return;
        }
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
        const clicked = path.find(item => item instanceof Element) || null;
        if (clicked && clicked.ownerDocument && clicked.ownerDocument !== document) {
          state.status = 'FRAME_REJECTED';
          state.result = { error: 'UNSUPPORTED_FRAME_CONTEXT' };
          return;
        }
        const traceable = clicked && typeof clicked.closest === 'function'
          ? (clicked.closest('[data-trace-id]') || clicked)
          : clicked;
        const traceId = traceable && typeof traceable.getAttribute === 'function'
          ? traceable.getAttribute('data-trace-id')
          : null;
        state.status = 'CAPTURED';
        state.result = {
          tag: traceable && traceable.tagName ? traceable.tagName.toLowerCase() : null,
          traceId: typeof traceId === 'string' ? traceId : null
        };
      };
      window.__traceNextInteractionState = state;
      window.__traceNextInteractionListener = listener;
      document.addEventListener('click', listener, true);
      return JSON.stringify({ status: 'ARMED', nonce: state.nonce, docId });
    } catch (_) {
      return JSON.stringify({ status: 'FAILED' });
    }
  })()`;
}

function nextInteractionPollExpression(nonce) {
  return `(() => {
    const state = window.__traceNextInteractionState;
    if (!state || state.nonce !== ${JSON.stringify(nonce)}) return JSON.stringify({ status: 'MISSING' });
    if (state.docId && document.__traceDocId && state.docId !== document.__traceDocId) {
      delete window.__traceNextInteractionState;
      delete window.__traceNextInteractionListener;
      return JSON.stringify({ status: 'FRAME_REJECTED', error: 'DOCUMENT_INSTANCE_MISMATCH' });
    }
    if (state.status === 'FRAME_REJECTED') {
      const res = state.result;
      delete window.__traceNextInteractionState;
      delete window.__traceNextInteractionListener;
      return JSON.stringify({ status: 'FRAME_REJECTED', error: res?.error || 'UNSUPPORTED_FRAME_CONTEXT' });
    }
    if (state.status !== 'CAPTURED') return JSON.stringify({ status: state.status });
    const result = state.result;
    delete window.__traceNextInteractionState;
    delete window.__traceNextInteractionListener;
    return JSON.stringify({ status: 'CAPTURED', result });
  })()`;
}

function cancelNextInteraction() {
  stopNextInteractionPolling();
  setNextInteractionButton(false);
  try {
    chrome.devtools.inspectedWindow.eval(`(() => {
      const listener = window.__traceNextInteractionListener;
      if (listener) document.removeEventListener('click', listener, true);
      delete window.__traceNextInteractionListener;
      delete window.__traceNextInteractionState;
      return true;
    })()`);
  } catch {}
}

export function armNextInteraction() {
  if (nextInteractionTimer !== null) {
    cancelNextInteraction();
    renderStatus('NO_SELECTION', '');
    renderMessage('Next interaction cancelled. Elements $0 selection remains available.');
    return;
  }
  const nonce = `trace-next-${++nextInteractionNonce}`;
  chrome.devtools.inspectedWindow.eval(nextInteractionInstallExpression(nonce), (valueStr, isException) => {
    if (isException || !valueStr) {
      renderStatus('TRACE_STOPPED', 'NEXT_INTERACTION_INSTALL_FAILED');
      renderMessage('Unable to arm the inspected page.');
      return;
    }
    let parsed;
    try { parsed = JSON.parse(valueStr); } catch {}
    if (parsed?.status === 'UNSUPPORTED_FRAME_CONTEXT') {
      renderStatus('TRACE_STOPPED', 'UNSUPPORTED_FRAME_CONTEXT');
      renderMessage('TRACE_STOPPED / UNSUPPORTED_FRAME_CONTEXT');
      return;
    }
    setNextInteractionButton(true);
    renderStatus('ARMED', '');
    renderMessage('Perform one real click in the inspected application.');

    nextInteractionTimeoutTimer = setTimeout(() => {
      cancelNextInteraction();
      renderStatus('TRACE_STOPPED', 'NEXT_INTERACTION_TIMEOUT');
      renderMessage('TRACE_STOPPED / NEXT_INTERACTION_TIMEOUT');
    }, 30000);

    nextInteractionTimer = setInterval(() => {
      chrome.devtools.inspectedWindow.eval(nextInteractionPollExpression(nonce), (resultString, pollException) => {
        if (pollException || !resultString) return;
        let state;
        try { state = JSON.parse(resultString); } catch { return; }
        if (state.status === 'FRAME_REJECTED') {
          stopNextInteractionPolling();
          setNextInteractionButton(false);
          renderStatus('TRACE_STOPPED', state.error || 'UNSUPPORTED_FRAME_CONTEXT');
          renderMessage('TRACE_STOPPED / ' + (state.error || 'UNSUPPORTED_FRAME_CONTEXT'));
          return;
        }
        if (state.status !== 'CAPTURED') return;
        stopNextInteractionPolling();
        setNextInteractionButton(false);
        currentSelection = { tagName: state.result?.tag || 'unknown' };
        currentTraceId = state.result?.traceId ?? null;
        if (!currentTraceId) {
          renderStatus('TRACE_STOPPED', 'NO_TRACE_ID');
          renderMessage('TRACE_STOPPED / NO_TRACE_ID');
          return;
        }
        if (!/^[a-f0-9]{64}$/u.test(currentTraceId)) {
          renderStatus('TRACE_STOPPED', 'INVALID_TRACE_ID');
          renderMessage('TRACE_STOPPED / INVALID_TRACE_ID');
          return;
        }
        resolveSelection();
      });
    }, 100);
  });
}

function showAuthView() {
  renderStatus('AUTH_REQUIRED', '');
  document.getElementById('auth-view').classList.remove('hidden');
  document.getElementById('content').classList.add('hidden');
  document.getElementById('lock-btn').classList.add('hidden');
}

function hideAuthView() {
  document.getElementById('auth-view').classList.add('hidden');
  document.getElementById('content').classList.remove('hidden');
}

if (typeof document !== 'undefined') {
  document.getElementById('unlock-btn').addEventListener('click', () => {
    const token = document.getElementById('token-input').value.trim();
    if (/^[a-f0-9]{64}$/.test(token)) {
      chrome.storage.session.set({ traceToken: token }, () => {
        document.getElementById('token-input').value = '';
        hideAuthView();
        document.getElementById('lock-btn').classList.remove('hidden');
        onSelectionChanged();
      });
    } else {
      alert('Invalid token format');
    }
  });

  document.getElementById('lock-btn').addEventListener('click', () => {
    chrome.storage.session.remove('traceToken', () => {
      showAuthView();
    });
  });
}

function truncate(id) {
  if (!id) return '';
  return id.substring(0, 8) + '...' + id.substring(id.length - 8);
}

export function formatNodeContent(node) {
  if (!node) return '';
  if (node.type === 'UI_ELEMENT') {
    return `Trace ID: ${truncate(node.traceId)}`;
  } else if (node.type === 'UI_SOURCE') {
    return `${node.file}:${node.line}:${node.column}`;
  } else if (node.type === 'EXPRESSION' || node.type === 'HOOK') {
    return node.name;
  } else if (node.type === 'HTTP') {
    return `${node.method} ${node.pathname}`;
  } else if (node.type === 'CONTRACT') {
    return `${node.contractId}\n${node.operationSignature}`;
  } else if (node.type === 'CONTROLLER' || node.type === 'SERVICE' || node.type === 'CALLABLE') {
    return `${node.file}:${node.line}:${node.column}\n${node.name || node.identity}`;
  } else if (node.type === 'REPOSITORY') {
    return (node.file && node.line && node.column)
      ? `${node.file}:${node.line}:${node.column}\n${node.identity}`
      : node.identity;
  } else if (node.type === 'ENTITY') {
    return node.className;
  } else if (node.type === 'TABLE') {
    let tableStr = node.tableName;
    if (node.schema) {
      tableStr = `${node.schema}.${tableStr}`;
    }
    if (node.catalog) {
      tableStr = `${node.catalog}.${tableStr}`;
    }
    return tableStr;
  }
  return '';
}

export function buildPilotTraceResult(pilotEvidence, traceId) {
  const bindings = pilotEvidence?.bridge?.bindings;
  if (!Array.isArray(bindings)) return null;
  if (Array.isArray(pilotEvidence.bridge.interactionGraphs)) {
    const graphs = pilotEvidence.bridge.interactionGraphs.filter(graph => graph.traceId === traceId);
    if (graphs.length === 1) return graphs[0];
    return {
      level: 'TRACE_STOPPED', stopReason: graphs.length > 1 ? 'AMBIGUOUS_PILOT_INTERACTION' : 'NO_AUTHENTICATED_TRACE_ID',
      nodes: [{ type: 'UI_ELEMENT', traceId, verificationState: 'UNVERIFIED' }], edges: [], commitLabel: 'source evidence'
    };
  }
  const matches = bindings.filter(binding => binding.verificationState === 'CONFIRMED' &&
    Array.isArray(binding.consumer?.traceElements) &&
    binding.consumer.traceElements.some(element => element.traceId === traceId));
  if (matches.length !== 1) {
    return {
      level: 'TRACE_STOPPED',
      stopReason: matches.length > 1 ? 'AMBIGUOUS_PILOT_INTERACTION' : 'NO_EXACT_PILOT_INTERACTION_BINDING',
      nodes: [{ type: 'UI_ELEMENT', traceId, verificationState: 'CONFIRMED' }],
      edges: [],
      commitLabel: 'multi-repo'
    };
  }
  const binding = matches[0];
  const traceElement = binding.consumer.traceElements.find(element => element.traceId === traceId);
  const signature = /^([A-Z]+) (\/\S*)$/u.exec(binding.contract.operationSignature || '');
  if (!traceElement?.sourceAnchor || !signature) {
    return {
      level: 'TRACE_STOPPED', stopReason: 'MALFORMED_PILOT_INTERACTION_BINDING',
      nodes: [{ type: 'UI_ELEMENT', traceId, verificationState: 'CONFIRMED' }], edges: [], commitLabel: 'multi-repo'
    };
  }
  const providerAnchor = binding.provider.sourceAnchor || {};
  return {
    level: 'TRACE_STOPPED',
    stopReason: 'DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED',
    nodes: [
      { type: 'UI_ELEMENT', traceId, verificationState: 'CONFIRMED' },
      { type: 'UI_SOURCE', ...traceElement.sourceAnchor, verificationState: 'CONFIRMED' },
      { type: 'HTTP', method: signature[1], pathname: signature[2], repoId: binding.consumer.repoId, verificationState: 'CONFIRMED' },
      { type: 'CONTRACT', contractId: binding.contract.contractId, operationSignature: binding.contract.operationSignature, verificationState: 'CONFIRMED' },
      {
        type: 'CONTROLLER', file: providerAnchor.file, line: providerAnchor.line,
        column: providerAnchor.column, identity: binding.provider.handlerId, repoId: binding.provider.repoId,
        verificationState: 'CONFIRMED'
      }
    ],
    edges: [
      { type: 'MAPS_TO', verificationState: 'CONFIRMED' },
      { type: 'CALLS', verificationState: 'CONFIRMED' },
      { type: 'BINDS_EXACT_CONTRACT', verificationState: 'CONFIRMED' },
      { type: 'ROUTES_TO', verificationState: 'CONFIRMED' }
    ],
    commitLabel: `${binding.consumer.repoId}:${binding.consumer.repoCommit.slice(0, 8)} → ${binding.provider.repoId}:${binding.provider.repoCommit.slice(0, 8)}`
  };
}

export function renderGraph(result, commitHash) {
  document.getElementById('message').classList.add('hidden');
  document.getElementById('meta').classList.remove('hidden');
  document.getElementById('graph').classList.remove('hidden');
  
  document.getElementById('meta-tag').textContent = `<${currentSelection?.tagName || 'unknown'}>`;
  document.getElementById('meta-id').textContent = truncate(currentTraceId);
  document.getElementById('meta-commit').textContent = commitHash || 'unknown';
  
  const graphEl = document.getElementById('graph');
  graphEl.replaceChildren();
  
  let i = 0;
  for (const node of result.nodes) {
    if (i > 0) {
      const edge = result.edges[i - 1];
      const edgeEl = document.createElement('div');
      edgeEl.className = 'edge';
      edgeEl.textContent = `  ${edge.type}`;
      graphEl.appendChild(edgeEl);
    }
    
    const nodeEl = document.createElement('div');
    nodeEl.className = 'node';
    const content = formatNodeContent(node);
    
    const headerEl = document.createElement('div');
    headerEl.className = 'node-header';
    const typeSpan = document.createElement('span');
    typeSpan.textContent = node.type;
    const levelSpan = document.createElement('span');
    levelSpan.textContent = node.verificationState || (result.level === 'CONFIRMED' ? 'CONFIRMED' : 'UNVERIFIED');
    headerEl.appendChild(typeSpan);
    headerEl.appendChild(levelSpan);
    
    const contentEl = document.createElement('div');
    contentEl.className = 'node-content';
    contentEl.textContent = content;
    
    nodeEl.appendChild(headerEl);
    nodeEl.appendChild(contentEl);
    graphEl.appendChild(nodeEl);
    i++;
  }
  
  if (result.level === 'TRACE_STOPPED') {
    const breakEdgeEl = document.createElement('div');
    breakEdgeEl.className = 'edge';
    breakEdgeEl.textContent = '  ?';
    graphEl.appendChild(breakEdgeEl);
    
    const stopNodeEl = document.createElement('div');
    stopNodeEl.className = 'node';
    
    const headerEl = document.createElement('div');
    headerEl.className = 'node-header';
    const typeSpan = document.createElement('span');
    typeSpan.textContent = 'TRACE STOPPED';
    const stopLevelSpan = document.createElement('span');
    stopLevelSpan.textContent = 'STOPPED';
    headerEl.appendChild(typeSpan);
    headerEl.appendChild(stopLevelSpan);
    
    const contentEl = document.createElement('div');
    contentEl.className = 'node-content';
    contentEl.textContent = 'Reason: ' + result.stopReason;
    
    stopNodeEl.appendChild(headerEl);
    stopNodeEl.appendChild(contentEl);
    graphEl.appendChild(stopNodeEl);
  }
}

function resolveSelection() {
  try {
    chrome.storage.session.get(['traceToken'], (data) => {
      if (chrome.runtime.lastError) {
        return handleContextInvalidated();
      }
      const token = data.traceToken;
      if (!token) {
        showAuthView();
        return;
      }
      document.getElementById('lock-btn').classList.remove('hidden');
      hideAuthView();
      
      if (!currentTraceId || !/^[a-f0-9]{64}$/.test(currentTraceId)) {
        renderStatus('INVALID_TRACE_ID', '');
        renderMessage('No valid TRACE evidence for selected element.');
        return;
      }
      
      renderStatus('LOADING', '');
      
      try {
        chrome.runtime.sendMessage({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token }, (pilotResponse) => {
          if (chrome.runtime.lastError) return handleContextInvalidated();
          if (pilotResponse?.success) {
            const result = buildPilotTraceResult(pilotResponse.pilotEvidence, currentTraceId);
            if (!result) {
              renderStatus('TRACE_STOPPED', 'MALFORMED_PILOT_EVIDENCE');
              renderMessage('TRACE_STOPPED / MALFORMED_PILOT_EVIDENCE');
              return;
            }
            renderStatus(result.level, result.stopReason);
            renderGraph(result, result.commitLabel);
            return;
          }
          if (!pilotResponse?.unavailable) {
            renderStatus('TRACE_STOPPED', 'PILOT_EVIDENCE_REJECTED');
            renderMessage('TRACE_STOPPED / PILOT_EVIDENCE_REJECTED');
            return;
          }

          // Pilot service unavailable -> fallback to legacy single-repo evidence
          try {
            chrome.devtools.inspectedWindow.eval(
              `(() => {
                try {
                  const origin = location.origin;
                  const ev = window.__traceRuntimeEvidence;
                  const runtimeIdentity = window.__traceBuildIdentity;
                  return {
                    origin,
                    runtimeEvidence: Array.isArray(ev) ? ev : [],
                    runtimeIdentity: runtimeIdentity === undefined ? null : runtimeIdentity
                  };
                } catch (e) {
                  return { origin: '', runtimeEvidence: [], runtimeIdentity: null };
                }
              })()`,
              (pageData, isException) => {
                if (isException || !pageData) {
                  renderStatus('ERROR', '');
                  renderMessage('Failed to read from inspected window.');
                  return;
                }
                chrome.runtime.sendMessage({
                  type: 'TRACE_FETCH_EVIDENCE', origin: pageData.origin, token
                }, (response) => {
                  if (chrome.runtime.lastError) {
                    return handleContextInvalidated();
                  }
                  if (!response || !response.success) {
                    renderStatus('TRACE_NOT_AVAILABLE', '');
                    renderMessage(response?.error || 'TRACE NOT AVAILABLE');
                    return;
                  }
                  
                  const result = resolveTrace({
                    selectedTraceId: currentTraceId,
                    frontendManifest: response.manifest,
                    frontendRuntimeIdentity: pageData.runtimeIdentity,
                    frontendRuntimeEvidence: pageData.runtimeEvidence,
                    backendRuntimeEvidence: response.backendRuntimeEvidence,
                    javaIndex: response.javaIndex,
                    artifactIntegrity: response.artifactIntegrity
                  });
                  
                  renderStatus(result.level, result.stopReason);
                  renderGraph(result, response.manifest?.git?.commitHash);
                });
              }
            );
          } catch (e) {
            handleContextInvalidated();
          }
        });
      } catch (e) {
        handleContextInvalidated();
      }
    });
  } catch (e) {
    handleContextInvalidated();
  }
}

function onSelectionChanged() {
  try {
    chrome.devtools.inspectedWindow.eval(
      `(() => {
        const el = $0;
        if (!el) return null;
        let traceId = el.getAttribute('data-trace-id');
        if (traceId === null || traceId === undefined) return JSON.stringify({ tag: el.tagName.toLowerCase(), traceId: null });
        return JSON.stringify({ tag: el.tagName.toLowerCase(), traceId: traceId });
      })()`,
      (resultStr, isException) => {
        if (isException || !resultStr) {
          currentSelection = null;
          currentTraceId = null;
          renderStatus('NO_SELECTION', '');
          renderMessage('Select an element to view trace evidence.');
          return;
        }
        
        let result;
        try {
          result = JSON.parse(resultStr);
        } catch (e) {
          currentSelection = null;
          currentTraceId = null;
          renderStatus('NO_SELECTION', '');
          renderMessage('Select an element to view trace evidence.');
          return;
        }
        
        currentSelection = { tagName: result.tag };
        currentTraceId = result.traceId;
        
        if (currentTraceId === null) {
          renderStatus('NO_TRACE_ID', '');
          renderMessage('No trace ID attribute present.');
          return;
        }
        resolveSelection();
      }
    );
  } catch (e) {
    handleContextInvalidated();
  }
}

function init() {
  chrome.storage.session.get(['traceToken'], (data) => {
    if (chrome.runtime.lastError) {
      return handleContextInvalidated();
    }
    const token = data.traceToken;
    if (!token) {
      showAuthView();
    } else {
      hideAuthView();
      document.getElementById('lock-btn').classList.remove('hidden');
      onSelectionChanged();
    }
  });
}

if (typeof chrome !== 'undefined' && chrome.devtools?.panels?.elements?.onSelectionChanged) {
  chrome.devtools.panels.elements.onSelectionChanged.addListener(onSelectionChanged);
}
if (typeof chrome !== 'undefined' && chrome.devtools?.network?.onNavigated) {
  chrome.devtools.network.onNavigated.addListener(() => {
    if (nextInteractionTimer !== null) {
      cancelNextInteraction();
      renderStatus('TRACE_STOPPED', 'PAGE_NAVIGATED');
      renderMessage('TRACE_STOPPED / PAGE_NAVIGATED');
    }
  });
}
if (typeof document !== 'undefined') {
  document.getElementById('next-interaction-btn').addEventListener('click', armNextInteraction);
  document.getElementById('refresh-btn').addEventListener('click', () => {
    chrome.storage.session.get(['traceToken'], (data) => {
      if (!chrome.runtime.lastError && data.traceToken) {
        onSelectionChanged();
      } else {
        showAuthView();
      }
    });
  });
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    init();
  }
}

if (typeof window !== 'undefined') {
  window.__TRACE_DEVTOOLS__ = { renderGraph, renderStatus, formatNodeContent, buildPilotTraceResult, armNextInteraction, nextInteractionInstallExpression };
}
