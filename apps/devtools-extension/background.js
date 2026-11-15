const LIMITS = {
  MAX_BYTES: 5 * 1024 * 1024,
  MAX_MAPPINGS: 50000,
  MAX_EDGES: 50000,
  MAX_JAVA_RECORDS: 10000,
  MAX_CALLSITES_PER_JAVA_RECORD: 1000,
  MAX_BACKEND_EVENTS: 5000,
  MAX_SERVICE_EVENTS_PER_REQUEST: 500,
  MAX_STRING_LENGTH: 4096
};

var validateStringLengths = function(obj) {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    if (obj.length > LIMITS.MAX_STRING_LENGTH) throw new Error('EVIDENCE_TOO_LARGE');
  } else if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) validateStringLengths(obj[i]);
  } else if (typeof obj === 'object') {
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        validateStringLengths(obj[key]);
      }
    }
  }
}

const TRACE_SERVER_URL = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_TRACE_SERVER_URL : '';
const ALLOWED_APP_ORIGINS_STR = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_TRACE_ALLOWED_APP_ORIGINS : '';

let allowedOriginsList = [];
if (ALLOWED_APP_ORIGINS_STR) {
  allowedOriginsList = ALLOWED_APP_ORIGINS_STR.split(',').map(s => s.trim()).filter(Boolean);
}

var validateOrigin = function(origin) {
  const u = new URL(origin);
  if (allowedOriginsList.length > 0) {
      // ON-PREM MODE: Must exactly match configured allowlist
      if (!allowedOriginsList.includes(u.origin)) {
          throw new Error('Origin not in allowlist');
      }
      return u.origin;
  } else {
      // DEVELOPMENT MODE: fallback to localhost/127.0.0.1
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Unsupported protocol');
      if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') throw new Error('Unsupported host');
      const port = parseInt(u.port, 10);
      if (!u.port || isNaN(port) || port <= 0 || port > 65535) throw new Error('Invalid port');
      return u.origin;
  }
}


chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (sender.id !== chrome.runtime.id) {
    sendResponse({ success: false, error: 'Unauthorized sender' });
    return false;
  }
  
  if (sender.url) {
    try {
      const u = new URL(sender.url);
      if (u.protocol !== 'chrome-extension:' || u.hostname !== chrome.runtime.id) {
        sendResponse({ success: false, error: 'Unauthorized sender URL' });
        return false;
      }
      if (u.pathname !== '/panel.html' && u.pathname !== '/devtools.html') {
        sendResponse({ success: false, error: 'Unauthorized sender page' });
        return false;
      }
    } catch(e) {
      sendResponse({ success: false, error: 'Invalid sender URL' });
      return false;
    }
  }
  
  if (msg.type === 'TRACE_FETCH_EVIDENCE' || msg.type === 'TRACE_FETCH_PILOT_EVIDENCE') {
    (async () => {

      try {
        const isPilotRequest = msg.type === 'TRACE_FETCH_PILOT_EVIDENCE';
        const safeOrigin = isPilotRequest ? null : validateOrigin(msg.origin);

        const token = msg.token;
        if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
          throw new Error('Invalid token format');
        }

        const headers = { 'X-Trace-Token': token };

        const fetchJsonWithLimit = async (url, limitBytes) => {
           const res = await fetch(url, {
             headers,
             credentials: 'omit',
             redirect: 'error',
             cache: 'no-store'
           });
           if (res.status === 404) {
               if (url.endsWith('/__trace/manifest.json')) throw new Error('TRACE NOT AVAILABLE');
               return null;
           }
           const snapshotStopped = isPilotRequest && (res.status === 409 || res.status === 400);
           if (!res.ok && !snapshotStopped) throw new Error('Fetch failed: ' + url);
           
           const contentLength = res.headers.get('content-length');
           if (contentLength && parseInt(contentLength, 10) > limitBytes) {
               throw new Error('EVIDENCE_TOO_LARGE');
           }

           const reader = res.body.getReader();
           let receivedLength = 0;
           const chunks = [];
           while(true) {
             const {done, value} = await reader.read();
             if (done) break;
             receivedLength += value.length;
             if (receivedLength > limitBytes) {
               reader.cancel();
               throw new Error('EVIDENCE_TOO_LARGE');
             }
             chunks.push(value);
           }
           const concat = new Uint8Array(receivedLength);
           let pos = 0;
           for(const chunk of chunks) {
             concat.set(chunk, pos);
             pos += chunk.length;
           }
           const text = new TextDecoder('utf-8', { fatal: true }).decode(concat);
           const json = JSON.parse(text);
           if (snapshotStopped) {
             const allowedStops = ['SOURCE_CHANGED_AFTER_SNAPSHOT', 'SOURCE_MISSING_AFTER_SNAPSHOT', 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY', 'PILOT_HEAD_MISMATCH', 'PILOT_HEAD_DRIFT', 'PILOT_FORGED_AUTHORITY',
               'PILOT_EVIDENCE_REJECTED', 'PILOT_INTERACTION_QUERY_INVALID', 'PILOT_INTERACTION_RESPONSE_TOO_LARGE'];
             throw new Error(json?.state === 'TRACE_STOPPED' && allowedStops.includes(json.reason) ? json.reason : 'PILOT_FORGED_AUTHORITY');
           }
           validateStringLengths(json);
           const digest = await crypto.subtle.digest('SHA-256', concat);
           const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
           return { json, sha256 };
        };

        if (isPilotRequest) {
          // BANK HOTFIX 009: the full pilot evidence (hundreds of MB at bank scale)
          // stays on the local TRACE server, which validates it once with the exact
          // V8 whole-evidence checks. The extension sends one exact traceId and
          // ingests only that interaction's bounded slice (still <= MAX_BYTES).
          const traceId = msg.traceId;
          if (typeof traceId !== 'string' || !/^[a-f0-9]{64}$/.test(traceId)) {
            throw new Error('Invalid trace id');
          }
          let pilotResponse;
          try {
            pilotResponse = await fetchJsonWithLimit(
              'http://127.0.0.1:8082/__trace/pilot-interaction?traceId=' + traceId, LIMITS.MAX_BYTES);
          } catch (error) {
            if (error instanceof TypeError) {
              sendResponse({ success: false, unavailable: true, error: 'PILOT_NOT_AVAILABLE' });
              return;
            }
            throw error;
          }
          if (pilotResponse === null) {
            sendResponse({ success: false, unavailable: true, error: 'PILOT_NOT_AVAILABLE' });
            return;
          }
          const slice = pilotResponse?.json;
          const pilotEvidence = slice?.pilotEvidence;
          if (!slice || slice.schemaVersion !== 'trace.pilot.interaction-slice/1' || slice.traceId !== traceId ||
              !/^[a-f0-9]{64}$/.test(slice.evidenceSha256 || '') ||
              !Number.isInteger(slice.matchCount) || slice.matchCount < 0 ||
              !pilotEvidence || pilotEvidence.schemaVersion !== 'trace.real-bank-pilot/1' || !pilotEvidence.bridge ||
              !Array.isArray(pilotEvidence.bridge.bindings)) {
            throw new Error('Malformed pilot interaction');
          }
          // Only the queried interaction may come back, and at most the two items
          // needed to distinguish exact / ambiguous.
          const graphs = pilotEvidence.bridge.interactionGraphs;
          const items = graphs === undefined ? pilotEvidence.bridge.bindings : graphs;
          if (!Array.isArray(items) || items.length !== Math.min(slice.matchCount, 2) ||
              (graphs !== undefined && pilotEvidence.bridge.bindings.length !== 0)) {
            throw new Error('Malformed pilot interaction');
          }
          if (graphs !== undefined) {
            for (const graph of graphs) {
              const validOutcome = (graph?.level === 'TRACE_STOPPED' && typeof graph.stopReason === 'string' && graph.stopReason.length > 0) ||
                (graph?.level === 'TABLE' && graph.stopReason === null);
              if (graph?.traceId !== traceId || !/^[a-f0-9]{64}$/.test(graph.buildIdentity || '') ||
                  !validOutcome ||
                  !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || graph.nodes.length < 3 || graph.nodes.length > 21 || graph.edges.length !== graph.nodes.length - 1 ||
                  graph.nodes[0]?.type !== 'UI_ELEMENT' || graph.nodes[1]?.type !== 'UI_SOURCE' || graph.nodes[2]?.type !== 'HTTP') throw new Error('Malformed pilot graph');
              for (const node of graph.nodes) if (node?.verificationState !== 'CONFIRMED') throw new Error('Malformed graph node');
              for (const edge of graph.edges) if (edge?.verificationState !== 'CONFIRMED') throw new Error('Malformed graph edge');
            }
          } else {
            for (const binding of pilotEvidence.bridge.bindings) {
              if (binding?.verificationState !== 'CONFIRMED' || !Array.isArray(binding.consumer?.traceElements) ||
                  binding.consumer.traceElements.length > LIMITS.MAX_MAPPINGS ||
                  !binding.consumer.traceElements.some(element => element?.traceId === traceId)) {
                throw new Error('Malformed pilot binding');
              }
            }
          }
          sendResponse({
            success: true,
            pilotEvidence,
            matchCount: slice.matchCount,
            artifactIntegrity: { pilotEvidenceSha256: slice.evidenceSha256, interactionResponseSha256: pilotResponse.sha256 }
          });
          return;
        }

        const staticServerUrl = TRACE_SERVER_URL ? TRACE_SERVER_URL : safeOrigin;
        
        const manifestResponse = await fetchJsonWithLimit(staticServerUrl + '/__trace/manifest.json', LIMITS.MAX_BYTES);
        const manifest = manifestResponse?.json || null;
        if (manifest) {
            if (!manifest.git || typeof manifest.git !== 'object' || Array.isArray(manifest.git)) throw new Error('Malformed manifest.git');
            if (!manifest.mappings || !Array.isArray(manifest.mappings)) throw new Error('Malformed manifest.mappings');
            if (!manifest.edges || !Array.isArray(manifest.edges)) throw new Error('Malformed manifest.edges');
            if (manifest.mappings.length > LIMITS.MAX_MAPPINGS) throw new Error('EVIDENCE_TOO_LARGE');
            if (manifest.edges.length > LIMITS.MAX_EDGES) throw new Error('EVIDENCE_TOO_LARGE');
        }

        const backendResponse = await fetchJsonWithLimit(safeOrigin + '/__trace/backend/evidence', LIMITS.MAX_BYTES);
        const backend = backendResponse?.json || null;
        if (backend) {
            if (!backend.git || typeof backend.git !== 'object' || Array.isArray(backend.git)) throw new Error('Malformed backend.git');
            if (!backend.evidence || !Array.isArray(backend.evidence)) throw new Error('Malformed backend.evidence');
            if (backend.evidence.length > LIMITS.MAX_BACKEND_EVENTS) throw new Error('EVIDENCE_TOO_LARGE');
            for (const ev of backend.evidence) {
                if (ev.serviceEvidences && Array.isArray(ev.serviceEvidences)) {
                    if (ev.serviceEvidences.length > LIMITS.MAX_SERVICE_EVENTS_PER_REQUEST) throw new Error('EVIDENCE_TOO_LARGE');
                }
            }
        }

        const javaIndexResponse = await fetchJsonWithLimit(staticServerUrl + '/__trace/java-index.json', LIMITS.MAX_BYTES);
        const javaIndex = javaIndexResponse?.json || null;
        if (javaIndex) {
            if (!javaIndex.git || typeof javaIndex.git !== 'object' || Array.isArray(javaIndex.git)) throw new Error('Malformed javaIndex.git');
            if (!javaIndex.records || !Array.isArray(javaIndex.records)) throw new Error('Malformed javaIndex.records');
            if (javaIndex.records.length > LIMITS.MAX_JAVA_RECORDS) throw new Error('EVIDENCE_TOO_LARGE');
            for (const rec of javaIndex.records) {
                if (rec.callsites && Array.isArray(rec.callsites)) {
                    if (rec.callsites.length > LIMITS.MAX_CALLSITES_PER_JAVA_RECORD) throw new Error('EVIDENCE_TOO_LARGE');
                }
            }
        }

        sendResponse({
          success: true,
          manifest,
          backendRuntimeEvidence: backend,
          javaIndex,
          artifactIntegrity: {
            manifestSha256: manifestResponse?.sha256 || null,
            javaIndexSha256: javaIndexResponse?.sha256 || null
          }
        });
      } catch (e) {
        sendResponse({ success: false, error: e.message });
      }
    })();
    return true; 
  }
});


if (typeof module !== 'undefined') module.exports = { validateOrigin, validateStringLengths, LIMITS };
