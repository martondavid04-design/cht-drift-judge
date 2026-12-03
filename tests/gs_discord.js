// Checks the data sheet script's Discord part (tools/gsheet_collector.gs; 0.4.3, the messages of 0.5.2: components v2 –
// the message is the picture, the text version in a card) with fake Google services.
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
let discordMode = 'ok'; // 'ok' | '404' | '429' | '429once' | 'bucket' | '400' (an old embed message: Discord does not turn it into components v2)
let slept = 0;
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
      if (m === 'patch' && discordMode === '404') return { getResponseCode: () => 404, getContentText: () => '{"message":"Unknown Message"}' };
      if (m === 'patch' && discordMode === '400') return { getResponseCode: () => 400, getContentText: () => '{"message":"Invalid Form Body"}' };
      if (discordMode === '429') return { getResponseCode: () => 429, getContentText: () => '{"retry_after":0.2}' };
      if (discordMode === '429once') { discordMode = 'ok'; return { getResponseCode: () => 429, getAllHeaders: () => ({ 'Retry-After': '1' }), getContentText: () => '{"message":"You are being rate limited.","retry_after":0.4,"global":false}' }; }
      if (discordMode === 'cf') { discordMode = 'ok'; return { getResponseCode: () => 429, getAllHeaders: () => ({ 'Retry-After': '3600', 'Content-Type': 'text/html' }), getContentText: () => '<html><body><h1>Error 1015</h1><p>You are being rate limited</p></body></html>' }; }
      if (discordMode === 'bucket') { discordMode = 'ok'; return { getResponseCode: () => 200, getAllHeaders: () => ({ 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset-After': '1.5' }), getContentText: () => JSON.stringify({ id: String(msgCounter++) }) }; }
      if (m === 'delete') return { getResponseCode: () => 204, getContentText: () => '' };
      const id = m === 'patch' ? url.split('/messages/')[1].split('?')[0] : String(msgCounter++);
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
    newBlob: (s, t, n) => blob(Array.isArray(s) ? Buffer.from(s) : Buffer.from(String(s)), t, n), gzip: (b) => b,
    sleep: (ms) => { slept += ms; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },   // really waits (the script counts with Date.now())
  },
  ContentService: { createTextOutput: (t) => ({ setMimeType: () => t }), MimeType: { JSON: 'json' } },
  UrlFetchApp, ScriptApp: {}, DriveApp: {},
};
const names = Object.keys(sandbox);
const fn = new Function(...names, src + '\nreturn { dcAfterRun_, dcAfterEvent_, dcEventBoard_, dcEventMessage_, discordAdmin_, run_, dcTopKey_, dcEsc_, doGet, artTraceOn_, dcSend_ };');
const G = fn(...names.map((n) => sandbox[n]));

let fails = 0;
function check(c, msg) { console.log((c ? '  OK   ' : '  HIBA ') + msg); if (!c) fails++; }
const HOOK_TOP = 'https://discord.com/api/webhooks/123456789/abcDEF_toptoken-1';
const HOOK_EV = 'https://discord.com/api/webhooks/987654321/xyzEVENT_token-2';
const TRACK = 'dcvc_slovakiaring/dcvc_slovakiaring_layout_b';
const V2 = 32768, SILENT = 4096;

function runMsg(driver, final, extra) {
  return Object.assign({ type: 'run', driver, track: TRACK, layout: 'Alap', tag: 'futás', mode: 'online', version: '0.4.3', session: 's1', runId: 'r' + Math.random(),
    car: 'CHT RX-8', summary: { final, line: final * 0.6, angle: 14, style: 16, time: '2026.12.02. 19:00:00' }, result: {} }, extra || {});
}
function sendRun(m) { G.run_(m, null); return G.dcAfterRun_(m); }
const discordReqs = () => requests.filter((r) => r.url.indexOf('discord.com') >= 0);
const payloadOf = (x) => JSON.parse(typeof x.payload === 'string' ? x.payload : x.payload.payload_json);
const filesOf = (x) => (x.payload && typeof x.payload === 'object' ? Object.keys(x.payload).filter((k) => k.indexOf('files[') === 0).sort().map((k) => x.payload[k]) : []);
// a PNG's width and height (null if it is not a PNG)
function pngSize(b) {
  const u = Buffer.from(b.getBytes());
  if (u.length < 24 || u[0] !== 137 || u.toString('ascii', 1, 4) !== 'PNG' || u.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { w: u.readUInt32BE(16), h: u.readUInt32BE(20) };
}
const trace = G.artTraceOn_();
const lastDrawn = (k) => { for (let i = trace.length - 1; i >= 0; i--) if (trace[i].k === k) return trace[i].d; return null; };

console.log('Discord – TOP 5 (0.5.2: a kép maga az üzenet, components v2):');
check(sendRun(runMsg('Anna', 80)) === '', 'webhook nélkül nem küld semmit');
check(G.discordAdmin_({ do: 'set', kind: 'top', url: 'https://example.com/x' }).ok === false, 'rossz cím (nem Discord webhook) → elutasítva');
check(G.discordAdmin_({ do: 'set', kind: 'top', url: HOOK_TOP }).ok === true && props.DISCORD_TOP === HOOK_TOP, 'TOP webhook beállítva');
const st = G.discordAdmin_({ do: 'status' });
check(st.top.indexOf('123456789') > 0 && st.top.indexOf('toptoken') < 0 && st.style.accent === '#E3132C' && st.style.texture === true, 'állapot: a webhook titkos része nem látszik; a képek stílusa: Assetto Corsa (piros, karbon)');
let r = sendRun(runMsg('Béla', 90));
let d = discordReqs();
check(r === 'elküldve' && d.length === 1 && d[0].method === 'post' && d[0].url === HOOK_TOP + '?with_components=true&wait=true', 'új futás → új TOP üzenet (POST ?with_components=true&wait=true)');
let f = filesOf(d[0]);
check(f.length === 1 && f[0].getName() === 'top5.png' && pngSize(f[0]) && pngSize(f[0]).w >= 900, 'a kép csatolva: top5.png, valódi PNG (' + JSON.stringify(pngSize(f[0])) + ')');
let pj = payloadOf(d[0]);
check(pj.flags === (V2 | SILENT) && pj.content === undefined && pj.embeds === undefined, 'components v2, @silent, nincs szöveg és embed (a kép maga az üzenet)');
check(pj.components.length === 1 && pj.components[0].type === 12 && pj.components[0].items[0].media.url === 'attachment://top5.png' && pj.attachments[0].filename === 'top5.png',
  'egy képgaléria a képpel (attachment://top5.png)');
check(pj.allowed_mentions && pj.allowed_mentions.parse.length === 0, 'senkit nem jelöl meg (@everyone sem)');
let lb = lastDrawn('leaderboard');
check(lb && lb.mode === 'top' && lb.tab === 'TOP 5' && lb.title === TRACK && lb.side === 'Alap' && lb.entries[0].name === 'Béla' && lb.entries[0].value === '90.00' && lb.entries[0].score === 90 &&
  lb.entries[1].name === 'Anna' && lb.entries[1].value === '80.00' && lb.entries[1].gap === '10.00', 'a képen: TOP 5 · pálya, Alap; 1. Béla 90.00 pont, 2. Anna 80.00 (két tizedes, hátrány 10.00)');
const n0 = discordReqs().length;
for (let i = 0; i < 3; i++) sendRun(runMsg('Pilóta' + i, 60 + i));
check(discordReqs().length === n0 + 3, 'a TOP 5 feltöltődik: minden új pilóta szerkesztés (' + (discordReqs().length - n0) + ')');
const lastEdit = discordReqs().slice(-1)[0];
check(lastEdit.method === 'patch' && lastEdit.url === HOOK_TOP + '/messages/100?with_components=true' && payloadOf(lastEdit).flags === V2 && filesOf(lastEdit)[0].getName() === 'top5.png',
  'szerkesztés: PATCH /messages/<id>?with_components=true, új képpel');
const n1 = discordReqs().length;
r = sendRun(runMsg('Lassú', 50));
check(r === '' && discordReqs().length === n1, 'a 5. helynél gyengébb futás: nincs Discord-kérés (előszűrés)');
r = sendRun(runMsg('Néző', 99, { tag: 'futás (néző gépén)', judgedBy: 'Bíró' }));
check(r === '' && discordReqs().length === n1, 'a néző gépén bírált futás nem számít');
r = sendRun(runMsg('Nullás', 99, { summary: { final: 99, zero: true } }));
check(r === '', 'nullás futás nem számít');
r = sendRun(runMsg('Csúcs', 95));
const rec = discordReqs().slice(n1).find((x) => x.method === 'post');
check(r === 'szerkesztve' && rec && filesOf(rec)[0].getName() === 'palyacsucs.png' && payloadOf(rec).flags === V2,
  'új első hely → a TOP szerkesztve, és külön „Új pályacsúcs” kép-üzenet (értesít: nem @silent)');
const card = lastDrawn('card');
check(card && card.variant === 'record' && card.name === 'Csúcs' && card.value === '95.00' && card.delta === '+5.00' && card.prev === 'Béla · 90.00', 'a pályacsúcs kártyája: Csúcs, 95.00, +5.00, előző: Béla · 90.00');
discordMode = '404';
r = sendRun(runMsg('Csúcs2', 96));
check(r === 'elküldve' && discordReqs().slice(-1)[0].method === 'post', 'ha az üzenetet törölték a csatornából: újat küld');
discordMode = '400';
const n2 = discordReqs().length;
r = sendRun(runMsg('Csúcs2b', 96.5));
const k2 = discordReqs().slice(n2).map((x) => x.method).join();
check(r === 'elküldve' && k2 === 'post,patch,delete,post', 'régi (embedes) üzenet, amit a Discord nem alakít át: törli és újat küld (' + k2 + ')');
discordMode = 'ok';
props.DISCORD_IMAGE = '0';
r = sendRun(runMsg('Csúcs3', 97));
let last = discordReqs().filter((x) => x.method === 'patch').slice(-1)[0];
pj = payloadOf(last);
check(r === 'szerkesztve' && typeof last.payload === 'string' && pj.attachments.length === 0 && pj.components[0].type === 17 && pj.components[0].accent_color === 0xF5C451 &&
  pj.components[0].components[0].content.indexOf('## 🏆 TOP 5 – ') === 0 && pj.components[0].components[0].content.indexOf('🥇 **Csúcs3** — **97.00** pont') > 0,
  'kép nélkül (DISCORD_IMAGE = 0): szöveges kártya (## cím, arany szél), a régi kép lekerül');
delete props.DISCORD_IMAGE;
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
let p1 = payloadOf(e1);
check(r === 'elküldve' && e1.url === HOOK_EV + '?with_components=true&wait=true' && filesOf(e1)[0].getName() === 'kvalifikacio.png' && p1.components[0].type === 12 && p1.flags === (V2 | SILENT),
  'kvalifikáció 2 pilótával → kép-üzenet a verseny-webhookra (kvalifikacio.png, @silent)');
const qd = lastDrawn('quali');
check(qd.title === 'CHT verseny' && qd.rows[0].name === 'Anna' && qd.rows[0].best === '91.20' && qd.rows[0].second === '88.00' && qd.rows[1].secondZero === true &&
  qd.rows[2].out === true && qd.rows[2].why === 'két nullás kör – kiesett' && qd.side === 'december 5', 'a kvali-tábla: helyezés, név, legjobb / 2. futás (nullás), kiesett; dátum: december 5');
check(G.dcAfterEvent_(evMsg(ev)) === 'nem változott', 'ugyanaz az állás: nem küldi újra');
ev.phase = 'bracket';
ev.bracket = { size: 4, rounds: [
  { name: 'Elődöntő', battles: [{ a: 'Anna', b: 'Dani', winner: 'a' }, { a: 'Béla', b: 'Emil', winner: 'b', omt: true }] },
  { name: 'Döntő', battles: [{ a: 'Anna', b: 'Emil' }] }] };
ev.standings = [{ range: '3–4', name: 'Dani', stage: 'Elődöntő', quali: 4 }, { range: '3–4', name: 'Béla', stage: 'Elődöntő', quali: 2 }];
r = G.dcAfterEvent_(evMsg(ev));
e1 = discordReqs().slice(-1)[0];
check(r === 'szerkesztve' && e1.method === 'patch' && filesOf(e1)[0].getName() === 'agrajz.png', 'tábla: ugyanaz az üzenet szerkesztve, a képe az ágrajz');
const bd = lastDrawn('bracket');
check(bd.side === 'Top 4 · Döntő' && bd.rounds[0].battles[1].winner === 'b' && bd.rounds[0].battles[1].omt === true && bd.rounds[1].battles[0].a === 'Anna' && !bd.champion,
  'az ágrajzon: Top 4 · Döntő; Emil továbbjutott OMT után; a döntő Anna – Emil; még nincs győztes');
ev.phase = 'done';
ev.bracket.rounds[1].battles[0].winner = 'b';
ev.standings = [{ place: 1, name: 'Emil', stage: 'Győztes', quali: 3 }, { place: 2, name: 'Anna', stage: 'Döntő', quali: 1 },
  { place: 3, name: 'Béla', stage: 'Elődöntő', quali: 2 }, { place: 4, name: 'Dani', stage: 'Elődöntő', quali: 4 },
  { name: 'Cili', stage: 'Kvalifikáció', out: true, why: 'két nullás kör – kiesett' }];
r = G.dcAfterEvent_(evMsg(ev));
e1 = discordReqs().slice(-1)[0];
p1 = payloadOf(e1);
const fn2 = filesOf(e1).map((x) => x.getName());
check(r === 'szerkesztve' && fn2.join() === 'vegeredmeny.png,agrajz.png,facebook.png' && p1.components.map((c) => c.type).join() === '12,12,13',
  'végeredmény: dobogós kép + ágrajz + letölthető Facebook-kép (galéria, galéria, fájl)');
const fbs = pngSize(filesOf(e1)[2]);
check(fbs && fbs.w === 1080 && fbs.h === 1080, 'a Facebook-kép 1080 × 1080');
const ld = lastDrawn('leaderboard');
check(ld.tab === 'Végeredmény' && / · Alap$/.test(ld.sub), 'a kép: „Végeredmény” címke, alcím: pálya · Alap');
check(ld.entries.map((e) => e.name + ':' + e.value).slice(0, 4).join() === 'Emil:Győztes,Anna:Döntő,Béla:Elődöntő,Dani:Elődöntő' && ld.entries[0].extra === 'kvali 3.' &&
  ld.entries[4].muted && ld.entries[4].value === 'két nullás kör – kiesett', 'dobogó: Emil, Anna, Béla; 4. Dani; Cili kiesett (halványan)');
check(lastDrawn('facebook').rest.join() === '4. Dani' && lastDrawn('facebook').entries[0].name === 'Emil', 'a Facebook-képen: dobogó + „4. Dani”');
ev.discord = false;
r = G.dcAfterEvent_(evMsg(ev));
check(r === 'törölve' && discordReqs().slice(-1)[0].method === 'delete' && discordReqs().slice(-1)[0].url.indexOf('?') < 0, 'a Verseny fülön kikapcsolva (pl. próbaverseny): az üzenet törlődik');
check(G.dcAfterEvent_(evMsg(ev)) === 'kikapcsolva', '…és nem jön vissza');
discordMode = '429';
ev.discord = true;
let q0 = discordReqs().length;
r = G.dcAfterEvent_(evMsg(ev));
check(r === 'hiba' && data['Debug'].some((row) => String(row['Üzenet']).indexOf('429') >= 0) && discordReqs().length - q0 === 6 && slept >= 1700,
  'Discord-korlát (429) tartósan: 5-ször újra (retry_after szerint, 0,2 s-onként várva), aztán hiba a Debug lapon, a következő mentésnél újra próbálja');
discordMode = '429once'; slept = 0; q0 = discordReqs().length;
const r429 = G.dcSend_('https://discord.com/api/webhooks/1/x', 'post', null, { components: [] });
check(r429.code === 200 && discordReqs().length - q0 === 2 && slept >= 400 && slept < 1000, 'egyszeri 429: retry_after (0,4 s) után újra, és elmegy');
discordMode = 'cf'; slept = 0; q0 = discordReqs().length;
const rcf = G.dcSend_('https://discord.com/api/webhooks/1/x', 'post', null, { components: [] });
check(rcf.code === 200 && rcf.tries === 2 && discordReqs().length - q0 === 2 && slept >= 1500 && slept < 2500,
  'Cloudflare-429 (HTML, Retry-After: 3600): nem vár egy órát, 1,5 s múlva újra (másik Google-címről) – és elmegy');
discordMode = '429'; const rbad = G.dcSend_('https://discord.com/api/webhooks/1/x', 'post', null, { components: [] }); discordMode = 'ok';
check(rbad.code === 429 && rbad.tries === 6, '…tartós 429: 6 próba után feladja (a hívó a Debug lapra írja)');
discordMode = 'bucket'; slept = 0;
G.dcSend_('https://discord.com/api/webhooks/1/x', 'post', null, { components: [] });
const s0 = slept;
G.dcSend_('https://discord.com/api/webhooks/1/x', 'post', null, { components: [] });
check(s0 === 0 && slept >= 1400, 'X-RateLimit-Remaining: 0 → a következő kérés kivárja a Reset-After-t (nem fut bele a 429-be)');
discordMode = 'ok';
check(G.dcAfterEvent_(evMsg(ev)) === 'elküldve', '…és utána elmegy');
const stat = G.discordAdmin_({ do: 'status' });
check(stat.ok && stat.event.indexOf('987654321') > 0 && stat.messages >= 2, 'állapot: mindkét webhook és az üzenetek');
const old = JSON.parse(JSON.stringify(ev));
delete old.standings;
const ob = G.dcEventBoard_(old);
check(ob.data.entries.map((e) => e.name).slice(0, 4).join() === 'Emil,Anna,Béla,Dani', 'régi (0.4.3 előtti) versenynél a script maga számolja a helyezéseket – ugyanaz');
props.DISCORD_IMAGE = '0';
const tm = G.dcEventMessage_(old, G.dcEventBoard_(old), true);
const tt = tm.components[0].components.map((c) => c.content).join('\n');
check(tm.components[0].type === 17 && tt.indexOf('## 🏁 CHT verseny – Végeredmény') === 0 && tt.indexOf('🥇 **Emil** – Győztes\n🥈 **Anna** – Döntő\n🥉 **Béla** – Elődöntő') > 0 && tt.indexOf('4.     Dani') > 0,
  'kép nélkül: a végeredmény szöveges kártyán (dobogó, 4. helytől táblázat)');
delete props.DISCORD_IMAGE;
const prev = G.discordAdmin_({ do: 'preview', kind: 'top', track: TRACK, layout: 'Alap' });
check(prev.ok && prev.message.components[0].type === 12 && /^top5\.png \(\d+ bájt\)$/.test(prev.message.files[0]), 'előnézet küldés nélkül (' + prev.message.files[0] + ')');

console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
