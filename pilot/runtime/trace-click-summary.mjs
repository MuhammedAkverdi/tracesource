import { readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { countsOnlySummary } from './trace-map-source.mjs';

export const CLICK_KINDS = ['UI','TAG_HELPER','FORM','HANDLER','ACTION','ENDPOINT','WEB_ACTION','REFIT','API_ACTION','SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE','UNRESOLVED'];
export const CLICK_KEYS = ['TIKLAMA_SAYISI','ARAMA_INDEX_ESLESMESI','ARAMA_SAYFA_ESLESMEDI','ARAMA_COKLU_ADAY','ARAMA_TEK_VAKA','ARAMA_BASARISIZ',
  'ZINCIR_GE_090','INCELE','OBSERVED_IN_BROWSER','OBSERVED_REQUEST','OBSERVED_REQUEST_RESOLVES_ACTION','MISMATCH','AMBIGUOUS','JOINED','OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION','OBSERVED_FORM_SUBMIT_RESOLVES_OWNER',
  ...CLICK_KINDS.map(k => 'HALKA_' + k + '_GE_090')];
const invalid = () => { throw new Error('TRACE_CLICK_SUMMARY_INVALID'); };
export function validateClickCounts(value, codes) {
  if (!value || Array.isArray(value) || typeof value !== 'object') invalid();
  for (const [key, number] of Object.entries(value)) {
    if (!CLICK_KEYS.includes(key) && !(key.startsWith('TAVAN_') && codes.has(key.slice(6)))) invalid();
    if (!Number.isSafeInteger(number) || number < 0 || number > 2000) invalid();
  }
  if (!CLICK_KEYS.every(k => Object.hasOwn(value,k)) || value.TIKLAMA_SAYISI !== 1 ||
      value.ZINCIR_GE_090 + value.INCELE !== 1 || CLICK_KEYS.filter(k=>k.startsWith('ARAMA_')).reduce((n,k)=>n+value[k],0) !== 1 ||
      CLICK_KEYS.filter(k=>!k.startsWith('HALKA_')).some(k=>value[k]>1)) invalid();
  return value;
}
export function clickSummaryText(counts, codes, engineSha) {
  if (!/^[a-f0-9]{40}$/u.test(engineSha)) invalid();
  const ceilings = Object.keys(counts).filter(k=>k.startsWith('TAVAN_'));
  for (const key of Object.keys(counts)) {
    if (!CLICK_KEYS.includes(key) && !(key.startsWith('TAVAN_') && codes.has(key.slice(6)))) invalid();
    if (!Number.isSafeInteger(counts[key]) || counts[key] < 0) invalid();
  }
  const keys = [...CLICK_KEYS, ...ceilings.sort((a,b)=>counts[b]-counts[a] || a.localeCompare(b,'en')).slice(0,20)];
  const rows = [...keys.map(k=>k+'='+(counts[k]||0)), 'MOTOR_SHA='+engineSha,
    'ADAY_SAYISI=0','CONFIRMED=0'];
  return countsOnlySummary(rows.join('\n')+'\n');
}
export function createClickSummary({ file, codes, engineSha }) {
  let totals = Object.fromEntries(CLICK_KEYS.map(k=>[k,0]));
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file+'.tmp',clickSummaryText(totals,codes,engineSha),{encoding:'utf8'});
  renameSync(file+'.tmp',file);
  return value => {
    validateClickCounts(value,codes);
    const next = {...totals};
    for (const [key,number] of Object.entries(value)) next[key]=(next[key]||0)+number;
    const text = clickSummaryText(next,codes,engineSha);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file+'.tmp',text,{encoding:'utf8'}); renameSync(file+'.tmp',file);
    totals=next;
  };
}
export async function packagedClickSummary() {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    const { default: codes } = await import(pathToFileURL(join(root,'trace-map/packages/cli/src/trace-map-public-codes.js')).href);
    const engineSha = JSON.parse(readFileSync(join(root,'trace-map/manifest.json'),'utf8')).engineCommit;
    return createClickSummary({file:join(root,'results/TRACE-TIKLAMA-OZET.txt'),codes,engineSha});
  } catch { return null; } // Missing engine: the endpoint refuses writes.
}
export async function handleClickSummary(request,response,{token,record}) {
  if (request.url?.split('?')[0] !== '/trace-map/click-summary') return false;
  const send = status => response.writeHead(status,{'cache-control':'no-store'}).end();
  if (request.headers['x-trace-token'] !== token) { send(401); return true; }
  if (request.url !== '/trace-map/click-summary' || request.method !== 'POST') { send(405); return true; }
  try {
    let body='';
    for await (const chunk of request) { body+=chunk.toString('utf8'); if (body.length>32768) invalid(); }
    if (!record) invalid();
    record(JSON.parse(body)); send(204);
  } catch { send(400); }
  return true;
}
