// Checks the data sheet script's 0.5.1 parts (tools/gsheet_collector.gs) with fake Google services:
// no website any more – the pilot card (F46 progress, F49 head-to-head, podiums), the head-to-head of two
// pilots, the judges' agreement (F47), the competition's battles / votes kept in the Versenyek sheet (with
// the backfill of older competitions), the live standing in the Discord message (F55) with the bracket
// picture kept, the run conditions column (F53) and the earlier versions of a shared layout (F52).
// Run: node tests/gs_051.js   (OK / HIBA lines; exit code 1 on a failure)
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
const data = { 'Futások': [], 'Belépések': [], 'Debug': [], 'Versenyek': [], 'Pályatervek': [] };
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
function blob(bytes, type, name) {
  let n = name || 'blob';
  return { getContentType: () => type, getBytes: () => bytes, setName(v) { n = v; return this; }, getName: () => n, isBlob: true };
}
const UrlFetchApp = {
  fetch(url, opt) {
    opt = opt || {};
    requests.push({ url, method: (opt.method || 'get').toLowerCase(), payload: opt.payload, contentType: opt.contentType });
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
    newBlob: (s, t, n) => blob(Buffer.from(s instanceof Buffer || Array.isArray(s) ? s : String(s)), t, n), gzip: (b) => b,
    ungzip: (b) => ({ getDataAsString: () => Buffer.from(b.getBytes()).toString('utf8') }),
  },
  ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  HtmlService: { createHtmlOutput: (h) => { lastHtml = h; const o = { setTitle: () => o, addMetaTag: () => o, html: h }; return o; } },
  UrlFetchApp, ScriptApp: { getOAuthToken: () => 'tok', getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/X/exec' }) }, DriveApp: {},
};
const names = Object.keys(sandbox);
const fn = new Function(...names, src + '\nreturn { dcAfterRun_, dcAfterEvent_, run_, event_, pilot_, h2h_, judges_, layoutVersions_, evBattles_, evJudges_, ' +
  'dcLive_, dcEventBoard_, dcEventUpdate_, doGet, sheet_, artTraceOn_ };');
const G = fn(...names.map((n) => sandbox[n]));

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

const discordReqs = () => requests.filter((x) => x.url.indexOf('discord.com') >= 0);
const payloadOf = (x) => JSON.parse(typeof x.payload === 'string' ? x.payload : x.payload.payload_json);
const EVTRACK = TRACK.replace('/', '__');
props.DISCORD_EVENT = 'https://discord.com/api/webhooks/987654321/evToken_xyz';
props.dc_week = 'x';
function clean(v) { return String(v === undefined || v === null ? '' : v).replace(/^'/, ''); }
function addRun(driver, final, at, extra) {
  runN++;
  G.run_(Object.assign({ type: 'run', tag: 'futás', driver, car: 'BMW E36', track: TRACK, layout: 'Alap', mode: 'online', version: '0.5.1',
    session: 's1', runId: 'r' + runN, trackName: 'Slovakia Ring – Layout B',
    summary: { time: '2026.12.0' + at.getDate() % 10 + '. 18:00', final, line: final * 0.6, angle: final * 0.2, style: final * 0.2, zero: final === 0 } }, extra || {}), null);
  data['Futások'][data['Futások'].length - 1]['Érkezett'] = at;
}
// Drive (event files) for event_
sandbox.DriveApp = {};
const saved = {};

console.log('Futás körülményei (F53):');
addRun('Anna', 80, new Date('2026-11-20T18:00:00'), { conditions: 'Gumi: Semislicks · 26/26/28/28 psi · 14:20 · Tiszta · levegő 22 °C · aszfalt 30 °C · tapadás 98%' });
const r0 = data['Futások'][0];
check(clean(r0['Körülmények']).indexOf('Gumi: Semislicks') === 0 && clean(r0['Pálya neve']) === 'Slovakia Ring – Layout B', 'a Futások lap új oszlopa: Körülmények');
addRun('Anna', 0, new Date('2026-11-20T18:05:00'));
addRun('Anna', 84.5, new Date('2026-11-22T18:00:00'));
addRun('Anna', 82, new Date('2026-11-22T18:10:00'));
addRun('Anna', 91.25, new Date('2026-11-29T18:00:00'));
addRun('Béla', 70, new Date('2026-11-29T18:00:00'));
addRun('Anna', 60, new Date('2026-11-29T19:00:00'), { track: 'vdc_brno_2022', trackName: 'Brno' });
// a spectator's measurement of Anna's run does not count
addRun('Anna', 99, new Date('2026-11-29T19:00:00'), { tag: 'futás (néző gépén)', judgedBy: 'Bíró' });

console.log('Verseny mentése: csaták és szavazatok a Versenyek lapon (F47, F49):');
const ev = { format: 'cht-drift-event', id: 'v1', name: 'CHT verseny', track: EVTRACK, layout: 'Alap', created: '2026.11.29. 20:00:00', rev: 3, phase: 'done',
  discord: true, season: '', round: '', director: { name: 'Ati' },
  quali: { table: [{ name: 'Anna', place: 1, status: 'ok' }, { name: 'Béla', place: 2, status: 'ok' }, { name: 'Cili', place: 3, status: 'ok' }, { name: 'Dani', place: 4, status: 'ok' }] },
  bracket: { size: 4, rounds: [
    { name: 'Elődöntő', battles: [
      { id: 'r1b1', a: 'Anna', b: 'Dani', winner: 'a', votes: { p1: { 'Bíró A': 'a', 'Bíró B': 'a' } }, decision: { how: 'szavazás' } },
      { id: 'r1b2', a: 'Béla', b: 'Cili', winner: 'b', omt: true, votes: { p1: { 'Bíró A': 'omt', 'Bíró B': 'b' }, p2: { 'Bíró A': 'b', 'Bíró B': 'b' } } }] },
    { name: 'Döntő', battles: [{ id: 'r2b1', a: 'Anna', b: 'Cili', winner: 'a', votes: { p1: { 'Bíró A': 'a', 'Bíró B': 'b' } }, decision: { how: 'manual' } }] }] } };
const bts = G.evBattles_(ev);
check(JSON.stringify(bts) === JSON.stringify([['Elődöntő', 'Anna', 'Dani', 1, 0], ['Elődöntő', 'Béla', 'Cili', 2, 1], ['Döntő', 'Anna', 'Cili', 1, 0]]),
  'a csaták röviden: [kör, a, b, győztes 1/2, OMT]');
const js = G.evJudges_(ev);
check(JSON.stringify(js['Bíró A']) === '[4,4,1]' && JSON.stringify(js['Bíró B']) === '[4,2,0]',
  'bírók: Bíró A 4 szavazat, 4 egyezett (az OMT-re szavazott, és OMT lett), 1 OMT · Bíró B 4/2 (OMT helyett Cilire, a döntőben Cilire, de Anna nyert)');
// event_ with a fake Drive
const S0 = sandbox;
const fn2 = new Function(...names, 'const saveFile_ = function (n, b) { return "f_" + n; }; const updateFile_ = function () {};\n' +
  src.replace(/function saveFile_\(/, 'function saveFile_OLD(').replace(/function updateFile_\(/, 'function updateFile_OLD(') + '\nreturn { event_ };');
const G2 = fn2(...names.map((n) => S0[n]));
const er = G2.event_({ type: 'event', id: 'v1', name: 'CHT verseny', rev: 3, phase: 'done', track: EVTRACK, layout: 'Alap', director: 'Ati', driver: 'Ati', version: '0.5.1',
  eventText: JSON.stringify(ev) });
const vr = data['Versenyek'][0];
check(er.ok && JSON.parse(clean(vr['Csaták'])).length === 3 && JSON.parse(clean(vr['Bírók']))['Bíró A'][0] === 4 && clean(vr['Dobogó']) === '1. Anna · 2. Cili · 3. Béla',
  'event_: a Versenyek lapon Csaták és Bírók oszlop (a dobogó mellett)');
// an older competition (saved before 0.5.1): the columns are filled in from its file the first time
const old = JSON.parse(JSON.stringify(ev));
old.id = 'v0'; old.name = 'Régi verseny';
old.bracket.rounds[0].battles[0].winner = 'b';   // Dani beat Anna then
files.fold = old;
data['Versenyek'].unshift({ 'Frissítve': new Date('2026-11-01T20:00:00'), 'Verseny ID': "'v0", 'Név': "'Régi verseny", 'Fázis': "'done", 'Pálya': "'" + EVTRACK,
  'Fájl': "'fold", 'Dobogó': "'1. Anna · 2. Cili · 3. Béla" });

console.log('Pilóta-lap (F46, F49) – ?action=pilot:');
const p = JSON.parse(G.doGet({ parameter: { action: 'pilot', name: 'Anna' } }));
check(p.ok && p.runs === 6 && p.zeros === 1, 'Anna: 6 futás (a néző gépén mért nem), 1 nullás');
const t1 = p.tracks[0];
check(t1.track === TRACK && t1.layout === 'Alap' && t1.runs === 5 && t1.best.final === 91.25 && t1.name === 'Slovakia Ring – Layout B', 'pályánként: a legtöbbet futott elöl, legjobb 91.25, szép név');
check(JSON.stringify(t1.days.map((d) => [d.day, d.best, d.runs])) === JSON.stringify([['2026-11-20', 80, 2], ['2026-11-22', 84.5, 2], ['2026-11-29', 91.25, 1]]),
  'fejlődés (F46): napi legjobb a pályán: 80 → 84.5 → 91.25');
check(p.tracks.length === 2 && p.tracks[1].track === 'vdc_brno_2022' && p.tracks[1].best.final === 60, 'a másik pálya is (Brno, 60)');
check(clean(data['Versenyek'][0]['Csaták']) !== '' && JSON.parse(clean(data['Versenyek'][0]['Csaták']))[0][3] === 2, 'a régi verseny csatái a fájlból bekerültek a lapra (egyszer)');
const vsDani = p.h2h.find((x) => x.name === 'Dani'), vsCili = p.h2h.find((x) => x.name === 'Cili');
check(p.wins === 3 && p.losses === 1 && vsDani.w === 1 && vsDani.l === 1 && vsCili.w === 2 && vsCili.l === 0, 'csaták: 3 győzelem, 1 vereség; Dani ellen 1–1, Cili ellen 2–0');
check(p.podiums.length === 2 && p.podiums[0].place === 1 && p.battles[0].event === 'CHT verseny' && p.battles[0].round === 'Elődöntő', 'dobogók (2× 1. hely), a legutóbbi csaták elöl');
check(JSON.parse(G.doGet({ parameter: { action: 'pilot', name: '' } })).ok === false, 'név nélkül: hiba');

console.log('Egymás elleni mérleg (F49) – ?action=h2h:');
const h = JSON.parse(G.doGet({ parameter: { action: 'h2h', a: 'Anna', b: 'Dani' } }));
check(h.ok && h.wa === 1 && h.wb === 1 && h.list.length === 2 && h.list[0].winner === 'Anna' && h.list[1].winner === 'Dani', 'Anna – Dani: 1–1 (legutóbb Anna nyert)');
check(h.list[0].id === 'v1' && h.list[1].id === 'v0', 'a csatáknál a verseny azonosítója is (a játék ebből tudja, melyik csatát ismeri már)');
const h2 = JSON.parse(G.doGet({ parameter: { action: 'h2h', a: 'Cili', b: 'Béla' } }));
check(h2.wa === 2 && h2.wb === 0 && h2.list[0].omt === true, 'Cili – Béla: 2–0 (a sorrend nem számít), OMT jelölve');

console.log('Bírói egyetértés minden versenyből (F47) – ?action=judges:');
const j = JSON.parse(G.doGet({ parameter: { action: 'judges' } }));
const ja = j.judges.find((x) => x.name === 'Bíró A');
check(j.ok && ja.votes === 8 && ja.agree === 7 && ja.events === 2, 'Bíró A: 2 verseny, 8 szavazat, 7 egyezett (a régiben Annára szavazott, Dani nyert)');

console.log('Élő állás a Discord-üzenetben (F55):');
const q = { format: 'cht-drift-event', id: 'v5', name: 'Élő teszt', track: EVTRACK, layout: 'Alap', created: '2026.12.02. 20:00:00', rev: 1, phase: 'quali', discord: true,
  director: { name: 'Ati' }, quali: { table: [], order: ['Anna', 'Béla', 'Cili'], pos: 2 } };
check(G.dcLive_(q) === '🔴 **Most:** Béla · **Készül:** Cili', 'kvalifikáció: „Most: Béla · Készül: Cili” (a sorrendből)');
const drawn = G.artTraceOn_();
const lastDrawn = (k) => { for (let i = drawn.length - 1; i >= 0; i--) if (drawn[i].k === k) return drawn[i].d; return null; };
const filesOf = (x) => (x.payload && typeof x.payload === 'object' ? Object.keys(x.payload).filter((k) => k.indexOf('files[') === 0).sort().map((k) => x.payload[k]) : []);
const comps = (x) => payloadOf(x).components;
let dr = G.dcEventUpdate_(q, false);
let lastMsg = discordReqs().slice(-1)[0];
check(dr === 'elküldve' && comps(lastMsg).map((c) => c.type).join() === '12,10' && comps(lastMsg)[1].content === '🔴 **Most:** Béla · **Készül:** Cili',
  'a kvalifikáció elején már kimegy az üzenet: a kép, alatta egy sor – ki fut most (a bot szabálya: rövid sor a kép alatt)');
const br = { format: 'cht-drift-event', id: 'v6', name: 'Élő tábla', track: EVTRACK, layout: 'Alap', created: '2026.12.02. 20:00:00', rev: 1, phase: 'bracket', discord: true,
  director: { name: 'Ati' }, quali: { table: [{ name: 'Anna', place: 1, status: 'ok' }, { name: 'Béla', place: 2, status: 'ok' }] },
  bracket: { size: 2, rounds: [{ name: 'Döntő', battles: [{ id: 'r1b1', a: 'Anna', b: 'Béla' }] }] },
  current: { battle: 'r1b1', state: 'armed', run: 1, leadSide: 'b' } };
check(G.dcLive_(br) === '🔴 **Most:** Döntő · **Anna** – **Béla** · 1. futás (Béla vezet): rajtra kész', 'tábla: „Most: Döntő · Anna – Béla · 1. futás (Béla vezet): rajtra kész”');
let pics = drawn.filter((x) => x.k === 'bracket').length;
G.dcEventUpdate_(br, false);
lastMsg = discordReqs().slice(-1)[0];
check(drawn.filter((x) => x.k === 'bracket').length === pics + 1 && filesOf(lastMsg)[0].getName() === 'agrajz.png' && lastDrawn('bracket').rounds[0].battles[0].current === true,
  'első üzenet: az ágrajz-képpel, a mostani csata kiemelve');
br.current.state = 'running'; br.rev = 2;
G.dcEventUpdate_(br, false);
lastMsg = discordReqs().slice(-1)[0];
const pl = payloadOf(lastMsg);
check(drawn.filter((x) => x.k === 'bracket').length === pics + 1 && lastMsg.method === 'patch' && pl.attachments === undefined && typeof lastMsg.payload === 'string' &&
  pl.components[0].items[0].media.url === 'attachment://agrajz.png' && pl.components[1].content.indexOf(': fut') > 0,
  'csak az élő sor változott: szerkesztés új kép nélkül, a régi kép marad (nincs attachments mező, nem rajzol újra)');
br.current.state = 'voting'; br.rev = 3;
G.dcEventUpdate_(br, false);
check(payloadOf(discordReqs().slice(-1)[0]).components[1].content.indexOf('a bírók szavaznak') > 0, '…szavazás alatt: „a bírók szavaznak”');
br.bracket.rounds[0].battles[0].winner = 'b'; br.current.state = 'decided'; br.phase = 'done'; br.rev = 4;
br.bracket.rounds[0].battles[0].votes = { p1: { 'Bíró A': 'b', 'Bíró B': 'b' } };
G.dcEventUpdate_(br, false);
lastMsg = discordReqs().slice(-1)[0];
const fd = lastDrawn('leaderboard');
check(drawn.filter((x) => x.k === 'bracket').length === pics + 2 && !comps(lastMsg).some((c) => c.type === 10) &&
  fd.chips.map((c) => c.text).join() === 'Bíró A · 1/1,Bíró B · 1/1' && fd.chipsTitle.indexOf('Bírók') === 0,
  'eldőlt (végeredmény): új ágrajz, nincs élő sor, a bírók egyetértése a végeredmény képén (F47)');

console.log('Közös pályaterv korábbi változatai (F52) – ?action=layoutversions:');
const H2 = ['Feltöltve', 'Pálya', 'Név', 'Szerző', 'Verzió', 'Mód', 'Állapot', 'Bájt', 'Részek'];
function lv(t, author, text, name) {
  const gz = Buffer.from(text).toString('base64');
  data['Pályatervek'].push({ t, track: EVTRACK, name: name || 'Alap', author, version: '0.5.0', status: '', parts: 1, gz });
}
lv(new Date('2026-11-01T10:00:00'), 'Ati', '{"name":"Alap","zones":[1]}');
lv(new Date('2026-11-10T10:00:00'), 'Ati', '{"name":"Alap","zones":[1,2]}');
lv(new Date('2026-11-12T10:00:00'), 'Béla', '{"name":"Más","zones":[]}', 'Más');
const plSheet = { getLastRow: () => data['Pályatervek'].length + 1,
  getRange: (r0, c0, nr, nc) => ({ getValues: () => {
    if (c0 === 1) return data['Pályatervek'].slice(r0 - 2, r0 - 2 + nr).map((o) => [o.t, o.track, o.name, o.author, o.version, '', o.status, 0, o.parts]);
    return [[data['Pályatervek'][r0 - 2].gz]];
  } }) };
const ss0 = sandbox.SpreadsheetApp.getActiveSpreadsheet;
sandbox.Utilities.base64Decode = (s) => Array.from(Buffer.from(s, 'base64'));
const fn3 = new Function(...names, src + '\nreturn { layoutVersions_ };');
const G3 = fn3(...names.map((n) => n === 'SpreadsheetApp' ? { getActiveSpreadsheet: () => ({ getSheetByName: (nm) => nm === 'Pályatervek' ? plSheet : ss0().getSheetByName(nm) }) } : sandbox[n]));
const v = G3.layoutVersions_({ track: EVTRACK, name: 'Alap' });
check(v.ok && v.versions.length === 2 && v.versions[0].text.indexOf('[1,2]') > 0 && v.versions[1].text.indexOf('[1]') > 0, 'a „Alap” két változata, a legújabb elöl (a „Más” nem)');

console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
