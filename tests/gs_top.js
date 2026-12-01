// Checks the data sheet script's TOP list (tools/gsheet_collector.gs, ?action=top) with a fake sheet.
// Run: node tests/gs_top.js   (prints OK / HIBA lines; exit code 1 on a failure)
'use strict';
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'gsheet_collector.gs'), 'utf8');
const H = {
  'Futások': ['Érkezett', 'Futás ideje', 'Típus', 'Pilóta', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'Pont', 'Line', 'Angle',
    'Stílus', 'Nullás', 'Nullás oka', '1 kerék', '2 kerék', 'Korrekció', 'Fal', 'Túldobás', 'Idő (s)', 'Átlagseb. (km/h)',
    'Max. szög', 'Felvétel (KB)', 'Futás ID', 'Munkamenet', 'Bírálta (néző gépe)', 'Felvétel fájl', 'Eredmény (JSON, rövidítve)'],
  'Belépések': ['Érkezett', 'Pilóta', 'Steam ID', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'CSP', 'Szerep', 'Admin',
    'Szerver', 'Képességek (JSON)', 'Munkamenet'],
};
const data = { 'Futások': [], 'Belépések': [] };
function sheet(name) {
  return {
    getLastRow: () => data[name].length + 1,
    getLastColumn: () => H[name].length,
    appendRow: (row) => { const o = {}; H[name].forEach((h, i) => { o[h] = row[i]; }); o['Érkezett'] = new Date(); data[name].push(o); },
    getRange: (r0, c0, nr, nc) => ({
      getValues: () => data[name].slice(r0 - 2, r0 - 2 + nr).map((o) => {
        const a = [];
        for (let c = c0; c < c0 + nc; c++) { const v = o[H[name][c - 1]]; a.push(v === undefined ? '' : v); }
        return a;
      }),
    }),
  };
}
const cacheStore = {};
let computed = 0;
const sandbox = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheet(n) }) },
  CacheService: { getScriptCache: () => ({
    get: (k) => (k in cacheStore ? cacheStore[k] : null),
    put: (k, v) => { cacheStore[k] = v; },
    removeAll: (keys) => { keys.forEach((k) => { delete cacheStore[k]; }); },
  }) },
  Utilities: {
    formatDate: (d, tz, f) => {
      const p = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', second: '2-digit' }).format(d);
      return f === 'yyyy-MM-dd' ? p.slice(0, 10) : p;
    },
    computeDigest: (alg, s) => Array.from(require('crypto').createHash('md5').update(s, 'utf8').digest()),
    base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
  },
  ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  LockService: {}, ScriptApp: {}, DriveApp: {}, UrlFetchApp: {},
};
const names = Object.keys(sandbox);
const fn = new Function(...names, src + '\nreturn { top_, topCompute_, run_, doGet, topKey_ };');
const G = fn(...names.map((n) => sandbox[n]));
const origCompute = G.topCompute_;

let fails = 0;
function check(c, msg) { console.log((c ? '  OK   ' : '  HIBA ') + msg); if (!c) fails++; }

const day = 86400000;
function run(name, final, extra) {
  const o = Object.assign({ 'Érkezett': new Date(), 'Futás ideje': '2026.12.01. 10:00:00', 'Típus': 'futás', 'Pilóta': name, 'Autó': 'CHT RX-8',
    'Pálya': 'rs_tor_poznanl/dmp2024', 'Pályaterv': 'Alap', 'Verzió': '0.4.2', 'Mód': 'online', 'Pont': final, 'Line': 55, 'Angle': 15,
    'Stílus': 15, 'Nullás': '', 'Munkamenet': 's1', 'Bírálta (néző gépe)': '' }, extra || {});
  data['Futások'].push(o);
}
run('Anna', 88);
run('Anna', 91.5, { 'Line': 58 });
run('Béla', 91.5, { 'Line': 57 });
run('Csaba', 95, { 'Nullás': 'igen' });                                  // zero run: not in it
run('Csaba', 80);
run('Dóra', 99, { 'Típus': 'futás (néző gépén)', 'Bírálta (néző gépe)': 'Bíró' }); // a spectator's: not in it
run('Ede', 97, { 'Mód': 'app', 'Munkamenet': 'offline1' });                // installed app, offline: not in it
run('Feri', 93, { 'Mód': 'app', 'Munkamenet': 'srv1' });                   // installed app on a server: in it
run('Gabi', 96, { 'Pályaterv': 'Verseny' });                               // another layout
run('Hanna', 98, { 'Érkezett': new Date(Date.now() - 10 * day) });       // 10 days ago
run('Ivó', 50, { 'Pálya': 'cds_brno_reverse' });                           // another track
data['Belépések'].push({ 'Szerver': '', 'Munkamenet': 'offline1' }, { 'Szerver': 'CHT (1.2.3.4:9600)', 'Munkamenet': 'srv1' });

let r = G.top_({ track: 'rs_tor_poznanl/dmp2024', layout: 'Alap', days: '0', n: '5' });
check(r.ok === true, 'a pálya azonosítója „/”-rel is jó (rs_tor_poznanl/dmp2024)');
check(r.top.map((e) => e.name).join(',') === 'Hanna,Feri,Anna,Béla,Csaba', 'sorrend: ' + r.top.map((e) => e.name + ' ' + e.final).join(', '));
check(r.top[2].final === 91.5 && r.top[2].line === 58 && r.top[2].runs === 2, 'pilótánként a legjobb futás (Anna 91,5, 2 futás); egyenlő pontnál a Line dönt');
check(!r.top.some((e) => e.name === 'Dóra'), 'a néző gépén bírált futás nem számít');
check(!r.top.some((e) => e.name === 'Ede'), 'a telepített app szerver nélkül (offline) nem számít');
check(r.top.find((e) => e.name === 'Csaba').final === 80, 'nullás futás nem számít (Csaba 95 nullás → 80)');
check(r.drivers === 5 && r.top.length === 5, '5 értékelhető pilóta ezen a pályatervén (n = 5)');
r = G.top_({ track: 'rs_tor_poznanl/dmp2024', layout: 'Alap', days: '7' });
check(!r.top.some((e) => e.name === 'Hanna'), '7 nap: a 10 napos futás kimarad');
r = G.top_({ track: 'rs_tor_poznanl/dmp2024', layout: '', days: '0', n: 10 });
check(r.top.some((e) => e.name === 'Gabi') && r.top[0].name === 'Hanna', 'pályaterv nélkül: a pálya minden pályaterve');
r = G.top_({ track: '<script>', layout: 'Alap' });
check(r.ok === false, 'rossz pálya azonosító → hiba');
// cache: a second call does not compute again; a new run on that track clears it
const key = G.topKey_('rs_tor_poznanl/dmp2024', 'Alap', 0);
check(typeof cacheStore[key] === 'string', 'a lista a gyorsítótárba kerül');
G.run_({ driver: 'Juli', track: 'rs_tor_poznanl/dmp2024', layout: 'Alap', tag: 'futás', mode: 'online', session: 's2',
  summary: { final: 99.5, line: 60, angle: 20, style: 19.5, time: '2026.12.01. 11:00:00' } }, null);
check(!(key in cacheStore), 'új futás érkezett a pályán → a gyorsítótár törlődik');
r = G.top_({ track: 'rs_tor_poznanl/dmp2024', layout: 'Alap', days: '0' });
check(r.top[0].name === 'Juli' && r.top[0].final === 99.5, 'az új futás azonnal a lista elején (Juli 99,5)');
r = G.top_({ track: 'rs_tor_poznanl/dmp2024', layout: 'Alap', days: '1' });
check(r.top.length >= 1 && !r.top.some((e) => e.name === 'Hanna'), '„Ma”: csak a mai futások');
const out = G.doGet({ parameter: { action: 'top', track: 'rs_tor_poznanl/dmp2024', layout: 'Alap' } });
check(JSON.parse(out).ok === true, 'doGet ?action=top kulcs nélkül is válaszol');
void origCompute; void computed;
console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
