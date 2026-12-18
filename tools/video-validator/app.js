// Video Spec Validator - Platform Solutions
// Metadata: mediainfo.js. Deep checks (loudness, true peak, silence, black, slate, bars, interlace, thumbnail): ffmpeg.wasm.
// Everything runs in the browser; files are mounted read-only (WORKERFS), never uploaded.

import mediaInfoFactory from './vendor/mediainfo/mediainfo.js';
import { FFmpeg } from './vendor/ffmpeg/index.js';

const BASE = new URL('./', import.meta.url).href;

/* ---------------- Spec profiles ---------------- */
const HULU = {
  id: 'hulu', name: 'Hulu (Innovid spec, default)',
  maxSizeMB: 1024, recSizeMB: 200, durations: '15,30,60', durTol: 0.5,
  width: 1920, height: 1080, altRes: '', fps: '23.976,25,29.97', fpsRangeMin: 23.976, fpsRangeMax: 30, minVideoMbps: 15, requireCBR: 1,
  audioCodecs: 'PCM,AAC', minAudioKbps: 192, bitDepths: '16,24', sampleRate: 48000, sampleRatesWarn: '44100', channels: 2, maxAudioStreams: 1,
  loudTarget: -24, loudTol: 2, tpMax: -6, tpMin: '', maxSilence: 1.5,
  maxEdgeBlack: 0.5, slateMin: 1.0, endCardMax: 10, barsPct: 1.0, interlacePct: 90,
};
// Publisher-official profiles (pulled Dec 3, 2026). Detection thresholds (silence, black, slate, end card, bars,
// interlace) are not published by any of these publishers, so they keep the Innovid defaults above.
const DISNEY = {
  ...HULU, maxSizeMB: 1946, recSizeMB: 250, durations: '15,30,45,60,75,90',
  altRes: '1280x720', fps: '23.976,24,25,29.97,30', minVideoMbps: 10, requireCBR: 1,
  minAudioKbps: 192, sampleRate: 48000, loudTarget: -24, loudTol: 2, tpMax: -2, tpMin: '',
};
const BUILTIN = [
  { ...HULU, source: 'https://help.innovid.com/hc/en-us/articles/360010487857-Understanding-Innovid-Video-Specs', notes: 'Built-in copy of Innovid video specs (based on Hulu guidelines).' },
  { ...DISNEY, id: 'hulu-disney', name: 'Hulu (Disney official)',
    source: 'https://products.disneyadvertising.com/video-commercial/',
    notes: 'Disney Video Commercial page (no date shown; pulled Dec 3, 2026). 1.9 GB max for VAST/CM360-served (250 MB if Hulu-served). 1280x720 accepted, 1080p preferred. Audio 192 kbps / 48 kHz per Disney decline reasons (Jul 10, 2025). Disney publishes no loudness or true-peak target: -24 LKFS ±2 (CALM) and -2 dBTP are assumed. Spot lengths not listed on the Hulu page; uses the Disney+ list.' },
  { ...DISNEY, id: 'disney-plus', name: 'Disney+ (Disney official)',
    source: 'https://files.disneyadvertising.com/MediaKit/Disney-Plus/disneyplus_video.pdf',
    notes: 'Disney+ Video Ad spec, last updated Mar 5, 2026. :15 to :90, H.264 High profile or ProRes, CBR 10-40 Mbps, 250 MB Disney-hosted / 1.9 GB VAST. Keep the top-right 220x135 px clear (Ad badge and timer). Loudness and true peak not published: -24 LKFS ±2 and -2 dBTP assumed.' },
  { ...HULU, id: 'espn', name: 'ESPN (WatchESPN / ESPN+)',
    maxSizeMB: 100, recSizeMB: 100, durations: '15,30', altRes: '1280x720', fps: '29.97', minVideoMbps: 6, requireCBR: 0,
    audioCodecs: 'AAC', minAudioKbps: 192, sampleRate: 48000, loudTarget: -23, loudTol: 2, tpMax: -2, tpMin: '',
    source: 'https://www.espn.com/adspecs/US/espn/watch-espn-midroll.html',
    notes: 'ESPN WatchESPN Mid-Roll spec for ESPN-served files (no date shown; pulled Dec 3, 2026): 1280x720 minimum, 16:9, 29.97 fps, MP4/MOV H.264 6 Mbps, 100 MB max, AAC 192 kbps 48 kHz, normalized to -23 dBFS (read here as -23 LKFS). VAST 2.0 only, no VPAID; VAST media files must be MP4 under 50 MB with at least one 2-30 Mbps file and one under 1.5 Mbps.' },
  { ...HULU, id: 'peacock', name: 'Peacock / NBCU (mezzanine)',
    maxSizeMB: 10240, recSizeMB: 10240, durations: '6,15,30,45,60,90', altRes: '', fps: '23.976,25,29.97', minVideoMbps: 15, requireCBR: 0,
    minAudioKbps: 192, sampleRate: 48000, loudTarget: -24, loudTol: 2, tpMax: -2, tpMin: '',
    source: 'https://together.nbcuni.com/nbcu-creative-guidelines/peacock',
    notes: 'NBCU Peacock creative guidelines (no date shown; pulled Dec 3, 2026). Mezzanine: 1920x1080 minimum, ProRes 422 HQ or H.264, over 15 Mbps (15-30 recommended), 10 GB max, PCM or AAC 192 kbps 48 kHz, -24 LKFS ±2 (CALM), under -2 dB. VAST 2.0 tags need 4 renditions (Mezz, High, Medium, Low), one duration per tag, Ad-ID required. Keep the 320x80 box at X:128, Y:943 clear (countdown clock). :90 by request only.' },
  { ...HULU, id: 'fep-roku', name: 'Full-episode player / Roku', loudTarget: -23, loudTol: 2, tpMax: -1, tpMin: '', notes: 'Built-in copy of Innovid FEP/Roku audio rules.' },
];
const SPEC_KEYS = Object.keys(HULU).filter(k => k !== 'id' && k !== 'name');
const FIELDS = [
  ['maxSizeMB', 'Max file size (MB), fail above'], ['recSizeMB', 'Recommended size (MB), warn above'],
  ['durations', 'Allowed spot lengths (s, comma list)'], ['durTol', 'Duration tolerance (± s)'],
  ['width', 'Width (px)'], ['height', 'Height (px)'], ['altRes', 'Also accepted resolutions, warn (e.g. 1280x720)'], ['fps', 'Allowed frame rates (comma list)'], ['fpsRangeMin', 'Frame rate range, warn inside (min fps)'], ['fpsRangeMax', 'Frame rate range, warn inside (max fps)'],
  ['minVideoMbps', 'Min video bitrate (Mbps, ProRes exempt)'], ['requireCBR', 'Require constant bitrate (1 = yes, 0 = no)'],
  ['audioCodecs', 'Allowed audio codecs'], ['minAudioKbps', 'Min audio bitrate (kbps, PCM exempt)'],
  ['bitDepths', 'Allowed audio bit depths (PCM)'], ['sampleRate', 'Sample rate (Hz)'], ['sampleRatesWarn', 'Also accepted sample rates, warn (Hz, comma list)'], ['channels', 'Audio channels'],
  ['maxAudioStreams', 'Max audio streams'], ['loudTarget', 'Loudness target (LKFS)'], ['loudTol', 'Loudness tolerance (±)'],
  ['tpMax', 'True peak max (dBTP)'], ['tpMin', 'True peak min (dBTP, blank = none)'], ['maxSilence', 'Longest silence allowed (s)'],
  ['maxEdgeBlack', 'Black at head/tail allowed (s)'], ['slateMin', 'Still frame at head/tail flagged at (s)'], ['endCardMax', 'End card: fail if one still runs over (s, blank = never)'],
  ['barsPct', 'Bars: min edge size (% of frame)'], ['interlacePct', 'Interlaced frames to warn on when not flagged (%)'],
];

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('vv:' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('vv:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

// Shared spec list: Apps Script web app URL (see apps-script/SETUP.md). Blank = built-in profiles only.
const DEFAULT_SPEC_API = '';
// A browser-only override (set in devtools) is used for testing a new deployment before it goes in the code.
const SPEC_API = store.get('specApi') || DEFAULT_SPEC_API;

let profiles = BUILTIN.map(p => ({ ...p, status: 'Ready', builtin: true }));
let remoteOk = false;
const isReady = p => p.status === 'Ready';

// Several publishers can be checked at once. `selected` = ticked in the Spec profiles menu (in order),
// `hidden` = selected but toggled off in the publisher buttons, `work` = working copy of each profile
// (spec edits live here until saved), `editId` = the profile open in the spec editor.
let work = {};
let selected = (() => { const s = store.get('selected'); if (Array.isArray(s)) return s; const one = store.get('profile'); return [one || 'hulu']; })();
let hidden = new Set(store.get('hidden') || []);
let editId = selected[0] || 'hulu';
let active = null; // = work[editId], set by renderProfiles()
function resolveProfile(p) {
  const base = isReady(p) ? {} : { ...HULU }; // no saved specs yet: start from Hulu values
  return { ...base, ...Object.fromEntries(Object.entries(p).filter(([k, v]) => !(SPEC_KEYS.includes(k) && v === '' && !isReady(p)))), id: p.id, name: p.name };
}
function prof(id) {
  if (work[id]) return work[id];
  const p = profiles.find(x => x.id === id);
  return p ? (work[id] = resolveProfile(p)) : null;
}
function scopeProfiles() { return selected.filter(id => !hidden.has(id)).map(prof).filter(Boolean); }
function persistScope() { store.set('selected', selected.filter(id => id !== '__new')); store.set('hidden', [...hidden].filter(id => selected.includes(id))); }

/* ---------------- Helpers ---------------- */
const $ = s => document.querySelector(s);
const num = v => (v === undefined || v === null || v === '' || isNaN(+v)) ? null : +v;
const list = s => String(s ?? '').split(',').map(x => x.trim()).filter(Boolean);
const numList = s => list(s).map(Number).filter(n => !isNaN(n));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f1 = n => n == null ? '—' : (+n).toFixed(1);
const f2 = n => n == null ? '—' : (+n).toFixed(2);

/* ---------------- State ---------------- */
const items = []; // { id, file?, m (measurements), status, progress, stage, error, open, demo }
const EMPTY_HTML = '<div class="empty">No files yet. Drop files above, or click <b>Load demo</b> to see sample results. New here? <button class="linkbtn" data-guide>Read the instructions</button>.</div>';
let filter = 'all';
let seq = 0;

/* ---------------- Metadata (mediainfo) ---------------- */
let miPromise = null;
function getMediaInfo() {
  if (!miPromise) miPromise = mediaInfoFactory({ format: 'object', full: true, locateFile: () => BASE + 'vendor/mediainfo/MediaInfoModule.wasm' });
  return miPromise;
}
let miLock = Promise.resolve();
async function readMetadata(file) {
  // One MediaInfo instance, one file at a time (it's fast); ffmpeg checks run in parallel.
  const turn = miLock; let release; miLock = new Promise(r => release = r);
  await turn;
  try { return await readMetadataNow(file); } finally { release(); }
}
async function readMetadataNow(file) {
  const mi = await getMediaInfo();
  const res = await mi.analyzeData(file.size, async (size, offset) => new Uint8Array(await file.slice(offset, offset + size).arrayBuffer()));
  const tracks = res?.media?.track || [];
  const g = tracks.find(t => t['@type'] === 'General') || {};
  const v = tracks.find(t => t['@type'] === 'Video');
  const auds = tracks.filter(t => t['@type'] === 'Audio');
  const a = auds[0];
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  let container = g.Format || 'Unknown';
  if (g.Format === 'MPEG-4') container = (g.Format_Profile === 'QuickTime' || ext === 'mov') ? 'MOV' : 'MP4';
  const fpsMode = v ? (v.FrameRate_Mode || (v.FrameRate_Minimum && v.FrameRate_Maximum && v.FrameRate_Minimum !== v.FrameRate_Maximum ? 'VFR' : 'CFR')) : null;
  return {
    name: file.name, sizeBytes: file.size, container, containerRaw: [g.Format, g.Format_Profile].filter(Boolean).join(' / '),
    duration: num(g.Duration) ?? num(v?.Duration),
    v: v ? {
      codec: v.Format, profile: v.Format_Profile || '', level: v.Format_Level || '',
      width: num(v.Width), height: num(v.Height), dar: num(v.DisplayAspectRatio),
      fps: num(v.FrameRate) ?? num(v.FrameRate_Nominal), fpsMode,
      fpsMin: num(v.FrameRate_Minimum), fpsMax: num(v.FrameRate_Maximum),
      scanType: v.ScanType || v.ScanType_Original || '', chroma: v.ChromaSubsampling || '', bitrate: num(v.BitRate) ?? num(v.BitRate_Nominal) ?? num(v.BitRate_Maximum),
      bitrateMode: v.BitRate_Mode || '', bitDepth: num(v.BitDepth),
    } : null,
    audioStreams: auds.length,
    a: a ? { codec: a.Format, bitrate: num(a.BitRate) ?? num(a.BitRate_Nominal), bitDepth: num(a.BitDepth), sampleRate: num(a.SamplingRate), channels: num(a.Channels) } : null,
  };
}

/* ---------------- Deep checks (ffmpeg.wasm) ---------------- */
// One analyzer per parallel slot ("lane"). Each file being checked uses its own lane's analyzer.
const lanes = []; // [{ ff, loading, busy }]
function stopLane(lane) { if (lane?.ff) { try { lane.ff.terminate(); } catch { /* already stopped */ } } if (lane) { lane.ff = null; lane.loading = null; } }
// Free the analyzers' memory once nothing is left to check, so playback has the RAM.
// The next drop reloads them from the browser cache (a second or two).
function unloadAnalyzers() {
  lanes.forEach(stopLane);
  if (miPromise) { const p = miPromise; miPromise = null; p.then(mi => { try { mi.close(); } catch { /* ignore */ } }).catch(() => {}); }
}
async function getFFmpeg(lane, onStage) {
  if (lane.ff) return lane.ff;
  if (!lane.loading) {
    lane.loading = (async () => {
      onStage?.('Loading analyzer (first run downloads about 32 MB)');
      const inst = new FFmpeg();
      await inst.load({ coreURL: BASE + 'vendor/ffmpeg-core/ffmpeg-core.js', wasmURL: BASE + 'vendor/ffmpeg-core/ffmpeg-core.wasm' });
      lane.ff = inst;
      return inst;
    })();
  }
  return lane.loading;
}

/* How many files to check at once: Auto picks from the computer's cores and memory. */
function autoParallel() {
  // Browsers report memory capped at 8 GB, so use it only to hold small machines to 1; size by cores otherwise.
  // 4 threads -> 1, 8 -> 2, 12 (e.g. i7-1265U) -> 3, 16+ -> 4.
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory; // GB; not reported by Firefox/Safari
  if (mem && mem <= 4) return 1;
  return Math.max(1, Math.min(4, Math.round(cores / 4)));
}
function parallelCount() {
  const v = $('#parallel')?.value || 'auto';
  return v === 'auto' ? autoParallel() : Math.max(1, Math.min(4, +v || 1));
}

function parseDeep(lines, duration) {
  const out = { vfr: null, idet: null, crop: null, black: [], freeze: [], loudness: null, truePeak: null, silences: [] };
  let inSummary = false, inTP = false, fz = null, sil = null;
  const cropVotes = {};
  for (const raw of lines) {
    const L = raw.trim();
    let m;
    if ((m = L.match(/VFR:\s*([\d.]+)\s*\((\d+)\/(\d+)\)/))) out.vfr = { ratio: +m[1], vfr: +m[2], cfr: +m[3] };
    if ((m = L.match(/Multi frame detection:\s*TFF:\s*(\d+)\s*BFF:\s*(\d+)\s*Progressive:\s*(\d+)\s*Undetermined:\s*(\d+)/))) {
      out.idet = { tff: +m[1], bff: +m[2], prog: +m[3], und: +m[4] };
    }
    if ((m = L.match(/x1:(-?\d+)\s+x2:(-?\d+)\s+y1:(-?\d+)\s+y2:(-?\d+)/))) {
      // per-frame bounds; skip all-black frames (x1 > x2 or y1 > y2)
      if (+m[1] <= +m[2] && +m[3] <= +m[4]) { const k = `${m[1]},${m[2]},${m[3]},${m[4]}`; cropVotes[k] = (cropVotes[k] || 0) + 1; }
    }
    if ((m = L.match(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/))) out.black.push({ s: +m[1], e: +m[2] });
    if ((m = L.match(/freeze_start:\s*([\d.]+)/))) fz = { s: +m[1], e: null };
    if ((m = L.match(/freeze_end:\s*([\d.]+)/)) && fz) { fz.e = +m[1]; out.freeze.push(fz); fz = null; }
    if ((m = L.match(/silence_start:\s*(-?[\d.]+)/))) sil = { s: Math.max(0, +m[1]), e: null };
    if ((m = L.match(/silence_end:\s*([\d.]+)/)) && sil) { sil.e = +m[1]; out.silences.push(sil); sil = null; }
    if (/Summary:\s*$/.test(L)) inSummary = true;
    if (inSummary && (m = L.match(/^I:\s*(-?[\d.]+|-inf)\s*LUFS/))) out.loudness = m[1] === '-inf' ? -99 : +m[1];
    if (inSummary && /^True peak:/.test(L)) inTP = true;
    if (inSummary && inTP && (m = L.match(/^Peak:\s*(-?[\d.]+|-inf)\s*dBFS/))) { out.truePeak = m[1] === '-inf' ? -99 : +m[1]; inTP = false; }
  }
  const top = Object.entries(cropVotes).sort((a, b) => b[1] - a[1])[0];
  if (top) { const [x1, x2, y1, y2] = top[0].split(',').map(Number); out.crop = { x1, x2, y1, y2 }; }
  if (fz) { fz.e = duration; out.freeze.push(fz); }
  if (sil) { sil.e = duration; out.silences.push(sil); }
  return out;
}

async function jpgDataUrl(inst, file) {
  const data = await inst.readFile(file);
  try { await inst.deleteFile(file); } catch { /* ignore */ }
  return new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(new Blob([data], { type: 'image/jpeg' })); });
}
async function runDeep(item, onProgress, onStage, lane) {
  const { file, m } = item;
  const inst = await getFFmpeg(lane, onStage);
  onStage?.('Analyzing');
  const dir = '/in' + (++seq);
  await inst.createDir(dir);
  await inst.mount('WORKERFS', { files: [file] }, dir);
  const path = `${dir}/${file.name}`;
  const lines = [];
  const logCb = ({ message }) => { for (const l of String(message).split('\n')) lines.push(l); };
  const progCb = ({ progress }) => { if (progress >= 0 && progress <= 1) onProgress?.(progress); };
  inst.on('log', logCb); inst.on('progress', progCb);
  try {
    const chains = [], maps = [];
    if (m.v) {
      chains.push('[0:v:0]vfrdet,idet,cropdetect=limit=0.1:round=2:reset=1,blackdetect=d=0.1:pix_th=0.10,freezedetect=n=0.003:d=0.5[vo]');
      maps.push('-map', '[vo]');
    }
    if (m.audioStreams > 0) {
      chains.push('[0:a:0]ebur128=peak=true:framelog=verbose,silencedetect=n=-60dB:d=0.5[ao]');
      maps.push('-map', '[ao]');
    }
    if (chains.length) await inst.exec(['-hide_banner', '-nostats', '-i', path, '-filter_complex', chains.join(';'), ...maps, '-f', 'null', '-']);
    const deep = parseDeep(lines, m.duration);
    deep.ok = true;
    // Frame grab of each head/tail still so reviewers can see if it's a logo card or a slate
    deep.stillImgs = {};
    const grabs = edgeStills(deep.freeze, m.duration).flatMap(c => c.segs).filter(f => f.e - f.s >= 0.5).slice(0, 6);
    for (const f of grabs) {
      try {
        const t = f.s + Math.min(1, (f.e - f.s) / 2);
        await inst.exec(['-hide_banner', '-ss', String(t), '-i', path, '-frames:v', '1', '-vf', 'scale=240:-2', '-q:v', '6', '/still.jpg']);
        deep.stillImgs[f.s.toFixed(2)] = await jpgDataUrl(inst, '/still.jpg');
      } catch { /* optional */ }
    }
    if (m.v) {
      try {
        const t = Math.max(0, (m.duration || 2) / 2);
        await inst.exec(['-hide_banner', '-ss', String(t), '-i', path, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '6', '/thumb.jpg']);
        m.thumb = await jpgDataUrl(inst, '/thumb.jpg');
      } catch { /* thumbnail is optional */ }
    }
    return deep;
  } finally {
    inst.off('log', logCb); inst.off('progress', progCb);
    try { await inst.unmount(dir); await inst.deleteDir(dir); } catch { /* ignore */ }
  }
}

/* ---------------- Rules ---------------- */
// Merge back-to-back still stretches (a logo settling in shows up as several) and keep the ones touching the head or tail.
function edgeStills(freeze, dur) {
  // Chains of back-to-back still segments touching the head or tail. Each segment is a distinct held image
  // (freezedetect starts a new one when the picture changes), so segments are judged on their own.
  const chains = [];
  for (const f of [...(freeze || [])].sort((a, b) => a.s - b.s)) {
    const last = chains[chains.length - 1];
    if (last && f.s - last.e <= 0.15) { last.e = Math.max(last.e, f.e); last.segs.push({ s: f.s, e: f.e }); }
    else chains.push({ s: f.s, e: f.e, segs: [{ s: f.s, e: f.e }] });
  }
  return chains.filter(c => c.s <= 0.2 || c.e >= (dur || 0) - 0.25);
}
// Publisher note: how one measured value fares against the other ready profiles (like Innovid's
// "meets Hulu >= 15,000 kbps, below Peacock >= 20,000 kbps"). Profiles with the same threshold are grouped.
function pubNote(P, need, passes, fmt) {
  const others = (typeof profiles !== 'undefined' ? profiles : []).filter(Q => Q.id !== P.id && Q.id !== '__new' && Q.status === 'Ready');
  if (!others.length) return '';
  const groups = new Map(); // "meets|label" -> names
  for (const Q of others) {
    const t = need(Q); if (t == null) continue;
    const key = (passes(Q, t) ? 'Meets ' : 'Misses ') + fmt(t);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(Q.name);
  }
  if (!groups.size) return '';
  const parts = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, names]) => `${k}: ${names.join(', ')}`);
  return parts.join('. ') + '.';
}
function evaluate(m, P) {
  const C = [];
  const add = (group, label, expected, actual, status, fix = '', imgs = [], note = '') => C.push({ group, label, expected, actual, status, fix, imgs, note });
  const v = m.v, a = m.a, d = m.deep || {};
  const deepOk = !!d.ok;

  // File
  const mb = m.sizeBytes / 1048576;
  add('File', 'Container', 'MP4 (preferred) or MOV', m.container,
    m.container === 'MP4' ? 'pass' : m.container === 'MOV' ? 'pass' : 'fail',
    m.container === 'MP4' || m.container === 'MOV' ? '' : 'Re-export as MP4 (H.264) or MOV (ProRes).');
  add('File', 'File size', `Under ${P.maxSizeMB} MB${+P.recSizeMB && +P.recSizeMB < +P.maxSizeMB ? ` (${P.recSizeMB} MB recommended)` : ''}`, `${f1(mb)} MB`,
    mb > +P.maxSizeMB ? 'fail' : mb > +P.recSizeMB ? 'warn' : 'pass',
    mb > +P.maxSizeMB ? 'File is over the size limit; re-export at a lower bitrate that still meets the minimum.' : mb > +P.recSizeMB ? 'Above the recommended size; acceptable, but large files slow down transcoding.' : '');
  const durs = numList(P.durations), tol = +P.durTol;
  if (m.duration == null) add('File', 'Duration', `${durs.join('/')}s ±${tol}`, 'Unknown', 'skip');
  else {
    const near = durs.reduce((b, x) => Math.abs(x - m.duration) < Math.abs(b - m.duration) ? x : b, durs[0]);
    const ok = durs.length === 0 || Math.abs(near - m.duration) <= tol;
    add('File', 'Duration', durs.length ? `${durs.join('/')}s ±${tol}s` : 'Any', `${f2(m.duration)}s`, ok ? 'pass' : 'fail',
      ok ? '' : `Spot length is ${f2(m.duration)}s; nearest allowed length is ${near}s. Trim or re-export to spec length.`);
  }

  // Video
  if (!v) add('Video', 'Video stream', 'Present', 'None found', 'fail', 'File has no video track.');
  else {
    const isProRes = /prores/i.test(v.codec), isAVC = /avc|h\.?264/i.test(v.codec);
    add('Video', 'Codec / profile', 'H.264 Main or High, or ProRes 422 / HQ / LT / 4444', `${v.codec} ${v.profile}${v.level ? '@L' + v.level : ''}`.trim(),
      isAVC ? (/^(main|high)/i.test(v.profile) ? 'pass' : 'warn') : isProRes ? (/proxy/i.test(v.profile) ? 'warn' : 'pass') : 'fail',
      isAVC && !/^(main|high)/i.test(v.profile) ? 'Re-encode with the H.264 High or Main profile.' : isProRes && /proxy/i.test(v.profile) ? 'ProRes Proxy is low quality; send ProRes 422 HQ or the H.264 master.' : (!isAVC && !isProRes ? 'Re-export as H.264 MP4 or ProRes MOV.' : ''));
    const resOk = v.width === +P.width && v.height === +P.height;
    const alt = list(P.altRes).map(x => x.toLowerCase().replace(/\s/g, '').split(/x|×/).map(Number));
    const bigger = !resOk && v.width >= +P.width && v.height >= +P.height && v.dar != null && Math.abs(v.dar - 16 / 9) < 0.01;
    const altOk = !resOk && (bigger || alt.some(([w, h]) => w === v.width && h === v.height));
    const altTxt = alt.length ? ` (${list(P.altRes).join(', ')} accepted)` : '';
    add('Video', 'Resolution', `${P.width} x ${P.height}${altTxt}`, `${v.width} x ${v.height}`, resOk ? 'pass' : altOk ? 'warn' : 'fail',
      resOk ? '' : bigger ? `Larger than ${P.width} x ${P.height}; it will be scaled down. Export at ${P.width} x ${P.height} to control the result.`
        : altOk ? `Accepted, but ${P.width} x ${P.height} is preferred. Send the full-resolution master if you have it.`
        : `Re-export at ${P.width} x ${P.height} from the master. Do not upscale a smaller file.`);
    const darOk = v.dar != null && Math.abs(v.dar - 16 / 9) < 0.01;
    add('Video', 'Display aspect ratio', '16:9', v.dar ? `${v.dar.toFixed(3)}:1` : 'Unknown', darOk ? 'pass' : 'fail',
      darOk ? '' : 'Display aspect must be 16:9 with square pixels.');
    const fpsList = numList(P.fps);
    const fpsOk = v.fps != null && fpsList.some(x => Math.abs(x - v.fps) < 0.01);
    const rMin = num(P.fpsRangeMin), rMax = num(P.fpsRangeMax);
    const inRange = !fpsOk && v.fps != null && rMin != null && rMax != null && v.fps >= rMin - 0.01 && v.fps <= rMax + 0.01;
    add('Video', 'Frame rate', fpsList.join(', ') + ' fps' + (rMin != null && rMax != null ? ` (${rMin} to ${rMax} accepted)` : ''), v.fps != null ? `${(+v.fps).toFixed(3)} fps` : 'Unknown',
      v.fps == null ? 'skip' : fpsOk ? 'pass' : inRange ? 'warn' : 'fail',
      fpsOk || v.fps == null ? '' : inRange ? `Accepted by most publishers, but ${fpsList.join(', ')} fps is preferred. Use the master's native rate.`
        : `Re-export at the native frame rate of the master (${fpsList.join(', ')}). Remove any pull-down.`);
    const metaVfr = /^v/i.test(v.fpsMode || '');
    const detVfr = deepOk && d.vfr && d.vfr.ratio > 0.01;
    const vfr = metaVfr || detVfr;
    const vfrPct = deepOk && d.vfr ? ` (${(d.vfr.ratio * 100).toFixed(1)}% of frames off-cadence)` : '';
    add('Video', 'Frame rate mode', 'Constant (CFR)', vfr ? `Variable${v.fpsMin ? `, ${v.fpsMin} to ${v.fpsMax} fps` : ''}${vfrPct}` : (v.fpsMode || deepOk ? 'Constant' + vfrPct : 'Unknown'),
      vfr ? 'fail' : (v.fpsMode || deepOk) ? 'pass' : 'skip', vfr ? 'Re-export with a constant frame rate. Screen recordings and phone footage are often VFR.' : '');
    // Interlace: metadata flag or idet detection
    let ilStatus = 'pass', ilActual = v.scanType || 'Progressive';
    const metaIl = /interlac|mbaff/i.test(v.scanType);
    let pct = null;
    if (deepOk && d.idet) { const i = d.idet, tot = i.tff + i.bff + i.prog; pct = tot ? 100 * (i.tff + i.bff) / tot : 0; }
    // The file's own scan flag decides a fail; frame analysis alone can misread heavily compressed or synthetic footage, so it only warns.
    if (metaIl) { ilStatus = 'fail'; ilActual = `Flagged ${v.scanType}${pct != null ? `, ${pct.toFixed(0)}% frames detected interlaced` : ''}`; }
    else if (pct != null && pct >= (num(P.interlacePct) ?? 90)) { ilStatus = 'warn'; ilActual = `Progressive flag, but ${pct.toFixed(0)}% of frames look interlaced`; }
    else if (pct != null) ilActual = `Progressive (${pct.toFixed(0)}% of frames look interlaced)`;
    add('Video', 'Scan type', 'Progressive', ilActual, ilStatus, ilStatus === 'fail' ? 'Re-encode from the master using an auto-adaptive de-interlace filter.'
      : ilStatus === 'warn' ? 'Frame analysis suggests interlacing even though the file says progressive. Check motion edges for combing; if you see it, deinterlace and re-export.' : '');
    // Chroma subsampling (Innovid recommends 4:2:0; ProRes masters are normally 4:2:2)
    if (v.chroma === undefined) { /* measured before this check existed */ }
    else if (isProRes) add('Video', 'Chroma subsampling', '4:2:0 (ProRes exempt)', v.chroma || 'Unknown', 'na');
    else if (!v.chroma) add('Video', 'Chroma subsampling', '4:2:0', 'Not recorded', 'skip');
    else add('Video', 'Chroma subsampling', '4:2:0', v.chroma, v.chroma === '4:2:0' ? 'pass' : 'warn', v.chroma === '4:2:0' ? '' : 'Re-export with 4:2:0 chroma (yuv420p), the standard for H.264 delivery.');
    // Bitrate
    const mbps = v.bitrate != null ? v.bitrate / 1e6 : null;
    if (isProRes) add('Video', 'Video bitrate', `Above ${P.minVideoMbps} Mbps (waived for ProRes)`, mbps != null ? `${f1(mbps)} Mbps` : 'Unknown', 'na');
    else add('Video', 'Video bitrate', `Above ${P.minVideoMbps} Mbps`, mbps != null ? `${f1(mbps)} Mbps` : 'Unknown',
      mbps == null ? 'skip' : mbps >= +P.minVideoMbps ? 'pass' : 'warn', mbps != null && mbps < +P.minVideoMbps ? `Re-export at ${P.minVideoMbps} Mbps or higher from the master.` : '',
      [], mbps == null ? '' : pubNote(P, Q => num(Q.minVideoMbps), (Q, t) => mbps >= t, t => `≥ ${t} Mbps`));
    if (+P.requireCBR && !isProRes) {
      // Many MP4s don't record CBR/VBR at all; only flag files that explicitly declare variable bitrate.
      const mode = v.bitrateMode || '';
      const vbr = /^v/i.test(mode), cbr = /^c/i.test(mode);
      add('Video', 'Bitrate mode', 'Constant (CBR)', cbr ? 'CBR' : vbr ? 'VBR' : 'Not recorded in file (can\'t verify)', cbr ? 'pass' : vbr ? 'warn' : 'na',
        vbr ? 'Encode with constant bitrate (CBR). Many encoders default to VBR.' : '');
    }
    // Bars
    if (deepOk && d.crop && v.width && v.height) {
      const c = d.crop, top = Math.max(0, c.y1), bot = Math.max(0, v.height - 1 - c.y2), lef = Math.max(0, c.x1), rig = Math.max(0, v.width - 1 - c.x2);
      const th = +P.barsPct / 100;
      const letter = top >= v.height * th && bot >= v.height * th, pillar = lef >= v.width * th && rig >= v.width * th;
      const what = letter && pillar ? 'Windowboxed' : letter ? 'Letterboxed' : pillar ? 'Pillarboxed' : 'None';
      add('Video', 'Black bars', 'None', what === 'None' ? 'None detected' : `${what} (top ${top}, bottom ${bot}, left ${lef}, right ${rig} px)`,
        what === 'None' ? 'pass' : 'fail', what === 'None' ? '' : 'Picture must fill the full 16:9 frame. Re-export without baked-in bars.');
    } else add('Video', 'Black bars', 'None', 'Not measured', 'skip');
    // Head/tail black and slates
    if (deepOk) {
      const dur = m.duration || 0;
      const headB = d.black.filter(b => b.s <= 0.1).reduce((x, b) => Math.max(x, b.e - b.s), 0);
      const tailB = d.black.filter(b => b.e >= dur - 0.15).reduce((x, b) => Math.max(x, b.e - b.s), 0);
      const blk = Math.max(headB, tailB) > +P.maxEdgeBlack;
      add('Video', 'Black at head / tail', `Up to ${P.maxEdgeBlack}s`, `Head ${f1(headB)}s, tail ${f1(tailB)}s`, blk ? 'warn' : 'pass',
        blk ? 'Trim leading/trailing black so the spot starts and ends on picture.' : '');
      const isBlack = seg => d.black.some(b => b.s <= seg.s + 0.2 && b.e >= seg.e - 0.2);
      const chains = edgeStills(d.freeze, dur);
      const segsOf = c => c ? c.segs.filter(f => (f.e - f.s) >= +P.slateMin && !isBlack(f)) : [];
      const headChain = chains.find(c => c.s <= 0.2), tailChain = chains.find(c => c.e >= dur - 0.25 && c !== headChain);
      const head = segsOf(headChain), tail = segsOf(tailChain);
      const imgs = segs => d.stillImgs ? segs.map(f => d.stillImgs[f.s.toFixed(2)]).filter(Boolean) : [];
      const describe = segs => segs.map(f => `${f1(f.s)}s to ${f1(f.e)}s (${f1(f.e - f.s)}s)`).join(', then ');
      add('Video', 'Intro slate', 'None', head.length ? 'Still frame ' + describe(head) : 'None detected', head.length ? 'fail' : 'pass',
        head.length ? 'Picture holds still at the head, which usually means a slate. Remove it so the spot starts on program.' : '', imgs(head));
      const endMax = num(P.endCardMax);
      const longest = tail.reduce((x, f) => Math.max(x, f.e - f.s), 0);
      const longEnd = tail.length && endMax != null && longest > endMax + 0.05; // small tolerance for frame rounding
      add('Video', 'End card / outro hold', endMax != null ? `Each still up to ${endMax}s, review by eye` : 'Review by eye',
        tail.length ? `${tail.length > 1 ? tail.length + ' stills: ' : 'Still frame '}${describe(tail)}` : 'None detected', tail.length ? (longEnd ? 'fail' : 'warn') : 'pass',
        tail.length ? (longEnd ? `A single still holds longer than ${endMax}s, which looks like an outro slate. Confirm with creative.` : 'Picture holds still at the end. Fine if this is the intended logo or end card; make sure it is not a slate.') : '', imgs(tail));
    } else { add('Video', 'Black at head / tail', `Up to ${P.maxEdgeBlack}s`, 'Not measured', 'skip'); add('Video', 'Intro slate', 'None', 'Not measured', 'skip'); add('Video', 'End card / outro hold', 'Review by eye', 'Not measured', 'skip'); }
  }

  // Audio
  if (!m.audioStreams) add('Audio', 'Audio stream', '1 stream', 'None found', 'fail', 'File has no audio track. Even silent spots need a stereo track.');
  else {
    add('Audio', 'Audio streams', `Max ${P.maxAudioStreams}`, String(m.audioStreams), m.audioStreams > +P.maxAudioStreams ? 'fail' : 'pass',
      m.audioStreams > +P.maxAudioStreams ? 'Remove extra audio tracks; deliver one stereo mix.' : '');
    const codecs = list(P.audioCodecs).map(x => x.toUpperCase());
    const ac0 = (a.codec || '').toUpperCase(), ac = /MPEG AUDIO|^MP3/.test(ac0) ? 'MP3' : ac0, isPCM = ac === 'PCM';
    add('Audio', 'Audio codec', list(P.audioCodecs).join(' (preferred) or '), a.codec || 'Unknown', codecs.includes(ac) ? 'pass' : 'warn',
      codecs.includes(ac) ? '' : `Deliver ${list(P.audioCodecs).join(' or ')} audio.`);
    const kbps = a.bitrate != null ? a.bitrate / 1000 : null;
    if (isPCM) add('Audio', 'Audio bitrate', `${P.minAudioKbps} kbps minimum`, kbps ? `${Math.round(kbps)} kbps (PCM)` : 'PCM', 'na');
    else {
      // 2% tolerance: a 192 kbps AAC encode often measures 189-191 kbps.
      const aOk = kbps != null && kbps >= +P.minAudioKbps * 0.98;
      add('Audio', 'Audio bitrate', `${P.minAudioKbps} kbps minimum`, kbps != null ? `${Math.round(kbps)} kbps` : 'Unknown',
        kbps == null ? 'skip' : aOk ? 'pass' : 'warn', kbps != null && !aOk ? `Encode audio at ${P.minAudioKbps} kbps or higher.` : '');
    }
    if (isPCM) {
      const okD = numList(P.bitDepths).includes(a.bitDepth);
      add('Audio', 'Bit depth', numList(P.bitDepths).join(' or ') + '-bit', a.bitDepth ? `${a.bitDepth}-bit` : 'Unknown', okD ? 'pass' : 'fail', okD ? '' : 'Deliver 16 or 24-bit PCM.');
    } else add('Audio', 'Bit depth', numList(P.bitDepths).join(' or ') + '-bit', 'n/a for ' + (a.codec || 'compressed audio'), 'na');
    const srOk = a.sampleRate === +P.sampleRate;
    const srAlt = numList(P.sampleRatesWarn);
    const srWarn = !srOk && srAlt.includes(a.sampleRate);
    add('Audio', 'Sample rate', `${+P.sampleRate / 1000} kHz${srAlt.length ? ` (${srAlt.map(x => x / 1000).join(', ')} kHz accepted)` : ''}`, a.sampleRate ? `${a.sampleRate / 1000} kHz` : 'Unknown',
      a.sampleRate == null ? 'skip' : srOk ? 'pass' : srWarn ? 'warn' : 'fail',
      srOk || a.sampleRate == null ? '' : srWarn ? `Accepted, but ${+P.sampleRate / 1000} kHz is preferred. Resample if the master is ${+P.sampleRate / 1000} kHz.` : `Resample audio to ${+P.sampleRate / 1000} kHz.`);
    const chOk = a.channels === +P.channels;
    add('Audio', 'Channels', `${P.channels} (stereo)`, a.channels != null ? String(a.channels) : 'Unknown', chOk ? 'pass' : 'fail', chOk ? '' : 'Deliver a 2-channel stereo mix (no mono, no 5.1).');
    if (deepOk && d.loudness != null) {
      const lo = +P.loudTarget - +P.loudTol, hi = +P.loudTarget + +P.loudTol;
      const ok = d.loudness >= lo && d.loudness <= hi;
      add('Audio', 'Loudness', `${P.loudTarget} LKFS ±${P.loudTol}`, `${f1(d.loudness)} LKFS`, ok ? 'pass' : 'warn',
        ok ? '' : `Mix is ${d.loudness > hi ? 'too loud' : 'too quiet'}. Normalize to ${P.loudTarget} LKFS (ITU BS.1770).`, [],
        pubNote(P, Q => num(Q.loudTarget) == null ? null : [num(Q.loudTarget), num(Q.loudTol) ?? 2], (Q, [t, tol]) => d.loudness >= t - tol && d.loudness <= t + tol, ([t, tol]) => `${t} ±${tol}`));
    } else add('Audio', 'Loudness', `${P.loudTarget} LKFS ±${P.loudTol}`, 'Not measured', 'skip');
    if (deepOk && d.truePeak != null) {
      const max = num(P.tpMax), min = num(P.tpMin);
      const hot = max != null && d.truePeak > max, low = min != null && d.truePeak < min;
      add('Audio', 'True peak', min != null ? `${min} to ${max} dBTP` : `${max} dBTP max`, `${f1(d.truePeak)} dBTP`, hot || low ? 'warn' : 'pass',
        hot ? `Peaks are too hot. Limit true peak to ${max} dBTP.` : low ? `Peaks are below the ${min} dBTP floor; check the mix level.` : '', [],
        pubNote(P, Q => num(Q.tpMax), (Q, t) => d.truePeak <= t, t => `≤ ${t} dBTP`));
    } else add('Audio', 'True peak', `${P.tpMax} dBTP max`, 'Not measured', 'skip');
    if (deepOk) {
      const longest = d.silences.reduce((x, s) => Math.max(x, s.e - s.s), 0);
      const where = d.silences.find(s => s.e - s.s === longest);
      add('Audio', 'Silence', `No gap over ${P.maxSilence}s`, longest ? `Longest ${f1(longest)}s${where ? ` at ${f1(where.s)}s` : ''}` : 'None over 0.5s',
        longest > +P.maxSilence ? 'warn' : 'pass', longest > +P.maxSilence ? 'Silent stretch is longer than allowed. Fill with audio or confirm it is intentional.' : '');
    } else add('Audio', 'Silence', `No gap over ${P.maxSilence}s`, 'Not measured', 'skip');
  }
  const overall = C.some(c => c.status === 'fail') ? 'fail' : C.some(c => c.status === 'warn') ? 'warn' : 'pass';
  return { checks: C, overall };
}

/* ---------------- Processing queue ---------------- */
const VIDEO_RE = /\.(mp4|mov|m4v|mxf|webm|mkv|avi|mpg|mpeg|ts)$/i;
// entries: [{ file, path }] where path is the folder the file came from ('' for loose files)
function addFiles(entries) {
  clearDemo();
  let added = 0, skipped = 0;
  for (const { file: f, path } of entries) {
    if (!VIDEO_RE.test(f.name) && !/^video\//.test(f.type)) { skipped++; continue; }
    items.push({ id: ++seq, file: f, folder: path || '', m: { name: f.name, folder: path || '', sizeBytes: f.size }, status: 'queued', progress: 0, stage: 'Queued' });
    added++;
  }
  if (skipped || entries.some(e => e.path)) {
    $('#banner').innerHTML = `Added <b>${added}</b> video file${added === 1 ? '' : 's'}${skipped ? `, skipped <b>${skipped}</b> other file${skipped === 1 ? '' : 's'} (images, documents, etc.)` : ''}.`;
    $('#banner').classList.add('on');
  }
  render(); pump();
}
const dirOf = p => { const i = (p || '').replace(/^\//, '').lastIndexOf('/'); return i > 0 ? p.replace(/^\//, '').slice(0, i) : ''; };
// Walk dropped folders (Chrome/Edge/Firefox/Safari support webkitGetAsEntry), including subfolders.
async function walkEntry(entry, out) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push({ file, path: dirOf(entry.fullPath) });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej)); // returns at most ~100 per call
      if (!batch.length) break;
      for (const child of batch) await walkEntry(child, out);
    }
  }
}
async function filesFromDrop(dt) {
  // Entries must be read synchronously inside the drop event, before any await.
  const entries = [...(dt.items || [])].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files].map(file => ({ file, path: '' }));
  const out = [];
  drop.classList.add('over'); $('#dropText').textContent = 'Reading folders...';
  try { for (const en of entries) await walkEntry(en, out); }
  finally { drop.classList.remove('over'); $('#dropText').textContent = DROP_TEXT; }
  return out;
}
/* Pause checks while a video plays (toggle on the page, remembered per browser) */
const pauseOn = () => $('#pauseOnPlay')?.checked;
const playbackActive = () => [...document.querySelectorAll('#list video')].some(v => v.isConnected && !v.paused && !v.ended);
const checksPaused = () => pauseOn() && playbackActive();
let resumeWaiters = [];
function waitWhilePlaying() {
  if (!checksPaused()) return Promise.resolve();
  for (const i of items) if (i.status === 'queued') i.stage = 'Paused while a video plays';
  render(); updatePauseNote();
  return new Promise(r => resumeWaiters.push(r));
}
function onPlaybackChange() {
  if (checksPaused()) {
    // Stop the file being analyzed right now; it restarts from the beginning once playback stops.
    for (const busy of items.filter(i => i.status === 'busy' && i.deepRunning && i.lane)) { busy.interrupted = true; stopLane(busy.lane); }
  } else if (resumeWaiters.length) {
    const w = resumeWaiters; resumeWaiters = [];
    for (const i of items) if (i.status === 'queued') i.stage = 'Queued';
    w.forEach(f => f()); render();
  }
  updatePauseNote();
}
function updatePauseNote() {
  const el = $('#pauseNote'); if (!el) return;
  const waiting = items.some(i => i.status === 'queued' || i.status === 'busy');
  el.textContent = checksPaused() && waiting ? 'File checks are paused while a video plays. They pick back up when you pause it or it ends.' : '';
}
['play', 'playing', 'pause', 'ended', 'emptied'].forEach(t => $('#list').addEventListener(t, e => { if (e.target.tagName === 'VIDEO') onPlaybackChange(); }, true));

let activeLanes = 0;
function pump() {
  // Start lanes until we're at the chosen number of files at once (or out of queued files).
  const want = parallelCount();
  while (activeLanes < want && items.some(i => i.status === 'queued')) {
    let lane = lanes.find(l => !l.busy);
    if (!lane) { lane = { ff: null, loading: null, busy: false }; lanes.push(lane); }
    lane.busy = true; activeLanes++;
    runLane(lane).finally(() => {
      lane.busy = false; activeLanes--;
      if (activeLanes === 0) {
        if (!items.some(i => i.status === 'busy' || i.status === 'queued')) unloadAnalyzers();
        else pump();
        updatePauseNote();
      }
    });
  }
  // Fewer lanes wanted now (setting lowered): free the idle analyzers.
  lanes.filter(l => !l.busy).forEach(stopLane);
}
async function runLane(lane) {
  let it;
  while ((it = items.find(i => i.status === 'queued'))) {
    if (lanes.filter(l => l.busy).indexOf(lane) >= parallelCount()) return; // setting lowered: this lane stops after its current file
    await waitWhilePlaying();
    if (!items.includes(it) || it.status !== 'queued') continue;
    it.status = 'busy'; it.stage = 'Reading metadata'; it.progress = 0; render();
    try {
      it.m = await readMetadata(it.file);
      if (!items.includes(it)) continue; // cleared while reading metadata: skip the deep checks
      it.m.folder = it.folder;
      render();
      if (checksPaused()) { it.status = 'queued'; continue; } // a video started playing: wait, then redo this file
      try {
        it.deepRunning = true; it.lane = lane;
        it.m.deep = await runDeep(it, p => { it.progress = p; updateProgress(it); }, s => { it.stage = s; render(); }, lane);
      } catch (e) {
        if (!items.includes(it)) continue; // stopped by Clear: not an error
        if (it.interrupted) { it.interrupted = false; it.status = 'queued'; it.progress = 0; it.m = { name: it.file.name, folder: it.folder, sizeBytes: it.file.size }; continue; }
        console.error(e);
        it.m.deep = { ok: false, error: String(e?.message || e) };
        it.error = 'Deep checks could not run: ' + (e?.message || e);
      } finally { it.deepRunning = false; it.lane = null; }
      it.status = 'done';
    } catch (e) {
      console.error(e);
      it.status = 'done'; it.error = 'Could not read this file: ' + (e?.message || e);
    }
    render();
  }
}

/* ---------------- Rendering ---------------- */
const RANK = { pass: 0, warn: 1, fail: 2 };
const worst = arr => arr.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'pass');
const OVERALL_LBL = { pass: 'Pass', warn: 'Warnings', fail: 'Fail' };
const ICON = { pass: '✓', warn: '⚠', fail: '✗' };
const STATUS_LBL = { pass: '✅ Meets', warn: '⚠️ Outside rec.', fail: '❌ Does not meet', na: 'n/a', skip: 'Not measured' };
// Three levels, like Innovid: requirement (fail) blocks trafficking, recommendation (warn) is advice.
function verdictBanner(R) {
  const line = (P, r, multi) => {
    const f = r.checks.filter(c => c.status === 'fail').length, w = r.checks.filter(c => c.status === 'warn').length;
    const who = multi ? `<b>${esc(P.name)}:</b> ` : '';
    if (f) return `<div class="vb fail">${who}❌ ${f} requirement issue${f === 1 ? '' : 's'}${w ? `, ${w} outside recommendation` : ''}. Fix the requirement issues before trafficking.</div>`;
    if (w) return `<div class="vb warn">${who}⚠️ ${w} outside recommendation. Can still be trafficked; publisher transcoding usually corrects these, but review them first.</div>`;
    return `<div class="vb pass">${who}✅ Meets every requirement and recommendation.</div>`;
  };
  const multi = R.per.length > 1;
  return `<div class="verdict">${R.per.map(({ P, r }) => line(P, r, multi)).join('')}<div class="small muted vlegend">✅ Meets · ⚠️ Outside recommendation (warning) · ❌ Does not meet requirements · ℹ️ Publisher note</div></div>`;
}
const noteHtml = n => n ? `<div class="pnote">ℹ️ ${esc(n)}</div>` : '';
const checkKey = c => c.group + '|' + c.label;
// One evaluation per publisher that's showing. overall = the worst of them.
function resultOf(it) {
  if (!(it.status === 'done' && it.m.v !== undefined)) return null;
  const ps = scopeProfiles();
  if (!ps.length) return null;
  const per = ps.map(P => ({ P, r: evaluate(it.m, P) }));
  return { per, overall: worst(per.map(x => x.r.overall)) };
}
// Rows for the side-by-side table: every check that any showing publisher ran, in order.
function mergedChecks(R) {
  const order = [], seen = new Set();
  R.per.forEach(({ r }) => r.checks.forEach(c => { const k = checkKey(c); if (!seen.has(k)) { seen.add(k); order.push(c); } }));
  return order.map(c0 => {
    const k = checkKey(c0);
    const cells = R.per.map(({ r }) => r.checks.find(c => checkKey(c) === k) || null);
    const real = cells.find(c => c && c.status !== 'skip') || c0;
    return { group: c0.group, label: c0.label, actual: real.actual, imgs: cells.find(c => c?.imgs?.length)?.imgs, cells,
      fixes: [...new Set(cells.filter(c => c && (c.status === 'fail' || c.status === 'warn') && c.fix).map(c => c.fix))] };
  });
}

function factsLine(m) {
  const p = [];
  if (m.container) p.push(m.container);
  if (m.duration != null) p.push(f2(m.duration) + 's');
  if (m.v) p.push(`${m.v.width}x${m.v.height}`, m.v.fps ? (+m.v.fps).toFixed(3) + ' fps' : '', m.v.codec, m.v.bitrate ? f1(m.v.bitrate / 1e6) + ' Mbps' : '');
  if (m.a) p.push(`${m.a.codec} ${m.a.channels}ch ${m.a.sampleRate ? m.a.sampleRate / 1000 + 'kHz' : ''}`);
  if (m.deep?.loudness != null) p.push(f1(m.deep.loudness) + ' LKFS');
  p.push(f1(m.sizeBytes / 1048576) + ' MB');
  return p.filter(Boolean).join(' · ');
}

function render() {
  const nScope = scopeProfiles().length, multi = nScope > 1;
  const res = items.map(it => ({ it, r: resultOf(it) }));
  const counts = { all: items.length, pass: 0, warn: 0, fail: 0, busy: 0 };
  for (const { it, r } of res) { if (r) counts[r.overall]++; else if (it.status !== 'done') counts.busy++; else if (nScope) counts.fail++; }
  $('#tiles').innerHTML = items.length && nScope ? [['all', 'Files'], ['pass', multi ? 'Pass all' : 'Pass'], ['warn', 'Warnings'], ['fail', multi ? 'Fail any' : 'Fail'], ['busy', 'In queue']]
    .map(([k, l]) => `<button class="tile ${k} ${filter === k ? 'sel' : ''}" data-f="${k}"><div class="n">${counts[k]}</div><div class="l">${l}</div></button>`).join('') : '';
  $('#btnCsv').disabled = !res.some(x => x.r);
  $('#btnShare').disabled = !res.some(x => x.r);
  if ($('#sharePanel').classList.contains('on')) updateShareSummary();

  const shown = res.filter(({ it, r }) => filter === 'all' || (filter === 'busy' ? !r && it.status !== 'done' : r?.overall === filter));
  if (!items.length) { $('#list').innerHTML = EMPTY_HTML; return; }
  if (!nScope) { $('#list').innerHTML = '<div class="empty">No publishers are showing. Turn one on in <b>Publishers</b> above, or pick some in <b>Spec profiles</b>.</div>'; return; }
  if (!shown.length) { $('#list').innerHTML = '<div class="empty">No files match this filter.</div>'; return; }
  const cards = shown.map(({ it, r }) => {
    const st = r ? r.overall : it.status === 'done' ? 'fail' : 'busy';
    const label = r ? (multi && r.overall === 'pass' ? 'Pass all' : OVERALL_LBL[r.overall]) : it.status === 'done' ? 'Error' : it.status === 'queued' ? 'Queued' : 'Checking';
    const merged = r ? mergedChecks(r) : [];
    const chips = merged.map(mc => {
      const bad = mc.cells.map((c, i) => c && (c.status === 'fail' || c.status === 'warn') ? { st: c.status, P: r.per[i].P } : null).filter(Boolean);
      if (!bad.length) return '';
      const st = worst(bad.map(b => b.st));
      const who = !multi ? '' : bad.length === r.per.length ? ' · all' : ` · ${bad.map(b => b.P.name).join(', ')}`;
      return `<span class="chip ${st}">${esc(mc.label)}: ${esc(mc.actual)}${esc(who)}</span>`;
    }).join('');
    const pbadges = r && multi ? `<div class="pbadges">${r.per.map(({ P, r: x }) => `<span class="badge sm ${x.overall}" title="${esc(P.name)}: ${OVERALL_LBL[x.overall]}">${ICON[x.overall]} ${esc(P.name)}</span>`).join('')}</div>` : '';
    const thumb = it.m.thumb ? `<img class="thumb" src="${it.m.thumb}" alt="">` : `<div class="thumb"></div>`;
    let body = '';
    if (r && it.open) {
      let g = '';
      const stills = imgs => imgs?.length ? `<div class="stills">${imgs.map(u => `<img class="still" src="${u}" alt="Still frame">`).join('')}</div>` : '';
      let table;
      if (!multi) {
        const P = r.per[0].P;
        const rows = r.per[0].r.checks.map(c => {
          const gr = c.group !== g ? `<tr class="grp"><td colspan="5">${c.group}</td></tr>` : ''; g = c.group;
          return `${gr}<tr><td>${esc(c.label)}</td><td>${esc(c.expected)}</td><td>${esc(c.actual)}${stills(c.imgs)}${noteHtml(c.note)}</td><td class="st ${c.status}">${STATUS_LBL[c.status]}</td><td class="fix">${esc(c.fix)}</td></tr>`;
        }).join('');
        table = `<table><thead><tr><th>Check</th><th>Spec (${esc(P.name)})</th><th>Found</th><th>Result</th><th>Fix for creative</th></tr></thead><tbody>${rows}</tbody></table>`;
      } else {
        const cols = 3 + r.per.length;
        const rows = merged.map(mc => {
          const gr = mc.group !== g ? `<tr class="grp"><td colspan="${cols}">${mc.group}</td></tr>` : ''; g = mc.group;
          const cells = mc.cells.map(c => c ? `<td class="st ${c.status}" title="Spec: ${esc(c.expected)}">${STATUS_LBL[c.status]}<div class="exp">${esc(c.expected)}</div></td>` : '<td class="st na">—</td>').join('');
          return `${gr}<tr><td>${esc(mc.label)}</td><td>${esc(mc.actual)}${stills(mc.imgs)}</td>${cells}<td class="fix">${mc.fixes.map(esc).join('<br>')}</td></tr>`;
        }).join('');
        const heads = r.per.map(({ P, r: x }) => `<th class="pub">${esc(P.name)}<div class="exp st ${x.overall}">${ICON[x.overall]} ${OVERALL_LBL[x.overall]}</div></th>`).join('');
        table = `<div class="tscroll"><table class="multi"><thead><tr><th>Check</th><th>Found</th>${heads}<th>Fix for creative</th></tr></thead><tbody>${rows}</tbody></table></div>
          <p class="small muted" style="margin:6px 0 0">Each publisher column shows its result with its spec underneath.</p>`;
      }
      const player = it.file
        ? `<div class="player"><video controls preload="metadata" playsinline src="${playerUrl(it)}"></video><div class="perr small muted">This browser can't show the picture for this file's codec (common with ProRes MOV; Safari on a Mac usually can). The checks below still ran; use the frame grabs to review.</div></div>`
        : `<div class="player"><img src="${it.m.thumb || ''}" alt=""><div class="small muted">Preview isn't available for demo results. Drop a real file to watch it here.</div></div>`;
      body = `${player}${verdictBanner(r)}${table}
        <div class="dactions"><button class="btn" data-copy="${it.id}">Copy issues for creative team</button>
        <span class="small muted">${esc(it.m.containerRaw || '')}</span></div>`;
    }
    const html = `<div class="card ${st} ${it.open ? 'open' : ''}" data-id="${it.id}">
      <div class="head" data-toggle="${it.id}">${thumb}
        <div><div class="fname">${esc(it.m.name)}${it.demo ? ' <span class="chip">Demo</span>' : ''}</div>
          ${it.m.folder ? `<div class="facts">📁 ${esc(it.m.folder)}</div>` : ''}
          <div class="facts">${it.status === 'done' ? esc(factsLine(it.m)) : esc(it.stage)}</div>
          ${it.error ? `<div class="facts" style="color:var(--bad-ink)">${esc(it.error)}</div>` : ''}
          ${pbadges}
          ${chips ? `<div class="chips">${chips}</div>` : ''}
          ${it.status !== 'done' ? `<div class="prog"><div id="pg${it.id}" style="width:${Math.round(it.progress * 100)}%"></div></div>` : ''}
        </div>
        <span class="badge ${st}">${label}</span></div>
      <div class="detail">${body}</div></div>`;
    return { id: String(it.id), html };
  });
  // Only replace cards whose content changed, so a video that's playing isn't restarted by other files updating.
  const list = $('#list');
  const existing = new Map([...list.children].filter(n => n.dataset.id).map(n => [n.dataset.id, n]));
  const nodes = cards.map(({ id, html }) => {
    const old = existing.get(id);
    if (old && old.__html === html) return old;
    const t = document.createElement('template'); t.innerHTML = html.trim();
    const n = t.content.firstElementChild; n.__html = html; return n;
  });
  nodes.forEach((n, i) => { if (list.children[i] !== n) list.insertBefore(n, list.children[i] || null); });
  while (list.children.length > nodes.length) list.lastElementChild.remove();
}
function playerUrl(it) { if (!it.url) it.url = URL.createObjectURL(it.file); return it.url; }
function updateProgress(it) { const el = document.getElementById('pg' + it.id); if (el) el.style.width = Math.round(it.progress * 100) + '%'; }

/* ---------------- Copy / CSV ---------------- */
function issuesText(it) {
  const R = resultOf(it); if (!R) return '';
  const word = { pass: 'Pass', warn: 'Pass with warnings', fail: 'Fail' };
  const lines = [`File: ${it.m.name}`];
  for (const { P, r } of R.per) {
    const bad = r.checks.filter(c => c.status === 'fail' || c.status === 'warn');
    lines.push('', `Spec: ${P.name}`, `Result: ${word[r.overall]}`);
    if (!bad.length) lines.push('No issues found.');
    for (const c of bad) lines.push(`${c.status === 'fail' ? 'FAIL' : 'WARN'}: ${c.label}. Spec: ${c.expected}. Found: ${c.actual}.${c.fix ? ' Fix: ' + c.fix : ''}`);
  }
  return lines.join('\n');
}
function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function exportCsv() {
  const done = items.map(it => ({ it, R: resultOf(it) })).filter(x => x.R)
    .flatMap(({ it, R }) => R.per.map(({ P, r }) => ({ it, r, P })));
  if (!done.length) return;
  const labels = [...new Set(done.flatMap(x => x.r.checks.map(c => c.label)))];
  const head = ['File', 'Folder', 'Overall', 'Spec profile', 'Fails', 'Warnings', 'Size MB', 'Duration s', 'Container', 'Video codec', 'Width', 'Height', 'FPS', 'Video Mbps',
    'Audio codec', 'Channels', 'Sample rate', 'Loudness LKFS', 'True peak dBTP', ...labels.flatMap(l => [l + ' result', l + ' found']), 'Issues'];
  const rows = done.map(({ it, r, P }) => {
    const m = it.m, by = Object.fromEntries(r.checks.map(c => [c.label, c]));
    return [m.name, m.folder || '', r.overall.toUpperCase(), P.name, r.checks.filter(c => c.status === 'fail').length, r.checks.filter(c => c.status === 'warn').length,
      f2(m.sizeBytes / 1048576), m.duration != null ? f2(m.duration) : '', m.container, m.v?.codec, m.v?.width, m.v?.height, m.v?.fps, m.v?.bitrate ? f2(m.v.bitrate / 1e6) : '',
      m.a?.codec, m.a?.channels, m.a?.sampleRate, m.deep?.loudness ?? '', m.deep?.truePeak ?? '',
      ...labels.flatMap(l => [by[l]?.status ?? '', by[l]?.actual ?? '']),
      r.checks.filter(c => c.status === 'fail' || c.status === 'warn').map(c => `${c.status.toUpperCase()} ${c.label}: ${c.actual}`).join('; ')];
  });
  const csv = [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
  const ids = scopeProfiles().map(p => p.id);
  a.download = `video-spec-check_${ids.length === 1 ? ids[0] : ids.length + '-publishers'}_${new Date().toLocaleDateString('en-CA')}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- Share report ---------------- */
// A read-only report for teammates or clients: report.html with the results (including thumbnails and frame
// grabs) embedded, downloaded as one offline file. There is deliberately no share link: a link would expose this
// site's address to people outside the company. The report stores the evaluated checks, not raw measurements.

function shareRows() {
  const issuesOnly = $('#shareIssuesOnly').checked;
  return items.map(it => ({ it, R: resultOf(it) })).filter(x => x.R && (!issuesOnly || x.R.overall !== 'pass'));
}
function buildReport(withImages) {
  const ps = scopeProfiles(), multi = ps.length > 1;
  return {
    v: 1, at: new Date().toISOString(), spec: ps.map(p => p.name).join(' + '), src: ps.length === 1 ? ps[0].source || '' : '',
    by: $('#shareBy').value.trim(), note: $('#shareNote').value.trim(),
    files: shareRows().flatMap(({ it, R }) => R.per.map(({ P, r }) => ({ it, r, P }))).map(({ it, r, P }) => {
      const f = { n: it.m.name, x: factsLine(it.m), o: r.overall, c: r.checks.map(c => {
        const row = [c.group, c.label, c.expected, c.actual, c.status, c.fix || ''];
        if (withImages && c.imgs?.length) row.push(c.imgs);
        return row;
      }) };
      if (multi) f.p = P.name;
      if (it.m.folder) f.f = it.m.folder;
      if (it.demo) f.d = 1;
      if (it.error) f.e = it.error;
      if (withImages && it.m.thumb) f.th = it.m.thumb;
      return f;
    }),
  };
}
async function shareHtml() {
  const res = await fetch(new URL('report.html', BASE).href, { cache: 'no-store' });
  if (!res.ok) throw new Error('Could not load the report template (' + res.status + ').');
  const tpl = await res.text();
  if (!tpl.includes('<!--REPORT_DATA-->')) throw new Error('The report template is missing its data slot.');
  // Escape "<" so nothing in file names or notes can close the script tag.
  const json = JSON.stringify(buildReport(true)).replace(/</g, '\\u003c');
  return tpl.replace('<!--REPORT_DATA-->', () => `<script>window.__REPORT__ = ${json};</script>`);
}
function updateShareSummary() {
  const rows = shareRows();
  const n = { pass: 0, warn: 0, fail: 0 }; rows.forEach(x => n[x.R.overall]++);
  const total = items.filter(it => resultOf(it)).length;
  const names = scopeProfiles().map(p => p.name);
  $('#shareSummary').textContent = rows.length
    ? `${rows.length} of ${total} file${total === 1 ? '' : 's'}: ${n.pass} pass${names.length > 1 ? ' all' : ''}, ${n.warn} warnings, ${n.fail} fail · ${names.length > 1 ? 'publishers' : 'spec'} ${names.join(', ')}`
    : 'No files to include. Untick "Only include files with warnings or fails", or check some files first.';
  ['#btnShareOpen', '#btnShareHtml'].forEach(s => { $(s).disabled = !rows.length; });
}
function shareMsg(t, kind = '') { const el = $('#shareMsg'); el.textContent = t; el.className = 'small ' + kind; }
function setShareOpen(on) {
  $('#sharePanel').classList.toggle('on', on);
  $('#btnShare').classList.toggle('primary', on);
  if (on) { if (!$('#shareBy').value) $('#shareBy').value = store.get('name') || ''; updateShareSummary(); shareMsg(''); }
}
async function copyToClipboard(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove(); return ok;
}
$('#btnShare').addEventListener('click', () => setShareOpen(!$('#sharePanel').classList.contains('on')));
$('#btnCloseShare').addEventListener('click', () => setShareOpen(false));
$('#shareIssuesOnly').addEventListener('change', updateShareSummary);
$('#shareBy').addEventListener('change', e => { if (e.target.value.trim()) store.set('name', e.target.value.trim()); });
$('#btnShareOpen').addEventListener('click', async () => {
  const w = window.open('', '_blank'); // open during the click so popup blockers allow it, then fill it with the report file
  try {
    const url = URL.createObjectURL(new Blob([await shareHtml()], { type: 'text/html' }));
    if (w) { w.opener = null; w.location.href = url; } else location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { w?.close(); shareMsg('Could not open the preview: ' + (e?.message || e), 'err'); }
});
$('#btnShareHtml').addEventListener('click', async () => {
  try {
    const html = await shareHtml();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const ps = scopeProfiles();
    a.download = `video-qa-report_${(ps.length === 1 ? ps[0].name : ps.length + ' publishers').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '')}_${new Date().toLocaleDateString('en-CA')}.html`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    shareMsg(`Downloaded ${a.download} (${(html.length / 1024).toFixed(0)} KB). Attach it to an email; it opens in any browser.`, 'ok');
  } catch (e) { shareMsg('Could not build the report file: ' + (e?.message || e), 'err'); }
});

/* ---------------- Spec profiles: shared list + editor ---------------- */
const fmtDate = d => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };

async function loadProfiles() {
  if (!SPEC_API) { setSpecStatus('Team spec list not connected yet. Using the built-in profiles.'); renderProfiles(); return; }
  setSpecStatus('Loading team spec list...');
  try {
    const res = await fetch(SPEC_API + (SPEC_API.includes('?') ? '&' : '?') + 'action=list', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'List failed');
    const rows = data.profiles.map(p => ({ ...p, name: p.name || p.id }));
    if (!rows.length) throw new Error('The spec list is empty');
    profiles = rows;
    work = work.__new ? { __new: work.__new } : {};
    remoteOk = true;
    const ready = rows.filter(isReady).length;
    setSpecStatus(`Team spec list: ${ready} publisher${ready === 1 ? '' : 's'} ready, ${rows.length - ready} still need specs.`);
  } catch (e) {
    console.error(e);
    setSpecStatus('Could not reach the team spec list, so the built-in profiles are in use.');
  }
  selected = selected.filter(id => id === '__new' || profiles.some(p => p.id === id));
  const stored = store.get('selected');
  if (!selected.length && !(Array.isArray(stored) && stored.length === 0)) { // keep an empty selection only if the user cleared it
    const pick = profiles.find(p => /hulu/i.test(p.id) && isReady(p)) || profiles.find(isReady) || profiles[0];
    selected = [pick.id];
  }
  hidden = new Set([...hidden].filter(id => selected.includes(id)));
  if (!selected.includes(editId)) editId = selected[0] || profiles[0].id;
  renderProfiles(); render();
}
function setSpecStatus(t) { $('#specStatus').textContent = t; }

// Make a profile part of the selection, show it, and open it in the spec editor.
function selectProfile(id, remember = true) {
  if (!prof(id)) return;
  if (!selected.includes(id)) selected.push(id);
  hidden.delete(id);
  editId = id;
  if (remember) persistScope();
  renderProfiles(); render();
}
function newPublisher(name = 'New publisher') {
  work.__new = { ...HULU, id: '__new', name, source: '', notes: '' };
  if (!selected.includes('__new')) selected.push('__new');
  hidden.delete('__new');
  editId = '__new';
  renderProfiles(); render(); setSpecsOpen(true); $('#newPub')?.focus();
}

/* Built-in presets match by id first, then by name, so they also work with the team spec list. */
const BUILTIN_PRESETS = [
  { name: 'Innovid (Hulu + FEP/Roku)', m: [['hulu', /^hulu( \(innovid|$)/i], ['fep-roku', /full-episode player/i]] },
  { name: 'Disney (Hulu, Disney+, ESPN)', m: [['hulu-disney', /^hulu \(disney/i], ['disney-plus', /^disney\+ \(disney/i], ['espn', /^espn/i]] },
  { name: 'NBCU (Peacock)', m: [['peacock', /^peacock/i]] },
  { name: 'All official CTV', m: [['hulu-disney', /^hulu \(disney/i], ['disney-plus', /^disney\+ \(disney/i], ['espn', /^espn/i], ['peacock', /^peacock/i]] },
];
const allPresets = () => [...BUILTIN_PRESETS, ...(store.get('presets') || []).map(p => ({ ...p, custom: true }))];
function presetIds(pr) {
  if (pr.ids) return pr.ids.filter(id => profiles.some(p => p.id === id));
  return [...new Set(pr.m.map(([id, re]) => (profiles.find(p => p.id === id) || profiles.find(p => re.test(p.name)))?.id).filter(Boolean))];
}
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

function renderPicker() {
  const row = p => `<label class="pp-item"><input type="checkbox" data-pid="${esc(p.id)}" ${selected.includes(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`;
  const ready = profiles.filter(isReady), need = profiles.filter(p => !isReady(p));
  $('#ppMenu').innerHTML = `<div class="pp-grp">Ready</div>${ready.map(row).join('')}` +
    (need.length ? `<div class="pp-grp">Needs specs (checks use Hulu values)</div>${need.map(row).join('')}` : '') +
    (work.__new && selected.includes('__new') ? `<div class="pp-grp">Not saved yet</div><label class="pp-item"><input type="checkbox" data-pid="__new" checked><span>${esc(work.__new.name)}</span></label>` : '') +
    `<div class="pp-foot"><button class="btn sm" data-ppact="new">+ Add a new publisher...</button><span class="spacer"></span><button class="btn sm" data-ppact="none">Clear</button><button class="btn sm primary" data-ppact="done">Done</button></div>`;
  const names = selected.map(id => prof(id)?.name).filter(Boolean);
  $('#ppLabel').textContent = !names.length ? 'None' : names.length === 1 ? names[0] : `${names.length} selected`;
  $('#ppBtn').title = names.join(', ');
}
function renderScope() {
  const pres = allPresets().map((pr, i) => {
    const ids = presetIds(pr);
    if (!ids.length) return '';
    const on = sameSet(ids, selected);
    return `<span class="pchip ${on ? 'on' : ''}"><button class="pbtn" data-preset="${i}" title="${esc(ids.map(id => prof(id)?.name).join(', '))}">${esc(pr.name)}</button>${pr.custom ? `<button class="px" data-delpreset="${i}" title="Delete this preset" aria-label="Delete preset ${esc(pr.name)}">×</button>` : ''}</span>`;
  }).join('') + `<button class="pbtn ghost" data-savepreset ${selected.filter(id => id !== '__new').length ? '' : 'disabled'}>+ Save selection as preset</button>`;
  const chips = selected.map(id => {
    const p = prof(id); if (!p) return '';
    const on = !hidden.has(id);
    return `<span class="pchip ${on ? 'on' : ''}"><button class="pbtn" data-tog="${esc(id)}" aria-pressed="${on}" title="${on ? 'Hide' : 'Show'} ${esc(p.name)} results">${on ? '✓ ' : ''}${esc(p.name)}</button><button class="px" data-rm="${esc(id)}" title="Remove from selection" aria-label="Remove ${esc(p.name)}">×</button></span>`;
  }).join('');
  $('#presetBtns').innerHTML = pres;
  $('#pubChips').innerHTML = chips || '<span class="small muted">No publishers selected. Tick some in <b>Spec profiles</b> at the top, or click a preset.</span>';
  const n = scopeProfiles().length;
  $('#scopeNote').innerHTML = !selected.length ? '' : `Showing results for <b>${n}</b> of ${selected.length} selected publisher${selected.length === 1 ? '' : 's'}. Click a publisher to show or hide it; the tiles, CSV and report follow what's showing.` +
    (hidden.size ? ` <button class="linkbtn" data-showall>Show all</button>` : '');
}
function renderTabs() {
  const ids = selected.includes(editId) ? selected : [editId, ...selected];
  $('#specTabs').innerHTML = ids.map(id => { const p = prof(id); return p ? `<button class="tab ${id === editId ? 'on' : ''}" data-edit="${esc(id)}">${esc(p.name)}</button>` : ''; }).join('');
}

function renderProfiles() {
  if (selected.length && !selected.includes(editId)) editId = selected[0];
  active = prof(editId) || prof(profiles[0].id);
  editId = active.id;
  renderPicker(); renderScope(); renderTabs();
  const cur = profiles.find(p => p.id === active.id);
  const isNew = active.id === '__new';
  $('#specPub').innerHTML = isNew ? `<input id="newPub" placeholder="Publisher name, e.g. Peacock" value="${esc(active.name === 'New publisher' ? '' : active.name)}">` : `<b>${esc(active.name)}</b>`;
  const st = isNew ? 'New, not saved yet' : !cur ? '' : isReady(cur) ? 'Ready' : 'Needs specs: fields start from Hulu values, change what differs and save';
  const who = cur && cur.updatedBy ? `Last updated by <b>${esc(cur.updatedBy)}</b>${cur.updatedAt ? ' on ' + esc(fmtDate(cur.updatedAt)) : ''}.` : cur?.builtin ? 'Built into the page.' : '';
  $('#specMeta').innerHTML = [st && `<span class="chip ${cur && !isReady(cur) || isNew ? 'warn' : ''}">${esc(st)}</span>`, who].filter(Boolean).join(' ');
  $('#tgrid').innerHTML = FIELDS.map(([k, l]) => `<label>${esc(l)}<input data-k="${k}" value="${esc(active[k])}"></label>`).join('');
  $('#specSource').value = active.source || '';
  $('#specNotes').value = active.notes || '';
  $('#saveName').value = store.get('name') || '';
  $('#saveKey').value = store.get('key') || '';
  $('#btnSave').disabled = !SPEC_API || !remoteOk;
  $('#saveHint').textContent = !SPEC_API || !remoteOk ? 'Saving turns on once the team spec list is connected.' : 'Saves for everyone right away. Your name and the date are recorded.';
}

const ppMenu = $('#ppMenu');
function setPicker(open) { ppMenu.hidden = !open; $('#ppBtn').setAttribute('aria-expanded', String(open)); if (open) renderPicker(); }
$('#ppBtn').addEventListener('click', e => { e.stopPropagation(); setPicker(ppMenu.hidden); });
ppMenu.addEventListener('change', e => {
  const id = e.target.dataset.pid; if (!id) return;
  if (e.target.checked) { if (!selected.includes(id)) selected.push(id); hidden.delete(id); if (selected.length === 1) editId = id; }
  else { selected = selected.filter(x => x !== id); hidden.delete(id); if (id === '__new') delete work.__new; }
  persistScope(); renderProfiles(); render();
});
ppMenu.addEventListener('click', e => {
  const a = e.target.closest('[data-ppact]')?.dataset.ppact; if (!a) return;
  if (a === 'done') setPicker(false);
  else if (a === 'none') { selected = []; hidden.clear(); delete work.__new; persistScope(); renderProfiles(); render(); }
  else if (a === 'new') { setPicker(false); newPublisher(); }
});
document.addEventListener('click', e => { if (!ppMenu.hidden && !e.target.closest('#pp')) setPicker(false); });
$('#scope').addEventListener('click', e => {
  const t = e.target.closest('[data-tog],[data-rm],[data-preset],[data-delpreset],[data-savepreset],[data-showall]'); if (!t) return;
  const d = t.dataset;
  if (d.tog) { hidden.has(d.tog) ? hidden.delete(d.tog) : hidden.add(d.tog); }
  else if (d.rm) { selected = selected.filter(x => x !== d.rm); hidden.delete(d.rm); if (d.rm === '__new') delete work.__new; }
  else if (d.preset !== undefined) { selected = presetIds(allPresets()[+d.preset]); hidden.clear(); if (selected.length) editId = selected[0]; }
  else if (d.delpreset !== undefined) {
    const pr = allPresets()[+d.delpreset];
    if (!confirm(`Delete the preset "${pr.name}"?`)) return;
    store.set('presets', (store.get('presets') || []).filter(x => x.name !== pr.name));
  } else if ('savepreset' in d) {
    const name = (prompt('Name this preset, e.g. "Q1 CTV buy". It is saved in this browser.') || '').trim(); if (!name) return;
    const list = (store.get('presets') || []).filter(x => x.name !== name);
    list.push({ name, ids: selected.filter(id => id !== '__new') });
    store.set('presets', list);
  } else if ('showall' in d) hidden.clear();
  persistScope(); renderProfiles(); render();
});
$('#specTabs').addEventListener('click', e => { const id = e.target.closest('[data-edit]')?.dataset.edit; if (!id || id === editId) return; editId = id; renderProfiles(); specMsg(''); });
$('#tgrid').addEventListener('input', e => { const k = e.target.dataset.k; if (!k) return; e.target.classList.remove('filled'); active[k] = e.target.value; render(); });
$('#specSource').addEventListener('input', e => { active.source = e.target.value; });
$('#specNotes').addEventListener('input', e => { active.notes = e.target.value; });
$('#specPub').addEventListener('input', e => { if (e.target.id === 'newPub') { active.name = e.target.value || 'New publisher'; renderScope(); renderTabs(); renderPicker(); render(); } });
function setSpecsOpen(on) { $('#thresh').classList.toggle('on', on); $('#btnThresh').classList.toggle('primary', on); $('#btnThresh').textContent = on ? 'Close specs' : 'Specs'; }
$('#btnThresh').addEventListener('click', () => setSpecsOpen(!$('#thresh').classList.contains('on')));
$('#btnCloseSpecs').addEventListener('click', () => setSpecsOpen(false));
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#modal').hidden) { closeGuide(); return; }
  if (e.target.closest?.('input, textarea')) return;
  if (!ppMenu.hidden) { setPicker(false); $('#ppBtn').focus(); }
  else if ($('#sharePanel').classList.contains('on')) setShareOpen(false);
  else if ($('#thresh').classList.contains('on')) setSpecsOpen(false);
});
$('#btnReset').addEventListener('click', () => {
  if (active.id === '__new') work.__new = { ...HULU, id: '__new', name: 'New publisher', source: '', notes: '' };
  else delete work[active.id]; // drop unsaved edits; prof() rebuilds it from the saved profile
  renderProfiles(); render(); specMsg('');
});

function specMsg(t, kind = '') { const el = $('#specMsg'); el.textContent = t; el.className = 'small ' + kind; }
async function api(body) {
  const res = await fetch(SPEC_API, { method: 'POST', body: JSON.stringify(body) }); // text/plain: no CORS preflight
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function creds() {
  const name = $('#saveName').value.trim(), key = $('#saveKey').value.trim();
  if (!name) throw new Error('Enter your name so the team knows who made the change.');
  if (!key) throw new Error('Enter the team key.');
  store.set('name', name); store.set('key', key);
  return { name, key };
}

$('#btnSave').addEventListener('click', async () => {
  try {
    const { name, key } = creds();
    const pub = active.id === '__new' ? ($('#newPub')?.value || '').trim() : active.name;
    if (!pub) throw new Error('Enter the publisher name.');
    if (active.id === '__new' && profiles.some(p => p.name.toLowerCase() === pub.toLowerCase())) throw new Error(`${pub} is already in the list. Tick it in the Spec profiles menu to update it.`);
    const profile = { id: active.id === '__new' ? 'new' : active.id, publisher: pub, spec_source: active.source || '', notes: active.notes || '' };
    SPEC_KEYS.forEach(k => profile[k] = active[k] ?? '');
    specMsg('Saving...');
    const { profile: saved } = await api({ action: 'save', name, key, profile });
    const i = profiles.findIndex(p => p.id === saved.id);
    if (i >= 0) profiles[i] = saved; else profiles.push(saved);
    const was = active.id;
    delete work[was]; delete work[saved.id];
    selected = selected.map(id => id === was ? saved.id : id);
    selectProfile(saved.id);
    specMsg(`Saved ${saved.name} for the whole team.`, 'ok');
  } catch (e) { specMsg(e.message, 'err'); }
});

/* Template: CSV that opens in Excel. One row per field. */
const TEMPLATE_EXTRA = [['publisher', 'Publisher name'], ['spec_source', 'Spec page link'], ['notes', 'Notes']];
const csvCellT = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
$('#btnTemplate').addEventListener('click', () => {
  const vals = { publisher: active.id === '__new' ? ($('#newPub')?.value || '') : active.name, spec_source: active.source || '', notes: active.notes || '' };
  const rows = [['field', 'what it is', 'value'], ...TEMPLATE_EXTRA.map(([k, l]) => [k, l, vals[k]]), ...FIELDS.map(([k, l]) => [k, l, active[k] ?? ''])];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map(r => r.map(csvCellT).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = `video-spec-template_${(vals.publisher || 'new-publisher').replace(/[^\w-]+/g, '-')}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
$('#btnImport').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (/\.xlsx?$/i.test(f.name)) { specMsg('Save the template as CSV in Excel (File > Save As > CSV), then import that file.', 'err'); return; }
  const rows = parseCsv(await f.text());
  const map = {};
  for (const r of rows) { const k = (r[0] || '').trim(); if (k && k !== 'field') map[k] = (r[2] ?? '').trim(); }
  const known = [...SPEC_KEYS, 'publisher', 'spec_source', 'notes'].filter(k => k in map);
  if (!known.length) { specMsg('That file does not look like the spec template. Download the template and fill in the value column.', 'err'); return; }
  const pub = map.publisher;
  const match = pub && profiles.find(p => p.name.toLowerCase() === pub.toLowerCase());
  if (match) selectProfile(match.id); else if (pub) newPublisher(pub);
  SPEC_KEYS.forEach(k => { if (k in map) active[k] = map[k]; });
  if ('spec_source' in map) active.source = map.spec_source;
  if ('notes' in map) active.notes = map.notes;
  renderProfiles(); render();
  known.filter(k => SPEC_KEYS.includes(k)).forEach(k => document.querySelector(`#tgrid [data-k="${k}"]`)?.classList.add('filled'));
  setSpecsOpen(true);
  specMsg(`Imported ${known.length} values${pub ? ' for ' + pub : ''}. Review the highlighted fields, then save.`, 'ok');
});

/* Fill from a publisher's spec page: the Apps Script fetches the page, the page pulls out what it can. */
export function parseSpecText(text) {
  const t = String(text).replace(/ /g, ' ');
  const out = {};
  const res = [...t.matchAll(/\b(\d{3,4})\s*[x×X]\s*(\d{3,4})\b/g)].map(m => [+m[1], +m[2]]).filter(([w, h]) => w >= 640 && h >= 360);
  if (res.length) { const best = res.find(([w, h]) => w === 1920 && h === 1080) || res.sort((a, b) => b[0] * b[1] - a[0] * a[1])[0]; out.width = best[0]; out.height = best[1]; }
  const fps = [...new Set([...t.matchAll(/\b(23\.976|23\.98|24|25|29\.97|30|50|59\.94|60)\s*(?:fps|frames per second|p\b)/gi)].map(m => m[1] === '23.98' ? '23.976' : m[1]))];
  if (fps.length) out.fps = fps.join(',');
  const loud = t.match(/(-\d{2}(?:\.\d)?)\s*(?:LKFS|LUFS)(?:\s*(?:±|\+\/-|\+\/−|plus or minus)\s*(\d(?:\.\d)?))?/i);
  if (loud) { out.loudTarget = +loud[1]; if (loud[2]) out.loudTol = +loud[2]; }
  const tol = !loud?.[2] && t.match(/(?:LKFS|LUFS)[^\n]{0,40}?(?:±|\+\/-)\s*(\d(?:\.\d)?)/i); if (tol) out.loudTol = +tol[1];
  const tp = [...t.matchAll(/(-\d{1,2}(?:\.\d)?)\s*dB\s*TP|(-\d{1,2}(?:\.\d)?)\s*dBTP/gi)].map(m => +(m[1] || m[2]));
  if (tp.length) { out.tpMax = Math.max(...tp); if (tp.length > 1 && Math.min(...tp) !== out.tpMax) out.tpMin = Math.min(...tp); else out.tpMin = ''; }
  const vb = t.match(/(?:min(?:imum)?|at least|above|>)\s*(?:video\s*)?(?:bit\s*rate\s*(?:of)?\s*)?(\d{1,3}(?:\.\d+)?)\s*Mbps/i) || t.match(/(\d{1,3}(?:\.\d+)?)\s*Mbps/i);
  if (vb) out.minVideoMbps = +vb[1];
  const ab = t.match(/(\d{3})\s*kbps/i); if (ab) out.minAudioKbps = +ab[1];
  const sr = t.match(/\b(48|44\.1)\s*kHz/i); if (sr) out.sampleRate = Math.round(+sr[1] * 1000);
  const size = t.match(/(?:max(?:imum)?|under|less than|up to|<)\s*(?:file\s*size\s*(?:of)?\s*)?(\d+(?:\.\d+)?)\s*(GB|MB)/i);
  if (size) out.maxSizeMB = Math.round(+size[1] * (/GB/i.test(size[2]) ? 1024 : 1));
  const durs = [...new Set([...t.matchAll(/\b:?(6|10|15|20|30|45|60|90|120)\s*(?:s\b|sec|second|-second)/gi)].map(m => +m[1]))].sort((a, b) => a - b);
  if (durs.length) out.durations = durs.join(',');
  if (/\bstereo\b|2\.0|2\s*channels?/i.test(t)) out.channels = 2;
  if (/\bCBR\b|constant bit\s*rate/i.test(t)) out.requireCBR = 1;
  return out;
}
$('#btnFromUrl').addEventListener('click', async () => {
  try {
    if (!SPEC_API || !remoteOk) throw new Error('Fill from a spec page turns on once the team spec list is connected.');
    const url = ($('#specSource').value || '').trim() || prompt('Link to the publisher spec page (https://...)') || '';
    if (!/^https:\/\//i.test(url)) throw new Error('Paste the spec page link (https://...) into "Spec page link" first.');
    const { name, key } = creds();
    specMsg('Reading the spec page...');
    const { text } = await api({ action: 'fetchSpecPage', name, key, url });
    const found = parseSpecText(text);
    const keys = Object.keys(found);
    if (!keys.length) throw new Error('Could not find spec values on that page. Enter them by hand or use the template.');
    keys.forEach(k => active[k] = found[k]);
    active.source = url;
    renderProfiles(); render();
    keys.forEach(k => document.querySelector(`#tgrid [data-k="${k}"]`)?.classList.add('filled'));
    specMsg(`Filled ${keys.length} field${keys.length === 1 ? '' : 's'} from the page (highlighted). Check each one against the page, fill anything it missed, then save.`, 'ok');
  } catch (e) { specMsg(e.message, 'err'); }
});

/* ---------------- Demo ---------------- */
function clearDemo() {
  for (let i = items.length - 1; i >= 0; i--) if (items[i].demo) items.splice(i, 1);
  $('#banner').classList.remove('on');
}
$('#btnDemo').addEventListener('click', async () => {
  const { default: demo } = await import('./demo-data.js?v=' + (new URL(import.meta.url).searchParams.get('v') || ''));
  clearDemo();
  for (const m of demo) items.push({ id: ++seq, m: structuredClone(m), status: 'done', progress: 1, demo: true });
  $('#banner').innerHTML = '<b>Demo results.</b> These are real results from four sample files made to test the tool (one compliant, one built to fail nearly every check, one variable frame rate, one ProRes master). Tick more publishers in Spec profiles, toggle them in Publishers, or edit specs to see results change. Dropping your own files clears the demo.';
  $('#banner').classList.add('on');
  render();
});

/* ---------------- Events ---------------- */
const drop = $('#drop'), input = $('#file');
drop.addEventListener('click', () => input.click());
drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
const DROP_TEXT = $('#dropText').textContent;
input.addEventListener('change', () => { addFiles([...input.files].map(file => ({ file, path: '' }))); input.value = ''; });
const folderInput = $('#folder');
$('#pickFolder').addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); folderInput.click(); });
folderInput.addEventListener('change', () => { addFiles([...folderInput.files].map(file => ({ file, path: dirOf(file.webkitRelativePath) }))); folderInput.value = ''; });
['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { filesFromDrop(e.dataTransfer).then(addFiles); });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => e.preventDefault());
$('#tiles').addEventListener('click', e => { const t = e.target.closest('[data-f]'); if (!t) return; filter = t.dataset.f === filter ? 'all' : t.dataset.f; render(); });
$('#list').addEventListener('click', async e => {
  if (e.target.closest('[data-guide]')) { openGuide(); return; }
  const cp = e.target.closest('[data-copy]');
  if (cp) {
    const it = items.find(i => i.id === +cp.dataset.copy);
    try { await navigator.clipboard.writeText(issuesText(it)); cp.textContent = 'Copied'; } catch { cp.textContent = 'Copy failed'; }
    setTimeout(() => { cp.textContent = 'Copy issues for creative team'; }, 1500);
    return;
  }
  const h = e.target.closest('[data-toggle]');
  if (h) { const it = items.find(i => i.id === +h.dataset.toggle); if (it?.status === 'done') { it.open = !it.open; render(); } }
});
// Can't-play detection: an error, or (ProRes in Chrome) metadata loads but there's no picture.
$('#list').addEventListener('error', e => { if (e.target.tagName === 'VIDEO') e.target.closest('.player')?.classList.add('noplay'); }, true);
$('#list').addEventListener('loadedmetadata', e => { const v = e.target; if (v.tagName === 'VIDEO' && !v.videoWidth) v.closest('.player')?.classList.add('noplay'); }, true);
$('#btnCsv').addEventListener('click', exportCsv);
/* ---------------- Clear: back to a fresh page ---------------- */
// Removes every file (stopping the one being analyzed), closes every panel and dialog, and scrolls to the top.
// Keeps the chosen spec profile and any spec edits, so a click meant for the file list can't lose a half-entered spec.
function resetAll() {
  const pending = items.filter(it => it.status === 'busy' || it.status === 'queued').length;
  if (pending && !confirm(`${pending} file${pending === 1 ? ' is' : 's are'} still being checked. Stop and clear everything?`)) return;
  if (items.some(it => it.status === 'busy')) {
    // The analyzer can't be paused mid-file, so stop it; the next file starts a fresh one (served from the browser cache).
    lanes.forEach(stopLane);
  }
  for (const it of items) if (it.url) URL.revokeObjectURL(it.url);
  items.length = 0;
  { const w = resumeWaiters; resumeWaiters = []; w.forEach(f => f()); }
  filter = 'all';
  $('#banner').classList.remove('on'); $('#banner').innerHTML = '';
  setSpecsOpen(false); specMsg('');
  setShareOpen(false); $('#shareNote').value = ''; $('#shareIssuesOnly').checked = false; shareMsg('');
  closeGuide();
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#drop').focus({ preventScroll: true });
}
$('#btnClear').addEventListener('click', resetAll);
{ const sel = $('#parallel'); const saved = store.get('parallel'); if (saved) sel.value = saved;
  sel.querySelector('option[value="auto"]').textContent = `Auto (${autoParallel()})`;
  sel.addEventListener('change', () => { store.set('parallel', sel.value); pump(); }); }
{ const t = $('#pauseOnPlay'); const saved = store.get('pauseOnPlay'); t.checked = saved === null ? true : !!saved;
  t.addEventListener('change', () => { store.set('pauseOnPlay', t.checked); onPlaybackChange(); }); }
$('#logoHome').addEventListener('click', () => resetAll());

/* ---------------- Instructions ---------------- */
const GUIDE = [
  { title: 'Check video files', when: 'You have spots to QA before trafficking them in CM360.',
    steps: ['Tick one or more publishers in <b>Spec profiles</b> at the top, or click a preset under <b>Check against</b> (Hulu is the default). Pick a mix you use often and click <b>+ Save selection as preset</b> to reuse it.', 'Drag video files or whole folders onto the drop area, or click it to choose files. <b>Choose a folder instead</b> picks a folder and every subfolder.', 'Files are checked one at a time. The first file downloads the analyzer (about 32 MB), then allow roughly 20 to 60 seconds per 30s spot.', 'Each file gets <b>Pass</b>, <b>Warnings</b> or <b>Fail</b>. Videos stay on your computer; nothing is uploaded.'],
    go: { label: 'Choose files', act: 'pick' } },
  { title: 'Read the results', when: 'Files are checked and you need to know what to fix.',
    steps: ['The tiles count <b>Pass</b>, <b>Warnings</b> and <b>Fail</b>. Click a tile to show only those files; click it again to show all. With several publishers showing, a file passes only if it passes all of them.', 'Click a publisher button under <b>Publishers</b> to show or hide its results. Each file shows a badge per publisher, and its checks side by side with a column per publisher.', 'The colored chips under each file name are its problems at a glance.', 'Click a file to open it: a video preview, then every check with the spec, what was found, the result and <b>Fix for creative</b>.', 'Slate and end-card checks show frame grabs so you can judge by eye. <b>n/a</b> means the check doesn\'t apply (e.g. bitrate for ProRes); <b>Not measured</b> means it couldn\'t be measured.'],
    go: { label: 'Try the demo', act: 'demo' } },
  { title: 'Change or add a publisher spec', when: 'The publisher isn\'t Hulu, or their specs differ.',
    steps: ['Tick the publisher in <b>Spec profiles</b>, or click <b>+ Add a new publisher...</b> at the bottom of that menu.', 'Click <b>Specs</b> to open the editor. It has a tab per selected publisher; changing any value re-checks every file instantly.', 'Or click <b>Download template (CSV)</b>, fill in the value column in Excel, save as CSV and click <b>Import template</b>.', '<b>Save to team list</b> and <b>Fill from spec page</b> turn on once the team spec list is connected. Until then, edits last only for this visit.'],
    go: { label: 'Open the spec editor', act: 'specs' } },
  { title: 'Share results with a client or teammate', when: 'Someone needs to see the results and fix the files, without using this tool.',
    steps: ['Click <b>Share report</b> at the top.', 'Add your name and an optional note (e.g. what to fix and by when). Tick <b>Only include files with warnings or fails</b> if you want just the problems.', '<b>Download report (.html)</b>: a read-only report with every check, fix, thumbnail and frame grab in one file to attach to an email. It covers the publishers that are showing.', 'Use <b>Preview</b> to see exactly what they\'ll see. There is no share link, so the report never reveals this site\'s address.'],
    go: { label: 'Open Share report', act: 'share', needs: true } },
  { title: 'Send issues or a spreadsheet', when: 'You want plain text for a ticket or a spreadsheet of everything.',
    steps: ['Open a file and click <b>Copy issues for creative team</b> to copy its warnings and fails as text, ready to paste into Teams or an email.', 'Click <b>Export CSV</b> for one row per file per showing publisher, with every check, for Excel or Sheets.'],
    go: { label: 'Export CSV', act: 'csv', needs: true } },
  { title: 'Look up a publisher\'s full specs', when: 'You need the complete spec sheet, tag rules or specs for a platform the checker doesn\'t cover.',
    steps: ['Click <b>Master spec sheet</b> at the top. It opens on the <b>Streaming video (CTV)</b> tab: Hulu, Disney+, ESPN, Peacock and NBCU side by side, with tag rules.', 'Other tabs cover social and ad platforms, IAB standards, and Horizon\'s internal specs. Rows marked <b>Verified</b> were checked against the platform\'s own page.', 'Use <b>Download this view (CSV)</b> or <b>Download full tab (CSV)</b> to take a copy into Excel or Sheets.'] },
  { title: 'Start over', when: 'You\'re done with this batch and want a clean page.',
    steps: ['Click <b>Clear</b> at the top.', 'All files and results are removed and every panel closes. If files are still being checked, you\'ll be asked first.', 'Your selected publishers and any spec edits stay as they are.'] },
];
function guideHtml() {
  const hasResults = items.some(it => resultOf(it));
  const cards = GUIDE.map((g, n) => {
    const btn = !g.go ? '' : g.go.needs && !hasResults ? '<span class="small muted">Check some files (or load the demo) first.</span>'
      : `<button class="btn sm" data-gact="${g.go.act}">${esc(g.go.label)} →</button>`;
    return `<div class="gcard"><div class="gnum">${n + 1}</div><div class="gbody"><h3>${esc(g.title)}</h3><p class="gwhen"><b>Use this when:</b> ${esc(g.when)}</p><ol>${g.steps.map(s => `<li>${s}</li>`).join('')}</ol>${btn}</div></div>`;
  }).join('');
  return `<div class="brand" style="justify-content:space-between"><h2>Instructions</h2><button class="btn sm" data-gact="close" aria-label="Close instructions">✕ Close</button></div>
    <p class="muted" style="margin-top:6px">Pick what you want to do. Each card is a few short steps.</p><div class="guide">${cards}</div>
    <p class="gfoot"><b>New here?</b> <button class="linkbtn" data-gact="demo">Load the demo</button> to see sample results first. <b>Privacy:</b> videos are analyzed in your browser and never uploaded. <b>Specs:</b> each publisher's checks follow its own published spec (Innovid's list for Hulu; Disney, ESPN and NBCU spec pages for the others). Some publishers also accept 1280x720, which shows as a warning, not a fail. Confirm edge cases against the publisher's current spec.</p>`;
}
function openGuide() { $('#modalBody').innerHTML = guideHtml(); $('#modal').hidden = false; $('#modalBody').querySelector('[data-gact="close"]')?.focus(); }
function closeGuide() { $('#modal').hidden = true; }
$('#btnGuide').addEventListener('click', openGuide);
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-gact]');
  if (!b) { if (e.target.id === 'modal') closeGuide(); return; }
  const act = b.dataset.gact;
  closeGuide();
  if (act === 'pick') input.click();
  else if (act === 'demo') $('#btnDemo').click();
  else if (act === 'specs') { setShareOpen(false); setSpecsOpen(true); $('#thresh').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (act === 'share') { setSpecsOpen(false); setShareOpen(true); $('#sharePanel').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (act === 'csv') exportCsv();
});

renderProfiles(); render(); loadProfiles();
window.__vv = { get analyzerLoaded() { return lanes.some(l => l.ff || l.loading); }, get busyNow() { return items.filter(i => i.status === 'busy').length; }, lanes, checksPaused, items, evaluate, get active() { return active; }, get selected() { return selected; }, scopeProfiles };

/* Links to the other tools work only on the live site: they are buttons with no address, so a saved copy of this page carries no link back. */
document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]'); if (!g) return;
  e.preventDefault();
  if (!/^https?:$/.test(location.protocol)) return;
  const u = new URL(g.dataset.goto, location.href).href;
  if (g.dataset.newtab) { const w = window.open(u, '_blank'); if (w) w.opener = null; } else location.href = u;
});
