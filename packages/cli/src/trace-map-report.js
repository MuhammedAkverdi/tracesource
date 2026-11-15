import { openSync, writeSync, closeSync, mkdirSync, writeFileSync, fsyncSync } from 'node:fs';
import { join } from 'node:path';
import publicCodes from './trace-map-public-codes.js';
import { requiredBoundedText } from './trace-map-io.js';

const escape = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const allowedKinds = new Set(['UI','VIEW_COMPONENT','TAG_HELPER','FORM','HANDLER','ACTION','ENDPOINT','WEB_ACTION','REFIT','HTTP_CLIENT','API_ACTION','EXTERNAL_SERVICE','SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE','UNRESOLVED']);
const publicCode = c => publicCodes.has(c) ? c : /^API_CALL_/.test(c) ? 'API_CALL' : /^REFIT_CALL_/.test(c) ? 'REFIT_CALL' : /^CALL_SITE_LINE_\d+$/.test(c) ? 'CALL_SITE_LINE' : /^COMPOSITION_DEPTH_\d+$/.test(c) ? 'COMPOSITION_DEPTH' : 'OTHER_REASON';
const inc = (map,key) => map.set(key,(map.get(key)||0)+1);
const distribution = (m,limit=Infinity) => [...m].sort((a,b)=>b[1]-a[1] || (a[0]<b[0]?-1:1)).slice(0,limit).map(([code,count])=>code+'='+count);

// Explicit output schema: arbitrary engine strings, URLs, method names and paths cannot enter the export.
export function exportSummary({ total, highConfidence, pageUnknown, elapsedMs, engineSha, reasons, kinds, warnings }) {
  if (!/^[a-f0-9]{40}$/.test(engineSha)) throw new Error('TRACE_MAP_ENGINE_SHA_INVALID');
  if (![total,highConfidence,pageUnknown,elapsedMs].every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0) || ![total,highConfidence,pageUnknown].every(Number.isInteger) || highConfidence>total || pageUnknown>total) throw new Error('TRACE_MAP_SUMMARY_INVALID');
  const reasonCounts = new Map(), kindCounts = new Map(), warningCounts = new Map();
  for (const code of reasons) inc(reasonCounts,publicCode(code));
  for (const code of kinds) inc(kindCounts,allowedKinds.has(code)?code:'UNRESOLVED');
  for (const code of warnings) inc(warningCounts,publicCode(code));
  return ['ADAY_SAYISI='+total,'GUVEN_GE_090_SAYISI='+highConfidence,
    'GUVEN_GE_090_ORANI='+(total ? highConfidence/total : 0).toFixed(6),
    'PAGE_UNKNOWN='+pageUnknown,'CONFIRMED=0',
    ...distribution(reasonCounts,15).map(s=>'TAVAN_'+s),...distribution(kindCounts).map(s=>'HALKA_'+s),
    ...distribution(warningCounts).map(s=>'UYARI_'+s),'SURE_MS='+Math.round(elapsedMs),'MOTOR_SHA='+engineSha].join('\r\n')+'\r\n';
}

const head = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; base-uri 'none'; form-action 'none'"><title>TRACE Statik Zincir Haritası</title><style>body{font:16px system-ui;margin:2rem;color:#182638;background:#fafbfd}input,select{font:inherit;padding:.5rem;margin:.5rem}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccd4df;padding:.6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#dce8f5}small{display:block}tr[hidden]{display:none}.review{color:#9c4500}code{white-space:pre-wrap}</style><h1>TRACE Statik Zincir Haritası</h1><p>Güven, statik kuralların puanıdır; olasılık veya çalışma zamanı doğrulaması değildir. ≥0.90 bandı zincirin bütün halkalarının en az 0.90 puan almasıdır. İncele: düşük güven, belirsiz sayfa veya seçici. CONFIRMED üretilmez.</p><label>Ara <input id="search" type="search" placeholder="Sayfa, seçici, dosya veya kod"></label><label>Filtre <select id="filter"><option value="all">Tümü</option><option value="high">≥0.90</option><option value="low">&lt;0.90</option><option value="unknown">PAGE_UNKNOWN</option></select></label><p id="count" aria-live="polite"></p><table><thead><tr><th>Sayfa / kaynak</th><th>Seçici / olay</th><th>Zincir halkaları (dosya:satır)</th><th>Güven / incele</th></tr></thead><tbody>`;
const foot = `</tbody></table><script>const rows=Array.from(document.querySelectorAll('tbody tr')),search=document.getElementById('search'),filter=document.getElementById('filter');function apply(){const q=search.value.toLocaleLowerCase('tr'),f=filter.value;let n=0;for(const row of rows){row.hidden=!(row.textContent.toLocaleLowerCase('tr').includes(q)&&(f==='all'||f==='unknown'&&row.dataset.unknown==='1'||f==='high'&&Number(row.dataset.confidence)>=.9||f==='low'&&Number(row.dataset.confidence)<.9));if(!row.hidden)n++;}document.getElementById('count').textContent=n+' / '+rows.length+' aday';}search.addEventListener('input',apply);filter.addEventListener('change',apply);apply();</script></html>`;

export const CHECKPOINT_CANDIDATES = 25;
export const failedCandidate = () => ({chainConfidence:0,links:[{kind:'UNRESOLVED',file:null,line:null,confidence:0,reasons:['TRACE_MAP_CANDIDATE_FAILED']}]});

export function createTraceMapReports({ out, discovery, engineSha, elapsedMs, checkpointEvery = CHECKPOINT_CANDIDATES }) {
  mkdirSync(out,{recursive:true});
  const html = openSync(join(out,'rapor.html'),'wx'), json = openSync(join(out,'zincirler.json'),'wx+');
  const reasons=[], kinds=[], warnings=[...discovery.warnings];
  let highConfidence=0,pageUnknown=0,count=0,position=0,closed=false;
  const jsonWrite = value => { const bytes=Buffer.from(value); let n=0; while(n<bytes.length)n+=writeSync(json,bytes,n,bytes.length-n,position+n); position+=bytes.length; };
  const checkpoint = () => { const at=position; jsonWrite('\n]}\n'); position=at; fsyncSync(json); };
  writeSync(html,head); jsonWrite('{"schemaVersion":"trace.map/1","evidenceClass":"STATIC_ESTIMATE","cases":[\n'); checkpoint();
  return {
    append(candidate, raw) {
      const unknown=candidate.flags.includes('PAGE_UNKNOWN');
      if(unknown)pageUnknown++;
      if(!raw || !Number.isFinite(raw.chainConfidence) || raw.chainConfidence<0 || raw.chainConfidence>1 || !Array.isArray(raw.links) || !raw.links.length || raw.links.some(l=>!l || !Number.isFinite(l.confidence) || l.confidence<0 || l.confidence>1 || !Array.isArray(l.reasons) || l.reasons.some(r=>typeof r!=='string'))) raw=failedCandidate();
      const links=raw.links.map(l=>({kind:allowedKinds.has(l.kind)?l.kind:'UNRESOLVED',file:l.file??null,line:l.line??null,
        confidence:unknown&&l.kind==='UI'?Math.min(l.confidence,.65):l.confidence,
        reasons:unknown&&l.kind==='UI'?[...new Set([...l.reasons,'PAGE_UNKNOWN'])]:l.reasons||[]}));
      if(candidate.flags.length) links.push({kind:unknown?'UI':'UNRESOLVED',file:candidate.source.file,line:candidate.source.line,
        confidence:.65,reasons:candidate.flags});
      const confidence=Math.min(raw.chainConfidence,...links.map(l=>l.confidence));
      if(confidence>=.9)highConfidence++;
      for(const l of links){kinds.push(l.kind);if(l.confidence===confidence)reasons.push(...l.reasons);}
      warnings.push(...candidate.flags);
      if(links.some(l=>l.reasons.includes('TRACE_MAP_CANDIDATE_FAILED')))warnings.push('TRACE_MAP_CANDIDATE_FAILED');
      const record={...candidate,links,chainConfidence:confidence,reviewRequired:confidence<.9,evidenceClass:'STATIC_ESTIMATE'};
      jsonWrite((count?',\n':'')+JSON.stringify(record));count++;
      // The footer stays valid after each row; fsync at bounded intervals is O(n).
      const at=position; jsonWrite('\n]}\n'); position=at;
      if(count%checkpointEvery===0)fsyncSync(json);
      const chain=links.map(l=>'<div><b>'+escape(l.kind)+'</b> '+escape(l.file||'—')+':'+escape(l.line||'—')+' <small>'+escape(l.reasons.join(', '))+'</small></div>').join('');
      writeSync(html,'<tr data-confidence="'+confidence+'" data-unknown="'+(unknown?'1':'0')+'"><td>'+escape(candidate.page||'PAGE_UNKNOWN')+'<small>'+escape(candidate.source.file)+':'+candidate.source.line+'</small></td><td><code>'+escape(candidate.selector)+'</code><small>'+escape(candidate.interaction)+'</small></td><td>'+chain+'</td><td>'+confidence.toFixed(3)+(record.reviewRequired?'<strong class="review"> — İncele</strong>':'')+'<small>'+escape(candidate.flags.join(', '))+'</small></td></tr>');
    },
    finish(summary) {
      writeSync(html,foot);checkpoint();this.close();
      const result={total:count,highConfidence,pageUnknown,elapsedMs:Math.round(elapsedMs()),wrongConfirmed:0};
      const seen=new Set((discovery.warningDetails||[]).map(w=>w.code+'\0'+w.file));
      for(const warning of summary?.sourceWarnings||[]) {
        if(warning.code==='TRACE_MAP_CANDIDATE_FAILED')continue; // Count once per reported candidate above.
        const key=warning.code+'\0'+warning.file;
        if(!warning.file || !seen.has(key))warnings.push(warning.code);
        seen.add(key);
      }
      writeFileSync(join(out,'TRACE-MAP-OZET.txt'),exportSummary({...result,engineSha,reasons,kinds,warnings}),{flag:'wx'});
      return result;
    },
    close() { if(!closed){closed=true;closeSync(html);closeSync(json);} }
  };
}

export function writeTraceMapReports({ out, discovery, summary, engineDir, engineSha, elapsedMs }) {
  const writer=createTraceMapReports({out,discovery,engineSha,elapsedMs});
  try {
    for(const candidate of discovery.cases) {
      let raw;
      try {raw=JSON.parse(requiredBoundedText(join(engineDir,candidate.id+'.json')));} catch {raw=failedCandidate();}
      writer.append(candidate,raw);
    }
    return writer.finish(summary);
  } finally {writer.close();}
}
