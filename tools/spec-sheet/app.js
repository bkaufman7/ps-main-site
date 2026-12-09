// Master spec sheet - Platform Solutions
// Reads the CSV files in ./data (the same files the download buttons hand out) and renders one tab per file.
// To update a tab, replace its CSV in ./data and bump "updated" in data/meta.json.

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const link = u => /^https:\/\//i.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https:\/\/(www\.)?/, '').slice(0, 60))}${u.length > 70 ? '…' : ''}</a>` : esc(u);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('ss:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('ss:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c !== ''));
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function download(name, rows) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- State ---------------- */
const hashTab = () => decodeURIComponent(location.hash.slice(1));
let meta, tab = hashTab() || store.get('tab') || 'social';
const data = {};            // id -> { head: [], rows: [[...]] }
const ui = {                // per-tab filter state
  social: { q: '', platform: '', scope: '', type: '', status: '', checked: false, sort: null, dir: 1, open: new Set() },
  streaming: { q: '', hide: new Set(store.get('hideCols') || []) },
  iab: { q: '', guide: '', cat: '' },
  internal: { q: '', src: '' },
};
let lastView = { name: '', rows: [] }; // what "Download this view" exports

const daysSince = d => { const t = new Date(d + 'T12:00:00'); return isNaN(t) ? null : Math.floor((Date.now() - t) / 86400000); };
const fmtDate = d => { const t = new Date(d + 'T12:00:00'); return isNaN(t) ? d : t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };

/* ---------------- Tabs ---------------- */
function renderTabs() {
  $('#tabs').innerHTML = meta.tabs.map(t => `<button class="tab ${t.id === tab ? 'on' : ''}" role="tab" aria-selected="${t.id === tab}" data-tab="${t.id}">${esc(t.title)}<span class="n">${t.rows}</span></button>`).join('');
  const t = meta.tabs.find(x => x.id === tab);
  $('#about').innerHTML = `<p>${esc(t.about)}</p>${t.source ? `<p class="small">Main source: ${link(t.source)}</p>` : ''}`;
  const a = $('#btnCsvTab'); a.href = 'data/' + t.file; a.setAttribute('download', t.file);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return; tab = b.dataset.tab; store.set('tab', tab); history.replaceState(null, '', '#' + tab); render(); });
$('#logoHome').addEventListener('click', () => {
  Object.assign(ui.social, { q: '', platform: '', scope: '', type: '', status: '', checked: false, sort: null, dir: 1, open: new Set() });
  ui.streaming.q = ''; Object.assign(ui.iab, { q: '', guide: '', cat: '' }); Object.assign(ui.internal, { q: '', src: '' });
  if (meta && meta.tabs.length) { tab = meta.tabs[0].id; store.set('tab', tab); history.replaceState(null, '', location.pathname + location.search + '#' + tab); render(); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
window.addEventListener('hashchange', () => { const h = hashTab(); if (h && h !== tab && meta && meta.tabs.some(t => t.id === h)) { tab = h; store.set('tab', tab); render(); } });

/* ---------------- Social & ad platforms ---------------- */
function socialRows() {
  const { head, rows } = data.social, H = Object.fromEntries(head.map((h, i) => [h, i]));
  const s = ui.social, q = s.q.toLowerCase();
  let out = rows.filter(r => (!s.platform || r[H.Platform] === s.platform) && (!s.scope || r[H.Scope] === s.scope)
    && (!s.type || r[H['Content type']] === s.type) && (!s.status || r[H.Status] === s.status)
    && (!s.checked || r[H['Verified on platform page']] === 'Yes')
    && (!q || r.join(' ').toLowerCase().includes(q)));
  if (s.sort) { const i = H[s.sort]; out = [...out].sort((a, b) => String(a[i]).localeCompare(String(b[i]), undefined, { numeric: true }) * s.dir); }
  return { H, out };
}
function renderSocial() {
  const { head, rows } = data.social, H = Object.fromEntries(head.map((h, i) => [h, i]));
  const s = ui.social;
  const opts = (col, cur, all) => `<option value="">${all}</option>` + [...new Set(rows.map(r => r[H[col]]).filter(Boolean))].sort().map(v => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  $('#filters').innerHTML = `<input type="search" id="fq" placeholder="Search specs, sizes, placements..." value="${esc(s.q)}">
    <select id="fplatform" aria-label="Platform">${opts('Platform', s.platform, 'All platforms')}</select>
    <select id="fscope" aria-label="Organic or advertising">${opts('Scope', s.scope, 'Organic and ads')}</select>
    <select id="ftype" aria-label="Content type">${opts('Content type', s.type, 'All content types')}</select>
    <select id="fstatus" aria-label="Official or recommended">${opts('Status', s.status, 'Official and recommended')}</select>
    <label><input type="checkbox" id="fchecked" ${s.checked ? 'checked' : ''}> Only rows verified on the platform's page</label>
    <span class="count" id="count"></span>`;
  drawSocialTable();
}
function drawSocialTable() {
  const { H, out } = socialRows(), s = ui.social;
  const cols = ['Platform', 'Spec', 'Scope', 'Dimensions', 'Aspect ratio', 'Max file size', 'Duration', 'Last checked'];
  const arrow = c => s.sort === c ? (s.dir > 0 ? ' ▲' : ' ▼') : '';
  const note = r => r[H.Notes] ? ` <span class="chip warn" title="${esc(r[H.Notes])}">Note</span>` : '';
  const verdict = r => {
    const v = r[H['Verified on platform page']];
    if (v === 'Yes') return `<span class="chip ok" title="Checked against the platform's own spec page">✓ Verified</span>${note(r)}`;
    if (v === 'Needs confirmation') return `<span class="chip warn" title="${esc(r[H.Notes])}">⚠ Confirm</span>`;
    return note(r).trim();
  };
  const body = out.map(r => {
    const key = r[H.Platform] + '|' + r[H.Spec], open = s.open.has(key), d = daysSince(r[H['Last checked']]);
    const main = `<tr class="row" data-key="${esc(key)}" aria-expanded="${open}">
      <td>${esc(r[H.Platform])}</td><td><b>${esc(r[H.Spec])}</b> <span class="chip ${r[H.Status] === 'Official' ? 'info' : ''}">${esc(r[H.Status])}</span></td>
      <td>${esc(r[H.Scope])}</td><td>${esc(r[H.Dimensions])}</td><td>${esc(r[H['Aspect ratio']])}</td><td>${esc(r[H['Max file size']])}</td><td>${esc(r[H.Duration])}</td>
      <td>${esc(fmtDate(r[H['Last checked']]))}${d != null ? `<div class="age ${d > 180 ? 'old' : ''}">${d} days ago</div>` : ''}</td><td>${verdict(r)}</td></tr>`;
    if (!open) return main;
    const fields = ['Content type', 'Placement', 'File types', 'Other limits', 'Notes', 'Source URL']
      .filter(f => r[H[f]]).map(f => `<dt>${esc(f === 'Source URL' ? 'Platform spec page' : f)}</dt><dd>${f === 'Source URL' ? link(r[H[f]]) : esc(r[H[f]])}</dd>`).join('');
    return main + `<tr class="more"><td colspan="9"><dl class="dl">${fields}</dl></td></tr>`;
  }).join('');
  $('#tablewrap').innerHTML = out.length ? `<table><thead><tr>${cols.map(c => `<th data-sort="${c}">${c}${arrow(c)}</th>`).join('')}<th>Check</th></tr></thead><tbody>${body}</tbody></table>`
    : '<div class="empty">No specs match these filters.</div>';
  $('#count').textContent = `${out.length} of ${data.social.rows.length} specs`;
  lastView = { name: 'social-and-ad-platforms_filtered.csv', rows: [data.social.head, ...out] };
}
function socialEvents(e) {
  const s = ui.social, t = e.target;
  if (t.id === 'fq') s.q = t.value; else if (t.id === 'fplatform') s.platform = t.value; else if (t.id === 'fscope') s.scope = t.value;
  else if (t.id === 'ftype') s.type = t.value; else if (t.id === 'fstatus') s.status = t.value; else if (t.id === 'fchecked') s.checked = t.checked; else return;
  drawSocialTable();
}

/* ---------------- Streaming video (comparison) ---------------- */
function renderStreaming() {
  const { head } = data.streaming, s = ui.streaming;
  const pubs = head.slice(1, -1);
  $('#filters').innerHTML = `<input type="search" id="fq" placeholder="Search specs (e.g. loudness, VAST, bitrate)..." value="${esc(s.q)}">
    ${pubs.map((p, i) => `<label><input type="checkbox" data-col="${i + 1}" ${s.hide.has(i + 1) ? '' : 'checked'}> ${esc(p.replace(/\s*\(.*\)$/, ''))}</label>`).join('')}
    <span class="count" id="count"></span>`;
  drawStreaming();
}
/* Which publisher columns a watch-out is about, read from the names in its text.
   Columns: 1 Hulu, 2 Disney+, 3 ESPN, 4 Peacock, 5 NBCU programmatic. "Disney" (Disney Advertising) covers Hulu and Disney+.
   A watch-out that names no publisher (e.g. "everywhere") applies to all. */
const WO_PREFIX = /^(Hulu|Disney\+|Disney|ESPN|Peacock|NBCU)(?![a-z])[^:.]{0,30}:/i;
function woCols(t) {
  const m = t.match(WO_PREFIX); if (m) t = m[1];
  const c = new Set();
  if (/hulu/i.test(t)) c.add(1);
  if (/disney\+/i.test(t)) c.add(2);
  if (/disney(?!\+)/i.test(t)) { c.add(1); c.add(2); }
  if (/espn/i.test(t)) c.add(3);
  if (/peacock/i.test(t)) c.add(4);
  if (/nbcu/i.test(t)) { c.add(4); c.add(5); }
  return c.size ? [...c] : [1, 2, 3, 4, 5];
}
function drawStreaming() {
  const { head, rows } = data.streaming, s = ui.streaming, q = s.q.toLowerCase();
  const keep = head.map((_, i) => !s.hide.has(i));
  const metaRows = new Set(['Source', 'Source last updated', 'Source URL']);
  const out = rows.filter(r => metaRows.has(r[0]) || !q || r.join(' ').toLowerCase().includes(q));
  const W = head.length - 1;
  /* Keep only the watch-out sentences about publishers that are showing. A sentence that names
     no publisher follows the one before it; a cell that names none at all applies to everyone. */
  const woText = r => {
    if (metaRows.has(r[0])) return r[W];
    let prev = null;
    return r[W].split(/(?<=\.)\s+(?=[A-Z])/).filter(sn => {
      const named = WO_PREFIX.test(sn) || /hulu|disney|espn|peacock|nbcu/i.test(sn);
      const cols = named ? woCols(sn) : prev || woCols(sn);
      prev = cols; return cols.some(c => keep[c]);
    }).join(' ');
  };
  const view = r => r.map((v, i) => i === W ? woText(r) : v);
  const cell = (v, i, r) => {
    if (!keep[i]) return '';
    const cls = i === W ? ' class="wo"' : '';
    return `<td${cls}>${r[0] === 'Source URL' ? link(v) : esc(v)}</td>`;
  };
  $('#tablewrap').innerHTML = `<table class="cmp"><thead><tr>${head.map((h, i) => keep[i] ? `<th>${esc(h)}</th>` : '').join('')}</tr></thead>
    <tbody>${out.map(r => `<tr class="${metaRows.has(r[0]) ? 'meta' : ''}">${view(r).map((v, i) => cell(v, i, r)).join('')}</tr>`).join('')}</tbody></table>`;
  $('#count').textContent = `${out.length - [...metaRows].length} of ${rows.length - metaRows.size} spec rows`;
  lastView = { name: 'streaming-video_filtered.csv', rows: [head.filter((_, i) => keep[i]), ...out.map(r => view(r).filter((_, i) => keep[i]))] };
}
function streamingEvents(e) {
  const s = ui.streaming, t = e.target;
  if (t.id === 'fq') s.q = t.value;
  else if (t.dataset.col) { const c = +t.dataset.col; t.checked ? s.hide.delete(c) : s.hide.add(c); store.set('hideCols', [...s.hide]); }
  else return;
  drawStreaming();
}

/* ---------------- IAB ---------------- */
function renderIab() {
  const { head, rows } = data.iab, H = Object.fromEntries(head.map((h, i) => [h, i])), s = ui.iab;
  const opts = (col, cur, all) => `<option value="">${all}</option>` + [...new Set(rows.map(r => r[H[col]]))].map(v => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  $('#filters').innerHTML = `<input type="search" id="fq" placeholder="Search sizes, units, formats..." value="${esc(s.q)}">
    <select id="fguide" aria-label="Guideline">${opts('Guideline', s.guide, 'All guidelines')}</select>
    <select id="fcat" aria-label="Category">${opts('Category', s.cat, 'All categories')}</select>
    <span class="count" id="count"></span>`;
  drawIab();
}
function drawIab() {
  const { head, rows } = data.iab, H = Object.fromEntries(head.map((h, i) => [h, i])), s = ui.iab, q = s.q.toLowerCase();
  const out = rows.filter(r => (!s.guide || r[H.Guideline] === s.guide) && (!s.cat || r[H.Category] === s.cat) && (!q || r.join(' ').toLowerCase().includes(q)));
  const cols = ['Unit or format', 'Size or aspect ratio', 'Min size', 'Max size', 'Initial load (gzipped)', 'Subload (gzipped)', 'File types', 'Duration', 'Other limits'];
  let g = '';
  const body = out.map(r => {
    const grp = `${r[H.Guideline]} · ${r[H.Category]}`;
    const gr = grp !== g ? `<tr class="grp"><td colspan="${cols.length + 1}">${esc(grp)} <span class="age">(${esc(r[H['Status and date']])})</span></td></tr>` : ''; g = grp;
    return gr + `<tr>${cols.map(c => `<td>${c === 'Unit or format' ? '<b>' + esc(r[H[c]]) + '</b>' : esc(r[H[c]])}</td>`).join('')}<td>${link(r[H['Source URL']])}</td></tr>`;
  }).join('');
  $('#tablewrap').innerHTML = out.length ? `<table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}<th>Source</th></tr></thead><tbody>${body}</tbody></table>` : '<div class="empty">Nothing matches.</div>';
  $('#count').textContent = `${out.length} of ${rows.length} units`;
  lastView = { name: 'iab-publisher-specs_filtered.csv', rows: [head, ...out] };
}
function iabEvents(e) {
  const s = ui.iab, t = e.target;
  if (t.id === 'fq') s.q = t.value; else if (t.id === 'fguide') s.guide = t.value; else if (t.id === 'fcat') s.cat = t.value; else return;
  drawIab();
}

/* ---------------- Horizon internal ---------------- */
function renderInternal() {
  const { head, rows } = data.internal, H = Object.fromEntries(head.map((h, i) => [h, i])), s = ui.internal;
  const opts = [...new Set(rows.map(r => r[H['Source file']]))].map(v => `<option ${v === s.src ? 'selected' : ''}>${esc(v)}</option>`).join('');
  $('#filters').innerHTML = `<input type="search" id="fq" placeholder="Search channels, sizes, formats..." value="${esc(s.q)}">
    <select id="fsrc" aria-label="Source file"><option value="">All Horizon files</option>${opts}</select>
    <span class="count" id="count"></span>`;
  drawInternal();
}
function drawInternal() {
  const { head, rows } = data.internal, H = Object.fromEntries(head.map((h, i) => [h, i])), s = ui.internal, q = s.q.toLowerCase();
  const out = rows.filter(r => (!s.src || r[H['Source file']] === s.src) && (!q || r.join(' ').toLowerCase().includes(q)));
  const cols = ['Channel / platform', 'Placement or format', 'Size or aspect ratio', 'File types', 'Max file size', 'Duration', 'Other limits'];
  let g = '';
  const body = out.map(r => {
    const grp = r[H['Source file']];
    const gr = grp !== g ? `<tr class="grp"><td colspan="${cols.length}">${esc(grp)} <span class="age">(file dated ${esc(r[H['File date']])})</span><div class="age">⚠ ${esc(r[H['Confirm before use']])}</div></td></tr>` : ''; g = grp;
    return gr + `<tr>${cols.map(c => `<td>${c === 'Placement or format' ? '<b>' + esc(r[H[c]]) + '</b>' : esc(r[H[c]])}</td>`).join('')}</tr>`;
  }).join('');
  $('#tablewrap').innerHTML = out.length ? `<table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>` : '<div class="empty">Nothing matches.</div>';
  $('#count').textContent = `${out.length} of ${rows.length} specs`;
  lastView = { name: 'horizon-internal-specs_filtered.csv', rows: [head, ...out] };
}
function internalEvents(e) {
  const s = ui.internal, t = e.target;
  if (t.id === 'fq') s.q = t.value; else if (t.id === 'fsrc') s.src = t.value; else return;
  drawInternal();
}

/* ---------------- Wiring ---------------- */
const VIEWS = { social: [renderSocial, socialEvents], streaming: [renderStreaming, streamingEvents], iab: [renderIab, iabEvents], internal: [renderInternal, internalEvents] };
function render() { renderTabs(); VIEWS[tab][0](); }
$('#filters').addEventListener('input', e => VIEWS[tab][1](e));
$('#tablewrap').addEventListener('click', e => {
  if (tab !== 'social' || e.target.closest('a')) return;
  const th = e.target.closest('th[data-sort]');
  if (th) { const s = ui.social; s.dir = s.sort === th.dataset.sort ? -s.dir : 1; s.sort = th.dataset.sort; drawSocialTable(); return; }
  const tr = e.target.closest('tr.row'); if (!tr) return;
  const open = ui.social.open; open.has(tr.dataset.key) ? open.delete(tr.dataset.key) : open.add(tr.dataset.key); drawSocialTable();
});
$('#btnCsvView').addEventListener('click', () => { if (lastView.rows.length > 1) download(lastView.name, lastView.rows); });

(async function init() {
  try {
    meta = await fetch('data/meta.json', { cache: 'no-cache' }).then(r => r.json());
    await Promise.all(meta.tabs.map(async t => {
      const rows = parseCsv(await fetch('data/' + t.file, { cache: 'no-cache' }).then(r => r.text()));
      data[t.id] = { head: rows[0], rows: rows.slice(1) };
      t.rows = t.id === 'streaming' ? rows.length - 4 : rows.length - 1;
    }));
    if (!meta.tabs.some(t => t.id === tab)) tab = meta.tabs[0].id;
    $('#updated').textContent = `Last updated ${fmtDate(meta.updated)}.`;
    render();
  } catch (e) {
    console.error(e);
    $('#tablewrap').innerHTML = '<div class="empty">Could not load the spec files. Refresh the page; if it keeps happening, tell Platform Solutions.</div>';
  }
})();

/* Links to the other tools work only on the live site: they are buttons with no address, so a saved copy of this page carries no link back. */
document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]'); if (!g) return;
  e.preventDefault();
  if (!/^https?:$/.test(location.protocol)) return;
  const u = new URL(g.dataset.goto, location.href).href;
  if (g.dataset.newtab) { const w = window.open(u, '_blank'); if (w) w.opener = null; } else location.href = u;
});
