/**
 * Video Spec Validator - shared publisher spec list (Apps Script web app)
 *
 * Bound to a Google Sheet owned by the project Gmail.
 *   Specs tab:   one row per publisher spec profile. Delete a row to remove it from the site.
 *   History tab: every save (who, when, what), newest at the bottom.
 *
 * Deploy as a web app: Execute as "Me", Who has access "Anyone".
 * Reading the list needs no sign-in. Saving and "fill from URL" need the team key,
 * which lives in Script Properties as TEAM_KEY (never in the page or the code).
 */

const SPEC_FIELDS = [
  'maxSizeMB', 'recSizeMB', 'durations', 'durTol', 'width', 'height', 'altRes', 'fps', 'fpsRangeMin', 'fpsRangeMax', 'minVideoMbps', 'requireCBR',
  'audioCodecs', 'minAudioKbps', 'bitDepths', 'sampleRate', 'sampleRatesWarn', 'channels', 'maxAudioStreams',
  'loudTarget', 'loudTol', 'tpMax', 'tpMin', 'maxSilence', 'maxEdgeBlack', 'slateMin', 'endCardMax', 'barsPct', 'interlacePct',
];
const HEADERS = ['id', 'publisher', 'status'].concat(SPEC_FIELDS, ['spec_source', 'notes', 'updated_by', 'updated_at']);
const SPECS = 'Specs', HISTORY = 'History';

const HULU = {
  maxSizeMB: 1024, recSizeMB: 200, durations: '15,30,60', durTol: 0.5, width: 1920, height: 1080, altRes: '', fps: '23.976,25,29.97',
  fpsRangeMin: 23.976, fpsRangeMax: 30, minVideoMbps: 15, requireCBR: 1, audioCodecs: 'PCM,AAC', minAudioKbps: 192, bitDepths: '16,24',
  sampleRate: 48000, sampleRatesWarn: '44100', channels: 2,
  maxAudioStreams: 1, loudTarget: -24, loudTol: 2, tpMax: -6, tpMin: '', maxSilence: 1.5, maxEdgeBlack: 0.5, slateMin: 1,
  endCardMax: 10, barsPct: 1, interlacePct: 90,
};
const INNOVID_URL = 'https://help.innovid.com/hc/en-us/articles/360010487857-Understanding-Innovid-Video-Specs';

// Publisher-official specs pulled Dec 3, 2026. Detection thresholds keep the Innovid defaults (no publisher lists them).
const DISNEY = Object.assign({}, HULU, {
  maxSizeMB: 1946, recSizeMB: 250, durations: '15,30,45,60,75,90', altRes: '1280x720', fps: '23.976,24,25,29.97,30',
  minVideoMbps: 10, requireCBR: 1, minAudioKbps: 192, sampleRate: 48000, loudTarget: -24, loudTol: 2, tpMax: -2, tpMin: '',
});
const OFFICIAL = [
  ['Hulu (Disney official)', DISNEY, 'https://products.disneyadvertising.com/video-commercial/',
    'Disney Video Commercial page (no date shown; pulled Dec 3, 2026). 1.9 GB max for VAST/CM360-served (250 MB if Hulu-served). 1280x720 accepted, 1080p preferred. Audio 192 kbps / 48 kHz per Disney decline reasons (Jul 10, 2025). No published loudness or true peak: -24 LKFS ±2 (CALM) and -2 dBTP assumed. Lengths from the Disney+ spec.'],
  ['Disney+ (Disney official)', DISNEY, 'https://files.disneyadvertising.com/MediaKit/Disney-Plus/disneyplus_video.pdf',
    'Disney+ Video Ad spec, last updated Mar 5, 2026. H.264 High profile or ProRes, CBR 10-40 Mbps, 250 MB Disney-hosted / 1.9 GB VAST. Keep top-right 220x135 px clear. Loudness and true peak not published: -24 LKFS ±2 and -2 dBTP assumed.'],
  ['ESPN (WatchESPN / ESPN+)', Object.assign({}, HULU, {
    maxSizeMB: 100, recSizeMB: 100, durations: '15,30', altRes: '1280x720', fps: '29.97', minVideoMbps: 6, requireCBR: 0,
    audioCodecs: 'AAC', minAudioKbps: 192, sampleRate: 48000, loudTarget: -23, loudTol: 2, tpMax: -2, tpMin: '' }),
    'https://www.espn.com/adspecs/US/espn/watch-espn-midroll.html',
    'WatchESPN Mid-Roll, ESPN-served files (no date shown; pulled Dec 3, 2026): 1280x720 min, 29.97 fps, H.264 6 Mbps, 100 MB max, AAC 192 kbps 48 kHz, -23 dBFS (read as -23 LKFS). VAST 2.0, no VPAID; VAST media files MP4 under 50 MB.'],
  ['Peacock / NBCU (mezzanine)', Object.assign({}, HULU, {
    maxSizeMB: 10240, recSizeMB: 10240, durations: '6,15,30,45,60,90', altRes: '', fps: '23.976,25,29.97', minVideoMbps: 15, requireCBR: 0,
    minAudioKbps: 192, sampleRate: 48000, loudTarget: -24, loudTol: 2, tpMax: -2, tpMin: '' }),
    'https://together.nbcuni.com/nbcu-creative-guidelines/peacock',
    'NBCU Peacock guidelines (no date shown; pulled Dec 3, 2026). Mezz 1920x1080 min, ProRes 422 HQ or H.264, over 15 Mbps, 10 GB max, PCM/AAC 192 kbps 48 kHz, -24 LKFS ±2, under -2 dB. VAST 2.0 tags need Mezz/High/Medium/Low renditions, one duration per tag, Ad-ID required. :90 by request.'],
];

// Publishers that commonly run video for ad campaigns. Blank specs = "Needs specs" until the team fills them in.
const SEED_PUBLISHERS = [
  'Paramount+ / Pluto TV (Paramount)', 'HBO Max / discovery+ (Warner Bros. Discovery)',
  'Amazon Prime Video', 'Netflix', 'YouTube / YouTube TV', 'Roku (The Roku Channel)', 'Tubi (Fox)', 'Fox / Fox One', 'Samsung Ads (Samsung TV Plus)',
  'LG Ad Solutions (LG Channels)', 'VIZIO Ads (WatchFree+)', 'Philo', 'Sling TV', 'Fubo', 'DIRECTV', 'Xumo', 'Plex', 'Spectrum Reach',
  'Twitch', 'Univision / TelevisaUnivision (ViX)', 'A+E Networks', 'AMC Networks', 'Crackle',
];

/** Run once from the editor after pasting this file. Safe to run again: it never overwrites existing rows. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SPECS) || ss.insertSheet(SPECS);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
  } else ensureHeaders_(sh);
  const cols = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]; // write by the sheet's real column order
  const existing = readRows_().map(r => r.id);
  const now = new Date();
  const add = (pub, spec, status, source, notes) => {
    const id = slug_(pub);
    if (existing.indexOf(id) >= 0) return;
    const row = cols.map(h => h === 'id' ? id : h === 'publisher' ? pub : h === 'status' ? status
      : h === 'spec_source' ? source || '' : h === 'notes' ? notes || '' : h === 'updated_by' ? 'Setup' : h === 'updated_at' ? now
      : (spec && spec[h] !== undefined ? spec[h] : ''));
    sh.appendRow(row);
    existing.push(id);
  };
  add('Hulu', HULU, 'Ready', INNOVID_URL, 'From Innovid video specs (based on Hulu guidelines).');
  OFFICIAL.forEach(o => add(o[0], o[1], 'Ready', o[2], o[3]));
  add('Full-episode player / Roku (Innovid)', Object.assign({}, HULU, { loudTarget: -23, loudTol: 2, tpMax: -1, tpMin: '' }), 'Ready', INNOVID_URL,
    'Innovid FEP/Roku audio rules; video rules same as Hulu.');
  SEED_PUBLISHERS.forEach(p => add(p, null, 'Needs specs', '', ''));

  let hi = ss.getSheetByName(HISTORY) || ss.insertSheet(HISTORY);
  if (hi.getLastRow() === 0) {
    hi.appendRow(['timestamp', 'id', 'publisher', 'action', 'updated_by', 'spec_json']);
    hi.setFrozenRows(1);
    hi.getRange(1, 1, 1, 6).setFontWeight('bold');
  }
  if (!PropertiesService.getScriptProperties().getProperty('TEAM_KEY')) {
    Logger.log('Set the team key: Project Settings > Script Properties > add TEAM_KEY.');
  }
}

/* ---------------- Web app ---------------- */
function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.action === 'list' || !p.action) return json_({ ok: true, profiles: readRows_().map(rowToProfile_) });
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) { return json_({ ok: false, error: String(err) }); }
}

// The page posts text/plain JSON (avoids a CORS preflight): { action, key, name, ... }
function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: 'Bad request' }); }
  if (!checkKey_(body.key)) return json_({ ok: false, error: 'Team key is not correct.' });
  try {
    if (body.action === 'checkKey') return json_({ ok: true });
    if (body.action === 'save') return json_(save_(body));
    if (body.action === 'fetchSpecPage') return json_(fetchSpecPage_(body.url));
    return json_({ ok: false, error: 'Unknown action' });
  } catch (err) { return json_({ ok: false, error: String(err) }); }
}

/* ---------------- Save ---------------- */
function save_(body) {
  const name = String(body.name || '').trim();
  const pub = String((body.profile && body.profile.publisher) || '').trim();
  if (!name) return { ok: false, error: 'Your name is required.' };
  if (!pub) return { ok: false, error: 'Publisher name is required.' };
  const prof = body.profile;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = SpreadsheetApp.getActive().getSheetByName(SPECS);
    ensureHeaders_(sh);
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const id = prof.id && prof.id !== 'new' ? String(prof.id) : slug_(pub);
    const data = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues() : [];
    let rowIdx = data.findIndex(r => String(r[headers.indexOf('id')]) === id);
    const now = new Date();
    const ready = ['width', 'height', 'fps', 'loudTarget'].every(k => prof[k] !== '' && prof[k] !== null && prof[k] !== undefined);
    const values = headers.map(h => {
      if (h === 'id') return id;
      if (h === 'publisher') return pub;
      if (h === 'status') return ready ? 'Ready' : 'Needs specs';
      if (h === 'updated_by') return name;
      if (h === 'updated_at') return now;
      if (h === 'spec_source' || h === 'notes') return clean_(prof[h]);
      if (SPEC_FIELDS.indexOf(h) >= 0) return clean_(prof[h]);
      return rowIdx >= 0 ? data[rowIdx][headers.indexOf(h)] : '';
    });
    if (rowIdx >= 0) sh.getRange(rowIdx + 2, 1, 1, headers.length).setValues([values]);
    else sh.appendRow(values);
    const spec = {};
    SPEC_FIELDS.concat(['spec_source', 'notes']).forEach(k => spec[k] = prof[k] === undefined ? '' : prof[k]);
    SpreadsheetApp.getActive().getSheetByName(HISTORY).appendRow([now, id, pub, rowIdx >= 0 ? 'update' : 'create', name, JSON.stringify(spec)]);
    return { ok: true, profile: rowToProfile_(objFromRow_(headers, values)) };
  } finally { lock.releaseLock(); }
}

/* ---------------- Fill from a spec page ---------------- */
function fetchSpecPage_(url) {
  url = String(url || '').trim();
  if (!/^https:\/\//i.test(url)) return { ok: false, error: 'Use a full https:// link.' };
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  const code = res.getResponseCode();
  if (code >= 400) return { ok: false, error: 'The page returned HTTP ' + code + '. It may need a login.' };
  const type = String(res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || '');
  if (/pdf/i.test(type)) return { ok: false, error: 'That link is a PDF. Download the template and enter the values from the PDF instead.' };
  const text = res.getContentText()
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|tr|div|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&plusmn;/g, '±').replace(/&times;/g, 'x').replace(/&#\d+;/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return { ok: true, url: url, text: text.slice(0, 60000) };
}

/* ---------------- Helpers ---------------- */
// Add any spec column a newer version of this script introduced (e.g. altRes, fpsRangeMin) to an existing sheet.
function ensureHeaders_(sh) {
  const have = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
  HEADERS.filter(h => have.indexOf(h) < 0).forEach(h => {
    sh.getRange(1, sh.getLastColumn() + 1).setValue(h).setFontWeight('bold');
  });
}
function readRows_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SPECS);
  if (!sh || sh.getLastRow() < 2) return [];
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  return sh.getRange(2, 1, sh.getLastRow() - 1, headers.length).getValues()
    .map(r => objFromRow_(headers, r)).filter(o => o.id && o.publisher);
}
function objFromRow_(headers, row) { const o = {}; headers.forEach((h, i) => o[h] = row[i]); return o; }
function rowToProfile_(o) {
  const p = { id: String(o.id), name: String(o.publisher), status: String(o.status || ''), source: String(o.spec_source || ''),
    notes: String(o.notes || ''), updatedBy: String(o.updated_by || ''),
    updatedAt: o.updated_at instanceof Date ? o.updated_at.toISOString() : String(o.updated_at || '') };
  SPEC_FIELDS.forEach(k => p[k] = o[k] === undefined || o[k] === null ? '' : o[k]);
  return p;
}
function checkKey_(key) {
  const real = PropertiesService.getScriptProperties().getProperty('TEAM_KEY');
  return !!real && String(key || '') === real;
}
function slug_(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60); }
function clean_(v) { if (v === undefined || v === null) return ''; const s = String(v).trim().slice(0, 500); return /^[=+\-@]/.test(s) && isNaN(Number(s)) ? "'" + s : s; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
