// Checks the data sheet script's 0.5.0 parts (the Discord messages as 0.5.2 sends them: pictures drawn by the script) (tools/gsheet_collector.gs) with fake Google services:
// track names (F25), TOP per car (F34), new track record (F21), Facebook picture (F22), bracket picture
// (F23), announcement (F24), weekly summary (F26), championship (F06), the TOP 1
// run's line (F32), the Teszt column (F40) and the header of an older sheet.
// Run: node tests/gs_050.js   (OK / HIBA lines; exit code 1 on a failure)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'gsheet_collector.gs'), 'utf8');
const H = {
  'Futások': ['Érkezett', 'Futás ideje', 'Típus', 'Pilóta', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'Pont', 'Line', 'Angle',
    'Stílus', 'Nullás', 'Nullás oka', '1 kerék', '2 kerék', 'Korrekció', 'Fal', 'Túldobás', 'Idő (s)', 'Átlagseb. (km/h)',
    'Max. szög', 'Felvétel (KB)', 'Futás ID', 'Munkamenet', 'Bírálta (néző gépe)', 'Felvétel fájl', 'Eredmény (JSON, rövidítve)',
    'Teszt', 'Pálya neve', 'Körülmények'],
  'Belépések': ['Érkezett', 'Pilóta', 'Steam ID', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'CSP', 'Szerep', 'Admin',
    'Szerver', 'Képességek (JSON)', 'Munkamenet'],
  'Debug': ['Érkezett', 'Pilóta', 'Verzió', 'Mód', 'Szint', 'Hol', 'Üzenet', 'Részletek (JSON)', 'Munkamenet'],
  'Versenyek': ['Frissítve', 'Verseny ID', 'Név', 'Változat', 'Fázis', 'Pálya', 'Pályaterv', 'Versenyigazgató', 'Steam ID', 'Szerver',
    'Verzió', 'Fájl', 'Bájt', 'Munkamenet', 'Bajnokság', 'Forduló', 'Dobogó', 'Csaták', 'Bírók'],
};
const data = { 'Futások': [], 'Belépések': [], 'Debug': [], 'Versenyek': [] };
const headers = {};   // the sheets' first row (for the header check)
function sheet(name) {
  data[name] = data[name] || [];
  return {
    getLastRow: () => data[name].length + 1,
    getLastColumn: () => (H[name] || []).length,
    appendRow: (row) => { const o = {}; (H[name] || []).forEach((h, i) => { o[h] = row[i]; }); if (!(o['Érkezett'] instanceof Date) && name === 'Futások') o['Érkezett'] = new Date(); data[name].push(o); },
    getRange: (r0, c0, nr, nc) => ({
      getValues: () => {
        if (r0 === 1) return [(headers[name] || H[name]).slice(c0 - 1, c0 - 1 + nc).concat(new Array(Math.max(0, nc - (headers[name] || H[name]).length + c0 - 1)).fill(''))];
        return data[name].slice(r0 - 2, r0 - 2 + nr).map((o) => {
          const a = [];
          for (let c = c0; c < c0 + nc; c++) { const v = o[H[name][c - 1]]; a.push(v === undefined ? '' : v); }
          return a;
        });
      },
      setValues: (vals) => {
        if (r0 === 1) { const h = (headers[name] || H[name]).slice(); vals[0].forEach((v, i) => { h[c0 - 1 + i] = v; }); headers[name] = h; }
        else vals.forEach((row, k) => { const o = data[name][r0 - 2 + k]; row.forEach((v, i) => { o[H[name][c0 - 1 + i]] = v; }); });
        return { setFontWeight: () => {} };
      },
      getValue: () => { const o = data[name][r0 - 2]; return o ? o[H[name][c0 - 1]] : ''; },
    }),
  };
}
const props = {};
const cache = {};
const requests = [];
const files = {};      // Drive: id → object (JSON)
let msgCounter = 100;
let logoPng = [];   // the CHT logo for the Facebook picture (made with the script's own PNG maker below)
function blob(bytes, type, name) {
  let n = name || 'blob';
  const arr = Array.from(bytes);   // Apps Script: getBytes() is an array
  return { getContentType: () => type, getBytes: () => arr, setName(v) { n = v; return this; }, getName: () => n, isBlob: true };
}
const UrlFetchApp = {
  fetch(url, opt) {
    opt = opt || {};
    requests.push({ url, method: (opt.method || 'get').toLowerCase(), payload: opt.payload, contentType: opt.contentType });
    if (url === 'https://example.org/cht-logo.png') return { getResponseCode: () => 200, getBlob: () => blob(logoPng, 'image/png'), getContentText: () => '' };
    if (url.indexOf('/upload/drive/v3/files?uploadType=multipart') > 0) return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id: 'fbfile' + requests.length }) };
    if (/drive\/v3\/files\/[^/?]+\/permissions/.test(url)) return { getResponseCode: () => 200, getContentText: () => '{}' };
    if (url.indexOf('/upload/drive/v3/files/') > 0) return { getResponseCode: () => 200, getContentText: () => '{}' };
    if (url.indexOf('discord.com/api/webhooks/') >= 0) {
      const m = (opt.method || 'get').toLowerCase();
      if (m === 'delete') return { getResponseCode: () => 204, getContentText: () => '' };
      const id = m === 'patch' ? url.split('/messages/')[1].split('?')[0] : String(msgCounter++);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id }) };
    }
    const fm = url.match(/drive\/v3\/files\/([^?]+)\?alt=media/);
    if (fm) {
      const f = files[decodeURIComponent(fm[1])];
      if (!f) return { getResponseCode: () => 404, getContentText: () => 'nincs' };
      return { getResponseCode: () => 200, getBlob: () => blob(Buffer.from(JSON.stringify(f)), 'application/gzip'), getContentText: () => '' };
    }
    return { getResponseCode: () => 404, getContentText: () => '' };
  },
};
const lock = { tryLock: () => true, waitLock: () => true, releaseLock: () => {} };
let lastHtml = null;
const sandbox = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheet(n) }) },
  CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; }, remove: (k) => { delete cache[k]; }, removeAll: (ks) => ks.forEach((k) => delete cache[k]) }) },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); },
    deleteProperty: (k) => { delete props[k]; }, getProperties: () => Object.assign({}, props) }) },
  LockService: { getScriptLock: () => lock, getDocumentLock: () => lock },
  Utilities: {
    formatDate: (d, tz, f) => {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false }).formatToParts(d);
      const g = (t) => (parts.find((p) => p.type === t) || {}).value;
      const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[g('weekday')];
      if (f === 'u') return String(wd);
      if (f === 'HH') return g('hour');
      const day = g('year') + '-' + g('month') + '-' + g('day');
      return f === 'yyyy-MM-dd' ? day : day + ' ' + g('hour') + ':' + g('minute') + ':' + g('second');
    },
    computeDigest: (alg, s) => Array.from(crypto.createHash('md5').update(s, 'utf8').digest()),
    base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
    newBlob: (s, t, n) => blob(Buffer.from(s instanceof Buffer || Array.isArray(s) ? s : String(s)), t, n), gzip: (b) => b, getUuid: () => '1234-5678',
    ungzip: (b) => ({ getDataAsString: () => Buffer.from(b.getBytes()).toString('utf8') }),
  },
  ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  HtmlService: { createHtmlOutput: (h) => { lastHtml = h; const o = { setTitle: () => o, addMetaTag: () => o, html: h }; return o; } },
  UrlFetchApp, ScriptApp: { getOAuthToken: () => 'tok', getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/X/exec' }) }, DriveApp: {},
};
const names = Object.keys(sandbox);
const fn = new Function(...names, src + '\nreturn { dcAfterRun_, dcAfterEvent_, discordAdmin_, run_, top_, dcTrack_, trackName_, dcWeekly_, ' +
  'dcWeeklyMaybe_, season_, seasonPoints_, bestTrace_, fbImageUrl_, dcAnnounce_, sheet_, doGet, dcTopKey_, mondayOf_, artTraceOn_, artPng_ };');
const G = fn(...names.map((n) => sandbox[n]));
const drawn = G.artTraceOn_();
const lastDrawn = (k) => { for (let i = drawn.length - 1; i >= 0; i--) if (drawn[i].k === k) return drawn[i].d; return null; };
const filesOf = (x) => (x.payload && typeof x.payload === 'object' ? Object.keys(x.payload).filter((k) => k.indexOf('files[') === 0).sort().map((k) => x.payload[k]) : []);
logoPng = Array.from(G.artPng_(new Uint8Array(16 * 16 * 4).fill(255), 16, 16));

let fails = 0;
function check(c, msg) { console.log((c ? '  OK   ' : '  HIBA ') + msg); if (!c) fails++; }
const HOOK_TOP = 'https://discord.com/api/webhooks/123456789/topToken_abc';
const HOOK_EV = 'https://discord.com/api/webhooks/987654321/evToken_xyz';
props.DISCORD_TOP = HOOK_TOP;
props.DISCORD_EVENT = HOOK_EV;
const TRACK = 'dcvc_slovakiaring/dcvc_slovakiaring_layout_b';
let runN = 0;
function runMsg(driver, final, car, extra) {
  runN++;
  return Object.assign({ type: 'run', tag: 'futás', driver, car: car || 'BMW E36', track: TRACK, layout: 'Alap', mode: 'online', version: '0.5.0',
    session: 's1', runId: 'r' + runN, trackName: 'Slovakia Ring – Layout B', test: 'T82',
    summary: { time: '2026.12.02. 18:00:0' + (runN % 10), final, line: final * 0.6, angle: final * 0.2, style: final * 0.2, zero: false } }, extra || {});
}
function sendRun(m, file) { const r = G.run_(m, file || null); G.dcAfterRun_(m); return r; }
const discordReqs = () => requests.filter((x) => x.url.indexOf('discord.com') >= 0);
const payloadOf = (x) => JSON.parse(typeof x.payload === 'string' ? x.payload : x.payload.payload_json);

console.log('Teszt oszlop, a pálya szép neve (F40, F25):');
props.dc_week = G.mondayOf_(new Date());   // no weekly summary now
sendRun(runMsg('Béla', 90));
const row = data['Futások'][0];
check(row['Teszt'] === "'T82" && row['Pálya neve'] === "'Slovakia Ring – Layout B", 'a Futások lapon: Teszt = T82, Pálya neve');
check(G.trackName_(TRACK) === 'Slovakia Ring – Layout B' && G.dcTrack_(TRACK.replace('/', '__')) === 'Slovakia Ring – Layout B', 'azonosító → szép név (a verseny „__” alakjával is)');
let d = discordReqs();
check(lastDrawn('leaderboard').tab === 'TOP 5' && lastDrawn('leaderboard').title === 'Slovakia Ring – Layout B' && lastDrawn('leaderboard').side === 'Alap', 'a TOP kép címe a szép névvel: ' + lastDrawn('leaderboard').title);

console.log('TOP autónként (F34), új pályacsúcs külön üzenetben (F21):');
sendRun(runMsg('Anna', 85, 'Mazda RX-8'));
let lbd = lastDrawn('leaderboard');
check(!lbd.section && lbd.entries.some((x) => x.name === 'Anna' && x.sub === 'Mazda RX-8') && lbd.entries.some((x) => x.name === 'Béla' && x.sub === 'BMW E36'),
  'két autó, mindkettő legjobbja a sorokban van (az autó a név alatt): nincs külön autós rész');
const t = G.top_({ track: TRACK, layout: 'Alap', days: 0, n: 5, car: 'Mazda RX-8' });
check(t.ok && t.top.length === 1 && t.top[0].name === 'Anna' && t.cars.join() === 'BMW E36,Mazda RX-8' && t.top[0].file === undefined,
  'top_ car=Mazda RX-8: csak Anna; az autók listája; a felvétel azonosítója nincs a nyilvános listában');
sendRun(runMsg('Anna', 80, 'Toyota GT86'));
lbd = lastDrawn('leaderboard');
check(lbd.section && lbd.section.title === 'További autók legjobbja' && lbd.section.rows.length === 1 && lbd.section.rows[0].left === 'Toyota GT86' &&
  lbd.section.rows[0].mid === 'Anna' && lbd.section.rows[0].value === '80.00', 'egy autó legjobbja nincs a sorokban (Anna Toyotája): „További autók legjobbja” rész');
const before = discordReqs().length;
sendRun(runMsg('Anna', 93.25, 'Mazda RX-8'));
d = discordReqs().slice(before);
const rec = d.find((x) => x.method === 'post' && filesOf(x).length && filesOf(x)[0].getName() === 'palyacsucs.png');
const rc = drawn.filter((x) => x.k === 'card').map((x) => x.d).pop();
check(rec && rc && rc.variant === 'record' && rc.name === 'Anna' && rc.value === '93.25' && rc.title === 'Slovakia Ring – Layout B' && rc.side === 'Alap' && rc.prev === 'Béla · 90.00' &&
  rc.car === 'Mazda RX-8' && rc.delta === '+3.25', 'új pályacsúcs: külön kép-üzenet (Anna, Mazda RX-8, 93.25 pont, +3.25, Slovakia Ring – Layout B / Alap, előző: Béla · 90.00)');
check(d.some((x) => x.method === 'patch'), 'és a TOP üzenet is frissült');
// a car's best below the TOP 5 still updates the message (the per-car field changes)
for (let i = 0; i < 4; i++) sendRun(runMsg('P' + i, 95 + i));
const n0 = discordReqs().length;
sendRun(runMsg('Lassú', 50, 'Nissan S13'));
check(discordReqs().length > n0, 'új autó legjobbja (az 5. hely alatt is) frissíti az „Autónként” mezőt');
const n1 = discordReqs().length;
sendRun(runMsg('Lassú', 40, 'Nissan S13'));
check(discordReqs().length === n1, '…a gyengébb futása már nem');

console.log('Ágrajz-kép (F23), Facebook-kép (F22), bejelentés (F24), bajnokság (F06):');
const ev = { format: 'cht-drift-event', id: 'v20261202-200000', name: 'CHT verseny', track: TRACK.replace('/', '__'), layout: 'Alap', created: '2026.12.02. 20:00:00',
  rev: 5, phase: 'bracket', discord: true, season: 'CHT Bajnokság 2026', round: '1. forduló', director: { name: 'Ati' },
  quali: { table: [{ name: 'Anna', place: 1, status: 'ok', best: { final: 90 } }, { name: 'Béla', place: 2, status: 'ok', best: { final: 85 } },
    { name: 'Cili', place: 3, status: 'ok', best: { final: 80 } }, { name: 'Dani', place: 4, status: 'ok', best: { final: 75 } }, { name: 'Emil', place: 5, status: 'ok', best: { final: 70 } }] },
  bracket: { size: 4, rounds: [
    { name: 'Elődöntő', battles: [{ a: 'Anna', b: 'Dani', seedA: 1, seedB: 4, winner: 'a' }, { a: 'Béla', b: 'Cili', seedA: 2, seedB: 3, winner: 'b', omt: true }] },
    { name: 'Döntő', battles: [{ a: 'Anna', b: 'Cili' }] }] } };
const evMsg = (e) => ({ type: 'event', eventText: JSON.stringify(e) });
let r = G.dcAfterEvent_(evMsg(ev));
let last = discordReqs().slice(-1)[0];
const bd = lastDrawn('bracket');
check(bd && bd.rounds[0].battles[0].seedA === 1 && bd.rounds[0].battles[0].winner === 'a' && bd.rounds[0].battles[1].omt && bd.rounds[1].battles[0].a === 'Anna',
  'az ágrajz-kép adatai: körönként, kiemelés, győztes, OMT, a döntő párja');
check(filesOf(last)[0] && filesOf(last)[0].getName() === 'agrajz.png' && payloadOf(last).components[0].items[0].media.url === 'attachment://agrajz.png',
  'a tábla alatt az üzenet képe az ágrajz (a script maga rajzolja, QuickChart nélkül)');
check(!requests.some((x) => x.url.indexOf('quickchart') >= 0), 'semmi nem megy a QuickChartra');
const isAnn = (x) => x.method === 'post' && filesOf(x).length && filesOf(x)[0].getName() === 'bejelento.png';
check(!discordReqs().some(isAnn), 'bejelentés nélkül (announceSeq = 0) nincs bejelentő üzenet');
ev.announceSeq = 1; ev.start = 'ma 20:00';
G.dcAfterEvent_(evMsg(ev));
const ann = discordReqs().filter(isAnn);
const ac = drawn.filter((x) => x.k === 'card').map((x) => x.d).pop();
check(ann.length === 1 && payloadOf(ann[0]).flags === 32768 && ac.variant === 'announce' && ac.title.indexOf('Slovakia Ring') === 0 && ac.start === 'ma 20:00' &&
  ac.season === 'CHT Bajnokság 2026 · 1. forduló' && ac.items.some((i) => i.label === 'Versenyigazgató' && i.value === 'Ati'),
  'bejelentés (F24): kép-üzenet (értesít): pálya szép névvel, kezdés, bajnokság, versenyigazgató');
G.dcAfterEvent_(evMsg(ev));
check(discordReqs().filter(isAnn).length === 1, 'ugyanaz a bejelentés nem megy ki kétszer');
// the final: podium + Facebook picture + bracket
ev.phase = 'done';
ev.bracket.rounds[1].battles[0].winner = 'b';
ev.rev = 9;
data['Versenyek'].push({ 'Frissítve': new Date(), 'Verseny ID': "'" + ev.id, 'Név': "'CHT verseny", 'Változat': 9, 'Fázis': "'done", 'Pálya': "'" + ev.track,
  'Pályaterv': "'Alap", 'Fájl': "'fev1", 'Bajnokság': "'CHT Bajnokság 2026", 'Forduló': "'1. forduló", 'Dobogó': "'1. Cili · 2. Anna · 3. Béla" });
files.fev1 = ev;
props.LOGO_URL = 'https://example.org/cht-logo.png';
const rq0 = requests.length;
r = G.dcAfterEvent_(evMsg(ev));
last = discordReqs().filter((x) => x.url.indexOf(HOOK_EV) === 0 && x.method === 'patch').pop();
const names2 = filesOf(last).map((x) => x.getName());
check(names2.join() === 'vegeredmeny.png,agrajz.png,facebook.png', 'végeredmény: dobogós kép + ágrajz + Facebook-kép (' + names2.join(', ') + ')');
const fbd = lastDrawn('facebook');
const fbBytes = Buffer.from(filesOf(last)[2].getBytes());
check(fbBytes.readUInt32BE(16) === 1080 && fbBytes.readUInt32BE(20) === 1080 && /^4\. \S/.test(fbd.rest[0]), 'Facebook-kép: 1080×1080, alatta a 4–8. hely');
check(fbd.logo && fbd.logo.w === 16 && requests.slice(rq0).some((x) => x.url === props.LOGO_URL), 'logóval (LOGO_URL): a script letölti a PNG-t és ráteszi');
props.FOLDER_ID = 'folder1';
const fu = G.fbImageUrl_(ev.id);
const perm = requests.filter((x) => /\/permissions$/.test(x.url)).pop();
check(fu.ok && /^https:\/\/drive\.google\.com\/uc\?export=view&id=fbfile\d+$/.test(fu.url) && perm && JSON.parse(perm.payload).type === 'anyone',
  'a játék „Facebook-kép” gombja: a kép a script Drive-mappájába kerül, linkkel megnyitható (' + fu.url + ')');
const fu2 = G.fbImageUrl_(ev.id);
check(fu2.url === fu.url && requests.slice(-1)[0].method === 'patch', '…újra: ugyanaz a fájl, felülírva');
// championship (the same points as the program)
const sp = G.seasonPoints_([{ name: 'Cili', place: 1, stage: 'Győztes' }, { name: 'Anna', place: 2, stage: 'Döntő' }, { name: 'Béla', place: 3, stage: 'Elődöntő' },
  { name: 'Dani', place: 4, stage: 'Elődöntő' }, { name: 'Emil', place: 5, stage: 'Kvalifikáció' }], ev.quali.table);
check(sp.pts.Cili === 101 && sp.pts.Anna === 91 && sp.pts.Béla === 83 && sp.pts.Dani === 75 && sp.pts.Emil === 10,
  'pontok: Cili 100 + kvali 3. +1, Anna 88 + 3, Béla 81 + 2 = 83 (kvali 2.), Dani 75, Emil csak kvali 10');
const ev2 = JSON.parse(JSON.stringify(ev));
ev2.id = 'v2'; ev2.round = '2. forduló';
ev2.bracket.rounds[1].battles[0].winner = 'a';   // Anna wins round 2
files.fev2 = ev2;
data['Versenyek'].push({ 'Frissítve': new Date(), 'Verseny ID': "'v2", 'Név': "'CHT verseny 2", 'Fázis': "'done", 'Pálya': "'" + ev.track, 'Fájl': "'fev2",
  'Bajnokság': "'CHT Bajnokság 2026", 'Forduló': "'2. forduló", 'Dobogó': "'1. Anna · 2. Cili · 3. Béla" });
delete cache[Object.keys(cache).find((k) => k.indexOf('season_') === 0) || 'x'];
const s = G.season_('CHT Bajnokság 2026');
check(s.ok && s.rounds.length === 2 && s.rows[0].name === 'Anna' && s.rows[0].points === 91 + 103 && s.rows[0].wins === 1 && s.rows[1].name === 'Cili',
  'bajnokság 2 forduló után: 1. Anna 194 pont (1 győzelem), 2. Cili');
const so = G.discordAdmin_({ do: 'season', name: 'CHT Bajnokság 2026' });
const sm = discordReqs().filter((x) => filesOf(x).length && filesOf(x)[0].getName() === 'bajnoksag.png').pop();
const sd = lastDrawn('leaderboard');
check(so.ok && sm && sd.title === 'CHT Bajnokság 2026' && sd.entries[0].name === 'Anna' && sd.entries[0].value === '194' && sd.entries[0].extra === '1 győzelem',
  'a bajnokság állása Discordon képként (1. Anna 194 pont, 1 győzelem)');

console.log('A pálya TOP 1 futásának nyomvonala (F32), heti összefoglaló (F26):');
data['Futások'].forEach((rw) => { if (clean(rw['Pilóta']) === 'P3') rw['Felvétel fájl'] = "'ftop"; });
const trace = [];
for (let i = 0; i < 60; i++) trace.push([2, i * 0.5, 30 + i * 0.3, 60, 2.1, i * 0.5 - 1.3, 0.25]);
files.ftop = { record: { result: { trace } } };
const bt = G.bestTrace_({ track: TRACK, layout: 'Alap' });
check(bt.ok && bt.name === 'P3' && bt.pts.length >= 25 && bt.pts.length <= 31 && bt.pts[1][2] - bt.pts[0][2] >= 0.99 && bt.pts[0][4] === 60,
  'TOP 1 (P3) nyomvonala 1 méterenként [x, y, z, szög, km/h] (' + (bt.pts ? bt.pts.length : 0) + ' pont)');
function clean(v) { return String(v === undefined || v === null ? '' : v).replace(/^'/, ''); }
// weekly: last week's runs
const lastMon = new Date(G.mondayOf_(new Date()) + 'T12:00:00');
const wk = new Date(lastMon.getTime() - 5 * 86400000);
const old = new Date(lastMon.getTime() - 20 * 86400000);
data['Futások'].push(Object.assign(rowOf(runMsg('Béla', 70)), { 'Érkezett': old }));
data['Futások'].push(Object.assign(rowOf(runMsg('Béla', 88.5)), { 'Érkezett': wk }));
data['Futások'].push(Object.assign(rowOf(runMsg('Cili', 80)), { 'Érkezett': wk }));
function rowOf(m) { const o = {}; G.run_(m, null); const x = data['Futások'].pop(); Object.assign(o, x); return o; }
const startStr = G.mondayOf_(wk);
const wr = G.dcWeekly_(startStr);
const wmsg = discordReqs().filter((x) => filesOf(x).length && filesOf(x)[0].getName() === 'heti.png').pop();
const wd = lastDrawn('stats');
check(wr.indexOf('elküldve') === 0 && wmsg && wd.kpis.map((k) => k.value + ' ' + k.label).join() === '2 futás,2 pilóta,1 pálya,1 új pályacsúcs' &&
  wd.lists[0].entries[0].name === 'Béla' && wd.lists[0].entries[0].value === '88.50' && wd.facts[0].value === 'Béla' && wd.facts[0].sub.indexOf('+18.50 pont') === 0,
  'heti összefoglaló képként: 2 futás, 2 pilóta, 1 pálya, 1 új pályacsúcs (88.50 > a hét előtti 70.00); 🥇 Béla 88.50; a hét javulása Béla +18.50');
props.dc_week = 'régi';
const wm2 = G.dcWeeklyMaybe_();
check(props.dc_week === G.mondayOf_(new Date()) && (wm2 === 'hétfő 8 előtt' || wm2.indexOf('elküldve') === 0 || wm2 === 'üres hét'), 'hétfő 8 után az első futáskor magától (és csak egyszer): ' + wm2);
check(G.dcWeeklyMaybe_() === 'már elment', '…utána már nem');

console.log('Nyilvános lekérések:');
lastHtml = null;
const pg = G.doGet({ parameter: { page: 'home' } });
check(lastHtml === null && JSON.parse(pg).ok === false, '0.5.1: nincs weboldal – ?page=… nem ad HTML-t (kulcs nélkül: key hiba)');
const pub = G.doGet({ parameter: { action: 'season', name: 'CHT Bajnokság 2026' } });
check(JSON.parse(pub).ok === true, 'doGet ?action=season (nyilvános, a játék Bajnokság nézetéhez)');
const pubBt = G.doGet({ parameter: { action: 'besttrace', track: TRACK, layout: 'Alap' } });
check(JSON.parse(pubBt).ok === true, 'doGet ?action=besttrace (nyilvános)');

console.log('Régebbi lap fejléce:');
headers['Futások'] = H['Futások'].slice(0, 29);
const fn2 = new Function(...names, src + '\nreturn { sheet_ };');
fn2(...names.map((n) => sandbox[n])).sheet_('Futások');
check(headers['Futások'].length === 32 && headers['Futások'][29] === 'Teszt' && headers['Futások'][30] === 'Pálya neve' && headers['Futások'][31] === 'Körülmények',
  'a régi Futások lap fejléce kiegészül (Teszt, Pálya neve, Körülmények)');

console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
