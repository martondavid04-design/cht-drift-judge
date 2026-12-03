// Checks the data sheet script's 0.5.2 parts (tools/gsheet_collector.gs): the picture maker (the gamingbot's board style,
// drawn without a browser: shapes, Inter text with kerning, icons, PNG out and in, the see-through edge cut off with
// the phone-safe margin) and every Discord message with the invented data of do=demo.
// Run: node tests/gs_052.js            (OK / HIBA lines; exit code 1 on a failure)
//      node tests/gs_052.js --out DIR  (also writes every picture and manifest.json, the demo messages in order)
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'gsheet_collector.gs'), 'utf8');
const outDir = process.argv.indexOf('--out') > 0 ? process.argv[process.argv.indexOf('--out') + 1] : '';
const props = {};
const requests = [];
function blob(bytes, type, name) {
  let n = name || 'blob';
  const arr = Array.from(bytes);
  return { getContentType: () => type, getBytes: () => arr, setName(v) { n = v; return this; }, getName: () => n, isBlob: true };
}
let msgCounter = 500;
const sandbox = {
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => ({ getLastRow: () => 1, appendRow: () => {} }) }) },
  CacheService: { getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }) },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); },
    deleteProperty: (k) => { delete props[k]; }, getProperties: () => Object.assign({}, props) }) },
  LockService: { getScriptLock: () => ({ waitLock: () => true, releaseLock: () => {} }), getDocumentLock: () => ({ waitLock: () => true, tryLock: () => true, releaseLock: () => {} }) },
  Utilities: {
    formatDate: (d) => d.toISOString().slice(0, 19).replace('T', ' '),
    computeDigest: (alg, s) => Array.from(crypto.createHash('md5').update(s, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),   // Apps Script: signed bytes
    base64EncodeWebSafe: (b) => Buffer.from(b.map((x) => x & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
    newBlob: (s, t, n) => blob(Array.isArray(s) ? Buffer.from(s.map((x) => x & 255)) : Buffer.from(String(s)), t, n), sleep: () => {},
  },
  UrlFetchApp: {
    fetch(url, opt) {
      opt = opt || {};
      requests.push({ url, method: (opt.method || 'get').toLowerCase(), payload: opt.payload });
      const m = (opt.method || 'get').toLowerCase();
      const id = m === 'patch' ? url.split('/messages/')[1].split('?')[0] : String(msgCounter++);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id }) };
    },
  },
};
const names = Object.keys(sandbox);
const G = new Function(...names, src + '\nreturn { ArtCanvas_, artPng_, artPngDecode_, artInflate_, artClean_, artFit_, artWrap_, artMeasure_, artFont_, artStyle_, ' +
  'artStyleClean_, artIcon_, artInitials_, artHue_, artTrim_, ART_ICON_DATA, ART_THEMES, artLeaderboard_, artCard_, artTraceOn_, dcDemoData_, dcDemo_, dcTopMessage_, ' +
  'dcRecordMessage_, dcWeeklyMessage_, dcAnnounceMessage_, dcEventMessage_, dcEventBoard_, dcSeasonMessage_, dcTrack_, dcHuDate_, DC_DEMO_NOTES, dcCard_, discordAdmin_ };')(...names.map((n) => sandbox[n]));

let fails = 0;
function check(c, msg) { console.log((c ? '  OK   ' : '  HIBA ') + msg); if (!c) fails++; }
const png = (b) => {
  const u = Buffer.from(b.getBytes ? b.getBytes() : b);
  return u[0] === 137 && u.toString('ascii', 1, 4) === 'PNG' ? { w: u.readUInt32BE(16), h: u.readUInt32BE(20), bytes: u } : null;
};
// the picture's pixels (node's own inflate), to look inside
function pixels(b) {
  const u = Buffer.from(b.getBytes ? b.getBytes() : b);
  let pos = 8, w = 0, h = 0;
  const idat = [];
  while (pos < u.length) {
    const len = u.readUInt32BE(pos), type = u.toString('ascii', pos + 4, pos + 8);
    if (type === 'IHDR') { w = u.readUInt32BE(pos + 8); h = u.readUInt32BE(pos + 12); }
    if (type === 'IDAT') idat.push(u.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(w * h * 4), st = w * 4;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (st + 1)];
    for (let x = 0; x < st; x++) {
      const a = x >= 4 ? out[y * st + x - 4] : 0, b2 = y ? out[(y - 1) * st + x] : 0, c = x >= 4 && y ? out[(y - 1) * st + x - 4] : 0;
      let v = raw[y * (st + 1) + 1 + x];
      if (f === 1) v += a; else if (f === 2) v += b2; else if (f === 3) v += (a + b2) >> 1;
      else if (f === 4) { const pa = Math.abs(b2 - c), pb = Math.abs(a - c), pc = Math.abs(a + b2 - 2 * c); v += pa <= pb && pa <= pc ? a : (pb <= pc ? b2 : c); }
      out[y * st + x] = v & 255;
    }
  }
  return { w, h, d: out };
}

console.log('A képrajzoló alapjai (PNG, szöveg, betűk):');
const rgba = new Uint8Array(7 * 5 * 4);
for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37) & 255;
const p1 = G.artPng_(rgba, 7, 5);
const back = zlib.inflateSync(Buffer.from(p1.subarray(p1.indexOf(0x49, 33) - 4)).subarray(8, 8 + Buffer.from(p1).readUInt32BE(33)));
check(Buffer.from(p1).toString('ascii', 1, 4) === 'PNG' && back.length === 5 * (7 * 4 + 1), 'a saját PNG-író (LZ77 + Huffman) érvényes zlib-adatot ír (a node is kibontja)');
const dec = G.artPngDecode_(p1);
let same = dec && dec.w === 7 && dec.h === 5;
for (let i = 0; same && i < 35; i++) {
  const a = rgba[i * 4 + 3] / 255;
  for (let c = 0; c < 3; c++) if (Math.abs(dec.d[i * 4 + c] - rgba[i * 4 + c] / 255 * a) > 1e-6) same = false;
}
check(same, 'oda-vissza: a saját PNG-olvasó ugyanazokat a képpontokat adja vissza');
const big = crypto.randomBytes(5000);
const z = zlib.deflateSync(Buffer.concat([big, Buffer.alloc(20000, 7), big]), { level: 9 });
const inf = G.artInflate_(new Uint8Array(z), 2);
check(Buffer.from(inf).equals(Buffer.concat([big, Buffer.alloc(20000, 7), big])), 'a saját inflate (dinamikus Huffman-blokk) egyezik a node-dal');
const ic = Object.keys(G.ART_ICON_DATA).map((k) => [k, G.artIcon_(k)]);
check(ic.every((x) => x[1] && x[1].w >= 48), 'mind a ' + ic.length + ' ikon betöltődik (a bot koronája, érmei, kupája, tüze + Noto emojik)');
check(G.artClean_('Kovács Ő. Űrsiklós 🚗 Пётр') === 'Kovács Ő. Űrsiklós', 'a nevekből az marad, amit a betűtípus kirajzol (emoji, cirill nélkül), mint a bot kaszinóképein');
const st = { size: 15.5, weight: 650 };
check(G.artMeasure_('AV', st) < G.artMeasure_('A', st) + G.artMeasure_('V', st) - 0.3, 'betűköz-párok (kerning): az „AV” szorosabb, mint külön az A és a V');
check(G.artMeasure_('11.11', Object.assign({ tnum: true }, st)) === G.artMeasure_('88.88', Object.assign({ tnum: true }, st)), 'táblázatos számjegyek (tabular-nums): minden szám egyforma széles');
check(/…$/.test(G.artFit_('Kovács Bence Benedek Bertalan', st, 80)) && G.artMeasure_(G.artFit_('Kovács Bence Benedek Bertalan', st, 80), st) <= 80, 'túl hosszú név: levágva „…”-val');
const wr = G.artWrap_('CHT Téli Kupa – 2. forduló a nagy döntő', { size: 30, weight: 850 }, 300, 2);
check(wr.length === 2 && G.artMeasure_(wr[0], { size: 30, weight: 850 }) <= 300, 'hosszú cím két sorba tördelve (' + wr.join(' / ') + ')');
check(G.artInitials_('Kovács Bence') === 'KB' && G.artInitials_('buberix') === 'B' && G.artInitials_('CHT-Ata') === 'CA', 'monogram, mint a boton (KB, B, CA)');
check(G.artHue_('Kovács Bence') === G.artHue_('Kovács Bence') && G.artHue_('Kovács Bence') !== G.artHue_('Tóth Ádám'), 'névhez kötött, állandó avatar-szín');
const sc = G.artStyleClean_({ background: 'theme', ink: 'semmi', theme: 'neon', radius: 99, colors: { gold: '#123456', rossz: '#fff', mint: 'piros' } });
check(sc.background === 'theme' && sc.ink === 'light' && sc.theme === 'neon' && sc.radius === 32 && sc.colors.gold === '#123456' && !sc.colors.rossz && !sc.colors.mint,
  'stílus-beállítás: a hibás értékek az alapra esnek vissza (mint a bot BOARD_SCHEMA-ja)');

console.log('Kép-szabályok (a bot board_render-je szerint):');
const C = new G.ArtCanvas_(200, 100, 2);
C.text('Teszt', 40, 30, { size: 20, weight: 800, color: [1, 1, 1, 1], shadow: true });
const t = C.png(true);
const tp = pixels(t.bytes);
const alphaAt = (x, y) => tp.d[(y * tp.w + x) * 4 + 3];
let edgeEmpty = true;
for (let x = 0; x < tp.w; x++) for (let y = 0; y < 12; y++) if (alphaAt(x, y) > 3 || alphaAt(x, tp.h - 1 - y) > 3) edgeEmpty = false;
check(tp.w < 400 && tp.h < 200 && edgeEmpty, 'az üres, átlátszó szél levágva, körben 6 CSS px (12 px) átlátszó margó marad (' + tp.w + '×' + tp.h + ')');
// a picture filled to its corners gets a bigger margin (a phone rounds the corners of a picture)
// (a wide picture is shown smaller on a phone, so its rounded corner is bigger in its own pixels)
const D = new G.ArtCanvas_(700, 40, 2);
D.rrect(0, 0, 700, 40, 0, [1, 0, 0, 1]);
const dp = pixels(D.png(true).bytes);
const S = new G.ArtCanvas_(300, 60, 2);
S.rrect(0, 0, 300, 60, 0, [1, 0, 0, 1]);
const sp = pixels(S.png(true).bytes);
check(dp.w > 1400 + 24 && sp.w === 600 + 24, 'a sarokig érő széles kép körül nagyobb margó (' + dp.w + '×' + dp.h + '), a keskenyebbnél elég a 12 px (' + sp.w + '×' + sp.h + '): a telefon lekerekített sarka nem vág bele');

console.log('Minden üzenet a minta-adatokkal (do=demo):');
const drawn = G.artTraceOn_();
const Dm = G.dcDemoData_();
const t0 = Date.now();
const msgs = [
  ['top', 'TOP 5', G.dcTopMessage_(Dm.track, Dm.layout, Dm.top)],
  ['record', 'Új pályacsúcs', G.dcRecordMessage_(G.dcTrack_(Dm.track) + ' · ' + Dm.layout, Dm.record.e, Dm.record.prev)],
  ['weekly', 'Heti összefoglaló', G.dcWeeklyMessage_(Dm.week)],
  ['announce', 'Bejelentés', G.dcAnnounceMessage_(Dm.announce)],
  ['quali', 'Kvalifikáció', G.dcEventMessage_(Dm.quali, G.dcEventBoard_(Dm.quali), true)],
  ['bracket', 'Tábla', G.dcEventMessage_(Dm.bracket, G.dcEventBoard_(Dm.bracket), true)],
  ['done', 'Végeredmény', G.dcEventMessage_(Dm.done, G.dcEventBoard_(Dm.done), true)],
  ['season', 'Bajnokság', G.dcSeasonMessage_(Dm.season)]];
const ms = Date.now() - t0;
msgs.forEach(function (m) {
  const sizes = m[2].files.map((f) => { const p = png(f); return p ? f.getName() + ' ' + p.w + '×' + p.h + ' ' + Math.round(p.bytes.length / 1024) + ' KB' : 'nem PNG'; });
  const okTypes = m[2].components.every((c) => [10, 12, 13].indexOf(c.type) >= 0);
  check(m[2].files.length >= 1 && sizes.every((x) => x.indexOf('nem PNG') < 0) && okTypes && !m[2].components.some((c) => c.type === 17), m[1] + ': ' + sizes.join(', '));
});
check(msgs[4][2].components[1] && msgs[4][2].components[1].content === '🔴 **Most:** Horváth Gergő · **Készül:** Kiss Patrik', 'kvali: a kép alatt egy sor, ki megy most');
const kept = G.dcEventMessage_(Dm.quali2, G.dcEventBoard_(Dm.quali2), false);
check(kept.keep && !kept.files.length && kept.components[0].items[0].media.url === 'attachment://kvalifikacio.png' && kept.components[1].content.indexOf('Kiss Patrik') > 0,
  'élő sor léptetése: a kép marad (új kép nélküli szerkesztés)');
const doneTypes = msgs[6][2].components.map((c) => c.type).join();
check(doneTypes === '12,12,13', 'végeredmény: dobogós kép, ágrajz, a Facebook-kép letölthető fájlként (' + doneTypes + ')');
const lb = drawn.filter((x) => x.k === 'leaderboard').map((x) => x.d);
check(lb[0].entries.length === 5 && lb[0].section.rows.length === 5 && lb[0].title === 'TOP 5 · vdc_brno_2022', 'TOP 5: 5 pilóta, autónként a legjobb (5 autó)');
console.log('  (8 üzenet, ' + drawn.length + ' kép: ' + ms + ' ms – node)');
// the demo through the webhook (the notes before each, the live line moves on)
props.DISCORD_TOP = 'https://discord.com/api/webhooks/1/top';
props.DISCORD_EVENT = 'https://discord.com/api/webhooks/2/ev';
const dr = G.discordAdmin_({ do: 'demo', notes: '1' });
const posts = requests.filter((r) => r.method === 'post').length, patches = requests.filter((r) => r.method === 'patch').length;
check(dr.ok && dr.result.indexOf('done: 200') >= 0 && posts === 1 + 8 * 2 && patches === 1, 'do=demo&notes=1: fejléc + 8 × (magyarázó kártya + üzenet) + az élő sor léptetése (' + posts + ' küldés, ' + patches + ' szerkesztés)');

if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = [];
  manifest.push({ t: 'msg', body: { components: [G.dcCard_(0x5865F2, 'CHT Drift Judge – minta-üzenetek', 'Minden, amit a program Discordra küld, egy-egy példával, kitalált nevekkel és pontokkal. A képek a gamingbot képes boardjainak stílusában készülnek.', 'Minta')] }, files: [], silent: true });
  msgs.forEach(function (m) {
    const n = G.DC_DEMO_NOTES[m[0]];
    manifest.push({ t: 'msg', body: { components: [G.dcCard_(0x5865F2, n[0], n[1], '')] }, files: [], silent: true });
    const files = m[2].files.map((f) => { const name = m[0] + '_' + f.getName(); fs.writeFileSync(path.join(outDir, name), Buffer.from(f.getBytes())); return { path: name, name: f.getName() }; });
    manifest.push({ t: 'msg', key: m[0], body: { components: m[2].components }, files: files, silent: !!m[2].silent });
    if (m[0] === 'quali') manifest.push({ t: 'patch', of: manifest.length - 1, body: { components: kept.components } });
  });
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log('  a képek és a manifest.json: ' + outDir);
}

console.log(fails ? fails + ' HIBA' : 'mind OK');
process.exit(fails ? 1 : 0);
