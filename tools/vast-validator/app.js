// VAST Tag Validator - Platform Solutions
// Reads CM360 / Innovid tag sheets (SheetJS), requests each VAST tag from the browser (only after the user confirms),
// follows wrappers to the inline ad, and checks transcodes, CTV compatibility, tracking, duration and the sheet itself.
// Nothing is uploaded: sheets are parsed locally and tag requests go straight from the browser to the ad server.

const BASE = new URL('./', import.meta.url).href;

/* ---------------- Spec profiles ---------------- */
// Transcode rules per publisher. Values match the Video Spec Validator's profiles where they overlap.
const PROFILES = [
  { id: 'hulu', name: 'Hulu (default)', width: 1920, height: 1080, minVideoMbps: 15, durations: '15,30,60', durTol: 0.5, mezzanine: 'warn', minVast: 3 },
  { id: 'fep-roku', name: 'Full-episode player / Roku', width: 1920, height: 1080, minVideoMbps: 15, durations: '15,30,60', durTol: 0.5, mezzanine: 'warn', minVast: 3 },
  { id: 'ctv-general', name: 'General CTV (720p minimum)', width: 1280, height: 720, minVideoMbps: 2, durations: '6,10,15,20,30,45,60', durTol: 0.5, mezzanine: 'off', minVast: 2 },
];
const MAX_HOPS = 5;          // IAB guidance: no more than 5 wrappers
const FETCH_TIMEOUT = 15000; // ms per request
const CONCURRENCY = 4;

/* ---------------- Helpers ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = n => n == null || isNaN(n) ? '—' : (+n).toFixed(1);
const f2 = n => n == null || isNaN(n) ? '—' : (+n).toFixed(2);
const numList = s => String(s ?? '').split(',').map(x => +x.trim()).filter(n => !isNaN(n) && n > 0);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('vt:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('vt:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
const short = (s, n = 90) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fmtDate = d => d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
async function copyToClipboard(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove(); return ok;
}

/* ---------------- State ---------------- */
let active = PROFILES.find(p => p.id === store.get('profile')) || PROFILES[0];
const items = [];   // { id, label, meta, tag, xml, status: new|queued|busy|done, res, open, demo, dup, missing }
let sources = [];   // [{ name, sheet, tagHeader, tagColumns, count, kind }]
let filter = 'all';
let seq = 0;
let gen = 0;        // bumps on Clear so in-flight requests are ignored
let demoResponses = null;
let confirmedThisVisit = false;

/* ---------------- Reading tag sheets ---------------- */
let xlsxPromise = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxPromise) xlsxPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = BASE + 'vendor/sheetjs/xlsx.full.min.js';
    s.onload = () => res(window.XLSX); s.onerror = () => rej(new Error('Could not load the spreadsheet reader.'));
    document.head.appendChild(s);
  });
  return xlsxPromise;
}

const norm = h => String(h ?? '').toLowerCase().replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/[()]/g, '').trim();
const META = {
  placementId: h => /^(placement|plc)( tag)? id$|^placement id \(.*\)$/.test(h),
  placementName: h => /^placement( tag)? name$/.test(h) || h === 'placement',
  site: h => /^(site|publisher( name)?|partner|vendor|site name|network)$/.test(h),
  adId: h => /^ad id$/.test(h),
  adName: h => /^ad name$/.test(h),
  creativeId: h => /^creative id$/.test(h),
  creativeName: h => /^creative( name)?$/.test(h),
  start: h => /start date|^start$|flight start/.test(h),
  end: h => /end date|^end$|flight end/.test(h),
  dims: h => /^(dimensions|size|ad size)$/.test(h),
  duration: h => /^(duration|length|spot length|video length)$/.test(h),
};
const NOT_VAST_HEADER = /impression|tracking|track|click|1x1|pixel|iframe|javascript|image|landing|verification|ias |dv |moat|viewability|quartile|start tracking|complete/;
const VAST_HEADER = /vast|ad request|ad tag|video tag|tag url|in-?stream|vpaid|ad server url|^tag$|tag code|ssai/;
const VAST_URL = /pfadx|\/vast|vast[?/=._-]|innovid|ad_type=video|output=xml|\.xml\b|\/ad\/|adserver|ads\.|\/v\d\/vast/i;

function cellUrl(c) {
  const s = String(c ?? '').trim();
  const m = s.match(/(?:https?:)?\/\/[^\s"'<>]+/i);
  if (!m) return '';
  return m[0].startsWith('//') ? 'https:' + m[0] : m[0];
}
function excelDate(v) {
  if (v == null || v === '') return null;
  // Dates are calendar days, so build them in local time (a UTC midnight shows as the day before in US time zones).
  if (typeof v === 'number' && v > 20000 && v < 80000) { const u = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000); return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()); }
  const iso = String(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3]);
  const d = new Date(v); return isNaN(d) ? null : d;
}

// Turns one sheet (array of rows) into tag items. Returns null if no VAST tags are in it.
function parseRows(rows, srcName) {
  // Header row: the row in the first 40 with the most recognizable column names.
  let hi = -1, best = 0;
  rows.slice(0, 40).forEach((r, i) => {
    const score = r.reduce((n, c) => { const h = norm(c); return n + (h && h.length < 60 && (Object.values(META).some(f => f(h)) || VAST_HEADER.test(h)) ? 1 : 0); }, 0);
    if (score > best) { best = score; hi = i; }
  });
  if (best < 2) hi = -1;
  const headers = hi >= 0 ? rows[hi].map(norm) : [];
  const body = rows.slice(hi + 1).filter(r => r.some(c => String(c).trim()));
  const width = Math.max(0, ...rows.map(r => r.length));

  // Score columns as VAST tag columns: URL content that looks like an ad request, plus header hints.
  const cols = [];
  for (let c = 0; c < width; c++) {
    const h = headers[c] || '';
    if (h && NOT_VAST_HEADER.test(h) && !VAST_HEADER.test(h.replace(/impression/, ''))) continue;
    const urls = body.map(r => cellUrl(r[c])).filter(Boolean);
    const vastish = urls.filter(u => VAST_URL.test(u)).length;
    if (!urls.length) continue;
    const score = vastish * 2 + urls.length + (VAST_HEADER.test(h) ? body.length : 0);
    if (vastish || VAST_HEADER.test(h)) cols.push({ c, h, score, n: urls.length, version: +((h.match(/vast\s*(\d)/) || [])[1] || 0) });
  }
  if (!cols.length) return null;
  // Prefer the highest VAST version column when the sheet has one per version (CM360 does), else the best score.
  cols.sort((a, b) => (b.version - a.version) || (b.score - a.score));
  const col = cols[0];
  const idx = Object.fromEntries(Object.entries(META).map(([k, f]) => [k, headers.findIndex(h => f(h))]));
  const get = (r, k) => idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '';
  const out = [];
  for (const r of body) {
    const tag = cellUrl(r[col.c]);
    const meta = {
      placementId: get(r, 'placementId'), placementName: get(r, 'placementName'), site: get(r, 'site'),
      adId: get(r, 'adId'), adName: get(r, 'adName'), creativeId: get(r, 'creativeId'), creativeName: get(r, 'creativeName'),
      dims: get(r, 'dims'), duration: get(r, 'duration'),
      start: idx.start >= 0 ? excelDate(r[idx.start]) : null, end: idx.end >= 0 ? excelDate(r[idx.end]) : null,
    };
    if (!tag && !meta.placementId && !meta.placementName) continue; // notes, totals, blank-ish rows
    out.push({ tag, meta, missing: !tag });
  }
  return { items: out, column: col.h || `column ${col.c + 1}`, columns: cols.map(x => x.h || `column ${x.c + 1}`) };
}

async function readFile(file) {
  const name = file.name, ext = (name.split('.').pop() || '').toLowerCase();
  if (ext === 'xml') return [{ name, kind: 'xml', items: [{ tag: '', xml: await file.text(), meta: { placementName: name } }] }];
  if (ext === 'txt') {
    const text = await file.text();
    if (/^\s*</.test(text) && /<VAST/i.test(text)) return [{ name, kind: 'xml', items: [{ tag: '', xml: text, meta: { placementName: name } }] }];
    return [{ name, kind: 'list', items: urlsFromText(text) }];
  }
  const XLSX = await loadXlsx();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
  const found = [];
  for (const sheet of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, blankrows: false, defval: '', raw: true });
    const p = parseRows(rows, name);
    if (p) found.push({ name, sheet, kind: 'sheet', column: p.column, columns: p.columns, items: p.items });
  }
  return found.length ? found : [{ name, kind: 'none', items: [] }];
}
function urlsFromText(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const url = cellUrl(l);
    if (!url) return null;
    const label = l.replace(url, '').replace(/[\t,;|]+/g, ' ').trim();
    return { tag: url, meta: { placementName: label } };
  }).filter(Boolean);
}

function addParsed(parsed, demo = false) {
  if (!demo) clearDemo();
  const notes = [];
  for (const src of parsed) {
    if (src.kind === 'none') { notes.push(`<b>${esc(src.name)}</b>: no VAST tags found. This looks like a tracking (1x1) or display tag sheet; export the in-stream video tags instead.`); continue; }
    const before = items.length;
    for (const x of src.items) items.push({ id: ++seq, tag: x.tag, xml: x.xml || '', meta: x.meta || {}, missing: !!x.missing, status: x.missing ? 'done' : 'new', demo, src: src.name });
    const n = items.length - before, miss = src.items.filter(x => x.missing).length;
    notes.push(`<b>${esc(src.name)}</b>${src.sheet ? ` (sheet "${esc(src.sheet)}")` : ''}: ${n - miss} tag${n - miss === 1 ? '' : 's'}${src.column ? ` from column "${esc(src.column)}"` : ''}${miss ? `, <b>${miss}</b> row${miss === 1 ? '' : 's'} with no tag` : ''}.${src.columns?.length > 1 ? ` <span class="muted">Other tag columns found: ${src.columns.slice(1).map(esc).join(', ')}.</span>` : ''}`);
    sources.push(src);
  }
  markDuplicates();
  const pending = items.filter(i => i.status === 'new').length;
  $('#banner').innerHTML = notes.map(n => `<div>${n}</div>`).join('') +
    (pending ? `<div class="row"><button class="btn primary" id="btnCheck">Check ${pending} tag${pending === 1 ? '' : 's'}</button><span class="small muted">Requests each tag live from your browser, like a player would.</span></div>` : '');
  $('#banner').classList.add('on');
  render();
}
function markDuplicates() {
  const seen = new Map();
  for (const it of items) if (it.tag) seen.set(it.tag, (seen.get(it.tag) || 0) + 1);
  for (const it of items) it.dup = it.tag && seen.get(it.tag) > 1;
}

/* ---------------- Requesting tags ---------------- */
// Fill common macros so ad servers accept the request. Unknown macros are blanked, which is what most players do.
function fillMacros(url) {
  const used = new Set();
  const cb = String(Date.now()).slice(-9) + Math.floor(Math.random() * 1000);
  const rep = v => m => { used.add(m); return v; };
  let u = url
    .replace(/\[(timestamp|cachebuster|cachebusting|cb|random|ord)\]|%%(cachebuster|timestamp|random)%%|\$\{(cachebuster|timestamp|random)\}|%5B(timestamp|cachebusting|cachebuster)%5D/gi, rep(cb))
    .replace(/\$\{GDPR\}|\[GDPR\]/g, rep('0'))
    .replace(/\$\{US_PRIVACY\}|\[US_PRIVACY\]/g, rep('1---'))
    .replace(/\$\{[A-Z0-9_]+\}|%%[A-Z0-9_]+%%|\[[A-Z][A-Z0-9_]*\]/g, rep(''));
  return { url: u, macros: [...used] };
}
async function fetchText(url, demo) {
  if (demo) { // demo tags answer from canned responses; nothing is requested
    const key = Object.keys(demoResponses || {}).find(k => url.startsWith(k));
    await new Promise(r => setTimeout(r, 120 + Math.random() * 250));
    const d = key ? demoResponses[key] : null;
    if (!d) return { error: 'blocked' };
    return d.error ? { error: d.error } : { status: d.status || 200, text: d.xml };
  }
  if (location.protocol === 'https:' && /^http:/i.test(url)) return { error: 'insecure' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctl.signal });
    return { status: res.status, text: await res.text() };
  } catch (e) { return { error: e.name === 'AbortError' ? 'timeout' : 'blocked' }; }
  finally { clearTimeout(t); }
}

/* ---------------- Parsing VAST ---------------- */
const kids = (el, name) => el ? [...el.getElementsByTagName(name)] : [];
const kid = (el, name) => kids(el, name)[0] || null;
const txt = el => (el?.textContent || '').trim();
function parseDuration(s) { const m = String(s || '').match(/(\d+):(\d+):(\d+(?:\.\d+)?)/); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; }

function parseVast(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('The response is not valid XML.');
  const root = doc.documentElement;
  if (root.nodeName !== 'VAST') throw new Error(`The response is not VAST (it starts with <${root.nodeName}>).`);
  const out = { version: root.getAttribute('version') || '?', errors: [], impressions: [], tracking: {}, clickTracking: [], verifications: [] };
  out.errors = kids(root, 'Error').map(txt).filter(Boolean);
  const ads = [...root.children].filter(n => n.nodeName === 'Ad');
  out.adCount = ads.length;
  if (!ads.length) { out.kind = 'Empty'; return out; }
  const ad = ads[0];
  const body = kid(ad, 'InLine') || kid(ad, 'Wrapper');
  out.kind = body?.nodeName === 'InLine' ? 'InLine' : 'Wrapper';
  out.adId = ad.getAttribute('id') || '';
  out.adSystem = txt(kid(body, 'AdSystem'));
  out.adTitle = txt(kid(body, 'AdTitle'));
  out.impressions = kids(body, 'Impression').map(txt).filter(Boolean);
  for (const t of kids(body, 'Tracking')) { const ev = t.getAttribute('event'); if (ev) (out.tracking[ev] = out.tracking[ev] || []).push(txt(t)); }
  out.clickTracking = kids(body, 'ClickTracking').map(txt).filter(Boolean);
  out.verifications = kids(body, 'Verification').map(v => v.getAttribute('vendor') || txt(kid(v, 'JavaScriptResource')).replace(/^https?:\/\/([^/]+).*/, '$1') || 'unknown');
  if (out.kind === 'Wrapper') { out.adTagUri = txt(kid(body, 'VASTAdTagURI')); return out; }
  const creative = kids(body, 'Creative').find(c => kid(c, 'Linear')) || kid(body, 'Creative');
  const linear = kid(creative, 'Linear');
  out.creativeId = creative?.getAttribute('id') || '';
  out.creativeAdId = creative?.getAttribute('adId') || creative?.getAttribute('AdID') || '';
  out.universalAdId = kids(body, 'UniversalAdId').map(u => `${u.getAttribute('idRegistry') || ''} ${txt(u)}`.trim()).filter(Boolean);
  out.duration = parseDuration(txt(kid(linear, 'Duration')));
  out.clickThrough = txt(kid(linear, 'ClickThrough'));
  out.media = kids(linear, 'MediaFile').map(m => ({
    url: txt(m), type: m.getAttribute('type') || '', delivery: m.getAttribute('delivery') || '',
    width: +m.getAttribute('width') || 0, height: +m.getAttribute('height') || 0,
    bitrate: +(m.getAttribute('bitrate') || m.getAttribute('maxBitrate') || m.getAttribute('minBitrate')) || 0,
    codec: m.getAttribute('codec') || '', api: m.getAttribute('apiFramework') || '',
  }));
  out.mezzanine = kids(linear, 'Mezzanine').map(m => ({ url: txt(m), type: m.getAttribute('type') || '', width: +m.getAttribute('width') || 0, height: +m.getAttribute('height') || 0, codec: m.getAttribute('codec') || '', delivery: m.getAttribute('delivery') || '' }));
  out.interactive = kids(linear, 'InteractiveCreativeFile').map(m => ({ url: txt(m), type: m.getAttribute('type') || '', api: m.getAttribute('apiFramework') || '' }));
  return out;
}

const isVpaid = m => /vpaid/i.test(m.api) || /javascript|shockwave|flash/i.test(m.type);
const isStream = m => /streaming/i.test(m.delivery) || /mpegurl|dash\+xml/i.test(m.type);
const isMp4 = m => /mp4/i.test(m.type) || /\.mp4(\?|$)/i.test(m.url);
const playable = m => !isVpaid(m) && !isStream(m) && isMp4(m);

async function resolve(it, myGen) {
  const chain = [];
  const agg = { impressions: [], tracking: {}, clickTracking: [], errors: [], verifications: [] };
  const merge = v => {
    agg.impressions.push(...v.impressions); agg.clickTracking.push(...v.clickTracking); agg.errors.push(...v.errors); agg.verifications.push(...v.verifications);
    for (const [k, list] of Object.entries(v.tracking)) (agg.tracking[k] = agg.tracking[k] || []).push(...list);
  };
  let url = it.tag, xml = it.xml;
  for (let depth = 0; depth <= MAX_HOPS + 1; depth++) {
    const hop = {};
    let text;
    if (xml) { hop.url = '(pasted VAST XML)'; text = xml; xml = ''; }
    else {
      const filled = fillMacros(url);
      hop.url = filled.url; hop.macros = filled.macros;
      const r = await fetchText(filled.url, it.demo);
      if (myGen !== gen) return null;
      if (r.error) { hop.error = r.error; chain.push(hop); return { chain, agg, fail: r.error }; }
      hop.http = r.status;
      if (r.status >= 400) { chain.push(hop); return { chain, agg, fail: 'http', detail: `HTTP ${r.status}` }; }
      if (!r.text.trim()) { chain.push(hop); return { chain, agg, fail: 'noad', detail: 'Empty response' }; }
      text = r.text;
    }
    let v;
    try { v = parseVast(text); } catch (e) { hop.error = 'parse'; chain.push(hop); return { chain, agg, fail: 'parse', detail: e.message }; }
    Object.assign(hop, { version: v.version, kind: v.kind, adSystem: v.adSystem, adId: v.adId });
    chain.push(hop); merge(v);
    if (v.kind === 'Empty') return { chain, agg, fail: 'noad', detail: `Empty VAST ${v.version}${v.errors.length ? ' (error URL present)' : ''}` };
    if (v.kind === 'InLine') return { chain, agg, inline: v };
    if (!v.adTagUri) return { chain, agg, fail: 'parse', detail: 'Wrapper has no VASTAdTagURI' };
    url = v.adTagUri;
  }
  return { chain, agg, fail: 'depth' };
}

let running = 0;
function queueCheck(list) {
  for (const it of list) if (it.tag || it.xml) { it.status = 'queued'; it.res = null; }
  render(); pump();
}
function pump() {
  const myGen = gen;
  while (running < CONCURRENCY) {
    const it = items.find(i => i.status === 'queued');
    if (!it) break;
    it.status = 'busy'; running++;
    resolve(it, myGen).then(res => {
      if (myGen !== gen) return;
      it.res = res; it.status = 'done';
    }).catch(e => { if (myGen === gen) { it.res = { chain: [], agg: {}, fail: 'parse', detail: String(e?.message || e) }; it.status = 'done'; } })
      .finally(() => { if (myGen === gen) { running--; render(); pump(); } });
  }
  render();
}

/* ---------------- Checks ---------------- */
// Expected spot length from the sheet: a Duration column, or ":15" / "15s" / "_15_" in the placement, ad or creative name.
function expectedLength(meta) {
  const d = parseFloat(meta.duration); if (d > 0) return d;
  const names = [meta.placementName, meta.adName, meta.creativeName].join(' ');
  // Dashes are left out on purpose: "2026-11-30" in a placement name is a date, not a :30.
  const m = names.match(/(?:^|[^\d:])[:](\d{1,3})\b/) || names.match(/(?:^|[^\d-])(\d{1,3})\s?(?:s|sec|secs|second|seconds)\b/i) || names.match(/(?:^|[_| ])(6|10|15|20|30|45|60|90|120)(?:s|sec)?(?=[_| ]|$)/i);
  return m ? +m[1] : null;
}
const FAIL_TEXT = {
  blocked: ['Couldn\'t request from the browser', 'The ad server blocked a browser request (CORS) or the network failed. This doesn\'t mean the tag is broken: players request it server-side. Paste the VAST XML to check it.'],
  insecure: ['http:// tag', 'This tag is http://, which browsers block from an https page and most CTV players reject. Ask for an https tag.'],
  timeout: ['No response in 15s', 'The ad server didn\'t answer within 15 seconds. Try again; if it keeps timing out, the tag is likely to time out in players too.'],
  http: ['Server error', 'The ad server returned an error status. Check the tag URL is complete and the placement is active.'],
  parse: ['Not valid VAST', 'The response isn\'t a usable VAST document. Check the tag URL is the VAST tag (not a tracking pixel or click URL).'],
  noad: ['No ad returned', 'The tag returned an empty VAST (no ad). Check an active ad is assigned, the flight dates, and any targeting or frequency caps.'],
  depth: ['Too many wrappers', `Over ${MAX_HOPS} wrapper hops; players give up. Remove intermediate wrappers.`],
};

function evaluate(it, P) {
  const C = [];
  const add = (group, label, expected, actual, status, fix = '') => C.push({ group, label, expected, actual, status, fix });
  const m = it.meta, r = it.res;
  if (it.missing) {
    add('Sheet', 'VAST tag', 'Present in the sheet', 'Missing', 'fail', 'This row has a placement but no tag. Ask for the VAST tag, or confirm the placement isn\'t video.');
    return { checks: C, overall: 'fail' };
  }
  // Tag
  if (it.tag) add('Tag', 'Secure tag URL', 'https://', /^https:/i.test(it.tag) ? 'https' : 'http', /^https:/i.test(it.tag) ? 'pass' : 'fail', /^https:/i.test(it.tag) ? '' : 'Ask the ad server for an https tag.');
  if (r.fail === 'blocked' || r.fail === 'timeout') {
    const [label, fix] = FAIL_TEXT[r.fail];
    add('Tag', 'Response', 'VAST returned', label, 'skip', fix);
    return { checks: C, overall: 'nc' };
  }
  if (r.fail && r.fail !== 'noad') {
    const [label, fix] = FAIL_TEXT[r.fail] || ['Failed', ''];
    add('Tag', 'Response', 'VAST returned', r.detail ? `${label}: ${r.detail}` : label, 'fail', fix);
    return { checks: C, overall: 'fail' };
  }
  const hops = r.chain.length;
  const first = r.chain[0];
  const minV = +P.minVast;
  const vNum = parseFloat(first?.version);
  add('Tag', 'VAST version', `${minV}.0 or later`, r.chain.map(h => h.version).filter(Boolean).join(' → ') || 'Unknown',
    isNaN(vNum) ? 'skip' : vNum >= minV ? 'pass' : 'warn', !isNaN(vNum) && vNum < minV ? `Ask for a VAST ${Math.max(minV, 3)}+ tag; some CTV publishers reject older versions.` : '');
  const wrappers = r.chain.filter(h => h.kind === 'Wrapper').length;
  add('Tag', 'Wrapper chain', `Up to ${MAX_HOPS} wrappers`, `${wrappers} wrapper${wrappers === 1 ? '' : 's'}, ${hops} request${hops === 1 ? '' : 's'}`,
    wrappers > MAX_HOPS ? 'fail' : wrappers >= 4 ? 'warn' : 'pass', wrappers >= 4 ? 'Long wrapper chains add latency and timeouts. Remove intermediate wrappers where possible.' : '');
  if (r.fail === 'noad') {
    const [label, fix] = FAIL_TEXT.noad;
    add('Ad', 'Ad returned', 'An ad', `${label}${r.detail ? ` (${r.detail})` : ''}`, 'fail', fix);
    return finish();
  }
  const v = r.inline;
  add('Ad', 'Ad returned', 'An inline ad', [v.adSystem, v.adTitle].filter(Boolean).join(' · ') || 'Yes', 'pass');
  // Duration
  const exp = expectedLength(m), allowed = numList(P.durations), tol = +P.durTol;
  if (v.duration == null) add('Ad', 'Duration', exp ? `${exp}s` : allowed.join('/') + 's', 'Not in VAST', 'fail', 'The Linear creative has no Duration. Ask the ad server to fix the VAST.');
  else if (exp) add('Ad', 'Duration', `${exp}s (from the sheet) ±${tol}s`, `${f2(v.duration)}s`, Math.abs(v.duration - exp) <= tol ? 'pass' : 'fail',
    Math.abs(v.duration - exp) <= tol ? '' : `The sheet says :${exp} but the VAST serves a ${f1(v.duration)}s spot. Check the creative assigned to this placement.`);
  else { const ok = allowed.some(a => Math.abs(a - v.duration) <= tol); add('Ad', 'Duration', `${allowed.join('/')}s ±${tol}s`, `${f2(v.duration)}s`, ok ? 'pass' : 'warn', ok ? '' : 'Spot length isn\'t a standard length for this publisher.'); }

  // CTV compatibility
  const media = v.media || [];
  const vp = media.filter(isVpaid), play = media.filter(playable);
  add('CTV compatibility', 'VPAID / JavaScript', 'None', vp.length ? `${vp.length} of ${media.length} file${media.length === 1 ? '' : 's'}` : 'None',
    !vp.length ? 'pass' : play.length ? 'warn' : 'fail', !vp.length ? '' : play.length ? 'CTV players skip VPAID files; remove them so players don\'t pick one.' : 'Only VPAID/JavaScript files: CTV players can\'t play this ad. Ask for MP4 renditions.');
  const inter = v.interactive || [];
  add('CTV compatibility', 'Interactive (SIMID / iRoll)', 'Not required', inter.length ? inter.map(i => i.api || i.type).join(', ') : 'None', inter.length ? 'warn' : 'pass',
    inter.length ? 'Most CTV players ignore interactive layers. Fine if an MP4 is also present; confirm the publisher supports it.' : '');
  add('CTV compatibility', 'Playable MP4', 'At least 1', `${play.length} MP4${play.length === 1 ? '' : 's'}${media.filter(isStream).length ? `, ${media.filter(isStream).length} streaming` : ''}`, play.length ? 'pass' : 'fail',
    play.length ? '' : 'No progressive MP4 in the VAST. Ask for H.264 MP4 renditions.');
  const insecureMedia = media.filter(x => /^http:/i.test(x.url));
  add('CTV compatibility', 'Secure media URLs', 'All https', insecureMedia.length ? `${insecureMedia.length} http://` : 'All https', insecureMedia.length ? 'fail' : 'pass', insecureMedia.length ? 'Serve every media file over https.' : '');
  const allTrack = [...r.agg.impressions, ...Object.values(r.agg.tracking).flat(), ...r.agg.clickTracking];
  const insecureTrack = allTrack.filter(u => /^http:/i.test(u));
  add('CTV compatibility', 'Secure tracking URLs', 'All https', insecureTrack.length ? `${insecureTrack.length} http://` : `All https (${allTrack.length})`, insecureTrack.length ? 'warn' : 'pass', insecureTrack.length ? 'Some tracking URLs are http://; they may not fire. Ask for https versions.' : '');

  // Transcodes
  const top = play.slice().sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const resOk = top && top.width >= +P.width && top.height >= +P.height;
  add('Transcodes', 'Top resolution', `${P.width} x ${P.height} or larger`, top ? `${top.width} x ${top.height}` : 'No MP4', resOk ? 'pass' : 'fail', resOk ? '' : `Add a ${P.width} x ${P.height} MP4 rendition.`);
  const maxKbps = Math.max(0, ...play.map(x => x.bitrate));
  add('Transcodes', 'Top bitrate', `${P.minVideoMbps} Mbps or higher`, maxKbps ? `${f1(maxKbps / 1000)} Mbps` : 'Not listed', !maxKbps ? 'skip' : maxKbps / 1000 >= +P.minVideoMbps ? 'pass' : 'warn',
    maxKbps && maxKbps / 1000 < +P.minVideoMbps ? `Add a rendition at ${P.minVideoMbps} Mbps or higher (or a mezzanine file the publisher can transcode).` : '');
  const off = play.filter(x => x.width && x.height && Math.abs(x.width / x.height - 16 / 9) > 0.02);
  add('Transcodes', 'Aspect ratio', '16:9', off.length ? off.map(x => `${x.width}x${x.height}`).join(', ') : '16:9', off.length ? 'warn' : 'pass', off.length ? 'Some renditions aren\'t 16:9 and may be letterboxed or stretched.' : '');
  add('Transcodes', 'Renditions', '3 or more MP4s', `${play.length}`, play.length >= 3 ? 'pass' : play.length ? 'warn' : 'fail', play.length && play.length < 3 ? 'Players pick a rendition by bandwidth; with few renditions some requests get no usable file.' : '');
  const mz = v.mezzanine || [];
  if (P.mezzanine === 'off') add('Transcodes', 'Mezzanine file', 'Not required', mz.length ? 'Present' : 'None', 'na');
  else add('Transcodes', 'Mezzanine file', 'Present (VAST 4)', mz.length ? mz.map(x => `${x.width}x${x.height}`).join(', ') : 'None', mz.length ? 'pass' : P.mezzanine === 'fail' ? 'fail' : 'warn',
    mz.length ? '' : 'Publishers that transcode (SSAI) prefer a high-quality mezzanine file. Ask for one if the publisher requires it.');

  // Tracking
  add('Tracking', 'Impression tracking', 'At least 1', `${r.agg.impressions.length}`, r.agg.impressions.length ? 'pass' : 'fail', r.agg.impressions.length ? '' : 'No Impression URL: impressions won\'t be counted. Ask the ad server to fix the tag.');
  const need = ['start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete'];
  const missingQ = need.filter(e => !r.agg.tracking[e]?.length);
  add('Tracking', 'Quartile events', 'start, 25%, 50%, 75%, complete', missingQ.length ? `Missing: ${missingQ.join(', ')}` : 'All present', missingQ.length ? 'warn' : 'pass', missingQ.length ? 'Completion reporting needs every quartile event.' : '');
  add('Tracking', 'Click-through', 'Optional on CTV', v.clickThrough ? short(v.clickThrough, 70) : 'None', 'na');
  add('Tracking', 'Verification', 'Optional', r.agg.verifications.length ? [...new Set(r.agg.verifications)].join(', ') : 'None', 'na');

  // Sheet match
  if (m.adId) {
    const ids = [v.adId, v.creativeId, v.creativeAdId, ...r.chain.map(h => h.adId), ...v.universalAdId].join(' ');
    const ok = ids.includes(m.adId);
    add('Sheet', 'Ad ID', m.adId, [...new Set(r.chain.map(h => h.adId).filter(Boolean))].join(' → ') || 'Not in VAST', ok ? 'pass' : 'warn', ok ? '' : 'The VAST doesn\'t mention the sheet\'s Ad ID. It may be serving a different ad; check rotation and creative assignment.');
  }
  if (m.start || m.end) {
    const now = new Date();
    const live = (!m.start || now >= m.start) && (!m.end || now <= new Date(m.end.getTime() + 86400000));
    add('Sheet', 'Flight dates', 'Live today', `${fmtDate(m.start)} to ${fmtDate(m.end)}`, live ? 'pass' : 'warn',
      live ? '' : m.start && now < m.start ? 'Flight hasn\'t started; the tag may serve a default or empty ad until then.' : 'Flight has ended; the tag may stop serving.');
  }
  if (it.dup) add('Sheet', 'Duplicate tag', 'Unique', 'Same tag as another row', 'warn', 'Two rows share one tag URL. Check the right tag went to each placement.');
  return finish();

  function finish() {
    const overall = C.some(c => c.status === 'fail') ? 'fail' : C.some(c => c.status === 'warn') ? 'warn' : 'pass';
    return { checks: C, overall };
  }
}
function resultOf(it) { return it.status === 'done' && (it.res || it.missing) ? evaluate(it, active) : null; }

function transcodeRows(v, P) {
  if (!v) return [];
  const rows = [];
  const top = (v.media || []).filter(playable).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  for (const x of v.media || []) {
    const notes = [isVpaid(x) ? 'VPAID / JS: CTV can\'t play' : '', isStream(x) ? 'Streaming' : '', /^http:/i.test(x.url) ? 'http://' : '',
      playable(x) && (x.width < +P.width || x.height < +P.height) ? 'Below spec size' : '', x === top ? 'Top rendition' : ''].filter(Boolean).join(' · ');
    rows.push({ kind: 'MediaFile', type: x.type, size: x.width ? `${x.width}x${x.height}` : '—', kbps: x.bitrate ? `${x.bitrate}` : '—', delivery: x.delivery, codec: x.codec || '—', api: x.api || '—', notes, url: x.url, bad: isVpaid(x) || /^http:/i.test(x.url), top: x === top });
  }
  for (const x of v.mezzanine || []) rows.push({ kind: 'Mezzanine', type: x.type, size: x.width ? `${x.width}x${x.height}` : '—', kbps: '—', delivery: x.delivery, codec: x.codec || '—', api: '—', notes: 'Mezzanine (for publisher transcoding)', url: x.url });
  for (const x of v.interactive || []) rows.push({ kind: 'Interactive', type: x.type, size: '—', kbps: '—', delivery: '—', codec: '—', api: x.api || '—', notes: 'Interactive layer', url: x.url });
  return rows;
}

/* ---------------- Rendering ---------------- */
const LABEL = { pass: 'Pass', warn: 'Warnings', fail: 'Fail', nc: 'Couldn\'t check', new: 'Not checked', queued: 'Queued', busy: 'Checking' };
const STATUS = { pass: '✅ Pass', warn: '⚠️ Warn', fail: '❌ Fail', na: 'n/a', skip: 'Not checked' };
const EMPTY_HTML = '<div class="empty">No tags yet. Drop a tag sheet above, or click <b>Load demo</b> to see sample results. New here? <button class="linkbtn" data-guide>Read the instructions</button>.</div>';

function titleOf(it) { return it.meta.placementName || it.meta.adName || (it.tag ? hostOf(it.tag) + ' tag' : it.src || 'Pasted VAST'); }
function factsOf(it, r) {
  const m = it.meta, p = [];
  if (m.placementId) p.push('Placement ' + m.placementId);
  if (m.site) p.push(m.site);
  if (m.adId) p.push('Ad ' + m.adId);
  const v = it.res?.inline;
  if (v) {
    const play = (v.media || []).filter(playable);
    p.push(`VAST ${it.res.chain.map(h => h.version).join('→')}`, `${it.res.chain.filter(h => h.kind === 'Wrapper').length} wrapper(s)`);
    if (v.duration != null) p.push(f1(v.duration) + 's');
    p.push(`${(v.media || []).length} file${(v.media || []).length === 1 ? '' : 's'} (${play.length} MP4)`);
    if (v.adSystem) p.push(v.adSystem);
  } else if (it.res?.fail) p.push(FAIL_TEXT[it.res.fail]?.[0] || it.res.fail);
  return p.join(' · ');
}
function stateOf(it, r) { return r ? r.overall : it.status === 'done' ? 'nc' : it.status; }

function render() {
  const res = items.map(it => ({ it, r: resultOf(it) }));
  const counts = { all: items.length, pass: 0, warn: 0, fail: 0, other: 0 };
  for (const { it, r } of res) { const s = stateOf(it, r); if (s in counts) counts[s]++; else counts.other++; }
  $('#tiles').innerHTML = items.length ? [['all', 'Tags'], ['pass', 'Pass'], ['warn', 'Warnings'], ['fail', 'Fail'], ['other', 'Not checked']]
    .map(([k, l]) => `<button class="tile ${k} ${filter === k ? 'sel' : ''}" data-f="${k}"><div class="n">${counts[k]}</div><div class="l">${l}</div></button>`).join('') : '';
  const anyDone = res.some(x => x.r);
  $('#btnCsv').disabled = !anyDone; $('#btnShare').disabled = !anyDone;
  if ($('#sharePanel').classList.contains('on')) updateShareSummary();
  const btnCheck = $('#btnCheck');
  if (btnCheck) { const n = items.filter(i => i.status === 'new').length; btnCheck.disabled = !n; btnCheck.textContent = n ? `Check ${n} tag${n === 1 ? '' : 's'}` : 'All tags checked'; }

  if (!items.length) { $('#list').innerHTML = EMPTY_HTML; return; }
  const shown = res.filter(({ it, r }) => { const s = stateOf(it, r); return filter === 'all' || (filter === 'other' ? !['pass', 'warn', 'fail'].includes(s) : s === filter); });
  if (!shown.length) { $('#list').innerHTML = '<div class="empty">No tags match this filter.</div>'; return; }
  $('#list').innerHTML = shown.map(({ it, r }) => cardHtml(it, r)).join('');
}

function cardHtml(it, r) {
  const st = stateOf(it, r);
  const chips = r ? r.checks.filter(c => c.status === 'fail' || c.status === 'warn').map(c => `<span class="chip ${c.status}">${esc(c.label)}: ${esc(short(c.actual, 60))}</span>`).join('') : '';
  let body = '';
  if (it.open) {
    const m = it.meta;
    const metaRows = [['Placement ID', m.placementId], ['Placement', m.placementName], ['Site', m.site], ['Ad', [m.adId, m.adName].filter(Boolean).join(' · ')], ['Creative', [m.creativeId, m.creativeName].filter(Boolean).join(' · ')],
      ['Flight', m.start || m.end ? `${fmtDate(m.start)} to ${fmtDate(m.end)}` : ''], ['Expected length', expectedLength(m) ? expectedLength(m) + 's' : ''], ['Source', it.src]].filter(x => x[1]);
    body += metaRows.length ? `<div class="meta">${metaRows.map(([k, v]) => `<div><b>${esc(k)}</b>${esc(v)}</div>`).join('')}</div>` : '';
    if (it.tag) body += `<h4>Tag</h4><div class="tagurl">${esc(it.tag)}</div>`;
    if (it.res?.chain?.length) body += `<h4>Requests (wrapper chain)</h4><ol class="chain">${it.res.chain.map(h => `<li><b>${esc(h.kind || (h.error ? 'Failed' : '?'))}</b>${h.version ? ` · VAST ${esc(h.version)}` : ''}${h.adSystem ? ` · ${esc(h.adSystem)}` : ''}${h.http ? ` · HTTP ${h.http}` : ''}${h.error ? ` · <span style="color:var(--bad-ink)">${esc(FAIL_TEXT[h.error]?.[0] || h.error)}</span>` : ''}${h.macros?.length ? ` · <span class="muted">filled ${esc(h.macros.join(' '))}</span>` : ''}<div class="mono">${esc(short(h.url, 260))}</div></li>`).join('')}</ol>`;
    const tr = transcodeRows(it.res?.inline, active);
    if (tr.length) body += `<h4>Transcodes (${tr.length})</h4><div class="tablewrap"><table><thead><tr><th>Kind</th><th>Type</th><th>Size</th><th>Kbps</th><th>Delivery</th><th>Codec</th><th>API</th><th>Notes</th><th>URL</th></tr></thead><tbody>${tr.map(x => `<tr class="${x.bad ? 'bad' : ''} ${x.top ? 'top' : ''}"><td>${esc(x.kind)}</td><td>${esc(x.type)}</td><td>${esc(x.size)}</td><td>${esc(x.kbps)}</td><td>${esc(x.delivery)}</td><td>${esc(x.codec)}</td><td>${esc(x.api)}</td><td>${esc(x.notes)}</td><td class="url">${/^https?:/i.test(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(short(x.url, 120))}</a>` : esc(x.url)}</td></tr>`).join('')}</tbody></table></div>`;
    if (r) {
      let g = '';
      body += `<h4>Checks</h4><div class="tablewrap"><table><thead><tr><th>Check</th><th>Spec (${esc(active.name)})</th><th>Found</th><th>Result</th><th>What to fix</th></tr></thead><tbody>${r.checks.map(c => {
        const gr = c.group !== g ? `<tr class="grp"><td colspan="5">${esc(c.group)}</td></tr>` : ''; g = c.group;
        return `${gr}<tr><td>${esc(c.label)}</td><td>${esc(c.expected)}</td><td>${esc(c.actual)}</td><td class="st ${c.status}">${STATUS[c.status]}</td><td class="fix">${esc(c.fix)}</td></tr>`;
      }).join('')}</tbody></table></div>`;
    }
    body += `<div class="dactions">${it.tag ? `<button class="btn sm" data-act="recheck" data-id="${it.id}">${it.status === 'new' ? 'Check this tag' : 'Re-check'}</button><button class="btn sm" data-act="copytag" data-id="${it.id}">Copy tag URL</button>` : ''}
      ${!it.missing ? `<button class="btn sm" data-act="paste" data-id="${it.id}">Paste VAST XML for this tag</button>` : ''}
      ${r && r.checks.some(c => c.status === 'fail' || c.status === 'warn') ? `<button class="btn sm" data-act="copyissues" data-id="${it.id}">Copy issues</button>` : ''}</div>`;
  }
  return `<div class="card ${st} ${it.open ? 'open' : ''}" data-id="${it.id}">
    <div class="head" data-toggle="${it.id}" role="button" tabindex="0" aria-expanded="${!!it.open}">
      <div><div class="fname">${esc(titleOf(it))}${it.demo ? ' <span class="chip">Demo</span>' : ''}${it.xml && !it.tag ? ' <span class="chip">Pasted XML</span>' : ''}</div>
        <div class="facts">${esc(factsOf(it, r))}</div>
        ${chips ? `<div class="chips">${chips}</div>` : ''}</div>
      <span class="badge ${st}">${LABEL[st] || st}</span></div>
    <div class="detail">${body}</div></div>`;
}

/* ---------------- Copy / CSV ---------------- */
function issuesText(it) {
  const r = resultOf(it); if (!r) return '';
  const lines = [`Tag: ${titleOf(it)}`, it.meta.placementId ? `Placement ID: ${it.meta.placementId}` : '', `Spec: ${active.name}`, `Result: ${LABEL[r.overall]}`, ''].filter((l, i) => l || i === 4);
  for (const c of r.checks.filter(c => c.status === 'fail' || c.status === 'warn')) lines.push(`${c.status === 'fail' ? 'FAIL' : 'WARN'}: ${c.label}. Expected: ${c.expected}. Found: ${c.actual}.${c.fix ? ' Fix: ' + c.fix : ''}`);
  return lines.join('\n');
}
function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function exportCsv() {
  const done = items.map(it => ({ it, r: resultOf(it) })).filter(x => x.r);
  if (!done.length) return;
  const head = ['Placement ID', 'Placement name', 'Site', 'Ad ID', 'Result', 'Fails', 'Warnings', 'VAST versions', 'Wrappers', 'Ad system', 'Duration s', 'Media files', 'MP4s', 'Top resolution', 'Top bitrate kbps', 'Mezzanine', 'VPAID files', 'Issues', 'Tag URL'];
  const rows = done.map(({ it, r }) => {
    const v = it.res?.inline, play = (v?.media || []).filter(playable);
    const top = play.slice().sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return [it.meta.placementId, titleOf(it), it.meta.site, it.meta.adId, LABEL[r.overall], r.checks.filter(c => c.status === 'fail').length, r.checks.filter(c => c.status === 'warn').length,
      it.res?.chain?.map(h => h.version).filter(Boolean).join(' > ') || '', it.res?.chain?.filter(h => h.kind === 'Wrapper').length ?? '', v?.adSystem || '', v?.duration ?? '',
      v?.media?.length ?? '', play.length, top ? `${top.width}x${top.height}` : '', Math.max(0, ...play.map(x => x.bitrate)) || '', v?.mezzanine?.length ? 'Yes' : 'No', (v?.media || []).filter(isVpaid).length,
      r.checks.filter(c => c.status === 'fail' || c.status === 'warn').map(c => `${c.status.toUpperCase()} ${c.label}: ${c.actual}`).join('; '), it.tag];
  });
  const csv = [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = `vast-tag-check_${active.id}_${new Date().toLocaleDateString('en-CA')}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- Share report ---------------- */
// Same approach as the Video Spec Validator: results packed into the link's #fragment (never sent to a server),
// or embedded in a downloadable copy of report.html. Each tag carries its checks plus the chain and transcode tables.
const LONG_LINK = 8000;
function shareRows() {
  const issuesOnly = $('#shareIssuesOnly').checked;
  return items.map(it => ({ it, r: resultOf(it) })).filter(x => x.r && (!issuesOnly || x.r.overall !== 'pass'));
}
function buildReport(full) {
  return {
    v: 1, kind: 'vast', at: new Date().toISOString(), spec: active.name, by: $('#shareBy').value.trim(), note: $('#shareNote').value.trim(),
    files: shareRows().map(({ it, r }) => {
      const f = { n: titleOf(it), x: factsOf(it, r), o: r.overall, c: r.checks.map(c => [c.group, c.label, c.expected, c.actual, c.status, c.fix || '']) };
      if (it.demo) f.d = 1;
      const t = [];
      if (it.res?.chain?.length) t.push({ title: 'Requests (wrapper chain)', head: ['#', 'Kind', 'VAST', 'Ad system', 'URL'], rows: it.res.chain.map((h, i) => [String(i + 1), h.kind || (h.error ? 'Failed' : ''), h.version || '', h.adSystem || '', full ? h.url : short(h.url, 120)]) });
      const tr = transcodeRows(it.res?.inline, active);
      if (tr.length) t.push({ title: 'Transcodes', head: ['Kind', 'Type', 'Size', 'Kbps', 'Delivery', 'Codec', 'API', 'Notes'].concat(full ? ['URL'] : []), rows: tr.map(x => [x.kind, x.type, x.size, x.kbps, x.delivery, x.codec, x.api, x.notes].concat(full ? [x.url] : [])) });
      if (t.length) f.t = t;
      return f;
    }),
  };
}
function toB64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function shareLink() {
  const stream = new Blob([JSON.stringify(buildReport(false))]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new URL('report.html', BASE).href + '#r=1.' + toB64url(new Uint8Array(await new Response(stream).arrayBuffer()));
}
async function shareHtml() {
  const res = await fetch(new URL('report.html', BASE).href, { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load the report template (' + res.status + ').');
  const tpl = await res.text();
  if (!tpl.includes('<!--REPORT_DATA-->')) throw new Error('The report template is missing its data slot.');
  const json = JSON.stringify(buildReport(true)).replace(/</g, '\\u003c');
  return tpl.replace('<!--REPORT_DATA-->', () => `<script>window.__REPORT__ = ${json};</script>`);
}
function updateShareSummary() {
  const rows = shareRows(), n = { pass: 0, warn: 0, fail: 0, nc: 0 };
  rows.forEach(x => n[x.r.overall]++);
  const total = items.filter(it => resultOf(it)).length;
  $('#shareSummary').textContent = rows.length ? `${rows.length} of ${total} checked tag${total === 1 ? '' : 's'}: ${n.pass} pass, ${n.warn} warnings, ${n.fail} fail${n.nc ? `, ${n.nc} couldn't check` : ''} · spec ${active.name}` : 'No tags to include yet.';
  ['#btnShareLink', '#btnShareOpen', '#btnShareHtml'].forEach(s => { $(s).disabled = !rows.length; });
}
function shareMsg(t, kind = '') { const el = $('#shareMsg'); el.textContent = t; el.className = 'small ' + kind; }
function setShareOpen(on) {
  $('#sharePanel').classList.toggle('on', on); $('#btnShare').classList.toggle('primary', on);
  if (on) { if (!$('#shareBy').value) $('#shareBy').value = store.get('name') || ''; updateShareSummary(); shareMsg(''); }
}
$('#btnShare').addEventListener('click', () => setShareOpen(!$('#sharePanel').classList.contains('on')));
$('#btnCloseShare').addEventListener('click', () => setShareOpen(false));
$('#shareIssuesOnly').addEventListener('change', updateShareSummary);
$('#shareBy').addEventListener('change', e => { if (e.target.value.trim()) store.set('name', e.target.value.trim()); });
$('#btnShareLink').addEventListener('click', async () => {
  try {
    const url = await shareLink();
    if (!(await copyToClipboard(url))) { prompt('Copy this link:', url); return; }
    const size = `${url.length.toLocaleString()} characters`;
    if (url.length > LONG_LINK) shareMsg(`Link copied, but it's long (${size}). Some email apps cut long links; if it won't open, send the downloadable report instead.`, 'warn');
    else shareMsg(`Link copied (${size}). Anyone with the link can open this report.`, 'ok');
  } catch (e) { shareMsg('Could not make the link: ' + (e?.message || e), 'err'); }
});
$('#btnShareOpen').addEventListener('click', async () => {
  const w = window.open('', '_blank');
  try { const url = await shareLink(); if (w) { w.opener = null; w.location.href = url; } else location.href = url; }
  catch (e) { w?.close(); shareMsg('Could not open the preview: ' + (e?.message || e), 'err'); }
});
$('#btnShareHtml').addEventListener('click', async () => {
  try {
    const html = await shareHtml();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = `vast-qa-report_${active.id}_${new Date().toLocaleDateString('en-CA')}.html`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    shareMsg(`Downloaded ${a.download} (${(html.length / 1024).toFixed(0)} KB). It includes full tag and media URLs; attach it to an email.`, 'ok');
  } catch (e) { shareMsg('Could not build the report file: ' + (e?.message || e), 'err'); }
});

/* ---------------- Dialogs: confirm, paste, instructions ---------------- */
function openModal(html, narrow = false) { $('#modalBody').innerHTML = html; $('#modalBody').classList.toggle('narrow', narrow); $('#modal').hidden = false; $('#modalBody').querySelector('[data-m="first"]')?.focus(); }
function closeModal() { $('#modal').hidden = true; }
let pendingCheck = null;
function askToCheck(list) {
  if (confirmedThisVisit || list.every(i => i.demo)) { queueCheck(list); return; }
  pendingCheck = list;
  const n = list.length;
  openModal(`<h2>Request ${n} tag${n === 1 ? '' : 's'} live?</h2>
    <p style="margin-top:10px">Each tag is requested from your browser, the way a video player would request it, and every wrapper in the chain is followed. Media files are listed, not downloaded.</p>
    <p><b>This can register test requests or impressions</b> with CM360, Innovid or the publisher's ad server, so only check tags you're allowed to test. Tracking pixels in the VAST are not fired.</p>
    <p class="small muted">Common macros such as [timestamp] and %%CACHEBUSTER%% are filled with test values; other macros are left blank.</p>
    <div class="dactions"><button class="btn primary" data-m="first" data-mact="go">Check ${n} tag${n === 1 ? '' : 's'}</button><button class="btn" data-mact="close">Cancel</button></div>`, true);
}
function openPaste(forId = null) {
  openModal(`<h2>${forId ? 'Paste the VAST XML for this tag' : 'Paste tags or VAST XML'}</h2>
    <p class="muted" style="margin-top:8px">${forId ? 'Open the tag URL in a new browser tab, view the page source (Ctrl+U), copy everything and paste it here. The tool then checks it as if it had been fetched.' : 'Paste one tag URL per line (anything else on the line becomes its name), or a whole VAST XML document.'}</p>
    <textarea class="paste" id="pasteBox" data-m="first" spellcheck="false" placeholder="${forId ? '<VAST version=&quot;4.2&quot;>...' : 'https://ad.example.com/vast?id=1  My placement :30'}"></textarea>
    <div class="dactions"><button class="btn primary" data-mact="paste" data-for="${forId || ''}">${forId ? 'Check this XML' : 'Add'}</button><button class="btn" data-mact="close">Cancel</button></div>`, true);
}
const GUIDE = [
  { title: 'Load a tag sheet', when: 'You have a CM360 or Innovid tag sheet to QA before sending it to a publisher.',
    steps: ['In CM360, download the in-stream video tags for the placements (keep the .xls as it downloads). For Innovid, use the tag sheet they send.', 'Drag the file onto the drop area, or click it to choose the file. .xls, .xlsx, .csv and .txt lists all work.', 'The banner shows how many tags were found and which column they came from. Rows with a placement but no tag are flagged.', 'Pick the publisher in <b>Spec profile</b> so transcodes are judged against the right spec.'],
    go: { label: 'Choose a file', act: 'pick' } },
  { title: 'Check the tags', when: 'Tags are loaded and you want to see what they serve.',
    steps: ['Click <b>Check N tags</b> in the banner and confirm. Tags are requested live from your browser, which can register test requests with the ad server.', 'Each tag is followed through every wrapper to the final ad. Media files are listed, not downloaded.', 'Each tag gets <b>Pass</b>, <b>Warnings</b>, <b>Fail</b> or <b>Couldn\'t check</b>.'],
    go: { label: 'Try the demo', act: 'demo' } },
  { title: 'Read the results', when: 'You need to know what each tag serves and what to fix.',
    steps: ['Tiles count each result; click one to filter.', 'Click a tag to open it: sheet details, the tag URL, each request in the wrapper chain, the <b>Transcodes</b> table (every MediaFile with size, bitrate, type, codec), and the checks with what to fix.', 'Checks cover the response and VAST version, CTV compatibility (VPAID, interactive, MP4, https), transcodes vs the spec, tracking, duration vs the placement name, and the sheet (Ad ID, flight dates, duplicates).'] },
  { title: 'When a tag can\'t be checked', when: 'A tag shows Couldn\'t check (browser request blocked).',
    steps: ['Some ad servers block requests from web pages (CORS). Players request tags server-side, so this doesn\'t mean the tag is broken.', 'Open the tag, click <b>Copy tag URL</b>, paste it into a new browser tab, then view the source (Ctrl+U).', 'Copy all of it, click <b>Paste VAST XML for this tag</b>, paste and check. Any wrappers in it are still followed.'] },
  { title: 'Share or export', when: 'A publisher, client or teammate needs the results.',
    steps: ['<b>Share report</b>: add a note, then <b>Copy share link</b> (a read-only page) or <b>Download report (.html)</b> (one file with full URLs).', '<b>Copy issues</b> on a tag copies its problems as text.', '<b>Export CSV</b> gives one row per tag for Excel or Sheets.'],
    go: { label: 'Open Share report', act: 'share', needs: true } },
  { title: 'Start over', when: 'You\'re done with this sheet.',
    steps: ['Click <b>Clear</b> at the top. Every tag and result is removed and every panel closes; checks still running are stopped.'] },
];
function openGuide() {
  const has = items.some(it => resultOf(it));
  openModal(`<div class="brand" style="justify-content:space-between"><h2>Instructions</h2><button class="btn sm" data-m="first" data-mact="close" aria-label="Close instructions">✕ Close</button></div>
    <p class="muted" style="margin-top:6px">Pick what you want to do. Each card is a few short steps.</p>
    <div class="guide">${GUIDE.map((g, n) => `<div class="gcard"><div class="gnum">${n + 1}</div><div class="gbody"><h3>${esc(g.title)}</h3><p class="gwhen"><b>Use this when:</b> ${esc(g.when)}</p><ol>${g.steps.map(s => `<li>${s}</li>`).join('')}</ol>${!g.go ? '' : g.go.needs && !has ? '<span class="small muted">Check some tags (or load the demo) first.</span>' : `<button class="btn sm" data-mact="${g.go.act}">${esc(g.go.label)} →</button>`}</div></div>`).join('')}</div>
    <p class="gfoot"><b>New here?</b> <button class="linkbtn" data-mact="demo">Load the demo</button>: sample tags with canned responses, so nothing is requested. <b>Privacy:</b> sheets are read in your browser and never uploaded. To check the video file itself, use the <a href="../video-validator/">Video Spec Validator</a>.</p>`);
}
$('#btnGuide').addEventListener('click', openGuide);
$('#btnPaste').addEventListener('click', () => openPaste());
$('#pasteLink').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); openPaste(); });
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-mact]');
  if (!b) { if (e.target.id === 'modal') closeModal(); return; }
  const act = b.dataset.mact;
  if (act === 'paste') {
    const text = $('#pasteBox').value.trim(); if (!text) return;
    const forId = +b.dataset.for;
    closeModal();
    if (forId) { const it = items.find(i => i.id === forId); if (it) { it.xml = text; it.open = true; askToCheck([it]); } return; }
    if (/^</.test(text)) addParsed([{ name: 'Pasted VAST XML', kind: 'xml', items: [{ tag: '', xml: text, meta: { placementName: 'Pasted VAST XML' } }] }]);
    else { const list = urlsFromText(text); addParsed([{ name: 'Pasted tags', kind: list.length ? 'list' : 'none', items: list }]); }
    return;
  }
  closeModal();
  if (act === 'go') { confirmedThisVisit = true; if (pendingCheck) queueCheck(pendingCheck); pendingCheck = null; }
  else if (act === 'pick') input.click();
  else if (act === 'demo') $('#btnDemo').click();
  else if (act === 'share') { setShareOpen(true); $('#sharePanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#modal').hidden) { closeModal(); return; }
  if (!e.target.closest?.('input, textarea') && $('#sharePanel').classList.contains('on')) setShareOpen(false);
});

/* ---------------- Demo ---------------- */
function clearDemo() {
  if (!items.some(i => i.demo)) return;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].demo) items.splice(i, 1);
  sources = sources.filter(s => !s.demo); demoResponses = null;
  markDuplicates(); render();
}
$('#btnDemo').addEventListener('click', async () => {
  const { DEMO_ROWS, DEMO_RESPONSES } = await import('./demo-data.js?v=1');
  clearDemo();
  demoResponses = DEMO_RESPONSES;
  const p = parseRows(DEMO_ROWS, 'Demo tag sheet.xls');
  addParsed([{ name: 'Demo tag sheet.xls', sheet: 'In-Stream Video', kind: 'sheet', column: p.column, columns: p.columns, items: p.items, demo: true }], true);
  $('#banner').insertAdjacentHTML('afterbegin', '<div style="margin-bottom:6px"><b>Demo.</b> A made-up tag sheet with canned VAST responses (nothing is requested): one clean tag, one VPAID-only tag, a low-res tag, an empty VAST, a tag the browser can\'t request, a duplicate and a row with no tag.</div>');
  queueCheck(items.filter(i => i.status === 'new'));
});

/* ---------------- Clear ---------------- */
function resetAll(silent = false) {
  const pending = items.filter(i => i.status === 'busy' || i.status === 'queued').length;
  if (!silent && pending && !confirm(`${pending} tag${pending === 1 ? ' is' : 's are'} still being checked. Stop and clear everything?`)) return;
  gen++; running = 0;
  items.length = 0; sources = []; demoResponses = null; filter = 'all'; pendingCheck = null;
  $('#banner').classList.remove('on'); $('#banner').innerHTML = '';
  setShareOpen(false); $('#shareNote').value = ''; $('#shareIssuesOnly').checked = false; shareMsg('');
  closeModal();
  render();
  if (!silent) { window.scrollTo({ top: 0, behavior: 'smooth' }); $('#drop').focus({ preventScroll: true }); }
}
$('#btnClear').addEventListener('click', () => resetAll());
$('#logoHome').addEventListener('click', () => resetAll());

/* ---------------- Profile ---------------- */
function renderProfiles() {
  $('#profile').innerHTML = PROFILES.map(p => `<option value="${p.id}" ${p.id === active.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const P = active;
  $('#specLine').textContent = `${P.name}: top MP4 at least ${P.width}x${P.height} and ${P.minVideoMbps} Mbps · spot lengths ${numList(P.durations).join('/')}s · VAST ${P.minVast}+ · mezzanine ${P.mezzanine === 'off' ? 'not required' : 'recommended'}.`;
}
$('#profile').addEventListener('change', e => { active = PROFILES.find(p => p.id === e.target.value) || PROFILES[0]; store.set('profile', active.id); renderProfiles(); render(); });

/* ---------------- Events ---------------- */
const drop = $('#drop'), input = $('#file');
const DROP_TEXT = $('#dropText').textContent;
async function handleFiles(files) {
  files = [...files]; if (!files.length) return;
  $('#dropText').textContent = 'Reading...';
  try {
    const parsed = [];
    for (const f of files) {
      try { parsed.push(...await readFile(f)); }
      catch (e) { console.error(e); parsed.push({ name: f.name, kind: 'none', items: [], error: e.message }); }
    }
    addParsed(parsed);
  } finally { $('#dropText').textContent = DROP_TEXT; }
}
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
input.addEventListener('change', () => { handleFiles(input.files); input.value = ''; });
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => handleFiles(e.dataTransfer.files));
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());
$('#banner').addEventListener('click', e => { if (e.target.id === 'btnCheck') askToCheck(items.filter(i => i.status === 'new')); });
$('#tiles').addEventListener('click', e => { const t = e.target.closest('[data-f]'); if (!t) return; filter = t.dataset.f === filter ? 'all' : t.dataset.f; render(); });
$('#list').addEventListener('click', async e => {
  if (e.target.closest('[data-guide]')) { openGuide(); return; }
  if (e.target.closest('a')) return;
  const b = e.target.closest('[data-act]');
  if (b) {
    const it = items.find(i => i.id === +b.dataset.id); if (!it) return;
    const act = b.dataset.act;
    if (act === 'recheck') askToCheck([it]);
    else if (act === 'paste') openPaste(it.id);
    else if (act === 'copytag' || act === 'copyissues') {
      const ok = await copyToClipboard(act === 'copytag' ? it.tag : issuesText(it));
      const label = b.textContent; b.textContent = ok ? 'Copied' : 'Copy failed'; setTimeout(() => { b.textContent = label; }, 1500);
    }
    return;
  }
  const h = e.target.closest('[data-toggle]');
  if (h && !window.getSelection()?.toString()) { const it = items.find(i => i.id === +h.dataset.toggle); if (it) { it.open = !it.open; render(); } }
});
$('#list').addEventListener('keydown', e => { const h = e.target.closest?.('[data-toggle]'); if (h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); h.click(); } });
$('#btnCsv').addEventListener('click', exportCsv);

renderProfiles(); render();
window.__vt = { items, evaluate, parseRows, parseVast, fillMacros, get active() { return active; } };
