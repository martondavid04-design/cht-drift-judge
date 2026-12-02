// Checks the data sheet script's Discord part (tools/gsheet_collector.gs, 0.4.3) with fake Google services.
// Run: node tests/gs_discord.js   (OK / HIBA lines; exit code 1 on a failure)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'gsheet_collector.gs'), 'utf8');
const H = {
  'Futások': ['Érkezett', 'Futás ideje', 'Típus', 'Pilóta', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'Pont', 'Line', 'Angle',
    'Stílus', 'Nullás', 'Nullás oka', '1 kerék', '2 kerék', 'Korrekció', 'Fal', 'Túldobás', 'Idő (s)', 'Átlagseb. (km/h)',
    'Max. szög', 'Felvétel (KB)', 'Futás ID', 'Munkamenet', 'Bírálta (néző gépe)', 'Felvétel fájl', 'Eredmény (JSON, rövidítve)'],
  'Belépések': ['Érkezett', 'Pilóta', 'Steam ID', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'CSP', 'Szerep', 'Admin',
    'Szerver', 'Képességek (JSON)', 'Munkamenet'],
  'Debug': ['Érkezett', 'Pilóta', 'Verzió', 'Mód', 'Szint', 'Hol', 'Üzenet', 'Részletek (JSON)', 'Munkamenet'],
};
const data = { 'Futások': [], 'Belépések': [], 'Debug': [] };
function sheet(name) {
  data[name] = data[name] || [];
  return {
    getLastRow: () => data[name].length + 1,
    getLastColumn: () => (H[name] || []).length,
    appendRow: (row) => { const o = {}; (H[name] || []).forEach((h, i) => { o[h] = row[i]; }); o['Érkezett'] = new Date(); data[name].push(o); },
    getRange: (r0, c0, nr, nc) => ({
      getValues: () => data[name].slice(r0 - 2, r0 - 2 + nr).map((o) => {
        const a = [];
        for (let c = c0; c < c0 + nc; c++) { const v = o[H[name][c - 1]]; a.push(v === undefined ? '' : v); }
        return a;
      }),
      getValue: () => '',
    }),
  };
}
const props = {};
const cache = {};
const requests = [];
let discordMode = 'ok'; // 'ok' | '404' | '429'
let chartMode = 'ok';
let msgCounter = 100;
function blob(bytes, type, name) {
  let n = name || 'blob';
  return { getContentType: () => type, getBytes: () => bytes, setName(v) { n = v; return this; }, getName: () => n, isBlob: true };
}
const UrlFetchApp = {
  fetch(url, opt) {
    opt = opt || {};
    requests.push({ url, method: (opt.method || 'get').toLowerCase(), payload: opt.payload, contentType: opt.contentType });
    if (url.indexOf('quickchart.io') >= 0) {
      if (chartMode !== 'ok') return { getResponseCode: () => 500, getBlob: () => blob([], 'text/plain'), getContentText: () => 'x' };
      return { getResponseCode: () => 200, getBlob: () => blob([1, 2, 3], 'image/png'), getContentText: () => '' };
    }
    if (url.indexOf('discord.com/api/webhooks/') >= 0) {
      const m = (opt.method || 'get').toLowerCase();
      if (m === 'patch' && discordMode === '404') return { getResponseCode: () => 404, getContentText: () => '{"message":"Unknown Message"}' };
      if (discordMode === '429') return { getResponseCode: () => 429, getContentText: () => '{"retry_after":1}' };
      if (m === 'delete') return { getResponseCode: () => 204, getContentText: () => '' };
      const id = m === 'patch' ? url.split('/messages/')[1] : String(msgCounter++);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id }) };
    }
    return { getResponseCode: () => 404, getContentText: () => '' };
  },
};
const lock = { tryLock: () => true, waitLock: () => true, releaseLock: () => {} };
const sandbox = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheet(n) }) },
  CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; }, removeAll: (ks) => ks.forEach((k) => delete cache[k]) }) },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); },
    deleteProperty: (k) => { delete props[k]; }, getProperties: () => Object.assign({}, props) }) },
  LockService: { getScriptLock: () => lock, getDocumentLock: () => lock },
  Utilities: {
    formatDate: (d, tz, f) => {
      const p = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', second: '2-digit' }).format(d);
      return f === 'yyyy-MM-dd' ? p.slice(0, 10) : p;
    },
    computeDigest: (alg, s) => Array.from(crypto.createHash('md5').update(s, 'utf8').digest()),
    base64EncodeWebSafe: (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
    newBlob: (s, t) => blob(Buffer.from(String(s)), t), gzip: (b) => b,
  },
  ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  UrlFetchApp, ScriptApp: {}, DriveApp: {},
};
const names = Object.keys(sandbox);
const fn = new Function(...names, src + '\nreturn { dcAfterRun_, dcAfterEvent_, dcEventPayload_, dcPodiumChart_, discordAdmin_, run_, dcTopKey_, dcEsc_, doGet };');
const G = fn(...names.map((n) => sandbox[n]));

let fails = 0;
function check(c, msg) { console.log((c ? '  OK   ' : '  HIBA ') + msg); if (!c) fails++; }
const HOOK_TOP = 'https://discord.com/api/webhooks/123456789/abcDEF_toptoken-1';
const HOOK_EV = 'https://discord.com/api/webhooks/987654321/xyzEVENT_token-2';
const TRACK = 'dcvc_slovakiaring/dcvc_slovakiaring_layout_b';

function runMsg(driver, final, extra) {
  return Object.assign({ type: 'run', driver, track: TRACK, layout: 'Alap', tag: 'futás', mode: 'online', version: '0.4.3', session: 's1', runId: 'r' + Math.random(),
    car: 'CHT RX-8', summary: { final, line: final * 0.6, angle: 14, style: 16, time: '2026.12.02. 19:00:00' }, result: {} }, extra || {});
}
function sendRun(m) { G.run_(m, null); return G.dcAfterRun_(m); }
const discordReqs = () => requests.filter((r) => r.url.indexOf('discord.com') >= 0);

console.log('Discord – TOP 5:');
check(sendRun(runMsg('Anna', 80)) === '', 'webhook nélkül nem küld semmit');
check(G.discordAdmin_({ do: 'set', kind: 'top', url: 'https://example.com/x' }).ok === false, 'rossz cím (nem Discord webhook) → elutasítva');
check(G.discordAdmin_({ do: 'set', kind: 'top', url: HOOK_TOP }).ok === true && props.DISCORD_TOP === HOOK_TOP, 'TOP webhook beállítva');
const st = G.discordAdmin_({ do: 'status' });
check(st.top.indexOf('123456789') > 0 && st.top.indexOf('toptoken') < 0, 'állapot: a webhook titkos része nem látszik (' + st.top + ')');
let r = sendRun(runMsg('Béla', 90));
let d = discordReqs();
check(r === 'elküldve' && d.length === 1 && d[0].method === 'post' && d[0].url === HOOK_TOP + '?wait=true', 'új futás → új TOP üzenet (POST ?wait=true)');
check(d[0].payload && d[0].payload['files[0]'] && d[0].payload['files[0]'].getName() === 'dobogo.png', 'dobogó-kép csatolva (dobogo.png)');
const pj = JSON.parse(d[0].payload.payload_json);
check(pj.embeds[0].title === '🏆 TOP 5 – ' + TRACK + ' · Alap', 'cím: „🏆 TOP 5 – <pálya> · Alap”');
check(pj.embeds[0].description.indexOf('🥇 **Béla** — **90.00** pont') === 0 && pj.embeds[0].description.indexOf('🥈 **Anna**') > 0, 'lista: 🥇 Béla 90.00, 🥈 Anna 80.00 (két tizedes, 0.5.0)');
check(pj.embeds[0].image.url === 'attachment://dobogo.png' && pj.attachments[0].filename === 'dobogo.png', 'a kép a beágyazásban');
check(pj.allowed_mentions && pj.allowed_mentions.parse.length === 0, 'senkit nem jelöl meg (@everyone sem)');
const qc = requests.filter((x) => x.url.indexOf('quickchart') >= 0).pop();
const chart = JSON.parse(qc.payload).chart;
let evald = null;
try { evald = new Function('return ' + chart)(); } catch (e) { evald = null; }
check(evald && evald.type === 'bar' && evald.data.labels.join() === '2,1' && JSON.stringify(evald.options.title.text).indexOf('TOP 5') >= 0, 'a kép leírása érvényes Chart.js (2., 1. hely sorrendben)');
check(evald.data.datasets[0].datalabels.labels.name.formatter(0, { dataIndex: 1 })[0] === 'Béla', 'a dobogó közepén Béla');
const n0 = discordReqs().length;
for (let i = 0; i < 3; i++) sendRun(runMsg('Pilóta' + i, 60 + i));
check(discordReqs().length === n0 + 3, 'a TOP 5 feltöltődik: minden új pilóta szerkesztés (' + (discordReqs().length - n0) + ')');
check(discordReqs().slice(-1)[0].method === 'patch' && discordReqs().slice(-1)[0].url === HOOK_TOP + '/messages/100', 'szerkesztés: PATCH /messages/<id>');
const n1 = discordReqs().length;
r = sendRun(runMsg('Lassú', 50));
check(r === '' && discordReqs().length === n1, 'a 5. helynél gyengébb futás: nincs Discord-kérés (előszűrés)');
r = sendRun(runMsg('Néző', 99, { tag: 'futás (néző gépén)', judgedBy: 'Bíró' }));
check(r === '' && discordReqs().length === n1, 'a néző gépén bírált futás nem számít');
r = sendRun(runMsg('Nullás', 99, { summary: { final: 99, zero: true } }));
check(r === '', 'nullás futás nem számít');
r = sendRun(runMsg('Csúcs', 95));
check(r === 'szerkesztve', 'új első hely → szerkesztés');
discordMode = '404';
r = sendRun(runMsg('Csúcs2', 96));
check(r === 'elküldve' && discordReqs().slice(-1)[0].method === 'post', 'ha az üzenetet törölték a csatornából: újat küld');
discordMode = 'ok';
chartMode = 'bad';
r = sendRun(runMsg('Csúcs3', 97));
const last = discordReqs().slice(-1)[0];
check(r === 'szerkesztve' && typeof last.payload === 'string' && JSON.parse(last.payload).embeds[0].image === undefined, 'ha a kép nem készül el: kép nélkül megy (nem marad el)');
chartMode = 'ok';
check(G.dcEsc_('*Csillag_Név*') === '\\*Csillag\\_Név\\*', 'a nevek nem formáznak a Discordon (csillag, aláhúzás)');

console.log('Discord – jelenlegi verseny:');
const ev = { format: 'cht-drift-event', id: 'v20261205-190000', name: 'CHT verseny', track: 'dcvc_slovakiaring__dcvc_slovakiaring_layout_b',
  layout: 'Alap', created: '2026-12-05 19:00:00', rev: 3, phase: 'quali', discord: true,
  quali: { table: [{ name: 'Anna', place: 1, status: 'ok', best: { final: 91.2 }, second: { final: 88 } }] }, standings: [] };
const evMsg = (e) => ({ type: 'event', id: e.id, eventText: JSON.stringify(e) });
check(G.dcAfterEvent_(evMsg(ev)) === '', 'verseny-webhook nélkül nem küld');
G.discordAdmin_({ do: 'set', kind: 'event', url: HOOK_EV });
check(G.dcAfterEvent_(evMsg(ev)) === 'még nincs mit küldeni', '1 kvalifikált pilótával még nem küld');
ev.quali.table.push({ name: 'Béla', place: 2, status: 'ok', best: { final: 85.5 }, second: { zero: true } }, { name: 'Cili', status: 'out', why: 'két nullás kör – kiesett' });
r = G.dcAfterEvent_(evMsg(ev));
let e1 = discordReqs().slice(-1)[0];
let p1 = JSON.parse(e1.payload);
check(r === 'elküldve' && e1.url === HOOK_EV + '?wait=true', 'kvalifikáció 2 pilótával → üzenet a verseny-webhookra');
check(p1.embeds[0].title === '🏁 CHT verseny – Kvalifikáció · 2 pilóta' && p1.embeds[0].description.indexOf('1.   Anna') > 0 && p1.embeds[0].description.indexOf('két nullás') > 0,
  'kvali-táblázat: helyezés, név, legjobb / 2. futás, kiesett');
check(G.dcAfterEvent_(evMsg(ev)) === 'nem változott', 'ugyanaz az állás: nem küldi újra');
ev.phase = 'bracket';
ev.bracket = { size: 4, rounds: [
  { name: 'Elődöntő', battles: [{ a: 'Anna', b: 'Dani', winner: 'a' }, { a: 'Béla', b: 'Emil', winner: 'b', omt: true }] },
  { name: 'Döntő', battles: [{ a: 'Anna', b: 'Emil' }] }] };
ev.standings = [{ range: '3–4', name: 'Dani', stage: 'Elődöntő', quali: 4 }, { range: '3–4', name: 'Béla', stage: 'Elődöntő', quali: 2 }];
r = G.dcAfterEvent_(evMsg(ev));
e1 = discordReqs().slice(-1)[0];
// (0.5.0: during the bracket the message carries the bracket picture – multipart)
p1 = JSON.parse(typeof e1.payload === 'string' ? e1.payload : e1.payload.payload_json);
check(r === 'szerkesztve' && e1.method === 'patch', 'tábla: ugyanaz az üzenet szerkesztve');
check(p1.embeds[0].title.indexOf('Top 4 · most: Döntő') > 0 && p1.embeds[0].description.indexOf('Elődöntő: **Emil** › Béla (One More Time után)') > 0 &&
  p1.embeds[0].description.indexOf('**Még versenyben:** Anna, Emil') > 0, 'csaták, továbbjutók, még versenyben');
ev.phase = 'done';
ev.bracket.rounds[1].battles[0].winner = 'b';
ev.standings = [{ place: 1, name: 'Emil', stage: 'Győztes', quali: 3 }, { place: 2, name: 'Anna', stage: 'Döntő', quali: 1 },
  { place: 3, name: 'Béla', stage: 'Elődöntő', quali: 2 }, { place: 4, name: 'Dani', stage: 'Elődöntő', quali: 4 },
  { name: 'Cili', stage: 'Kvalifikáció', out: true, why: 'két nullás kör – kiesett' }];
r = G.dcAfterEvent_(evMsg(ev));
e1 = discordReqs().slice(-1)[0];
p1 = JSON.parse(e1.payload.payload_json);
check(r === 'szerkesztve' && e1.payload['files[0]'] && p1.embeds[0].image.url === 'attachment://dobogo.png', 'végeredmény: dobogó-képpel szerkesztve');
check(p1.embeds[0].title === '🏁 CHT verseny – Végeredmény' && p1.embeds[0].description.indexOf('🥇 **Emil** – Győztes\n🥈 **Anna** – Döntő\n🥉 **Béla** – Elődöntő') > 0,
  'dobogó: 🥇 Emil, 🥈 Anna, 🥉 Béla');
check(p1.embeds[0].description.indexOf('4.     Dani') > 0 && p1.embeds[0].description.indexOf('(kvali 4.)') > 0, '4. hely és lejjebb: táblázatban, kvali-helyezéssel');
const qc2 = requests.filter((x) => x.url === 'https://quickchart.io/chart' && JSON.parse(x.payload).width === 900).pop(); // (0.5.0: the podium; the Facebook / bracket pictures are other requests)
const ch2 = new Function('return ' + JSON.parse(qc2.payload).chart)();
check(ch2.data.labels.join() === '2,1,3' && ch2.data.datasets[0].datalabels.labels.name.formatter(0, { dataIndex: 1 }).join('|') === 'Emil|Győztes', 'a kép: 2–1–3 dobogó, középen Emil – Győztes');
ev.discord = false;
r = G.dcAfterEvent_(evMsg(ev));
check(r === 'törölve' && discordReqs().slice(-1)[0].method === 'delete', 'a Verseny fülön kikapcsolva (pl. próbaverseny): az üzenet törlődik');
check(G.dcAfterEvent_(evMsg(ev)) === 'kikapcsolva', '…és nem jön vissza');
discordMode = '429';
ev.discord = true;
r = G.dcAfterEvent_(evMsg(ev));
check(r === 'hiba' && data['Debug'].some((row) => String(row['Üzenet']).indexOf('429') >= 0), 'Discord-korlát (429): hiba a Debug lapon, a következő mentésnél újra próbálja');
discordMode = 'ok';
check(G.dcAfterEvent_(evMsg(ev)) === 'elküldve', '…és utána elmegy');
const stat = G.discordAdmin_({ do: 'status' });
check(stat.ok && stat.event.indexOf('987654321') > 0 && stat.messages >= 2, 'állapot: mindkét webhook és az üzenetek');
const old = JSON.parse(JSON.stringify(ev));
delete old.standings;
const po = G.dcEventPayload_(old);
check(po.payload.embeds[0].description.indexOf('🥇 **Emil** – Győztes\n🥈 **Anna** – Döntő\n🥉 **Béla** – Elődöntő') > 0 && po.payload.embeds[0].description.indexOf('4.     Dani') > 0,
  'régi (0.4.3 előtti) versenynél a script maga számolja a helyezéseket – ugyanaz');
const prev = G.discordAdmin_({ do: 'preview', kind: 'top', track: TRACK, layout: 'Alap' });
check(prev.ok && prev.payload.embeds[0].title.indexOf('TOP 5') > 0, 'előnézet küldés nélkül');

console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
