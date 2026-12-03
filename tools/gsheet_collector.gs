/**
 * CHT Drift Judge – adatgyűjtő, 2. táblázat (Google Apps Script webapp a „CHT Drift Judge – adatok (2)” táblázathoz).
 *
 * Miért új: az első táblázatban a futások teljes felvétele (tömörítve) a cellákban volt; 2026-11-26-án a
 * táblázat túl nagy lett, és a Google véglegesen csak olvashatóra állította. Itt a felvételek külön
 * fájlok egy Drive-mappában („CHT Drift Judge – felvételek”), a táblázatban csak a rövid sorok vannak.
 *
 * A program minden gépen (szerverről kapott vagy telepített változat) ide küldi:
 *   type = 'session'  belépés: verzió, CSP, mód, szerep, Steam ID, mit tud a CSP (Belépések lap)
 *   type = 'run'      befejezett futás: összegzés (Futások lap) + a teljes felvétel fájlként a Drive-mappába
 *   type = 'debug'    hibák és a festésfelismerés adatai (Debug lap, a legutóbbi 3000 sor marad)
 *   type = 'layout'   „Feltöltés mindenkinek”: egy pályaterv mindenkinek (Pályatervek lap, minden változat megmarad)
 *   type = 'role'     egy szerveradmin a játékban bíróvá / közvetítővé / pilótává teszi valakit (Szerepek lap)
 *   type = 'event'    verseny (0.4.0): a versenyigazgató gépe a teljes versenyt küldi (kvali-táblázat, ágrajz,
 *                     tandem futások, szavazatok); versenyenként egy Drive-fájl (felülírva) + egy sor a Versenyek lapon
 * Kulcs nélkül (ezt kéri le a program): ?action=layouts&track=<pálya kulcsa> · ?action=roles
 *   · ?action=events&track=<pálya kulcsa> (a pálya versenyei) · ?action=event&id=<verseny ID> (egy verseny)
 *   · ?action=top&track=<pálya/layout>&layout=<pályaterv>&days=0|1|7|30&n=5 (0.4.2: a legjobb pilóták a
 *     Futások lapról – a pilóták saját gépének eredménye, szerveren, nullás nélkül; szerver-újraindítás után is)
 *   · 0.5.0: ?action=season&name= · besttrace&track=&layout= · fbimage&id=
 *   · 0.5.1 (weboldal nincs – a játék kéri le): ?action=pilot&name= (pilóta-lap) · h2h&a=&b= (egymás ellen)
 *     · judges (bírói egyetértés) · layoutversions&track=&name= (egy közös pályaterv korábbi változatai)
 * Discord (0.4.3, B05): ha a Script Properties-ben be van állítva a DISCORD_TOP és / vagy a DISCORD_EVENT
 *   webhook, a TOP 5 (pályánként egy üzenet, folyamatosan szerkesztve) és a jelenlegi verseny (versenyenként
 *   egy üzenet: állás, végén dobogó-képpel) magától megy a csatornára. Beállítás: ?key=…&action=discord
 *   &do=set&kind=top|event&url=<webhook> (üres url = ki), do=status | test | top | event | preview.
 *   0.5.2: components v2: az üzenet maga a kép (embed-keret és szöveg nélkül), a képeket ez a script rajzolja
 *   (lent, „KÉPEK”), QuickChart nélkül; kép nélkül szöveges kártya. A képek Assetto Corsa kinézettel (fekete
 *   karbon, fehér, piros; Barlow betű, ferde címkék, kockás zászló; a TOP 5 időmérő-tábla). do=style (accent:
 *   a piros szín, texture: karbon minta) · do=demo&notes=1 (minden üzenetfajta egyszer, kitalált adatokkal).
 *   A szerkesztőben futtatható: mintaDiscord().
 *   (a szerepeknél a Steam ID helyett csak egy ujjlenyomat megy ki, lásd hashId_)
 * Olvasás (olvasó kulccsal): ?key=…&action=ping | stats | runs | debug | sessions | roles_full | telemetry&run=<futás ID>
 *   (&driver= &judge= ha több futásnak ugyanaz az azonosítója, vagy &file=<Drive-fájl>) | pairs&since=<dátum>
 *   (a néző / bíró gépén és a pilóta gépén mért eredmény ugyanarra a futásra) | discord&do=…
 *
 * Két kulcs van: a KEY-t (írás) a program is tartalmazza, ezért nyilvános – vele csak sort lehet hozzáadni.
 * A READ_KEY-jel (olvasás) le lehet kérni az adatokat; ez csak a közzétett scriptben van, a GitHubon nincs.
 * Engedélyek (appsscript.json): csak ez a táblázat, csak a script által létrehozott Drive-fájlok, és
 * kimenő kérés (a Drive-hoz és az átvételhez a régi webappból).
 */

const KEY = 'Kwu8voShi5BWY71UMngoc6l39j3u';          // írás (a programban is benne van)
const READ_KEY = 'IDE_JON_AZ_OLVASO_KULCS';            // olvasás (csak a közzétett scriptben)
// Az első (most már csak olvasható) táblázat webappja: innen veszi át az adatokat az atvetel(), és innen
// olvassa a régi futások felvételét.
const OLD_URL = 'https://script.google.com/macros/s/AKfycbx6H9E260jLGFlsHgxQuXOaNtfdQwWnAeWquPwv07lk8VayG8zfsf7z1PmXXhuOFWmM/exec';
const MAX_BODY = 12 * 1024 * 1024;   // legfeljebb ennyi bájt egy küldésben
const CHUNK = 45000;                 // egy cella legfeljebb 50 000 karakter
const JSON_CELL = 8000;              // a táblázatba kerülő JSON legfeljebb ennyi (a teljes a felvétel-fájlban)
const DEBUG_KEEP = 3000;             // a Debug lapon ennyi legutóbbi sor marad
const TZ = 'Europe/Budapest';
const FOLDER_NAME = 'CHT Drift Judge – felvételek';
const ROLES = ['pilot', 'judge', 'streamer'];

const SHEETS = {
  'Futások': ['Érkezett', 'Futás ideje', 'Típus', 'Pilóta', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'Pont', 'Line', 'Angle',
    'Stílus', 'Nullás', 'Nullás oka', '1 kerék', '2 kerék', 'Korrekció', 'Fal', 'Túldobás', 'Idő (s)', 'Átlagseb. (km/h)',
    'Max. szög', 'Felvétel (KB)', 'Futás ID', 'Munkamenet', 'Bírálta (néző gépe)', 'Felvétel fájl', 'Eredmény (JSON, rövidítve)',
    'Teszt', 'Pálya neve', 'Körülmények'],
  'Debug': ['Érkezett', 'Pilóta', 'Verzió', 'Mód', 'Szint', 'Hol', 'Üzenet', 'Részletek (JSON)', 'Munkamenet'],
  'Belépések': ['Érkezett', 'Pilóta', 'Steam ID', 'Autó', 'Pálya', 'Pályaterv', 'Verzió', 'Mód', 'CSP', 'Szerep', 'Admin',
    'Szerver', 'Képességek (JSON)', 'Munkamenet'],
  'Pályatervek': ['Feltöltve', 'Pálya', 'Név', 'Szerző', 'Verzió', 'Mód', 'Zónák', 'Bájt (tömörítve)', 'Részek', 'Pálya (AC)',
    'Adat (gzip, base64) →'],
  'Szerepek': ['Idő', 'Steam ID', 'Név', 'Szerep', 'Kijelölte', 'Kijelölő Steam ID', 'Kijelölő admin', 'Szerver', 'Verzió', 'Munkamenet'],
  'Versenyek': ['Frissítve', 'Verseny ID', 'Név', 'Változat', 'Fázis', 'Pálya', 'Pályaterv', 'Versenyigazgató', 'Steam ID', 'Szerver',
    'Verzió', 'Fájl', 'Bájt', 'Munkamenet', 'Bajnokság', 'Forduló', 'Dobogó', 'Csaták', 'Bírók'],
};
const EVENT_MAX = 4 * 1024 * 1024;   // egy verseny legfeljebb ennyi karakter (JSON)
const LAYOUT_MAX = 3 * 1024 * 1024;  // egy pályaterv legfeljebb ennyi karakter
const TOP_CACHE = 300;               // a TOP lista ennyi másodpercig a gyorsítótárban (új futásnál törlődik)
const TOP_DAYS = [0, 1, 7, 30];      // időszak: 0 = mind, 1 = ma, 7 / 30 = az utolsó napok
const DC_HOOK_RE = /^https:\/\/(?:ptb\.|canary\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const DC_V2 = 32768;                   // 0.5.2: Discord components v2 (a message of components: the picture itself)
const DC_SILENT = 4096;                 // @silent: a board (re)posted notifies nobody
// 0.5.0 (F06): bajnoki pontok – ugyanaz, mint a program src/event.lua E.seasonPoints
const SEASON_POINTS = [100, 88, 81, 75, 69, 68, 67, 66, 50, 49, 48, 47, 46, 45, 44, 43,
  32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17];
const SEASON_QUALI_ONLY = 10;
const SEASON_QUALI_BONUS = [3, 2, 1];

const headerChecked_ = {};
function sheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    const head = SHEETS[name];
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    sh.setFrozenRows(1);
    headerChecked_[name] = true;
  } else if (!headerChecked_[name]) {
    // 0.5.0: new columns at the end of an existing sheet (Futások: Teszt, Pálya neve; Versenyek: Bajnokság, …)
    headerChecked_[name] = true;
    try {
      const head = SHEETS[name];
      const first = sh.getRange(1, 1, 1, head.length).getValues()[0];
      const missing = [];
      for (let i = 0; i < head.length; i++) if (String(first[i] || '') === '') missing.push(i);
      if (missing.length && missing[0] >= 10) sh.getRange(1, missing[0] + 1, 1, head.length - missing[0]).setValues([head.slice(missing[0])]).setFontWeight('bold');
    } catch (err) { /* a fejléc nem fontos */ }
  }
  return sh;
}

function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function str_(v, max) { v = v === undefined || v === null ? '' : String(v); return v.length > (max || 2000) ? v.slice(0, max || 2000) + '…' : v; }
// Text into a cell: the leading ' keeps it text, so the sheet never turns it into a date or a number
// (e.g. version 0.3.9) and never runs it as a formula (a player name starting with = or +).
function txt_(v, max) { v = str_(v, max); return v === '' ? '' : "'" + v; }
function num_(v) { const n = Number(v); return isFinite(n) ? Math.round(n * 1000) / 1000 : ''; }
function out_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function common_(m) { return { driver: txt_(m.driver, 80), version: txt_(m.version, 20), mode: txt_(m.mode, 20), session: txt_(m.session, 40) }; }
function steam_(v) { v = String(v === undefined || v === null ? '' : v).trim(); return /^\d{15,20}$/.test(v) ? v : ''; }

// The same fingerprint as the program's src/roles.lua (hashId): two rolling hashes of 'cht-dj:<Steam ID>'.
// The public role list carries only this, never the Steam ID itself.
function hashId_(id) {
  const s = 'cht-dj:' + String(id);
  let a = 7, b = 11;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i) & 255;
    a = (a * 31 + c) % 2147483647;
    b = (b * 131 + c) % 1000000007;
  }
  return ('00000000' + a.toString(16)).slice(-8) + ('00000000' + b.toString(16)).slice(-8);
}

// Drive (only the folder and files this script creates: drive.file) -----------------------------------
function token_() { return ScriptApp.getOAuthToken(); }
function drive_(url, opts) {
  opts = opts || {};
  opts.headers = Object.assign({ Authorization: 'Bearer ' + token_() }, opts.headers || {});
  opts.muteHttpExceptions = true;
  const res = UrlFetchApp.fetch(url, opts);
  if (res.getResponseCode() >= 300) throw new Error('Drive ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return res;
}
function folderId_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) return id;
  const res = drive_('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'post', contentType: 'application/json',
    payload: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  });
  const fid = JSON.parse(res.getContentText()).id;
  props.setProperty('FOLDER_ID', fid);
  return fid;
}
function saveFile_(name, bytes) {
  const boundary = 'chtdj' + Utilities.getUuid().replace(/-/g, '');
  const meta = JSON.stringify({ name: name, parents: [folderId_()], mimeType: 'application/gzip' });
  const head = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta +
    '\r\n--' + boundary + '\r\nContent-Type: application/gzip\r\n\r\n').getBytes();
  const tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
  const res = drive_('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: head.concat(bytes, tail),
  });
  return JSON.parse(res.getContentText()).id;
}
function loadFile_(id) {
  const res = drive_('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media', { method: 'get' });
  const blob = Utilities.newBlob(res.getBlob().getBytes(), 'application/x-gzip');
  return JSON.parse(Utilities.ungzip(blob).getDataAsString('UTF-8'));
}
function fileName_(s) { return String(s || '').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').slice(0, 60); }

// Írás -----------------------------------------------------------------------------------------------
function doPost(e) {
  try {
    const body = e && e.postData ? e.postData.contents : '';
    if (!body || body.length > MAX_BODY) return out_({ ok: false, error: 'size' });
    const m = JSON.parse(body);
    if (!m || m.key !== KEY) return out_({ ok: false, error: 'key' });
    // the recording goes to Drive before the lock (a slow upload must not hold up the other senders)
    let file = null;
    if (m.type === 'run' && m.record) file = saveRecord_(m);
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    let res;
    try {
      if (m.type === 'session') res = session_(m);
      else if (m.type === 'run') res = run_(m, file);
      else if (m.type === 'debug') res = debug_(m);
      else if (m.type === 'layout') res = layout_(m);
      else if (m.type === 'role') res = role_(m);
      else if (m.type === 'event') res = event_(m);
      else res = { ok: false, error: 'type' };
    } finally {
      lock.releaseLock();
    }
    // Discord (0.4.3) after the sheet's lock: a slow Discord / image call must not hold up the others
    if (res && res.ok && (m.type === 'run' || m.type === 'event')) {
      try { res.discord = m.type === 'run' ? dcAfterRun_(m) : dcAfterEvent_(m); }
      catch (err) { res.discord = 'hiba'; dcLog_(m.type, String(err)); }
    }
    return out_(res);
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  }
}

function session_(m) {
  const c = common_(m);
  const caps = m.caps || {};
  sheet_('Belépések').appendRow([now_(), c.driver, txt_(steam_(m.steamId || caps.steamID), 24), txt_(m.car, 80), txt_(m.track, 80),
    txt_(m.layout, 80), c.version, c.mode, txt_(m.csp, 60), txt_(m.role, 20), m.admin ? 'igen' : '', txt_(m.server, 120),
    txt_(JSON.stringify(caps), JSON_CELL), c.session]);
  return { ok: true };
}

function saveRecord_(m) {
  const json = JSON.stringify({ runId: m.runId, driver: m.driver, car: m.car, track: m.track, layout: m.layout, version: m.version,
    mode: m.mode, tag: m.tag, judgedBy: m.judgedBy, summary: m.summary, result: m.result, record: m.record });
  const gz = Utilities.gzip(Utilities.newBlob(json, 'application/json')).getBytes();
  const s = m.summary || {};
  const name = fileName_(String(s.time || now_()).replace(/[: ]/g, '-')) + '_' + fileName_(m.driver) + '_' + fileName_(m.runId) + '.json.gz';
  return { id: saveFile_(name, gz), kb: Math.round(json.length / 1024) };
}

function run_(m, file) {
  const c = common_(m);
  const s = m.summary || {};
  const runId = str_(m.runId, 40);
  sheet_('Futások').appendRow([now_(), txt_(s.time, 30), txt_(m.tag || 'futás', 30), c.driver, txt_(m.car, 80), txt_(m.track, 80), txt_(m.layout, 80), c.version,
    c.mode, num_(s.final), num_(s.line), num_(s.angle), num_(s.style), s.zero ? 'igen' : '', txt_(s.zeroReason, 300),
    num_(s.oneWheel), num_(s.twoWheel), num_(s.corrections), num_(s.wallSaves), num_(s.overRot), num_(s.duration),
    num_(s.avgSpeed), num_(s.maxAngle), file ? file.kb : '', txt_(runId, 40), c.session, txt_(m.judgedBy, 80),
    file ? txt_(file.id, 80) : '', txt_(JSON.stringify(m.result || {}), JSON_CELL), txt_(m.test, 24), txt_(m.trackName, 120),
    txt_(m.conditions, 400)]);   // 0.5.1 (F53): tyres, pressures, temperatures, time of day, weather, grip
  topInvalidate_(m.track, m.layout);
  try { trackNameSet_(m.track, m.trackName); } catch (err) { /* nem fontos */ }
  return { ok: true, run: runId, file: file ? file.id : null };
}

// TOP lista (0.4.2, D40) ----------------------------------------------------------------------------
// A Versenyzők fül csak az aktuális munkamenet futásait ismeri; ez a Futások lapról számol, így a
// szerver újraindítása után is megvan. Pilótánként a legjobb futás (Pont, aztán Line / Angle / Stílus).
// Csak a pilóta saját gépének eredménye (Típus = futás, nem a néző gépén bírált), nullás nélkül, és csak
// szerveren futott (Mód = online, vagy a telepített app egy szerverre belépve). Bírói levonás nélkül.
// the Futások lap a pályát ac.getTrackFullID('/') alakban tárolja (pl. rs_tor_poznanl/dmp2024)
function runTrack_(v) { v = String(v || '').trim(); return /^[A-Za-z0-9_.\-\/ ]{1,160}$/.test(v) ? v : ''; }
function topKey_(track, layout, days) {
  const raw = 'top|' + track + '|' + layout + '|' + days;
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw, Utilities.Charset.UTF_8);
  return 'top_' + Utilities.base64EncodeWebSafe(d);
}
function topInvalidate_(track, layout) {
  try {
    track = runTrack_(track);
    if (!track) return;
    const keys = [];
    TOP_DAYS.forEach(function (d) {
      keys.push(topKey_(track, '', d));
      if (layout) keys.push(topKey_(track, String(layout).trim(), d));
    });
    CacheService.getScriptCache().removeAll(keys);
  } catch (err) { /* a gyorsítótár nem fontos */ }
}
function clean_(v) { return String(v === undefined || v === null ? '' : v).replace(/^'/, ''); }
function topCompute_(track, layout, days, car) {
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  const res = { drivers: 0, runs: 0, top: [], updated: now_(), cars: [], byCar: [] };
  if (last < 2) return res;
  const a = sh.getRange(2, 1, last - 1, 14).getValues();   // Érkezett … Nullás
  const b = sh.getRange(2, 26, last - 1, 3).getValues();   // Munkamenet, Bírálta, Felvétel fájl
  const carCount = {}, carBest = {};
  // the installed app counts only when that session was on a server (Belépések → Szerver)
  let servers = null;
  const onServer = function (session) {
    if (servers === null) {
      servers = {};
      const ss = sheet_('Belépések');
      const sl = ss.getLastRow();
      if (sl >= 2) ss.getRange(2, 12, sl - 1, 3).getValues().forEach(function (r) { if (clean_(r[0])) servers[clean_(r[2])] = true; });
    }
    return servers[session] === true;
  };
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  const since = days > 1 ? Date.now() - days * 86400000 : 0;
  const best = {};
  const count = {};
  let runs = 0;
  for (let i = 0; i < a.length; i++) {
    const r = a[i];
    if (clean_(r[2]) !== 'futás' || clean_(b[i][1]) !== '') continue;
    if (track !== '*' && clean_(r[5]) !== track) continue;
    if (layout && clean_(r[6]).trim() !== layout) continue;
    const mode = clean_(r[8]);
    if (mode !== 'online' && !(mode === 'app' && onServer(clean_(b[i][0])))) continue;
    const at = r[0] instanceof Date ? r[0] : new Date(r[0]);
    if (days === 1 && Utilities.formatDate(at, TZ, 'yyyy-MM-dd') !== today) continue;
    if (since && !(at.getTime() >= since)) continue;
    const name = clean_(r[3]).trim();
    if (!name) continue;
    const carName = clean_(r[4]).trim();
    const fin = Number(r[9]);
    const valid = clean_(r[13]) !== 'igen' && fin > 0;
    // 0.5.0 (F34): every car of the track (for the filter), and the best run per car
    if (carName) {
      carCount[carName] = (carCount[carName] || 0) + 1;
      if (valid && (!carBest[carName] || fin > carBest[carName].final)) carBest[carName] = { car: carName, name: name, final: fin };
    }
    if (car && carName !== car) continue;
    count[name] = (count[name] || 0) + 1;
    if (!valid) continue;
    runs++;
    const e = { name: name, final: fin, line: Number(r[10]) || 0, angle: Number(r[11]) || 0, style: Number(r[12]) || 0,
      time: clean_(r[1]) || Utilities.formatDate(at, TZ, 'yyyy-MM-dd HH:mm:ss'), at: at.getTime(), car: carName,
      layout: clean_(r[6]), version: clean_(r[7]), track: clean_(r[5]), file: clean_(b[i][2]) };
    const o = best[name];
    if (!o || e.final > o.final || (e.final === o.final && (e.line > o.line || (e.line === o.line && (e.angle > o.angle ||
      (e.angle === o.angle && (e.style > o.style || (e.style === o.style && e.at < o.at)))))))) best[name] = e;
  }
  const list = Object.keys(best).map(function (k) { const e = best[k]; e.runs = count[k] || 0; return e; });
  list.sort(function (x, y) {
    if (x.final !== y.final) return y.final - x.final;
    if (x.line !== y.line) return y.line - x.line;
    if (x.angle !== y.angle) return y.angle - x.angle;
    if (x.style !== y.style) return y.style - x.style;
    return x.at - y.at;
  });
  res.drivers = list.length;
  res.runs = runs;
  res.top = list.slice(0, 20).map(function (e) { delete e.at; return e; });
  res.cars = Object.keys(carCount).sort(function (x, y) { return carCount[y] - carCount[x] || (x < y ? -1 : 1); }).slice(0, 20);
  res.byCar = Object.keys(carBest).map(function (k) { return carBest[k]; }).sort(function (x, y) { return y.final - x.final; });
  return res;
}
// the public list: without the recording file IDs
function topPublic_(e) { const o = {}; Object.keys(e).forEach(function (k) { if (k !== 'file') o[k] = e[k]; }); return o; }
function top_(p) {
  const track = runTrack_(p.track);
  if (!track) return { ok: false, error: 'track' };
  const layout = String(p.layout || '').trim().slice(0, 80);
  const days = TOP_DAYS.indexOf(Number(p.days)) >= 0 ? Number(p.days) : 0;
  const n = Math.max(1, Math.min(20, Number(p.n) || 5));
  const car = String(p.car || '').trim().slice(0, 80);
  const cache = CacheService.getScriptCache();
  const key = topKey_(track, layout, car ? days + '|' + car : days);
  let res = null;
  const hit = cache.get(key);
  if (hit) { try { res = JSON.parse(hit); } catch (err) { res = null; } }
  if (!res) {
    res = topCompute_(track, layout, days, car);
    // (a car's list is not cleared by a new run: kept for a minute only)
    try { cache.put(key, JSON.stringify(res), car ? 60 : TOP_CACHE); } catch (err) { /* túl nagy: nem baj */ }
  }
  return { ok: true, track: track, layout: layout, days: days, car: car, drivers: res.drivers, runs: res.runs, updated: res.updated,
    top: res.top.slice(0, n).map(topPublic_), cars: res.cars || [], byCar: (res.byCar || []).slice(0, 10), trackName: trackName_(track) };
}

function debug_(m) {
  const c = common_(m);
  const sh = sheet_('Debug');
  sh.appendRow([now_(), c.driver, c.version, c.mode, txt_(m.level, 20), txt_(m.where, 80), txt_(m.message, 2000),
    txt_(JSON.stringify(m.details || {}), JSON_CELL), c.session]);
  const last = sh.getLastRow();
  if (last > DEBUG_KEEP + 500) sh.deleteRows(2, last - 1 - DEBUG_KEEP);
  return { ok: true };
}

// Pályatervek („Feltöltés mindenkinek”) --------------------------------------------------------------
function trackKey_(v) { v = String(v || ''); return /^[A-Za-z0-9_.\-]{1,160}$/.test(v) ? v : ''; }
function layoutName_(v) {
  v = String(v || '').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim();
  return v.length > 0 && v.length <= 80 ? v : '';
}

function layout_(m) {
  const c = common_(m);
  const track = trackKey_(m.track);
  const name = layoutName_(m.name);
  if (!track || !name) return { ok: false, error: 'name' };
  const sh = sheet_('Pályatervek');
  if (m.deleted) {
    sh.appendRow([now_(), txt_(track), txt_(name), c.driver, c.version, c.mode, txt_('törölve'), 0, 0, txt_(m.trackID, 160)]);
    return { ok: true, deleted: true };
  }
  const text = String(m.layoutText || '');
  if (!text || text.length > LAYOUT_MAX) return { ok: false, error: 'size' };
  let data;
  try { data = JSON.parse(text); } catch (err) { return { ok: false, error: 'json' }; }
  if (!data || data.format !== 'cht-drift-layout' || !Array.isArray(data.zones)) return { ok: false, error: 'format' };
  const gz = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(text, 'application/json')).getBytes());
  const parts = [];
  for (let i = 0; i < gz.length; i += CHUNK) parts.push("'" + gz.slice(i, i + CHUNK));
  sh.appendRow([m.uploaded ? txt_(m.uploaded, 30) : now_(), txt_(track), txt_(name), c.driver, c.version, c.mode, data.zones.length,
    gz.length, parts.length, txt_(m.trackID, 160)].concat(parts));
  return { ok: true, name: name };
}

// A pálya legújabb pályatervei névenként (a törölt nevek nélkül), a feltöltött szöveggel együtt.
function layouts_(track) {
  track = trackKey_(track);
  if (!track) return [];
  const sh = sheet_('Pályatervek');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const meta = sh.getRange(2, 1, last - 1, 9).getValues();
  const latest = {};
  for (let i = 0; i < meta.length; i++) {
    if (String(meta[i][1]) === track) latest[String(meta[i][2])] = i;
  }
  const out = [];
  Object.keys(latest).sort().forEach(function (name) {
    const i = latest[name];
    const r = meta[i];
    if (String(r[6]) === 'törölve') return;
    const parts = Number(r[8]);
    if (!parts) return;
    const gz = sh.getRange(i + 2, 11, 1, parts).getValues()[0].join('');
    const text = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(gz), 'application/x-gzip')).getDataAsString('UTF-8');
    const t = r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[0]);
    out.push({ name: name, author: String(r[3]), time: t, version: String(r[4]), text: text });
  });
  return out;
}

// Szerepek (a szerveradmin jelöli ki a játékban) --------------------------------------------------------
function role_(m) {
  const c = common_(m);
  const id = steam_(m.steamId);
  const role = String(m.role || '');
  if (!id) return { ok: false, error: 'steam' };
  if (ROLES.indexOf(role) < 0) return { ok: false, error: 'role' };
  sheet_('Szerepek').appendRow([now_(), txt_(id, 24), txt_(m.name, 80), role, c.driver, txt_(steam_(m.bySteamId), 24),
    m.admin ? 'igen' : '', txt_(m.server, 120), c.version, c.session]);
  return { ok: true, h: hashId_(id), role: role };
}

// The latest role per Steam ID (rows added by hand in the sheet count too: Steam ID + Szerep).
function rolesLatest_() {
  const sh = sheet_('Szerepek');
  const last = sh.getLastRow();
  if (last < 2) return {};
  const vals = sh.getRange(2, 1, last - 1, 4).getValues();
  const latest = {};
  vals.forEach(function (r) {
    const id = steam_(r[1]);
    const role = String(r[3]).trim();
    if (id && ROLES.indexOf(role) >= 0) latest[id] = { role: role, name: String(r[2]), time: String(r[0]) };
  });
  return latest;
}
function roles_() {
  const latest = rolesLatest_();
  const out = [];
  Object.keys(latest).forEach(function (id) {
    if (latest[id].role !== 'pilot') out.push({ h: hashId_(id), role: latest[id].role });
  });
  return out;
}

// Versenyek (0.4.0) ------------------------------------------------------------------------------------
function eventId_(v) { v = String(v || ''); return /^[A-Za-z0-9_\-]{1,40}$/.test(v) ? v : ''; }
function eventRow_(sh, id) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const ids = sh.getRange(2, 2, last - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]).replace(/^'/, '') === id) return i + 2;
  return 0;
}
function updateFile_(id, bytes) {
  drive_('https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(id) + '?uploadType=media&fields=id', {
    method: 'patch', contentType: 'application/gzip', payload: bytes,
  });
  return id;
}
function event_(m) {
  const c = common_(m);
  const id = eventId_(m.id);
  if (!id) return { ok: false, error: 'id' };
  const text = String(m.eventText || '');
  if (!text || text.length > EVENT_MAX) return { ok: false, error: 'size' };
  let data;
  try { data = JSON.parse(text); } catch (err) { return { ok: false, error: 'json' }; }
  if (!data || data.format !== 'cht-drift-event' || String(data.id) !== id) return { ok: false, error: 'format' };
  const rev = Number(m.rev) || 0;
  const sh = sheet_('Versenyek');
  const row = eventRow_(sh, id);
  const bytes = Utilities.gzip(Utilities.newBlob(text, 'application/json')).getBytes();
  let file = '';
  if (row) {
    const old = sh.getRange(row, 1, 1, SHEETS['Versenyek'].length).getValues()[0];
    if (rev < Number(old[3])) return { ok: false, error: 'stale', rev: Number(old[3]) };
    file = String(old[11]).replace(/^'/, '');
  }
  if (file) {
    try { updateFile_(file, bytes); } catch (err) { file = ''; }
  }
  if (!file) file = saveFile_('verseny_' + fileName_(id) + '.json.gz', bytes);
  // 0.5.0: the championship and the podium in the sheet too (the championship needs no file)
  let podium = '';
  try {
    if (data.phase === 'done') podium = dcStandings_(data).filter(function (e) { return e.place && e.place <= 3; }).map(function (e) { return e.place + '. ' + e.name; }).join(' · ');
  } catch (err) { podium = ''; }
  const values = [now_(), txt_(id, 40), txt_(m.name, 120), rev, txt_(m.phase, 20), txt_(trackKey_(m.track), 160), txt_(m.layout, 120),
    txt_(m.director || c.driver, 80), txt_(steam_(m.steamId), 24), txt_(m.server, 120), c.version, txt_(file, 80), bytes.length, c.session,
    txt_(data.season, 80), txt_(data.round, 60), txt_(podium, 300),
    // 0.5.1: the battles and the judges' votes (pilot card, head-to-head, judges' statistics)
    txt_(JSON.stringify(evBattles_(data)), JSON_CELL), txt_(JSON.stringify(evJudges_(data)), JSON_CELL)];
  if (data.season) { try { CacheService.getScriptCache().remove(seasonKey_(data.season)); } catch (err) { /* nem fontos */ } }
  if (row) sh.getRange(row, 1, 1, values.length).setValues([values]);
  else sh.appendRow(values);
  return { ok: true, id: id, rev: rev };
}
function eventLoad_(id) {
  id = eventId_(id);
  if (!id) return null;
  const sh = sheet_('Versenyek');
  const row = eventRow_(sh, id);
  if (!row) return null;
  const file = String(sh.getRange(row, 12).getValue()).replace(/^'/, '');
  return file ? loadFile_(file) : null;
}
function events_(track) {
  track = trackKey_(track);
  const sh = sheet_('Versenyek');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, 8).getValues();
  const out = [];
  vals.forEach(function (r) {
    const t = String(r[5]).replace(/^'/, '');
    if (track && t !== track) return;
    out.push({ id: String(r[1]).replace(/^'/, ''), name: String(r[2]).replace(/^'/, ''), rev: Number(r[3]), phase: String(r[4]).replace(/^'/, ''),
      track: t, layout: String(r[6]).replace(/^'/, ''), director: String(r[7]).replace(/^'/, ''),
      updated: r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[0]) });
  });
  out.sort(function (a, b) { return a.updated < b.updated ? 1 : -1; });
  return out.slice(0, 20);
}

// Discord (0.4.3, B05) ------------------------------------------------------------------------------
// „Legyen egy toplista, ami a valaha volt legjobb 5-öt mutatja folyamatos frissítéssel. Legyen külön egy
// jelenlegi kör: az adott kört ki nyerte és ki hányadik volt. 2 külön legyen a top és a jelenlegi verseny.”
// Két webhook (lehet ugyanaz a csatorna is): DISCORD_TOP és DISCORD_EVENT a Script Properties-ben.
//  · TOP: pályánként (pálya + pályaterv) egy üzenet, amit a script szerkeszt, ha egy futás bekerül a TOP 5-be;
//    DISCORD_TOP_SCOPE = all → egy közös üzenet minden pályáról.
//  · Verseny: versenyenként egy üzenet, a verseny minden mentésekor szerkesztve (kvalifikáció, tábla, végeredmény
//    dobogó-képpel). A Verseny fülön kikapcsolható (ev.discord = false → az üzenet törlődik).
// Az állapot (üzenet-azonosító, ujjlenyomat) a Script Properties-ben: dc_top_<…>, dc_ev_<verseny ID>.
function dcProps_() { return PropertiesService.getScriptProperties(); }
function dcHook_(kind) {
  const u = String(dcProps_().getProperty(kind === 'top' ? 'DISCORD_TOP' : 'DISCORD_EVENT') || '').trim();
  return DC_HOOK_RE.test(u) ? u : '';
}
function dcState_(key) { try { return JSON.parse(dcProps_().getProperty(key) || 'null'); } catch (err) { return null; } }
function dcSetState_(key, v) { if (v) dcProps_().setProperty(key, JSON.stringify(v)); else dcProps_().deleteProperty(key); }
function dcLog_(where, msg, details) {
  try {
    sheet_('Debug').appendRow([now_(), 'Discord', '', 'script', 'hiba', txt_(where, 60), txt_(msg, 500), txt_(JSON.stringify(details || {}), 2000), '']);
  } catch (err) { /* a napló nem fontos */ }
}
function dcHash_(v) {
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(v), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(d).slice(0, 16);
}
// Discord markdown: a név ne formázzon (csillag, aláhúzás, …), és ne törje meg a kódblokkot
function dcEsc_(v) { return String(v === undefined || v === null ? '' : v).replace(/([\\*_~`|>#\[\]()])/g, '\\$1').slice(0, 64); }
function dcPlain_(v) { return String(v === undefined || v === null ? '' : v).replace(/`/g, "'").slice(0, 40); }
function dcNum_(v) { const n = Number(v); return isFinite(n) ? n.toFixed(2) : '–'; }
let DC_DEMO_TRACKS = null;   // do=demo: the invented data's track names (nothing is written to TRACK_NAMES)
function dcTrack_(t) { return DC_DEMO_TRACKS && DC_DEMO_TRACKS[t] ? DC_DEMO_TRACKS[t] : trackName_(t); }
function dcShortTime_(t) { return String(t || '').replace(/:\d\d$/, ''); }

// ---- Discord messages (0.5.2): the message IS the picture (components v2: a media gallery, no embed frame, no text
// around it); a live board gets one short line under its picture (what happens now). Without a picture
// (DISCORD_IMAGE = 0, or the drawing failed) the text goes into a card with an accent colour (## title, the text,
// -# footer). Mentions never ping; a board (re)posted is silent (@silent), news (a new
// track record, the weekly summary, an announcement) notifies. Old messages (embeds, before 0.5.2) are replaced once.
function dcText_(t) { return { type: 10, content: String(t).slice(0, 3900) }; }
function dcGallery_(name) { return { type: 12, items: [{ media: { url: 'attachment://' + name } }] }; }
function dcFileItem_(name) { return { type: 13, file: { url: 'attachment://' + name } }; }
function dcCard_(accent, title, body, footer) {
  const comps = [];
  const head = '## ' + title + (body ? '\n' + body : '');
  for (let i = 0; i < head.length && comps.length < 6; i += 3900) comps.push(dcText_(head.slice(i, i + 3900)));
  if (footer) comps.push(dcText_('-# ' + footer));
  return { type: 17, accent_color: accent, components: comps };
}
function dcImagesOn_() { return String(dcProps_().getProperty('DISCORD_IMAGE') || '1') !== '0'; }
// a board as a picture, or null (switched off, or an error: logged, the caller sends the text version)
function dcDraw_(where, f) {
  if (!dcImagesOn_()) return null;
  try { return f(); } catch (err) { dcLog_('kép: ' + where, String(err && err.stack || err).slice(0, 450)); return null; }
}
// one request to the webhook. method: post | patch | delete. msg: { components, files: [Blob], silent, keep }
// keep: an edit without new pictures keeps the message's pictures (the live line under the picture changes often)
function dcSend_(hook, method, msgId, msg) {
  const url = hook + (msgId ? '/messages/' + msgId : '') + (method === 'delete' ? '' : '?with_components=true' + (method === 'post' ? '&wait=true' : ''));
  const opt = { method: method, muteHttpExceptions: true };
  if (method !== 'delete') {
    msg = msg || {};
    const body = { components: msg.components || [], flags: DC_V2 | (method === 'post' && msg.silent ? DC_SILENT : 0), allowed_mentions: { parse: [] } };
    const files = (msg.files || []).filter(function (x) { return x; });
    if (files.length) {
      body.attachments = files.map(function (f, i) { return { id: i, filename: f.getName() }; });
      opt.payload = { payload_json: JSON.stringify(body) };
      files.forEach(function (f, i) { opt.payload['files[' + i + ']'] = f; });
    } else {
      if (method === 'patch' && !msg.keep) body.attachments = [];
      opt.contentType = 'application/json';
      opt.payload = JSON.stringify(body);
    }
  }
  // Discord's limits (a webhook: about 5 requests in 2 s and 30 in a minute): the answer's X-RateLimit headers say
  // when the bucket is empty – the next request waits for it; HTTP 429: waits retry_after and tries again (at most
  // 5 times, at most 25 s in all). A 429 without Discord's JSON is Cloudflare in front of Discord turning away the
  // shared Google address the request went out from: the next try often goes out from another one, so it waits only
  // a few seconds whatever its Retry-After says.
  let res = null, data = null, text = '', waited = 0, tries = 0;
  for (let i = 0; ; i++) {
    const wait = DC_RL_UNTIL - Date.now();
    if (wait > 0) { Utilities.sleep(wait); waited += wait; }
    res = UrlFetchApp.fetch(url, opt);
    tries++;
    text = String(res.getContentText() || '');
    data = null;
    try { data = JSON.parse(text || 'null'); } catch (err) { data = null; }
    const remaining = dcHeader_(res, 'x-ratelimit-remaining'), reset = parseFloat(dcHeader_(res, 'x-ratelimit-reset-after'));
    if (remaining === '0' && reset > 0) DC_RL_UNTIL = Date.now() + Math.ceil(reset * 1000) + 100;
    if (res.getResponseCode() !== 429 || i >= 5) break;
    const discord = !!(data && data.retry_after !== undefined);
    let after = parseFloat(discord ? data.retry_after : dcHeader_(res, 'retry-after'));
    if (!(after >= 0)) after = 2;
    if (!discord) after = Math.min(after, 1.5 + i);
    const ms = Math.ceil(after * 1000) + 150;
    if (waited + ms > 25000) break;
    DC_RL_UNTIL = Math.max(DC_RL_UNTIL, Date.now() + ms);
  }
  const out = { code: res.getResponseCode(), data: data, tries: tries };
  if (out.code >= 300 && !data) out.raw = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) + (dcHeader_(res, 'retry-after') ? ' (Retry-After ' + dcHeader_(res, 'retry-after') + ')' : '');
  return out;
}
let DC_RL_UNTIL = 0;   // ms: the webhook's bucket is empty until then (within one run)
function dcHeader_(res, name) {
  let h = null;
  try { h = res.getAllHeaders ? res.getAllHeaders() : (res.getHeaders ? res.getHeaders() : null); } catch (err) { h = null; }
  if (!h) return '';
  for (const k in h) if (String(k).toLowerCase() === name) return String(Array.isArray(h[k]) ? h[k][0] : h[k]);
  return '';
}
// a new message, or the old one edited (deleted meanwhile: a new one; an old embed message that Discord does not turn
// into the new kind: deleted and posted again, as the bot's edit_or_replace). The message's id or null.
function dcPublish_(hook, msgId, msg, where) {
  let r = null;
  if (msgId) {
    r = dcSend_(hook, 'patch', msgId, msg);
    if (r.code === 200) return msgId;
    if (r.code === 400) dcSend_(hook, 'delete', msgId);
    else if (r.code !== 404) { dcLog_(where, 'szerkesztés: HTTP ' + r.code + ' (' + r.tries + ' próba)', r.data || r.raw); return null; }
  }
  r = dcSend_(hook, 'post', null, msg);
  if (r.code === 200 && r.data && r.data.id) return String(r.data.id);
  dcLog_(where, 'küldés: HTTP ' + r.code + ' (' + r.tries + ' próba)', r.data || r.raw);
  return null;
}
const DC_MONTHS = ['január', 'február', 'március', 'április', 'május', 'június', 'július', 'augusztus', 'szeptember', 'október', 'november', 'december'];
// "2026-12-06 …" → "december 6" (the bot's hu_date)
function dcHuDate_(t) {
  const m = String(t || '').match(/^(\d{4})-(\d\d)-(\d\d)/);
  return m ? DC_MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) : '';
}
const DC_GOLD = 0xF5C451, DC_MINT = 0x4FE3A1, DC_SKY = 0x6EC8FF, DC_PINK = 0xFF7EB6;

// TOP ---------------------------------------------------------------------------------------------
function dcTopScope_() { return String(dcProps_().getProperty('DISCORD_TOP_SCOPE') || 'track') === 'all' ? 'all' : 'track'; }
function dcTopKey_(track, layout) { return 'dc_top_' + dcHash_(dcTopScope_() === 'all' ? '*' : track + '|' + layout); }
// the TOP 5 message (res: top_() with n = 5): the leaderboard picture, or its text
function dcTopMessage_(track, layout, res) {
  const all = track === '*';
  const where = all ? 'minden pálya' : dcTrack_(track);
  const top = (res.top || []).slice(0, 5);
  const byCar = (res.byCar || []).length >= 2 ? res.byCar.slice(0, 8) : [];
  // on the picture only the cars whose best run is not already one of the rows (the car is under the name there)
  const shown = {};
  top.forEach(function (e) { shown[e.name + '|' + (e.car || '') + '|' + dcNum_(e.final)] = true; });
  const others = all ? [] : byCar.filter(function (e) { return !shown[e.name + '|' + e.car + '|' + dcNum_(e.final)]; });
  const footer = res.drivers + ' pilóta · ' + res.runs + ' futás · saját gépen mért pont, nullás és bírói levonás nélkül';
  const png = dcDraw_('TOP', function () {
    const lead = top.length ? Number(top[0].final) : 0;
    return artLeaderboard_({
      mode: 'top', tab: 'TOP 5', title: where, side: all ? '' : (layout || ''), sub: 'Minden idők legjobbjai · pilótánként a legjobb futás',
      subLabel: all ? 'Pilóta / pálya' : 'Pilóta / autó',
      entries: top.map(function (e) {
        return { name: e.name, value: dcNum_(e.final), score: Number(e.final), line: dcNum_(e.line), angle: dcNum_(e.angle), style: dcNum_(e.style),
          gap: dcNum_(lead - Number(e.final)), sub: all ? dcTrack_(e.track) + (e.layout ? ' · ' + e.layout : '') : (e.car || '') };
      }),
      section: others.length ? { title: 'További autók legjobbja', icon: 'car', rows: others.map(function (e) { return { left: e.car, mid: e.name, value: dcNum_(e.final) }; }) } : null,
      footer: footer, empty: 'Még nincs értékelhető futás.'
    }, 'top5.png');
  });
  if (png) return { components: [dcGallery_(png.getName())], files: [png], silent: true };
  const medal = ['🥇', '🥈', '🥉'];
  const lines = top.map(function (e, i) {
    return (medal[i] || '**' + (i + 1) + '.**') + ' **' + dcEsc_(e.name) + '** — **' + dcNum_(e.final) + '** pont\n-# Line ' + dcNum_(e.line) + ' · Angle ' +
      dcNum_(e.angle) + ' · Stílus ' + dcNum_(e.style) + ' · ' + dcShortTime_(e.time) + (e.car ? ' · ' + dcEsc_(e.car) : '') +
      (all ? ' · ' + dcEsc_(dcTrack_(e.track)) + (e.layout ? ' / ' + dcEsc_(e.layout) : '') : '');
  });
  if (byCar.length) lines.push('', '**Autónként a legjobb**', byCar.map(function (e) { return dcEsc_(e.car) + ': ' + dcEsc_(e.name) + ' – ' + dcNum_(e.final); }).join('\n'));
  return { components: [dcCard_(DC_GOLD, '🏆 TOP 5 – ' + where + (layout && !all ? ' · ' + dcEsc_(layout) : ''), lines.join('\n') || 'Még nincs értékelhető futás.', footer)], files: [], silent: true };
}
// force: sent even if nothing changed (manual refresh)
function dcTopUpdate_(track, layout, force) {
  const hook = dcHook_('top');
  if (!hook) return 'nincs webhook';
  const all = dcTopScope_() === 'all';
  if (all) { track = '*'; layout = ''; }
  const key = dcTopKey_(track, layout);
  const st = dcState_(key) || {};
  const res = top_({ track: all ? '*' : track, layout: layout, days: 0, n: 5 });
  if (!res.ok) return 'hiba: ' + res.error;
  const sig = dcHash_([res.top.map(function (e) { return [e.name, Math.round(e.final * 1000)]; }),
    (res.byCar || []).slice(0, 8).map(function (e) { return [e.car, e.name, Math.round(e.final * 1000)]; }), 'v2']);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  // 0.5.0 (F21): a new track record gets a message of its own (editing the TOP message notifies nobody)
  const first = res.top[0];
  if (first && st.first && !force && (st.first.name !== first.name || Number(first.final) > Number(st.first.final) + 1e-9)) {
    dcRecord_(hook, all ? '' : dcTrack_(track) + (layout ? ' · ' + layout : ''), first, st.first);
  }
  const id = dcPublish_(hook, st.id, dcTopMessage_(track, layout, res), 'TOP');
  if (!id) return 'hiba';
  const last = res.top[res.top.length - 1];
  const cars = {};
  (res.byCar || []).slice(0, 20).forEach(function (e) { cars[e.car] = e.final; });
  dcSetState_(key, { id: id, sig: sig, track: track, layout: layout, count: res.top.length, min: last ? last.final : 0, at: now_(),
    first: first ? { name: first.name, final: first.final } : null, cars: cars });
  return st.id === id ? 'szerkesztve' : 'elküldve';
}
// a new track record: a card with the crown (news: it notifies)
function dcRecordMessage_(where, e, prev) {
  const parts = String(where || '').split(' · ');
  const png = dcDraw_('pályacsúcs', function () {
    return artCard_({ variant: 'record', tab: 'Új pályacsúcs', title: parts[0] || 'Minden pálya', side: parts.slice(1).join(' · '),
      name: e.name, car: e.car || '', value: dcNum_(e.final),
      delta: prev && Number(e.final) > Number(prev.final) ? '+' + dcNum_(Number(e.final) - Number(prev.final)) : '',
      prev: prev ? prev.name + ' · ' + dcNum_(prev.final) : '', footer: 'A pilóta saját gépén mért pont' }, 'palyacsucs.png');
  });
  if (png) return { components: [dcGallery_(png.getName())], files: [png] };
  return { components: [dcCard_(DC_GOLD, '🔥 Új pályacsúcs' + (where ? ' – ' + dcEsc_(where) : ''), '**' + dcEsc_(e.name) + '** – **' + dcNum_(e.final) + '** pont' +
    (e.car ? ' (' + dcEsc_(e.car) + ')' : '') + (prev ? '\n-# Az előző: ' + dcEsc_(prev.name) + ' – ' + dcNum_(prev.final) : ''), '')], files: [] };
}
function dcRecord_(hook, where, e, prev) {
  const r = dcSend_(hook, 'post', null, dcRecordMessage_(where, e, prev));
  if (r.code !== 200) dcLog_('pályacsúcs', 'HTTP ' + r.code, r.data);
  return r.code === 200;
}
// Egy futás után: csak ha bekerülhet a TOP 5-be (gyors előszűrés a tárolt 5. hely alapján).
function dcAfterRun_(m) {
  if (!dcHook_('top')) return '';
  try { dcWeeklyMaybe_(); } catch (err) { dcLog_('heti', String(err)); }
  const s = m.summary || {};
  if ((m.tag || 'futás') !== 'futás' || m.judgedBy || s.zero || !(Number(s.final) > 0)) return '';
  if (m.mode !== 'online' && m.mode !== 'app') return '';
  const track = runTrack_(m.track);
  if (!track) return '';
  const layout = String(m.layout || '').trim().slice(0, 80);
  const st = dcState_(dcTopKey_(track, layout));
  const carBest = st && st.cars && m.car ? Number(st.cars[String(m.car).trim()]) : NaN;
  if (st && st.count >= 5 && Number(s.final) < Number(st.min) && !(m.car && !(Number(s.final) <= carBest))) return '';
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) return 'foglalt';
  try { return dcTopUpdate_(track, layout, false); } finally { lock.releaseLock(); }
}

// Verseny --------------------------------------------------------------------------------------------
function dcStageName_(e) { return e.stage || ''; }
// A helyezések, ha a verseny a 0.4.3 előtti programból jött (nincs benne standings) – ugyanaz, mint a
// program bracket.standings-e: győztes, döntős, aztán körönként a kiesők a kvalifikációs helyük szerint.
function dcStandings_(ev) {
  if (ev.standings && ev.standings.length) return ev.standings;
  const quali = (ev.quali && ev.quali.table) || [];
  const qplace = {};
  quali.forEach(function (q) { if (q.place) qplace[q.name] = q.place; });
  const qp = function (n) { return qplace[n] || 999; };
  const out = [], placed = {};
  const rounds = (ev.bracket && ev.bracket.rounds) || [];
  const winner = function (b) { return b && b.winner ? (b.winner === 'a' ? b.a : b.b) : null; };
  const loser = function (b) { return b && b.winner ? (b.winner === 'a' ? b.b : b.a) : null; };
  if (rounds.length) {
    const champ = winner(rounds[rounds.length - 1].battles[0]);
    if (champ) { out.push({ place: 1, name: champ, stage: 'Győztes', quali: qplace[champ] }); placed[champ] = true; }
    for (let r = rounds.length - 1; r >= 0; r--) {
      const round = rounds[r];
      const losers = [];
      let done = true, real = 0;
      (round.battles || []).forEach(function (b) {
        if (!b.bye && (b.a || b.b)) {
          if (b.a && b.b) real++;
          if (b.winner && b.a && b.b) losers.push(loser(b)); else done = false;
        } else if (!b.bye && !b.a && !b.b) done = false;
      });
      losers.sort(function (x, y) { return qp(x) - qp(y) || String(x).toLowerCase().localeCompare(String(y).toLowerCase()); });
      const first = round.battles.length + 1;
      const last = first + Math.max(real, losers.length) - 1;
      const stage = r === rounds.length - 1 ? 'Döntő' : (round.name || ('Top ' + round.battles.length * 2));
      losers.forEach(function (n, i) {
        const e = { name: n, stage: stage, quali: qplace[n] };
        if (done || first === last) e.place = first + i; else e.range = first + '–' + last;
        out.push(e); placed[n] = true;
      });
    }
    rounds.forEach(function (round) { (round.battles || []).forEach(function (b) { [b.a, b.b].forEach(function (n) { if (n && placed[n] === undefined) placed[n] = false; }); }); });
  }
  const inBracket = Object.keys(placed).length;
  quali.filter(function (q) { return q.place && placed[q.name] === undefined; }).sort(function (a, b) { return a.place - b.place; })
    .forEach(function (q, i) { out.push({ place: inBracket + i + 1, name: q.name, stage: 'Kvalifikáció', quali: q.place }); });
  quali.forEach(function (q) { if (q.status === 'out' && placed[q.name] === undefined) out.push({ name: q.name, stage: 'Kvalifikáció', out: true, why: q.why }); });
  return out;
}
// F55 (0.5.1): what is happening now – for whoever follows the competition on the phone (no website).
const DC_STATES = { idle: 'következik', armed: 'rajtra kész', running: 'fut', review: 'visszanézés', voting: 'a bírók szavaznak', decided: 'eldőlt' };
function dcLive_(ev) {
  if (!ev || ev.phase === 'done') return '';
  if (ev.phase === 'bracket' && ev.bracket) {
    const cur = ev.current;
    if (!cur || !cur.battle) return '';
    let b = null, rn = '';
    (ev.bracket.rounds || []).forEach(function (r) { (r.battles || []).forEach(function (x) { if (x && x.id === cur.battle) { b = x; rn = r.name || ''; } }); });
    if (!b || !b.a || !b.b) return '';
    let s = '🔴 **Most:** ' + dcEsc_(rn) + ' · **' + dcEsc_(b.a) + '** – **' + dcEsc_(b.b) + '**' + (b.omt ? ' · One More Time' : '');
    const lead = cur.leadSide === 'a' ? b.a : (cur.leadSide === 'b' ? b.b : '');
    if (b.winner === 'a' || b.winner === 'b') s += ' · továbbjut: **' + dcEsc_(b.winner === 'a' ? b.a : b.b) + '**';
    else if ((cur.state === 'armed' || cur.state === 'running') && cur.run) s += ' · ' + cur.run + '. futás' + (lead ? ' (' + dcEsc_(lead) + ' vezet)' : '') + ': ' + DC_STATES[cur.state];
    else if (DC_STATES[cur.state]) s += ' · ' + DC_STATES[cur.state];
    return s;
  }
  const q = ev.quali || {};
  const order = Array.isArray(q.order) ? q.order : [];
  const pos = Number(q.pos) || 0;
  if (pos >= 1 && order[pos - 1]) return '🔴 **Most:** ' + dcEsc_(order[pos - 1]) + (order[pos] ? ' · **Készül:** ' + dcEsc_(order[pos]) : '');
  return '';
}
// F47 (0.5.1): the judges' agreement with the decisions, for the final message
function dcJudgesLine_(ev) {
  const js = evJudges_(ev);
  const names = Object.keys(js).sort(function (x, y) { return js[y][0] - js[x][0] || (x < y ? -1 : 1); });
  if (!names.length) return '';
  return '**Bírók** (a szavazat egyezett a döntéssel): ' + names.map(function (n) {
    return dcEsc_(n) + ' ' + js[n][1] + '/' + js[n][0] + (js[n][2] ? ' (' + js[n][2] + ' OMT)' : '');
  }).join(' · ');
}

// The competition's board: the qualifying table, the bracket, or the result (podium + places + the judges' agreement).
// Returns { kind, data, sig } – sig changes only when the picture would (the live line is text under it).
function dcEventBoard_(ev) {
  const name = String(ev.name || 'CHT verseny').slice(0, 120);
  const where = dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '');
  const day = dcHuDate_(ev.created);
  const quali = (ev.quali && ev.quali.table) || [];
  if (ev.phase === 'done') {
    const st = dcStandings_(ev);
    const entries = [];
    st.filter(function (e) { return e.place && e.place <= 3; }).sort(function (a, b) { return a.place - b.place; }).forEach(function (e) {
      entries[e.place - 1] = { name: e.name, value: e.place === 1 ? 'Győztes' : dcStageName_(e), extra: e.quali && e.stage !== 'Kvalifikáció' ? 'kvali ' + e.quali + '.' : '' };
    });
    for (let i = 0; i < 3; i++) if (!entries[i]) entries[i] = null;
    const top = entries.filter(function (e) { return e; });
    const rest = st.filter(function (e) { return !(e.place && e.place <= 3); }).slice(0, 29).map(function (e) {
      return e.out ? { name: e.name, rankText: '–', value: e.why || 'kiesett', muted: true }
        : { name: e.name, rankText: e.place ? e.place + '.' : e.range + '.', value: e.stage === 'Kvalifikáció' ? 'Kvali' : e.stage, extra: e.quali && e.stage !== 'Kvalifikáció' ? 'kvali ' + e.quali + '.' : '' };
    });
    const js = evJudges_(ev);
    const judges = Object.keys(js).sort(function (x, y) { return js[y][0] - js[x][0] || (x < y ? -1 : 1); }).map(function (n) {
      return { icon: null, text: n + ' · ' + js[n][1] + '/' + js[n][0] + (js[n][2] ? ' · ' + js[n][2] + ' OMT' : '') };
    });
    const data = { tab: 'Végeredmény', title: name, side: day, sub: where, entries: top.concat(rest),
      chipsTitle: judges.length ? 'Bírói egyezés' : '', chipsIcon: 'judge', chips: judges, footer: '' };
    return { kind: 'done', data: data, sig: dcHash_(['done', data, dcEventBracket_(ev, true)]) };
  }
  if (ev.phase === 'bracket' && ev.bracket) {
    const data = dcEventBracket_(ev, false);
    return { kind: 'bracket', data: data, sig: dcHash_(['bracket', data]) };
  }
  const ok = quali.filter(function (q) { return q.status === 'ok'; });
  const order = (ev.quali && Array.isArray(ev.quali.order)) ? ev.quali.order : [];
  const v = function (r) { return r && !r.zero && Number(r.final) > 0 ? dcNum_(r.final) : ''; };
  const rows = quali.slice(0, 40).filter(function (q) { return q.status === 'ok' || q.status === 'out'; }).map(function (q) {
    return { place: q.place, name: q.name, out: q.status === 'out', why: q.why || 'kiesett',
      best: v(q.best), bestZero: !!(q.best && q.best.zero), second: v(q.second), secondZero: !!(q.second && q.second.zero) };
  });
  const data = { tab: 'Kvalifikáció', title: name, side: day, sub: where + ' · ' + ok.length + (order.length > ok.length ? ' / ' + order.length : '') + ' pilóta',
    rows: rows, footer: '2 futás, a jobb számít · élő állás' };
  return { kind: 'quali', data: data, sig: dcHash_(['quali', data]) };
}
// the bracket's picture data (done: the final picture, no battle "now")
function dcEventBracket_(ev, done) {
  const rounds = (ev.bracket && ev.bracket.rounds) || [];
  const cur = !done && ev.current ? ev.current.battle : null;
  let curRound = '';
  const rs = rounds.map(function (r) {
    return { name: r.name || ('Top ' + (r.battles || []).length * 2), battles: (r.battles || []).map(function (b) {
      const now = !!(cur && b.id === cur && !b.winner);
      if (now) curRound = r.name || '';
      return { a: b.a || null, b: b.b || null, seedA: b.seedA || null, seedB: b.seedB || null, winner: b.winner === 'a' || b.winner === 'b' ? b.winner : null,
        omt: !!b.omt, bye: !!b.bye, current: now };
    }) };
  });
  const last = rs.length ? rs[rs.length - 1].battles[0] : null;
  const champ = last && last.winner ? (last.winner === 'a' ? last.a : last.b) : null;
  let open = '';
  if (!curRound) rounds.forEach(function (r) { if (!open && (r.battles || []).some(function (b) { return b.a && b.b && !b.winner; })) open = r.name || ''; });
  return { tab: 'Tandem', title: String(ev.name || 'CHT verseny').slice(0, 120), side: 'Top ' + (ev.bracket && ev.bracket.size || '') + ((curRound || open) && !done ? ' · ' + (curRound || open) : ''),
    sub: dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '') + ' · ' + dcHuDate_(ev.created), rounds: rs, champion: champ,
    footer: done ? '' : 'Élő állás · a mostani csata kiemelve' };
}
// the text version (no picture): the earlier embed text in a card
function dcEventText_(ev) {
  const quali = (ev.quali && ev.quali.table) || [];
  const st = dcStandings_(ev);
  const medal = ['🥇', '🥈', '🥉'];
  const name = String(ev.name || 'CHT verseny').slice(0, 120);
  const body = ['**Pálya:** ' + dcEsc_(dcTrack_(ev.track)) + (ev.layout ? ' · ' + dcEsc_(ev.layout) : '') + ' · ' + dcEsc_(dcHuDate_(ev.created)), ''];
  let status = '';
  if (ev.phase === 'done') {
    status = 'Végeredmény';
    st.filter(function (e) { return e.place && e.place <= 3; }).forEach(function (e) { body.push(medal[e.place - 1] + ' **' + dcEsc_(e.name) + '** – ' + dcEsc_(dcStageName_(e))); });
    const rest = st.filter(function (e) { return !(e.place && e.place <= 3); });
    if (rest.length) {
      body.push('', '```');
      rest.slice(0, 40).forEach(function (e) {
        const pos = e.place ? (e.place + '.') : (e.range ? e.range + '.' : '–');
        body.push((pos + '      ').slice(0, 7) + (dcPlain_(e.name) + '                         ').slice(0, 24) + ' ' + dcPlain_(e.out ? (e.why || 'kiesett') : e.stage) +
          (e.quali && e.stage !== 'Kvalifikáció' ? ' (kvali ' + e.quali + '.)' : ''));
      });
      body.push('```');
    }
    const jl = dcJudgesLine_(ev);
    if (jl) body.push('', jl);
  } else if (ev.phase === 'bracket' && ev.bracket) {
    status = 'Top ' + ev.bracket.size;
    const decided = [];
    (ev.bracket.rounds || []).forEach(function (r) {
      (r.battles || []).forEach(function (b) {
        if (b.winner && b.a && b.b) decided.push(r.name + ': **' + dcEsc_(b.winner === 'a' ? b.a : b.b) + '** › ' + dcEsc_(b.winner === 'a' ? b.b : b.a) + (b.omt ? ' (One More Time után)' : ''));
      });
    });
    if (decided.length) { body.push('**Csaták**'); decided.slice(-12).forEach(function (x) { body.push(x); }); }
    const out = st.filter(function (e) { return e.stage !== 'Kvalifikáció' && (e.place || e.range); });
    if (out.length) { body.push('', '**Kiesett**'); out.forEach(function (e) { body.push((e.place ? e.place + '.' : e.range + '.') + ' ' + dcEsc_(e.name) + ' – ' + dcEsc_(e.stage)); }); }
  } else {
    status = 'Kvalifikáció';
    body.push('```');
    quali.slice(0, 40).forEach(function (q) {
      const v = function (r) { return r ? (r.zero ? 'nullás' : dcNum_(r.final)) : '–'; };
      if (q.status === 'ok') body.push((q.place + '.     ').slice(0, 5) + (dcPlain_(q.name) + '                         ').slice(0, 24) + ' ' + (v(q.best) + '      ').slice(0, 7) + ' ' + v(q.second));
      else if (q.status === 'out') body.push('–    ' + (dcPlain_(q.name) + '                         ').slice(0, 24) + ' ' + dcPlain_(q.why || 'kiesett'));
    });
    body.push('```');
  }
  return dcCard_(ev.phase === 'done' ? DC_MINT : DC_SKY, '🏁 ' + dcEsc_(name) + ' – ' + status, body.join('\n'), ev.phase === 'done' ? 'A verseny véget ért' : 'Élő állás, frissül');
}
// the whole message. board: dcEventBoard_(ev); pictures: draw them (false: only the text line changed, the pictures stay)
function dcEventMessage_(ev, board, pictures) {
  const live = dcLive_(ev);
  const liveItem = live ? [dcText_(live)] : [];
  if (!pictures) {
    const names = board.kind === 'done' ? ['vegeredmeny.png', 'agrajz.png'] : [board.kind === 'bracket' ? 'agrajz.png' : 'kvalifikacio.png'];
    return { components: names.map(dcGallery_).concat(board.kind === 'done' ? [dcFileItem_('facebook.png')] : [], liveItem), files: [], keep: true };
  }
  let files = null;
  if (board.kind === 'done') {
    const res = dcDraw_('végeredmény', function () { return artLeaderboard_(board.data, 'vegeredmeny.png'); });
    if (res) {
      files = [res];
      const br = dcDraw_('ágrajz', function () { return artBracket_(dcEventBracket_(ev, true), 'agrajz.png'); });
      if (br) files.push(br);
      const fb = dcFacebook_(ev);
      if (fb) files.push(fb);
    }
  } else if (board.kind === 'bracket') {
    const br = dcDraw_('ágrajz', function () { return artBracket_(board.data, 'agrajz.png'); });
    if (br) files = [br];
  } else {
    const q = dcDraw_('kvalifikáció', function () { return artQuali_(board.data, 'kvalifikacio.png'); });
    if (q) files = [q];
  }
  if (!files) return { components: [dcEventText_(ev)].concat(liveItem.length ? [dcText_(live)] : []), files: [], text: true };
  const comps = [];
  files.forEach(function (f) { comps.push(f.getName() === 'facebook.png' ? dcFileItem_(f.getName()) : dcGallery_(f.getName())); });
  return { components: comps.concat(liveItem), files: files };
}
function dcEventWorth_(ev) {
  if (ev.phase === 'bracket' || ev.phase === 'done') return true;
  if (dcLive_(ev)) return true;   // F55: the qualifying has started (who drives now)
  const q = (ev.quali && ev.quali.table) || [];
  return q.filter(function (x) { return x.status === 'ok'; }).length >= 2;
}
function dcEventUpdate_(ev, force) {
  const hook = dcHook_('event');
  if (!hook || !ev || !ev.id) return 'nincs webhook';
  const key = 'dc_ev_' + String(ev.id).replace(/[^\w-]/g, '').slice(0, 40);
  const st = dcState_(key) || {};
  if (ev.discord === false) {
    if (st.id) { dcSend_(hook, 'delete', st.id); dcSetState_(key, null); return 'törölve'; }
    return 'kikapcsolva';
  }
  if (!force && !dcEventWorth_(ev)) return 'még nincs mit küldeni';
  const board = dcEventBoard_(ev);
  const live = dcLive_(ev);
  const sig = dcHash_([board.sig, live, 'v2']);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  // only the live line changed (the picture is the same): the message is edited, its pictures kept
  if (!force && st.id && st.bsig === board.sig && st.pic && dcImagesOn_()) {
    const k = dcSend_(hook, 'patch', st.id, dcEventMessage_(ev, board, false));
    if (k.code === 200) { dcSetState_(key, { id: st.id, sig: sig, at: now_(), bsig: board.sig, pic: true }); return 'szerkesztve'; }
    if (k.code !== 404 && k.code !== 400) { dcLog_('verseny', 'szerkesztés: HTTP ' + k.code, k.data); return 'hiba'; }
    if (k.code === 400) dcSend_(hook, 'delete', st.id);
    st.id = null;
  }
  const msg = dcEventMessage_(ev, board, true);
  msg.silent = !st.id;
  const id = dcPublish_(hook, st.id, msg, 'verseny');
  if (!id) return 'hiba';
  dcSetState_(key, { id: id, sig: sig, at: now_(), bsig: msg.text ? '' : board.sig, pic: !msg.text });
  return st.id === id ? 'szerkesztve' : 'elküldve';
}
function dcAfterEvent_(m) {
  if (!dcHook_('event')) return '';
  let ev;
  try { ev = JSON.parse(String(m.eventText || '')); } catch (err) { return ''; }
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(20000)) return 'foglalt';
  try {
    let ann = '';
    try { ann = dcAnnounce_(ev); } catch (err) { dcLog_('bejelentés', String(err)); }
    const r = dcEventUpdate_(ev, false);
    // 0.5.0 (F06): after a finished round of a championship: the standings
    if (ev.phase === 'done' && ev.season && ev.discord !== false) { try { dcSeasonUpdate_(ev.season); } catch (err) { dcLog_('bajnokság', String(err)); } }
    return ann ? r + ' · ' + ann : r;
  } finally { lock.releaseLock(); }
}

// Kezelés (olvasó kulccsal): ?key=…&action=discord&do=status | set&kind=top|event&url=… | test&kind=… |
// top&track=…&layout=… | event&id=… | weekly | season&name=… | announce&id=… | logo&url=… | preview&kind=top|event |
// style (&value={JSON} | &reset=1): the look of the pictures, as the bot's "Képes boardok" | demo (&notes=1): every
// kind of message once with invented data, to see what they look like
function discordAdmin_(p) {
  const what = String(p.do || 'status');
  const mask = function (u) { return u ? u.replace(/\/[\w-]+$/, '/…' + u.slice(-4)) : ''; };
  if (what === 'status') {
    const props = dcProps_().getProperties();
    return { ok: true, top: mask(dcHook_('top')), event: mask(dcHook_('event')), scope: dcTopScope_(), image: dcImagesOn_(), style: artStyle_(),
      messages: Object.keys(props).filter(function (k) { return k.indexOf('dc_') === 0; }).length };
  }
  if (what === 'set') {
    const kind = p.kind === 'event' ? 'event' : (p.kind === 'top' ? 'top' : '');
    if (!kind) return { ok: false, error: 'kind' };
    const url = String(p.url || '').trim();
    if (url && !DC_HOOK_RE.test(url)) return { ok: false, error: 'ez nem Discord webhook cím' };
    if (url) dcProps_().setProperty(kind === 'top' ? 'DISCORD_TOP' : 'DISCORD_EVENT', url);
    else dcProps_().deleteProperty(kind === 'top' ? 'DISCORD_TOP' : 'DISCORD_EVENT');
    return { ok: true, kind: kind, url: mask(url) };
  }
  if (what === 'scope') { dcProps_().setProperty('DISCORD_TOP_SCOPE', p.value === 'all' ? 'all' : 'track'); return { ok: true, scope: dcTopScope_() }; }
  if (what === 'image') { dcProps_().setProperty('DISCORD_IMAGE', p.value === '0' ? '0' : '1'); return { ok: true }; }
  if (what === 'style') {
    if (p.reset) dcProps_().deleteProperty('ART_STYLE');
    else if (p.value) {
      let o;
      try { o = JSON.parse(String(p.value)); } catch (err) { return { ok: false, error: 'JSON' }; }
      dcProps_().setProperty('ART_STYLE', JSON.stringify(artStyleClean_(Object.assign({}, artStyle_(), o))));
    }
    return { ok: true, style: artStyle_(), keys: { accent: '#RRGGBB (alap: ' + ART_STYLE_DEFAULT.accent + ')', texture: 'true / false (karbon minta)', scale: '1 / 2 / 3' } };
  }
  if (what === 'test') {
    const kind = p.kind === 'event' ? 'event' : 'top';
    const hook = dcHook_(kind);
    if (!hook) return { ok: false, error: 'nincs webhook' };
    const r = dcSend_(hook, 'post', null, { components: [dcCard_(DC_MINT, '✅ CHT Drift Judge', 'Ez a csatorna kapja ' +
      (kind === 'top' ? 'a TOP 5 listát, az új pályacsúcsokat és a heti összefoglalót.' : 'a versenyek bejelentését, élő állását, végeredményét és a bajnokság állását.'), 'Csatorna-próba')] });
    return { ok: r.code === 200, code: r.code, id: r.data && r.data.id };
  }
  if (what === 'top') {
    const lock = LockService.getDocumentLock();
    lock.waitLock(20000);
    try { return { ok: true, result: dcTopUpdate_(runTrack_(p.track) || '*', String(p.layout || ''), true) }; } finally { lock.releaseLock(); }
  }
  if (what === 'event') {
    const ev = eventLoad_(p.id);
    if (!ev) return { ok: false, error: 'nincs ilyen verseny' };
    const lock = LockService.getDocumentLock();
    lock.waitLock(20000);
    try { return { ok: true, result: dcEventUpdate_(ev, true) }; } finally { lock.releaseLock(); }
  }
  if (what === 'weekly') {
    const lock = LockService.getDocumentLock();
    lock.waitLock(20000);
    try { return { ok: true, result: p.force ? dcWeekly_(p.from ? String(p.from) : null) : dcWeeklyMaybe_() }; } finally { lock.releaseLock(); }
  }
  if (what === 'season') {
    const lock = LockService.getDocumentLock();
    lock.waitLock(20000);
    try { return { ok: true, result: dcSeasonUpdate_(String(p.name || ''), true) }; } finally { lock.releaseLock(); }
  }
  if (what === 'announce') {
    const ev = eventLoad_(p.id);
    if (!ev) return { ok: false, error: 'nincs ilyen verseny' };
    ev.announceSeq = 1e9;
    return { ok: true, result: dcAnnounce_(ev) };
  }
  if (what === 'logo') {
    const u = String(p.url || '').trim();
    if (u && !/^https:\/\/[^\s]+$/.test(u)) return { ok: false, error: 'url' };
    if (u) dcProps_().setProperty('LOGO_URL', u); else dcProps_().deleteProperty('LOGO_URL');
    return { ok: true, logo: u };
  }
  if (what === 'preview') {
    const strip = function (m) { return { components: m.components, files: (m.files || []).map(function (f) { return f.getName() + ' (' + f.getBytes().length + ' bájt)'; }) }; };
    if (p.kind === 'event') {
      const ev = eventLoad_(p.id);
      return ev ? { ok: true, message: strip(dcEventMessage_(ev, dcEventBoard_(ev), true)) } : { ok: false, error: 'nincs ilyen verseny' };
    }
    const track = runTrack_(p.track) || '*';
    return { ok: true, message: strip(dcTopMessage_(track, String(p.layout || ''), top_({ track: track, layout: String(p.layout || ''), days: 0, n: 5 }))) };
  }
  if (what === 'demo') {
    const lock = LockService.getDocumentLock();
    lock.waitLock(20000);
    try { return { ok: true, result: dcDemo_(!!p.notes) }; } finally { lock.releaseLock(); }
  }
  return { ok: false, error: 'do' };
}

// A szerkesztőből (Futtatás): minden üzenetfajta egyszer a beállított webhookokra, magyarázó kártyákkal – és a
// végrehajtási naplóban, mennyi ideig tartott (a képek rajzolása itt, az Apps Scriptben).
function mintaDiscord() {
  const t0 = Date.now();
  const r = dcDemo_(true);
  Logger.log('Minta-üzenetek: ' + r + ' · ' + Math.round((Date.now() - t0) / 100) / 10 + ' s');
  return r;
}
// a single picture, only to time the drawing (nothing is sent)
function kepIdo() {
  const D = dcDemoData_();
  const t0 = Date.now();
  const m = dcTopMessage_(D.track, D.layout, D.top);
  const t1 = Date.now();
  dcEventMessage_(D.done, dcEventBoard_(D.done), true);
  Logger.log('TOP 5 kép: ' + (t1 - t0) + ' ms (' + (m.files[0] ? m.files[0].getBytes().length : 0) + ' bájt) · végeredmény 3 képpel: ' + (Date.now() - t1) + ' ms');
}

// Every kind of message once, with invented names and numbers (do=demo): the TOP channel gets the TOP 5, a new track
// record and the weekly summary, the competition channel an announcement, the qualifying, the bracket, the result and
// the championship. notes: a short card before each, telling when it comes.
function dcDemoData_() {
  const D = { track: 'vdc_brno_2022', layout: 'Alap' };
  const run = function (name, f, car, time) { return { name: name, final: f, line: Math.round(f * 60.5) / 100, angle: Math.round(f * 19.8) / 100, style: Math.round(f * 19.7) / 100, time: time, car: car }; };
  D.top = { ok: true, drivers: 8, runs: 11, top: [run('Kovács Bence', 91.25, 'BMW E36', '2026-11-24 19:20:00'), run('Tóth Ádám', 89.60, 'Nissan S15', '2026-11-24 19:42:00'),
    run('Nagy Réka', 87.10, 'Toyota GT86', '2026-11-25 20:11:00'), run('Szabó Márk', 85.75, 'BMW E36', '2026-11-26 18:55:00'), run('Farkas Levente', 84.20, 'Mazda RX-8', '2026-11-27 21:03:00')] };
  D.top.byCar = [{ car: 'BMW E36', name: 'Kovács Bence', final: 91.25 }, { car: 'Nissan S15', name: 'Tóth Ádám', final: 89.60 }, { car: 'Toyota GT86', name: 'Nagy Réka', final: 87.10 },
    { car: 'Mazda RX-8', name: 'Farkas Levente', final: 84.20 }, { car: 'BMW E46', name: 'Horváth Gergő', final: 80.95 }];
  D.record = { e: run('Tóth Ádám', 93.40, 'Nissan S15', '2026-11-29 20:15:00'), prev: { name: 'Kovács Bence', final: 91.25 } };
  D.week = { start: '2026-11-23', end: '2026-11-29', runs: 11, drivers: 8, tracks: 2, records: 1,
    top: [{ name: 'Tóth Ádám', final: 93.40, track: D.track, car: 'Nissan S15' }, { name: 'Kovács Bence', final: 91.25, track: D.track, car: 'BMW E36' }, { name: 'Nagy Réka', final: 87.10, track: D.track, car: 'Toyota GT86' }],
    improved: { e: { name: 'Farkas Levente', final: 84.20, track: D.track }, gain: 4.35, from: 79.85 }, most: { name: 'Tóth Ádám', runs: 3 }, popular: { track: D.track, runs: 9 } };
  const Q = [['Kovács Bence', 92.10, 88.40], ['Tóth Ádám', 90.85, 0], ['Nagy Réka', 89.30, 86.75], ['Szabó Márk', 87.95, 85.10], ['Farkas Levente', 86.40, 84.90],
    ['Varga Dóra', 85.15, 83.20], ['Horváth Gergő', 83.70, 81.05], ['Kiss Patrik', 81.25, 79.80], ['Molnár Zsolt', 78.60, 76.30]];
  const r = function (f) { return f ? { final: f, zero: false } : { final: 0, zero: true }; };
  const qtable = function (k) {
    const t = Q.slice(0, k).map(function (q, i) { return { place: i + 1, name: q[0], status: 'ok', best: r(q[1]), second: r(q[2]) }; });
    if (k >= Q.length) t.push({ name: 'Balogh Tamás', status: 'out', why: 'két nullás', best: r(0), second: r(0) });
    return t;
  };
  const base = { format: 'cht-drift-event', id: 'minta-tk2', name: 'CHT Téli Kupa – 2. forduló', track: D.track, layout: 'Alap', created: '2026-12-06 19:00:00',
    discord: true, season: 'CHT Téli Kupa 2026', round: '2. forduló', director: { name: 'Németh Ákos' }, judges: ['Bíró 1', 'Bíró 2'], start: 'december 6., szombat 19:00' };
  const v = function (x, y) { return { 'Bíró 1': x, 'Bíró 2': y }; };
  const B = function (id, a, b, sa, sb, extra) { return Object.assign({ id: id, a: a, b: b, seedA: sa, seedB: sb }, extra || {}); };
  const bracket = function (done) {
    return { size: 8, rounds: [
      { name: 'Top 8', battles: [B('r1b1', 'Kovács Bence', 'Kiss Patrik', 1, 8, { winner: 'a', votes: { p1: v('a', 'a') } }),
        B('r1b2', 'Szabó Márk', 'Farkas Levente', 4, 5, { winner: 'b', omt: true, votes: { p1: v('omt', 'b'), p2: v('b', 'b') } }),
        B('r1b3', 'Tóth Ádám', 'Horváth Gergő', 2, 7, { winner: 'a', votes: { p1: v('a', 'a') } }),
        B('r1b4', 'Nagy Réka', 'Varga Dóra', 3, 6, { winner: 'a', votes: { p1: v('a', 'a') } })] },
      { name: 'Elődöntő', battles: [B('r2b1', 'Kovács Bence', 'Farkas Levente', 1, 5, { winner: 'a', votes: { p1: v('a', 'a') } }),
        B('r2b2', 'Tóth Ádám', 'Nagy Réka', 2, 3, done ? { winner: 'b', votes: { p1: v('b', 'b') } } : {})] },
      { name: 'Döntő', battles: [B('r3b1', done ? 'Kovács Bence' : null, done ? 'Nagy Réka' : null, 1, 3, done ? { winner: 'b', omt: true, votes: { p1: v('a', 'omt'), p2: v('b', 'b') } } : {})] }] };
  };
  const order = Q.map(function (q) { return q[0]; }).concat(['Balogh Tamás']);
  D.announce = Object.assign({}, base, { announceSeq: 1 });
  D.quali = Object.assign({}, base, { rev: 14, phase: 'quali', quali: { table: qtable(6), order: order, pos: 7 } });
  D.quali2 = Object.assign({}, base, { rev: 15, phase: 'quali', quali: { table: qtable(6), order: order, pos: 8 } });
  D.bracket = Object.assign({}, base, { rev: 57, phase: 'bracket', quali: { table: qtable(9) }, bracket: bracket(false), current: { battle: 'r2b2', state: 'running', run: 1, leadSide: 'a' } });
  D.done = Object.assign({}, base, { rev: 88, phase: 'done', quali: { table: qtable(9) }, bracket: bracket(true) });
  D.season = { ok: true, name: 'CHT Téli Kupa 2026', rounds: ['1. forduló', '2. forduló'], rows: [
    ['Kovács Bence', 193, 1], ['Nagy Réka', 190, 1], ['Tóth Ádám', 167, 0], ['Farkas Levente', 150, 0], ['Szabó Márk', 138, 0], ['Varga Dóra', 136, 0], ['Horváth Gergő', 134, 0],
    ['Kiss Patrik', 132, 0], ['Molnár Zsolt', 20, 0]].map(function (x, i) { return { place: i + 1, name: x[0], points: x[1], wins: x[2] }; }) };
  return D;
}
// the explaining cards of the demo (notes = true)
const DC_DEMO_NOTES = {
  top: ['TOP 5 pályánként', 'TOP csatorna. Időmérő-tábla: hely, pilóta és autó, Line / Angle / Stílus, pont, hátrány az elsőhöz. Magától frissül, ha valaki bekerül a TOP 5-be: mindig ugyanez az egy üzenet szerkesztődik (nem jön új, nem értesít). Alul azoknak az autóknak a legjobbja, amelyeké nincs a sorok között.'],
  record: ['Új pályacsúcs', 'TOP csatorna. Külön üzenet, ha megdől az 1. hely – ez értesít (a TOP-üzenet szerkesztése nem).'],
  weekly: ['Heti összefoglaló', 'TOP csatorna. Hétfő reggel 8 után az első futás küldi: az előző hét számai, ami történt, és a hét legjobb három pilótája.'],
  announce: ['Verseny-bejelentő', 'Verseny csatorna. A versenyigazgató küldi a játékból (új versenynél a „Bejelentés Discordra” pipa, később a Verseny fülön ugyanilyen nevű gomb).'],
  quali: ['Verseny – kvalifikáció', 'Verseny csatorna. Egy üzenet, ami végig frissül a versenyen. A képe a kvali-táblázat; alatta egy sor: ki megy most és ki készül – ha csak ez változik, a kép marad.'],
  bracket: ['Verseny – tábla', 'Ugyanaz az üzenet a tábla alatt: a kép az ágrajz (a mostani csata kiemelve), alatta élőben: hányadik futás, ki vezet, fut / a bírók szavaznak / továbbjut.'],
  done: ['Verseny – végeredmény', 'Ugyanaz az üzenet a végén: dobogó és helyezések, a bírói egyezés; alatta az ágrajz, és letölthető fájlként a négyzetes Facebook-kép (a játék „Facebook-kép” gombja is ezt nyitja meg).'],
  season: ['Bajnokság állása', 'Verseny csatorna. Egy forduló végeredménye után magától frissül (ugyanez az üzenet).']
};
function dcDemo_(notes) {
  const D = dcDemoData_();
  DC_DEMO_TRACKS = { vdc_brno_2022: 'VDC Brno 2022' };
  try { return dcDemoSend_(D, notes); } finally { DC_DEMO_TRACKS = null; }
}
function dcDemoSend_(D, notes) {
  const hTop = dcHook_('top'), hEv = dcHook_('event');
  if (!hTop && !hEv) return 'nincs webhook';
  const out = [];
  const send = function (hook, key, msg) {
    if (!hook) return null;
    if (notes) { dcSend_(hook, 'post', null, { components: [dcCard_(0x5865F2, DC_DEMO_NOTES[key][0], DC_DEMO_NOTES[key][1], '')], silent: true }); Utilities.sleep(700); }
    const r = dcSend_(hook, 'post', null, msg);
    out.push(key + ': ' + r.code + (r.tries > 1 ? ' (' + r.tries + '. próba)' : '') + (r.code === 200 ? '' : ' ' + (r.data ? JSON.stringify(r.data).slice(0, 160) : r.raw)));
    Utilities.sleep(900);
    return r.data && r.data.id;
  };
  if (hTop && notes) dcSend_(hTop, 'post', null, { components: [dcCard_(0x5865F2, 'CHT Drift Judge – minta-üzenetek', 'Minden, amit a program Discordra küld, egy-egy példával, kitalált nevekkel és pontokkal. A képek Assetto Corsa kinézettel: fekete karbon, fehér és piros, Barlow betű, ferde címkék, kockás zászló.', 'Minta')], silent: true });
  send(hTop, 'top', dcTopMessage_(D.track, D.layout, D.top));
  send(hTop, 'record', dcRecordMessage_(dcTrack_(D.track) + ' · ' + D.layout, D.record.e, D.record.prev));
  send(hTop, 'weekly', dcWeeklyMessage_(D.week));
  send(hEv, 'announce', dcAnnounceMessage_(D.announce));
  const qid = send(hEv, 'quali', dcEventMessage_(D.quali, dcEventBoard_(D.quali), true));
  if (qid && hEv) {   // the live line moves on: the picture stays
    const k = dcSend_(hEv, 'patch', qid, dcEventMessage_(D.quali2, dcEventBoard_(D.quali2), false));
    out.push('kvali élő sor: ' + k.code + (k.tries > 1 ? ' (' + k.tries + '. próba)' : '') + (k.code === 200 ? '' : ' ' + (k.data ? JSON.stringify(k.data).slice(0, 160) : k.raw)));
    Utilities.sleep(700);
  }
  send(hEv, 'bracket', dcEventMessage_(D.bracket, dcEventBoard_(D.bracket), true));
  send(hEv, 'done', dcEventMessage_(D.done, dcEventBoard_(D.done), true));
  send(hEv, 'season', dcSeasonMessage_(D.season));
  return out.join(' · ');
}

// 0.5.0 ---------------------------------------------------------------------------------------------------
// Pálya szép neve (F25): a futás a játék pálya-nevét is hozza (ac.getTrackName) – azonosító → név a Script
// Properties-ben (TRACK_NAMES), a Discord-üzenetek és a TOP ezt írja ki.
function trackNorm_(t) { return String(t || '').replace(/__/g, '/').trim(); }
function trackNames_() { try { return JSON.parse(dcProps_().getProperty('TRACK_NAMES') || '{}') || {}; } catch (err) { return {}; } }
function trackNameSet_(track, name) {
  track = trackNorm_(track);
  name = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
  if (!track || !name) return;
  const m = trackNames_();
  if (m[track] === name) return;
  m[track] = name;
  const keys = Object.keys(m);
  if (keys.length > 150) delete m[keys[0]];
  dcProps_().setProperty('TRACK_NAMES', JSON.stringify(m));
}
function trackName_(t) {
  const n = trackNorm_(t);
  const m = trackNames_();
  return m[n] || String(t || '').replace(/__/g, ' / ');
}

// Facebook picture (F22): the square result picture (1080 × 1080): the theme's own background (a post needs one), the
// podium, the 4th–8th place, the competition's name; with LOGO_URL (a PNG picture's https address) the logo top left.
function dcFacebookData_(ev) {
  const st = dcStandings_(ev);
  const top = [];
  st.forEach(function (e) { if (e.place && e.place <= 3) top[e.place - 1] = { name: e.name, value: e.place === 1 ? 'Győztes' : dcStageName_(e) }; });
  if (!top.filter(function (e) { return e; }).length) return null;
  return { kicker: 'Végeredmény', title: String(ev.name || 'CHT verseny'), sub: dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '') + ' · ' + dcHuDate_(ev.created),
    entries: top.filter(function (e) { return e; }), rest: st.filter(function (e) { return e.place && e.place >= 4 && e.place <= 8; }).map(function (e) { return e.place + '. ' + e.name; }) };
}
function dcLogo_() {
  const u = String(dcProps_().getProperty('LOGO_URL') || '').trim();
  if (!u) return null;
  try {
    const res = UrlFetchApp.fetch(u, { muteHttpExceptions: true, followRedirects: true });
    if (res.getResponseCode() !== 200) { dcLog_('logó', 'HTTP ' + res.getResponseCode()); return null; }
    const b = res.getBlob().getBytes();
    const u8 = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u8[i] = b[i] & 255;
    const img = artPngDecode_(u8);
    if (!img) dcLog_('logó', 'nem PNG (vagy nem 8 bites, átlapolt) kép: ' + u.slice(0, 120));
    return img;
  } catch (err) { dcLog_('logó', String(err)); return null; }
}
function dcFacebook_(ev) {
  const d = dcFacebookData_(ev);
  if (!d) return null;
  return dcDraw_('Facebook-kép', function () { d.logo = dcLogo_(); return artFacebook_(d, 'facebook.png'); });
}
// The game's "Facebook-kép" button: the picture is saved in the script's Drive folder (one file a competition, overwritten),
// readable by anyone with its address, and that address opens it in the browser.
function fbImageUrl_(id) {
  const ev = eventLoad_(id);
  if (!ev) return { ok: false, error: 'nincs ilyen verseny' };
  const d = dcFacebookData_(ev);
  if (!d) return { ok: false, error: 'még nincs végeredmény' };
  d.logo = dcLogo_();
  const png = artFacebook_(d, 'facebook.png');
  const key = 'fb_' + dcHash_(String(ev.id));
  let fid = dcProps_().getProperty(key);
  const bytes = png.getBytes();
  if (fid) {
    try {
      drive_('https://www.googleapis.com/upload/drive/v3/files/' + encodeURIComponent(fid) + '?uploadType=media&fields=id', { method: 'patch', contentType: 'image/png', payload: bytes });
    } catch (err) { fid = null; }
  }
  if (!fid) {
    const boundary = 'chtfb' + Utilities.getUuid().replace(/-/g, '');
    const meta = JSON.stringify({ name: fileName_('facebook_' + (ev.name || ev.id)) + '.png', parents: [folderId_()], mimeType: 'image/png' });
    const head = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n--' + boundary + '\r\nContent-Type: image/png\r\n\r\n').getBytes();
    const tail = Utilities.newBlob('\r\n--' + boundary + '--').getBytes();
    const res = drive_('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: head.concat(bytes, tail) });
    fid = JSON.parse(res.getContentText()).id;
    drive_('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fid) + '/permissions', { method: 'post', contentType: 'application/json', payload: JSON.stringify({ role: 'reader', type: 'anyone' }) });
    dcProps_().setProperty(key, fid);
  }
  return { ok: true, url: 'https://drive.google.com/uc?export=view&id=' + encodeURIComponent(fid) };
}

// Announcement (F24): the director's button (ev.announceSeq grows) → a card on the competition channel (news).
function dcAnnounceMessage_(ev) {
  const where = dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '');
  const size = ev.bracket && ev.bracket.size ? 'Top ' + ev.bracket.size : 'Top 32 / 16 / 8';
  const items = [{ icon: 'stopwatch', label: 'Kvalifikáció', value: '2 futás, a jobb számít' }, { icon: 'swords', label: 'Tandem tábla', value: 'Utána ' + size },
    { icon: 'judge', label: 'Versenyigazgató', value: String(ev.director && ev.director.name || '?') }];
  const png = dcDraw_('bejelentés', function () {
    return artCard_({ variant: 'announce', tab: 'Új verseny', title: where, name: String(ev.name || 'CHT verseny'),
      start: ev.start ? String(ev.start).slice(0, 60) : '', season: ev.season ? String(ev.season) + (ev.round ? ' · ' + ev.round : '') : '',
      items: items, note: ev.note ? String(ev.note).slice(0, 160) : '', footer: 'Az állás ebben a csatornában frissül' }, 'bejelento.png');
  });
  if (png) return { components: [dcGallery_(png.getName())], files: [png] };
  const t = ['**Pálya:** ' + dcEsc_(where)];
  if (ev.start) t.push('**Kezdés:** ' + dcEsc_(String(ev.start).slice(0, 60)));
  if (ev.season) t.push('**Bajnokság:** ' + dcEsc_(ev.season) + (ev.round ? ' · ' + dcEsc_(ev.round) : ''));
  t.push('**Versenyigazgató:** ' + dcEsc_(ev.director && ev.director.name || '?'), '', 'Kvalifikáció: 2 futás, a jobb számít · utána ' + size + ' tandem tábla.');
  if (ev.note) t.push(String(ev.note).slice(0, 300).replace(/([\\*_~`|>#\[\]()])/g, '\\$1'));
  return { components: [dcCard_(DC_SKY, '📣 ' + dcEsc_(String(ev.name || 'CHT verseny')), t.join('\n'), 'Az állás ebben a csatornában frissül')], files: [] };
}
function dcAnnounce_(ev) {
  const hook = dcHook_('event');
  if (!hook || !ev || !ev.id || ev.discord === false) return '';
  const seq = Number(ev.announceSeq || 0);
  if (!(seq > 0)) return '';
  const key = 'dc_ann_' + String(ev.id).replace(/[^\w-]/g, '').slice(0, 40);
  const st = dcState_(key) || {};
  if (st.seq !== undefined && Number(st.seq) >= seq) return '';
  const r = dcSend_(hook, 'post', null, dcAnnounceMessage_(ev));
  if (r.code !== 200) { dcLog_('bejelentés', 'HTTP ' + r.code, r.data); return 'bejelentés: hiba'; }
  dcSetState_(key, { seq: seq === 1e9 ? (Number(st.seq) || 0) + 1 : seq, at: now_() });
  return 'bejelentve';
}

// Weekly summary (F26): Monday after 8 the first run sends it (no timer: no new permission), to the TOP channel – the
// bot's weekly summary board: number tiles, what happened (only what did), the week's best three.
function dayStr_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }
function mondayOf_(d) {
  const wd = Number(Utilities.formatDate(d, TZ, 'u')) || 1;   // 1 = hétfő … 7 = vasárnap
  return dayStr_(new Date(d.getTime() - (wd - 1) * 86400000));
}
function dcWeeklyMaybe_() {
  if (!dcHook_('top')) return 'nincs webhook';
  const now = new Date();
  const thisMonday = mondayOf_(now);
  const done = String(dcProps_().getProperty('dc_week') || '');
  if (done === thisMonday) return 'már elment';
  if (!done) { dcProps_().setProperty('dc_week', thisMonday); return 'első hét: megjegyezve'; }
  const wd = Number(Utilities.formatDate(now, TZ, 'u')) || 1, hh = Number(Utilities.formatDate(now, TZ, 'HH')) || 0;
  if (wd === 1 && hh < 8) return 'hétfő 8 előtt';
  dcProps_().setProperty('dc_week', thisMonday);
  return dcWeekly_(dayStr_(new Date(new Date(thisMonday + 'T12:00:00').getTime() - 7 * 86400000)));
}
// the week's numbers from the Futások sheet (from: Monday, yyyy-MM-dd)
function dcWeekData_(start) {
  const end = dayStr_(new Date(new Date(start + 'T12:00:00').getTime() + 7 * 86400000));
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  const a = last >= 2 ? sh.getRange(2, 1, last - 1, 14).getValues() : [];
  const b = last >= 2 ? sh.getRange(2, 26, last - 1, 2).getValues() : [];
  const week = [], before = {}, beforeTrack = {}, drivers = {}, perDriver = {}, perTrack = {};
  let runs = 0;
  for (let i = 0; i < a.length; i++) {
    const r = a[i];
    if (clean_(r[2]) !== 'futás' || clean_(b[i][1]) !== '') continue;
    const mode = clean_(r[8]);
    if (mode !== 'online' && mode !== 'app') continue;
    const at = r[0] instanceof Date ? r[0] : new Date(r[0]);
    const day = dayStr_(at);
    const name = clean_(r[3]).trim();
    if (!name) continue;
    const fin = Number(r[9]);
    const ok = clean_(r[13]) !== 'igen' && fin > 0;
    const tk = clean_(r[5]) + '|' + clean_(r[6]).trim();
    const k = name + '|' + tk;
    if (day < start) {
      if (ok && (!(k in before) || fin > before[k])) before[k] = fin;
      if (ok && (!(tk in beforeTrack) || fin > beforeTrack[tk])) beforeTrack[tk] = fin;
      continue;
    }
    if (day >= end) continue;
    runs++;
    drivers[name] = true;
    perDriver[name] = (perDriver[name] || 0) + 1;
    perTrack[clean_(r[5])] = (perTrack[clean_(r[5])] || 0) + 1;
    if (ok) week.push({ name: name, final: fin, track: clean_(r[5]), layout: clean_(r[6]).trim(), car: clean_(r[4]), k: k, tk: tk });
  }
  week.sort(function (x, y) { return y.final - x.final; });
  const best = {}, trackBest = {};
  week.forEach(function (e) {
    if (!(e.k in best) || e.final > best[e.k].final) best[e.k] = e;
    if (!(e.tk in trackBest) || e.final > trackBest[e.tk]) trackBest[e.tk] = e.final;
  });
  let improved = null;
  Object.keys(best).forEach(function (k) {
    if (!(k in before)) return;
    const gain = best[k].final - before[k];
    if (gain > 0 && (!improved || gain > improved.gain)) improved = { e: best[k], gain: gain, from: before[k] };
  });
  const records = Object.keys(trackBest).filter(function (tk) { return tk in beforeTrack && trackBest[tk] > beforeTrack[tk]; }).length;
  const seen = {}, top = [];
  week.forEach(function (e) { if (top.length < 3 && !seen[e.name]) { seen[e.name] = true; top.push(e); } });
  const most = Object.keys(perDriver).sort(function (x, y) { return perDriver[y] - perDriver[x] || (x < y ? -1 : 1); })[0];
  const popular = Object.keys(perTrack).sort(function (x, y) { return perTrack[y] - perTrack[x] || (x < y ? -1 : 1); })[0];
  return { start: start, end: dayStr_(new Date(new Date(end + 'T12:00:00').getTime() - 86400000)), runs: runs, drivers: Object.keys(drivers).length,
    tracks: Object.keys(perTrack).length, records: records, top: top, improved: improved,
    most: most ? { name: most, runs: perDriver[most] } : null, popular: popular ? { track: popular, runs: perTrack[popular] } : null };
}
function dcWeeklyMessage_(w) {
  const side = dcHuDate_(w.start) + ' – ' + dcHuDate_(w.end);
  const facts = [];
  if (w.improved) facts.push({ icon: 'chart', value: w.improved.e.name, label: 'javult a legtöbbet', sub: '+' + dcNum_(w.improved.gain) + ' pont · ' + dcNum_(w.improved.from) + ' → ' + dcNum_(w.improved.e.final) + ' · ' + dcTrack_(w.improved.e.track) });
  if (w.most && w.most.runs > 1) facts.push({ icon: 'fire', value: w.most.name, label: 'ment a legtöbbet', sub: w.most.runs + ' futás' });
  if (w.popular && w.tracks > 1) facts.push({ icon: 'flag', value: dcTrack_(w.popular.track), label: 'volt a legnépszerűbb', sub: w.popular.runs + ' futás' });
  const kpis = [{ value: String(w.runs), label: 'futás' }, { value: String(w.drivers), label: 'pilóta' }, { value: String(w.tracks), label: 'pálya' }, { value: String(w.records), label: 'új pályacsúcs' }];
  const entries = w.top.map(function (e) { return { name: e.name, value: dcNum_(e.final), extra: e.car || dcTrack_(e.track) }; });
  const png = dcDraw_('heti', function () {
    return artStats_({ tab: 'Heti összefoglaló', title: side, kpis: kpis, facts: facts,
      lists: [{ title: 'A hét legjobbjai', icon: 'trophy', entries: entries, empty: 'Ezen a héten nem volt értékelhető futás.' }],
      footer: 'A pilóták saját gépének eredményei, nullás nélkül' }, 'heti.png');
  });
  if (png) return { components: [dcGallery_(png.getName())], files: [png] };
  const medal = ['🥇', '🥈', '🥉'];
  const lines = ['**' + w.runs + '** futás · **' + w.drivers + '** pilóta · **' + w.tracks + '** pálya · **' + w.records + '** új pályacsúcs', ''];
  w.top.forEach(function (e, i) {
    lines.push(medal[i] + ' **' + dcEsc_(e.name) + '** – ' + dcNum_(e.final) + ' pont · ' + dcEsc_(dcTrack_(e.track)) + (e.layout ? ' / ' + dcEsc_(e.layout) : '') + (e.car ? ' · ' + dcEsc_(e.car) : ''));
  });
  if (w.improved) lines.push('', '📈 **A hét javulása:** ' + dcEsc_(w.improved.e.name) + ' +' + dcNum_(w.improved.gain) + ' pont (' + dcNum_(w.improved.from) + ' → ' + dcNum_(w.improved.e.final) + ', ' + dcEsc_(dcTrack_(w.improved.e.track)) + ')');
  return { components: [dcCard_(0x5865F2, '📅 A hét összefoglalója – ' + side, lines.join('\n'), 'A pilóták saját gépének eredményei, nullás nélkül')], files: [] };
}
// from: the week's Monday (yyyy-MM-dd); null = the last week
function dcWeekly_(from) {
  const hook = dcHook_('top');
  if (!hook) return 'nincs webhook';
  const start = from || dayStr_(new Date(new Date(mondayOf_(new Date()) + 'T12:00:00').getTime() - 7 * 86400000));
  const w = dcWeekData_(start);
  if (!w.runs) return 'üres hét';
  const r = dcSend_(hook, 'post', null, dcWeeklyMessage_(w));
  if (r.code !== 200) { dcLog_('heti', 'HTTP ' + r.code, r.data); return 'hiba'; }
  return 'elküldve (' + start + ')';
}

// Bajnokság (F06): az azonos nevű, befejezett versenyek pontjai (helyezés + kvali-bónusz) összeadva.
function seasonKey_(name) { return 'season_' + dcHash_(String(name || '')); }
function seasonPoints_(st, quali) {
  const pts = {}, place = {};
  st.forEach(function (e) {
    if (e.out || !e.place) return;
    pts[e.name] = e.stage === 'Kvalifikáció' ? SEASON_QUALI_ONLY : (SEASON_POINTS[e.place - 1] || SEASON_QUALI_ONLY);
    place[e.name] = e.place;
  });
  (quali || []).forEach(function (q) {
    if (q.status === 'ok' && q.place && SEASON_QUALI_BONUS[q.place - 1] && pts[q.name] !== undefined) pts[q.name] += SEASON_QUALI_BONUS[q.place - 1];
  });
  return { pts: pts, place: place };
}
function season_(name) {
  name = String(name || '').trim().slice(0, 80);
  if (!name) return { ok: false, error: 'name' };
  const cache = CacheService.getScriptCache();
  const hit = cache.get(seasonKey_(name));
  if (hit) { try { return JSON.parse(hit); } catch (err) { /* újraszámolja */ } }
  const sh = sheet_('Versenyek');
  const last = sh.getLastRow();
  const H = SHEETS['Versenyek'];
  const rows = last >= 2 ? sh.getRange(2, 1, last - 1, H.length).getValues() : [];
  const sum = {}, rounds = [];
  rows.forEach(function (r) {
    if (clean_(r[H.indexOf('Bajnokság')]).trim() !== name || clean_(r[4]) !== 'done') return;
    const id = clean_(r[1]);
    let ev = null;
    try { ev = eventLoad_(id); } catch (err) { ev = null; }
    if (!ev) return;
    rounds.push(String(ev.round || ev.name || id));
    const sp = seasonPoints_(dcStandings_(ev), (ev.quali && ev.quali.table) || []);
    Object.keys(sp.pts).forEach(function (n) {
      const s = sum[n] || (sum[n] = { name: n, points: 0, rounds: 0, wins: 0, bestPlace: 999 });
      s.points += sp.pts[n];
      s.rounds++;
      if (sp.place[n] === 1) s.wins++;
      if (sp.place[n] && sp.place[n] < s.bestPlace) s.bestPlace = sp.place[n];
    });
  });
  const list = Object.keys(sum).map(function (k) { return sum[k]; });
  list.sort(function (x, y) { return y.points - x.points || y.wins - x.wins || x.bestPlace - y.bestPlace || (x.name < y.name ? -1 : 1); });
  list.forEach(function (e, i) { e.place = i + 1; if (e.bestPlace === 999) e.bestPlace = null; });
  const res = { ok: true, name: name, rounds: rounds, rows: list.slice(0, 64), updated: now_() };
  try { cache.put(seasonKey_(name), JSON.stringify(res), 600); } catch (err) { /* nem baj */ }
  return res;
}
function dcSeasonMessage_(s) {
  const rows = s.rows.slice(0, 32);
  const footer = 'Pontok: 1. 100 · 2. 88 · 3. 81 · 4. 75 · 5–8. 69–66 · 9–16. 50–43 · 17–32. 32–17 · csak kvali 10 · kvali 1–3. +3/+2/+1';
  const png = dcDraw_('bajnokság', function () {
    return artLeaderboard_({ mode: 'standings', tab: 'Bajnokság', title: s.name, side: s.rounds.length + ' forduló', sub: 'Bajnoki állás · ' + s.rounds.join(', '),
      entries: rows.map(function (e) { return { name: e.name, value: String(e.points), unit: 'pont', extra: e.wins ? e.wins + ' győzelem' : '' }; }),
      footer: footer }, 'bajnoksag.png');
  });
  if (png) return { components: [dcGallery_(png.getName())], files: [png], silent: true };
  const body = ['```'];
  rows.forEach(function (e) {
    body.push((e.place + '.     ').slice(0, 5) + (dcPlain_(e.name) + '                         ').slice(0, 24) + ' ' + (String(e.points) + ' pont     ').slice(0, 10) + (e.wins ? ' ' + e.wins + ' győzelem' : ''));
  });
  body.push('```');
  return { components: [dcCard_(DC_GOLD, '🏆 ' + dcEsc_(s.name) + ' – állás', s.rounds.length + ' forduló: ' + s.rounds.map(dcEsc_).join(', ') + '\n' + body.join('\n'), footer)], files: [], silent: true };
}
function dcSeasonUpdate_(name, force) {
  const hook = dcHook_('event');
  if (!hook || !name) return 'nincs webhook';
  try { CacheService.getScriptCache().remove(seasonKey_(name)); } catch (err) { /* nem baj */ }
  const s = season_(name);
  if (!s.ok || !s.rows.length) return 'nincs még befejezett forduló';
  const key = 'dc_season_' + dcHash_(name);
  const st = dcState_(key) || {};
  const sig = dcHash_([s.rounds, s.rows.slice(0, 32).map(function (e) { return [e.name, e.points, e.wins]; }), 'v2']);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  const id = dcPublish_(hook, st.id, dcSeasonMessage_(s), 'bajnokság');
  if (!id) return 'hiba';
  dcSetState_(key, { id: id, sig: sig, at: now_() });
  return st.id === id ? 'szerkesztve' : 'elküldve';
}

// A pálya TOP 1 futásának nyomvonala (F32, a játék „Összevetés grafikonon” része): 1 méterenként [x, y, z, szög, km/h].
function bestTrace_(p) {
  const track = runTrack_(p.track);
  if (!track) return { ok: false, error: 'track' };
  const layout = String(p.layout || '').trim().slice(0, 80);
  const cache = CacheService.getScriptCache();
  const key = 'bt_' + dcHash_([track, layout]);
  const hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (err) { /* újra */ } }
  const res = topCompute_(track, layout, 0, '');
  const e = res.top[0];
  if (!e) return { ok: false, error: 'még nincs futás ezen a pályán' };
  if (!e.file) return { ok: false, error: 'a legjobb futásnak nincs felvétele' };
  const f = loadFile_(e.file);
  const r = (f && f.record && f.record.result) || (f && f.result) || null;
  const trace = r && r.trace;
  if (!trace || !trace.length) return { ok: false, error: 'a felvételben nincs nyomvonal' };
  const pts = [];
  let lx = null, lz = null, acc = 1e9;
  trace.forEach(function (t) {
    const x = Number(t[0]), z = Number(t[1]);
    if (!isFinite(x) || !isFinite(z)) return;
    if (lx !== null) acc += Math.sqrt((x - lx) * (x - lx) + (z - lz) * (z - lz));
    lx = x; lz = z;
    if (acc >= 1) { acc = 0; pts.push([x, Number(t[6]) || 0, z, Number(t[2]) || 0, Number(t[3]) || 0]); }
  });
  const out = { ok: true, name: e.name, final: e.final, time: e.time, car: e.car, pts: pts.slice(0, 3000) };
  try { cache.put(key, JSON.stringify(out), 600); } catch (err) { /* túl nagy: nem baj */ }
  return out;
}

// 0.5.1: no website (F28 removed) – the same data as JSON for the game (pilot card, head-to-head, judges).
// The battles and the judges' votes of a competition are kept in the Versenyek sheet (Csaták, Bírók), so
// these need no file; an event saved before 0.5.1 is filled in from its file the first time (a few per call).
const EV_BACKFILL = 6;
function evBattles_(ev) {
  const out = [];
  ((ev && ev.bracket && ev.bracket.rounds) || []).forEach(function (r) {
    (r.battles || []).forEach(function (b) {
      if (b && b.a && b.b && (b.winner === 'a' || b.winner === 'b')) out.push([String(r.name || ''), String(b.a), String(b.b), b.winner === 'a' ? 1 : 2, b.omt ? 1 : 0]);
    });
  });
  return out;
}
// F47: per judge [votes, agreed with the decision, One More Time votes] (the first pair of a battle that went to
// One More Time agrees with 'omt'; the deciding pair with the winner)
function evJudges_(ev) {
  const by = {};
  ((ev && ev.bracket && ev.bracket.rounds) || []).forEach(function (r) {
    (r.battles || []).forEach(function (b) {
      if (!b || !b.a || !b.b || !b.votes || typeof b.votes !== 'object') return;
      [1, 2].forEach(function (p) {
        const votes = b.votes['p' + p];
        let outcome = null;
        if (p === 1 && b.omt) outcome = 'omt';
        else if ((p === 2 || !b.omt) && (b.winner === 'a' || b.winner === 'b')) outcome = b.winner;
        if (!votes || typeof votes !== 'object' || !outcome) return;
        Object.keys(votes).forEach(function (j) {
          const s = by[j] || (by[j] = [0, 0, 0]);
          s[0]++;
          if (votes[j] === outcome) s[1]++;
          if (votes[j] === 'omt') s[2]++;
        });
      });
    });
  });
  return by;
}
function evRows_() {
  const sh = sheet_('Versenyek');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const H = SHEETS['Versenyek'];
  const vals = sh.getRange(2, 1, last - 1, H.length).getValues();
  const cB = H.indexOf('Csaták'), cJ = H.indexOf('Bírók');
  let filled = 0;
  return vals.map(function (r, i) {
    const e = { id: clean_(r[1]), name: clean_(r[2]), phase: clean_(r[4]), track: clean_(r[5]), layout: clean_(r[6]),
      updated: r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') : clean_(r[0]).slice(0, 10),
      season: clean_(r[H.indexOf('Bajnokság')]), round: clean_(r[H.indexOf('Forduló')]), podium: clean_(r[H.indexOf('Dobogó')]) };
    let bt = clean_(r[cB]), jt = clean_(r[cJ]);
    if (bt === '' && (e.phase === 'bracket' || e.phase === 'done') && filled < EV_BACKFILL) {
      filled++;
      try {
        const ev = loadFile_(clean_(r[11]));
        if (ev) {
          bt = JSON.stringify(evBattles_(ev));
          jt = JSON.stringify(evJudges_(ev));
          sh.getRange(i + 2, cB + 1, 1, 2).setValues([[txt_(bt, JSON_CELL), txt_(jt, JSON_CELL)]]);
        }
      } catch (err) { /* next time */ }
    }
    try { e.battles = bt ? JSON.parse(bt) : []; } catch (err) { e.battles = []; }
    try { e.judges = jt ? JSON.parse(jt) : {}; } catch (err) { e.judges = {}; }
    return e;
  }).reverse();
}
function podiumPlace_(podium, name) {
  const parts = String(podium || '').split(' · ');
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].match(/^(\d+)\. (.+)$/);
    if (m && m[2] === name) return Number(m[1]);
  }
  return 0;
}
const PILOT_DAYS = 40;    // days with runs per track in the progress graph (F46)
// ?action=pilot&name=… – the pilot card (F46, F49): runs, best per track with the daily best (progress),
// podiums, battles and the record against each opponent. Only the pilot's own PC's results, like the TOP list.
function pilot_(p) {
  const name = String(p.name || '').trim().slice(0, 80);
  if (!name) return { ok: false, error: 'name' };
  const cache = CacheService.getScriptCache();
  const ck = 'pilot_' + dcHash_(name);
  try { const c = cache.get(ck); if (c && !p.fresh) return JSON.parse(c); } catch (err) { /* nem fontos */ }
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  const a = last >= 2 ? sh.getRange(2, 1, last - 1, 14).getValues() : [];
  const b = last >= 2 ? sh.getRange(2, 27, last - 1, 1).getValues() : [];
  const tracks = {};
  let runs = 0, zeros = 0;
  for (let i = 0; i < a.length; i++) {
    const r = a[i];
    if (clean_(r[2]) !== 'futás' || clean_(b[i][0]) !== '' || clean_(r[3]).trim() !== name) continue;
    runs++;
    const track = clean_(r[5]), layout = clean_(r[6]).trim();
    const k = track + '|' + layout;
    const t = tracks[k] || (tracks[k] = { track: track, layout: layout, name: dcTrack_(track), runs: 0, zeros: 0, best: null, days: {} });
    const day = r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd') : clean_(r[0]).slice(0, 10);
    const d = t.days[day] || (t.days[day] = { day: day, best: 0, runs: 0, zeros: 0 });
    t.runs++; d.runs++;
    const fin = Number(r[9]);
    if (clean_(r[13]) === 'igen' || !(fin > 0)) { zeros++; t.zeros++; d.zeros++; continue; }
    d.best = Math.max(d.best, Math.round(fin * 100) / 100);
    if (!t.best || fin > t.best.final) t.best = { final: Math.round(fin * 100) / 100, line: Number(r[10]) || 0, angle: Number(r[11]) || 0, style: Number(r[12]) || 0, car: clean_(r[4]), time: clean_(r[1]) || day };
  }
  const list = Object.keys(tracks).map(function (k) {
    const t = tracks[k];
    t.days = Object.keys(t.days).sort().map(function (d) { return t.days[d]; }).slice(-PILOT_DAYS);
    return t;
  }).sort(function (x, y) { return y.runs - x.runs; }).slice(0, 8);
  const opp = {}, recent = [], podiums = [];
  let wins = 0, losses = 0;
  evRows_().forEach(function (e) {
    (e.battles || []).forEach(function (bt) {
      const side = bt[1] === name ? 1 : (bt[2] === name ? 2 : 0);
      if (!side) return;
      const other = side === 1 ? bt[2] : bt[1];
      const won = bt[3] === side;
      if (won) wins++; else losses++;
      const o = opp[other] || (opp[other] = { name: other, w: 0, l: 0 });
      if (won) o.w++; else o.l++;
      if (recent.length < 20) recent.push({ id: e.id, event: e.name, date: e.updated, round: bt[0], opp: other, won: won, omt: bt[4] === 1 });
    });
    const place = e.phase === 'done' ? podiumPlace_(e.podium, name) : 0;
    if (place) podiums.push({ event: e.name, date: e.updated, place: place, season: e.season });
  });
  const h2h = Object.keys(opp).map(function (k) { return opp[k]; }).sort(function (x, y) { return (y.w + y.l) - (x.w + x.l) || (y.w - x.w); }).slice(0, 12);
  const out = { ok: true, name: name, runs: runs, zeros: zeros, tracks: list, wins: wins, losses: losses, h2h: h2h, battles: recent, podiums: podiums.slice(0, 20), updated: now_() };
  try { cache.put(ck, JSON.stringify(out), 120); } catch (err) { /* túl nagy: nem baj */ }
  return out;
}
// ?action=h2h&a=…&b=… – the two pilots' battles against each other (F49), newest first
function h2h_(p) {
  const A = String(p.a || '').trim().slice(0, 80), B = String(p.b || '').trim().slice(0, 80);
  if (!A || !B) return { ok: false, error: 'name' };
  const out = { ok: true, a: A, b: B, wa: 0, wb: 0, list: [] };
  evRows_().forEach(function (e) {
    (e.battles || []).forEach(function (bt) {
      const ab = bt[1] === A && bt[2] === B, ba = bt[1] === B && bt[2] === A;
      if (!ab && !ba) return;
      const winner = bt[3] === 1 ? bt[1] : bt[2];
      if (winner === A) out.wa++; else out.wb++;
      out.list.push({ id: e.id, event: e.name, date: e.updated, round: bt[0], winner: winner, omt: bt[4] === 1 });
    });
  });
  return out;
}
// ?action=judges – every competition's votes per judge (F47)
function judges_() {
  const by = {};
  evRows_().forEach(function (e) {
    Object.keys(e.judges || {}).forEach(function (j) {
      const v = e.judges[j];
      const s = by[j] || (by[j] = { name: j, votes: 0, agree: 0, omt: 0, events: 0 });
      s.votes += Number(v[0]) || 0; s.agree += Number(v[1]) || 0; s.omt += Number(v[2]) || 0; s.events++;
    });
  });
  const list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (x, y) { return y.votes - x.votes || (x.name < y.name ? -1 : 1); });
  return { ok: true, judges: list };
}
// ?action=layoutversions&track=…&name=… – the earlier versions of a shared layout (F52), newest first
function layoutVersions_(p) {
  const track = trackKey_(p.track);
  const name = String(p.name || '');
  if (!track || !name) return { ok: false, error: 'track' };
  const sh = sheet_('Pályatervek');
  const last = sh.getLastRow();
  if (last < 2) return { ok: true, versions: [] };
  const meta = sh.getRange(2, 1, last - 1, 9).getValues();
  const out = [];
  for (let i = meta.length - 1; i >= 0 && out.length < 10; i--) {
    const r = meta[i];
    if (String(r[1]) !== track || String(r[2]) !== name || String(r[6]) === 'törölve') continue;
    const parts = Number(r[8]);
    if (!parts) continue;
    const gz = sh.getRange(i + 2, 11, 1, parts).getValues()[0].join('');
    let text = '';
    try { text = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(gz), 'application/x-gzip')).getDataAsString('UTF-8'); } catch (err) { continue; }
    out.push({ time: r[0] instanceof Date ? Utilities.formatDate(r[0], TZ, 'yyyy-MM-dd HH:mm:ss') : String(r[0]), author: String(r[3]), version: String(r[4]), text: text });
  }
  return { ok: true, versions: out };
}

// Néző gépe – pilóta gépe (0.4.3, D51): ugyanarra a futásra a két mérés, zónánkénti eltéréssel.
function pairs_(p) {
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  if (last < 2) return { ok: true, pairs: [] };
  const n = Math.min(last - 1, Math.max(50, Math.min(3000, Number(p.limit) || 1500)));
  const rows = sh.getRange(last - n + 1, 1, n, SHEETS['Futások'].length).getValues();
  const H = SHEETS['Futások'];
  const col = function (name) { return H.indexOf(name); };
  const since = p.since ? new Date(String(p.since)).getTime() : 0;
  const recs = rows.map(function (r) {
    let j = null;
    try { j = JSON.parse(clean_(r[col('Eredmény (JSON, rövidítve)')]) || 'null'); } catch (err) { j = null; }
    return { at: r[0] instanceof Date ? r[0].getTime() : new Date(r[0]).getTime(), tag: clean_(r[col('Típus')]), driver: clean_(r[col('Pilóta')]),
      track: clean_(r[col('Pálya')]), final: Number(r[col('Pont')]), line: Number(r[col('Line')]), angle: Number(r[col('Angle')]),
      style: Number(r[col('Stílus')]), zero: clean_(r[col('Nullás')]) === 'igen', judge: clean_(r[col('Bírálta (néző gépe)')]),
      id: clean_(r[col('Futás ID')]), version: clean_(r[col('Verzió')]), res: j };
  }).filter(function (x) { return x.at >= since && (!p.track || x.track === String(p.track)); });
  const own = recs.filter(function (x) { return x.tag === 'futás'; });
  const out = [];
  recs.filter(function (x) { return x.tag === 'futás (néző gépén)'; }).forEach(function (s) {
    let best = null, bd = 1e12;
    own.forEach(function (o) { if (o.driver !== s.driver) return; const d = Math.abs(o.at - s.at); if (d < bd) { bd = d; best = o; } });
    if (!best || bd > 60000) return;
    const zones = [];
    const za = best.res && best.res.zones || [], zb = s.res && s.res.zones || [];
    za.forEach(function (a, i) {
      const b = zb[i];
      if (!b) return;
      const d = Number(b.points) - Number(a.points);
      if (Math.abs(d) >= 0.3) zones.push({ zone: a.type + (i + 1), d: Math.round(d * 100) / 100, line: [a.line, b.line], depth: [a.depth, b.depth] });
    });
    out.push({ at: Utilities.formatDate(new Date(s.at), TZ, 'yyyy-MM-dd HH:mm:ss'), driver: s.driver, judge: s.judge, version: s.version,
      pilot: [best.final, best.line, best.angle, best.style, best.zero], spectator: [s.final, s.line, s.angle, s.style, s.zero],
      d: Math.round((s.final - best.final) * 100) / 100, zones: zones, pilotRun: best.id, spectatorRun: s.id });
  });
  const ok = out.filter(function (x) { return !x.pilot[4] && !x.spectator[4]; });
  const mean = ok.length ? ok.reduce(function (a, x) { return a + Math.abs(x.d); }, 0) / ok.length : 0;
  return { ok: true, n: out.length, meanAbs: Math.round(mean * 100) / 100, pairs: out };
}

// Olvasás --------------------------------------------------------------------------------------------
function rows_(name, limit) {
  const sh = sheet_(name);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const n = Math.min(limit, last - 1);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const vals = sh.getRange(last - n + 1, 1, n, head.length).getValues();
  return vals.reverse().map(function (r) { const o = {}; head.forEach(function (h, i) { if (h) o[h] = r[i]; }); return o; });
}

function telemetry_(runId, driver, judge) {
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  if (last >= 2) {
    const head = SHEETS['Futások'];
    const idCol = head.indexOf('Futás ID') + 1, fileCol = head.indexOf('Felvétel fájl') + 1;
    const drCol = head.indexOf('Pilóta') + 1, jCol = head.indexOf('Bírálta (néző gépe)') + 1;
    const ids = sh.getRange(2, idCol, last - 1, 1).getValues();
    // (0.4.3: before it two PCs started in the same second got the same run IDs – driver / judge tell them apart)
    const drs = driver ? sh.getRange(2, drCol, last - 1, 1).getValues() : null;
    const js = judge !== undefined && judge !== null ? sh.getRange(2, jCol, last - 1, 1).getValues() : null;
    for (let i = ids.length - 1; i >= 0; i--) {
      if (drs && clean_(drs[i][0]) !== String(driver)) continue;
      if (js && clean_(js[i][0]) !== String(judge)) continue;
      if (String(ids[i][0]) === String(runId)) {
        const fid = String(sh.getRange(i + 2, fileCol).getValue());
        if (fid) return loadFile_(fid).record;
      }
    }
  }
  // a régi táblázat futásai
  if (OLD_URL && READ_KEY) {
    const res = UrlFetchApp.fetch(OLD_URL + '?key=' + encodeURIComponent(READ_KEY) + '&action=telemetry&run=' + encodeURIComponent(runId), { muteHttpExceptions: true });
    const d = JSON.parse(res.getContentText());
    if (d && d.ok) return d.record;
  }
  return null;
}

function stats_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = { sheets: {}, cells: 0 };
  ss.getSheets().forEach(function (sh) {
    const n = sh.getMaxRows() * sh.getMaxColumns();
    out.sheets[sh.getName()] = { rows: sh.getLastRow() - 1, cells: n };
    out.cells += n;
  });
  return out;
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  // nyilvános: ezt kéri le minden gép (kulcs nélkül)
  if (p.action === 'layouts') {
    try { return out_({ ok: true, track: trackKey_(p.track), layouts: layouts_(p.track) }); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'roles') {
    try { return out_({ ok: true, roles: roles_() }); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'events') {
    try { return out_({ ok: true, events: events_(p.track) }); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'event') {
    try {
      const ev = eventLoad_(p.id);
      return out_(ev ? { ok: true, event: ev } : { ok: false, error: 'nincs ilyen verseny' });
    } catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'top') {
    try { return out_(top_(p)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  // 0.5.0
  if (p.action === 'season') {
    try { return out_(season_(String(p.name || ''))); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'besttrace') {
    try { return out_(bestTrace_(p)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'fbimage') {
    try { return out_(fbImageUrl_(p.id)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  // 0.5.1 (no website: the game asks these)
  if (p.action === 'pilot') {
    try { return out_(pilot_(p)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'h2h') {
    try { return out_(h2h_(p)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'judges') {
    try { return out_(judges_()); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (p.action === 'layoutversions') {
    try { return out_(layoutVersions_(p)); }
    catch (err) { return out_({ ok: false, error: String(err) }); }
  }
  if (!READ_KEY || READ_KEY === 'IDE_JON_AZ_OLVASO_KULCS' || p.key !== READ_KEY) return out_({ ok: false, error: 'key' });
  const limit = Math.max(1, Math.min(2000, Number(p.limit) || 50));
  try {
    if (p.action === 'runs') return out_({ ok: true, rows: rows_('Futások', limit) });
    if (p.action === 'debug') return out_({ ok: true, rows: rows_('Debug', limit) });
    if (p.action === 'sessions') return out_({ ok: true, rows: rows_('Belépések', limit) });
    if (p.action === 'roles_full') return out_({ ok: true, roles: rolesLatest_() });
    if (p.action === 'telemetry') return out_({ ok: true, record: p.file ? loadFile_(String(p.file)).record : telemetry_(p.run, p.driver, p.judge) });
    if (p.action === 'pairs') return out_(pairs_(p));
    if (p.action === 'discord') return out_(discordAdmin_(p));
    if (p.action === 'stats') return out_({ ok: true, stats: stats_() });
    return out_({ ok: true, pong: now_() });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  }
}

// Kézzel futtatható ------------------------------------------------------------------------------------

// Létrehozza a lapokat és a felvételek mappáját (ez kéri az engedélyt is).
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(sheet_);
  ['Munkalap1', 'Sheet1', 'Lap1'].forEach(function (n) {
    const def = ss.getSheetByName(n);
    if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
  });
  Logger.log('Felvételek mappa: ' + folderId_());
}

// Átveszi a régi (csak olvasható) táblázatból a belépéseket, futásokat, hibákat (lapokként a legutóbbi
// 500-at – ennyit ad a régi webapp) és minden pálya legújabb pályaterveit. Egyszer kell futtatni, az üres új táblázatban.
function atvetel() {
  if (!READ_KEY || READ_KEY === 'IDE_JON_AZ_OLVASO_KULCS') throw new Error('READ_KEY hiányzik');
  function old(q) {
    const res = UrlFetchApp.fetch(OLD_URL + '?key=' + encodeURIComponent(READ_KEY) + '&' + q, { muteHttpExceptions: true });
    const d = JSON.parse(res.getContentText());
    if (!d || !d.ok) throw new Error('régi webapp: ' + res.getContentText().slice(0, 200));
    return d;
  }
  function t(v) { return v === undefined || v === null ? '' : v; }
  function tx(v, max) { return txt_(t(v), max); }
  function date(v) { v = String(t(v)); const d = new Date(v); return isNaN(d.getTime()) ? tx(v) : Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm:ss'); }
  const log = [];
  const tracks = {};
  ['vdc_brno_2022', 'cds_brno_reverse', 'vdc_autopolis_2022', 'trackwood_pro_reverse_2026', 'indonesia_circuit24__vdc_layout_a',
    'dcgp13_tosfed_istanbul_park__dcgp13'].forEach(function (k) { tracks[k] = true; });
  function trackOf(v) {
    v = String(t(v));
    const k = v.replace('/', '__');
    if (trackKey_(k)) tracks[k] = true;
    const base = v.split('/')[0];
    if (trackKey_(base)) tracks[base] = true;
  }

  const sessions = old('action=sessions&limit=500').rows.reverse();
  const bel = sessions.map(function (r) {
    const raw = String(t(r['Képességek (JSON)']));
    let caps = {};
    try { caps = JSON.parse(raw || '{}'); } catch (err) { caps = {}; }
    // a régi cellát 4000 karakternél levágta – a Steam ID-t akkor a szövegből veszi ki
    const sm = raw.match(/"steamID"\s*:\s*"?(\d{15,20})/);
    const sid = steam_(caps.steamID) || (sm ? sm[1] : '');
    trackOf(r['Pálya']);
    return [date(r['Érkezett']), tx(r['Pilóta'], 80), tx(sid, 24), tx(r['Autó'], 80), tx(r['Pálya'], 80), tx(r['Pályaterv'], 80),
      tx(r['Verzió'], 20), tx(r['Mód'], 20), tx(r['CSP'], 60), tx(r['Szerep'], 20), t(r['Admin']), '', tx(JSON.stringify(caps), JSON_CELL), tx(r['Munkamenet'], 40)];
  });
  if (bel.length) sheet_('Belépések').getRange(2, 1, bel.length, bel[0].length).setValues(bel);
  log.push('Belépések: ' + bel.length + (bel.length >= 500 ? ' (a régi webapp a legutóbbi 500-at adja)' : ''));

  const runs = old('action=runs&limit=500').rows.reverse();
  const fut = runs.map(function (r) {
    trackOf(r['Pálya']);
    return [date(r['Érkezett']), tx(r['Futás ideje'], 30), tx(r['Típus'], 30), tx(r['Pilóta'], 80), tx(r['Autó'], 80), tx(r['Pálya'], 80),
      tx(r['Pályaterv'], 80), tx(r['Verzió'], 20), tx(r['Mód'], 20), t(r['Pont']), t(r['Line']), t(r['Angle']), t(r['Stílus']), t(r['Nullás']),
      tx(r['Nullás oka'], 300), t(r['1 kerék']), t(r['2 kerék']), t(r['Korrekció']), t(r['Fal']), t(r['Túldobás']), t(r['Idő (s)']),
      t(r['Átlagseb. (km/h)']), t(r['Max. szög']), t(r['Telemetria (KB)']), tx(r['Futás ID'], 40), tx(r['Munkamenet'], 40), '',
      '', tx(r['Eredmény (JSON)'], JSON_CELL)];   // a régi futások felvételét a telemetry_ a régi webappból kéri le
  });
  if (fut.length) sheet_('Futások').getRange(2, 1, fut.length, fut[0].length).setValues(fut);
  log.push('Futások: ' + fut.length + (fut.length >= 500 ? ' (a legutóbbi 500)' : ''));

  const dbg = old('action=debug&limit=500').rows.reverse().map(function (r) {
    return [date(r['Érkezett']), tx(r['Pilóta'], 80), tx(r['Verzió'], 20), tx(r['Mód'], 20), tx(r['Szint'], 20), tx(r['Hol'], 80),
      tx(r['Üzenet'], 2000), tx(r['Részletek (JSON)'], JSON_CELL), tx(r['Munkamenet'], 40)];
  });
  if (dbg.length) sheet_('Debug').getRange(2, 1, dbg.length, dbg[0].length).setValues(dbg);
  log.push('Debug: ' + dbg.length);

  let nl = 0;
  Object.keys(tracks).forEach(function (track) {
    const d = old('action=layouts&track=' + encodeURIComponent(track));
    (d.layouts || []).forEach(function (l) {
      const r = layout_({ track: track, name: l.name, layoutText: l.text, driver: l.author, version: l.version, mode: 'átvéve', uploaded: l.time });
      if (r.ok) nl++;
    });
  });
  log.push('Pályatervek: ' + nl + ' (' + Object.keys(tracks).length + ' pálya átnézve)');
  Logger.log(log.join(' · '));
  return log.join(' · ');
}

// Próba: egy futás felvétele a Drive-mappába és vissza (utána a próbasor törölhető).
function proba() {
  const r = saveRecord_({ runId: 'proba-' + Date.now(), driver: 'Próba', summary: { time: now_() }, record: { fields: ['t'], samples: [[0], [1]] } });
  const back = loadFile_(r.id);
  Logger.log('Felvétel: ' + r.id + ' · vissza: ' + JSON.stringify(back.record));
  Logger.log('Szerep ujjlenyomat (próba): ' + hashId_('76561198000000000'));
}

// Kézzel futtatható: törli a próbasorokat (Mód = „teszt” vagy Munkamenet = „proba”) minden lapról,
// a próbafelvételeket pedig a Drive kukájába teszi.
function torolTesztsorok() {
  Object.keys(SHEETS).forEach(function (name) {
    const sh = sheet_(name);
    const head = SHEETS[name];
    const mode = head.indexOf('Mód'), sess = head.indexOf('Munkamenet');
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, 1, last - 1, head.length).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      if ((mode >= 0 && String(vals[i][mode]) === 'teszt') || (sess >= 0 && String(vals[i][sess]) === 'proba')) sh.deleteRow(i + 2);
    }
  });
  const q = "'" + folderId_() + "' in parents and (name contains 'proba' or name contains 'verseny_vproba') and trashed = false";
  const res = drive_('https://www.googleapis.com/drive/v3/files?fields=files(id,name)&q=' + encodeURIComponent(q), { method: 'get' });
  (JSON.parse(res.getContentText()).files || []).forEach(function (f) {
    drive_('https://www.googleapis.com/drive/v3/files/' + f.id, { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ trashed: true }) });
    Logger.log('Kukába: ' + f.name);
  });
}

// ==== KÉPEK (0.5.2): a pure-JS picture maker =========================================================
// The Discord pictures are drawn here, in the look of Assetto Corsa: black (with a carbon pattern), white and red – the
// game's own colours –, the timing screen's colours for the places (gold, silver, bronze) and the records (purple),
// slanted tabs and place badges, the checkered flag, Barlow Condensed (a narrow, road-sign grotesk) for the text and
// Material Design Icons. Apps Script has no browser, so shapes, text and the PNG file are made by this code; the same
// code runs in the tests. Everything is measured in CSS pixels and drawn ART scale times bigger (2: sharp on a phone).
// Discord shows a picture in at most about 600 × 350 CSS px: the boards are laid out for that box.

// ---- colours: [r, g, b, a] in 0…1 (not premultiplied)
function artHex_(h, a) {
  h = String(h || '#000000').replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255,
    a === undefined ? (h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1) : a];
}
function artRgba_(r, g, b, a) { return [r / 255, g / 255, b / 255, a]; }
// CSS color-mix(in srgb, A p, B): premultiplied interpolation
function artMix_(a, p, b) {
  const pa = a[3] * p, pb = b[3] * (1 - p), al = pa + pb;
  if (al <= 0) return [0, 0, 0, 0];
  return [(a[0] * pa + b[0] * pb) / al, (a[1] * pa + b[1] * pb) / al, (a[2] * pa + b[2] * pb) / al, al];
}
function artAlpha_(c, k) { return [c[0], c[1], c[2], c[3] * k]; }
const ART_CLEAR_ = [0, 0, 0, 0];
const ART_BLACK_ = [0, 0, 0, 1];
function artHsl_(h, s, l, a) {
  h = ((h % 360) + 360) % 360 / 360; s /= 100; l /= 100;
  const f = function (n) { const k = (n + h * 12) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4), a === undefined ? 1 : a];
}

// ---- paints: a colour, or a gradient. Gradients are in CSS px of the picture.
// lin: { lin: [x0, y0, x1, y1], stops: [[t, colour], …] }   rad: { rad: [cx, cy, rx, ry], stops }
function artStopsAt_(stops, t, out) {
  if (t <= stops[0][0]) { const c = stops[0][1]; out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = c[3]; return; }
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const k = (t - a[0]) / Math.max(1e-6, b[0] - a[0]);
      // premultiplied interpolation (as browsers do)
      const pa = a[1][3] * (1 - k), pb = b[1][3] * k, al = pa + pb;
      out[3] = al;
      if (al > 0) { out[0] = (a[1][0] * pa + b[1][0] * pb) / al; out[1] = (a[1][1] * pa + b[1][1] * pb) / al; out[2] = (a[1][2] * pa + b[1][2] * pb) / al; }
      else { out[0] = out[1] = out[2] = 0; }
      return;
    }
  }
  const c = stops[stops.length - 1][1]; out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = c[3];
}
// patterns (colour c; fade: [x0, y0, x1, y1] – invisible at the first point, full at the second):
// carbon: { carbon: cell, c }  – a twill weave;  checker: { checker: cell, c, fade };  stripes: { stripes: [angle°, width, gap], c, fade }
// returns { c: [premultiplied] } for a plain colour, or { f: function (x, y, out) } (x, y in device px)
function artPaint_(p, s) {
  if (Array.isArray(p)) return { c: [p[0] * p[3], p[1] * p[3], p[2] * p[3], p[3]] };
  const tmp = [0, 0, 0, 0];
  if (p.carbon || p.checker || p.stripes) {
    const c = p.c, fd = p.fade;
    let fx0 = 0, fy0 = 0, fdx = 0, fdy = 0, fl2 = 1;
    if (fd) { fx0 = fd[0] * s; fy0 = fd[1] * s; fdx = fd[2] * s - fx0; fdy = fd[3] * s - fy0; fl2 = fdx * fdx + fdy * fdy || 1; }
    const fade = function (x, y) { if (!fd) return 1; const t = ((x - fx0) * fdx + (y - fy0) * fdy) / fl2; return t < 0 ? 0 : (t > 1 ? 1 : t); };
    let cov;
    if (p.carbon) {
      const k = p.carbon * s;
      cov = function (x, y) {
        const u = x / k, v = y / k, iu = Math.floor(u), iv = Math.floor(v);
        const along = (Math.floor((iu + iv) / 2) & 1) ? u - iu : v - iv;   // twill: diagonal bands, the fibres turn by 90°
        return 0.2 + 0.8 * Math.sin(Math.PI * along);
      };
    } else if (p.checker) {
      const k = p.checker * s;
      cov = function (x, y) {
        const u = x / k, v = y / k, fu = u - Math.floor(u), fv = v - Math.floor(v);
        const ex = Math.min(1, Math.min(fu, 1 - fu) * k + 0.5), ey = Math.min(1, Math.min(fv, 1 - fv) * k + 0.5);
        const on = ((Math.floor(u) + Math.floor(v)) & 1) === 0;
        // anti-aliased cell edges: blend towards the neighbour near an edge
        const e = Math.min(ex, ey);
        return on ? 0.5 + 0.5 * e : 0.5 - 0.5 * e;
      };
    } else {
      const a = p.stripes[0] * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a), w = p.stripes[1] * s, per = (p.stripes[1] + p.stripes[2]) * s;
      cov = function (x, y) {
        let m = (x * ca + y * sa) % per; if (m < 0) m += per;
        return Math.max(0, Math.min(1, Math.min(m + 0.5, w - m + 0.5), 1)) + (m > per - 0.5 ? m - (per - 0.5) : 0);
      };
    }
    return { f: function (x, y, out) {
      const al = c[3] * cov(x, y) * fade(x, y);
      out[0] = c[0] * al; out[1] = c[1] * al; out[2] = c[2] * al; out[3] = al;
    } };
  }
  if (p.lin) {
    const x0 = p.lin[0] * s, y0 = p.lin[1] * s, dx = p.lin[2] * s - x0, dy = p.lin[3] * s - y0, len2 = dx * dx + dy * dy || 1;
    return { f: function (x, y, out) {
      artStopsAt_(p.stops, ((x - x0) * dx + (y - y0) * dy) / len2, tmp);
      out[0] = tmp[0] * tmp[3]; out[1] = tmp[1] * tmp[3]; out[2] = tmp[2] * tmp[3]; out[3] = tmp[3];
    } };
  }
  const cx = p.rad[0] * s, cy = p.rad[1] * s, rx = p.rad[2] * s, ry = (p.rad[3] || p.rad[2]) * s;
  return { f: function (x, y, out) {
    const u = (x - cx) / rx, v = (y - cy) / ry;
    artStopsAt_(p.stops, Math.sqrt(u * u + v * v), tmp);
    out[0] = tmp[0] * tmp[3]; out[1] = tmp[1] * tmp[3]; out[2] = tmp[2] * tmp[3]; out[3] = tmp[3];
  } };
}

// ---- the canvas: premultiplied RGBA floats, device pixels
function ArtCanvas_(w, h, s) {
  this.s = s; this.W = w; this.H = h;
  this.pw = Math.max(1, Math.ceil(w * s)); this.ph = Math.max(1, Math.ceil(h * s));
  this.px = new Float32Array(this.pw * this.ph * 4);
}
// erfc-based soft edge: how much of a blurred edge covers a point at signed distance d (sigma in device px)
function artSoft_(d, sigma) {
  const z = d / (sigma * 1.41421356);
  // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 - (z >= 0 ? y : -y));
}
// rounded rectangle (CSS px): r = number or [tl, tr, br, bl]; o: { stroke: width (inside), blur: CSS px (box-shadow blur),
// spread, alpha } — fills with paint p
ArtCanvas_.prototype.rrect = function (x, y, w, h, r, p, o) {
  o = o || {};
  const s = this.s;
  const spread = (o.spread || 0) * s;
  const blur = (o.blur || 0) * s / 2;   // CSS blur radius → sigma
  const hw = w * s / 2 + spread, hh = h * s / 2 + spread, cx = (x + w / 2) * s, cy = (y + h / 2) * s;
  let rr = Array.isArray(r) ? r : [r, r, r, r];
  const lim = Math.min(hw, hh);
  rr = rr.map(function (v) { return Math.max(0, Math.min(lim, (v || 0) * s + (v ? spread : 0))); });
  const sw = (o.stroke || 0) * s;
  const m = blur ? Math.ceil(blur * 3) + 1 : 1;
  const x0 = Math.max(0, Math.floor(cx - hw - m)), x1 = Math.min(this.pw, Math.ceil(cx + hw + m));
  const y0 = Math.max(0, Math.floor(cy - hh - m)), y1 = Math.min(this.ph, Math.ceil(cy + hh + m));
  if (x1 <= x0 || y1 <= y0) return;
  const pt = artPaint_(p, s), out = [0, 0, 0, 0], px = this.px, pw = this.pw, al = o.alpha === undefined ? 1 : o.alpha;
  for (let yy = y0; yy < y1; yy++) {
    const dy = yy + 0.5 - cy, ady = Math.abs(dy);
    for (let xx = x0; xx < x1; xx++) {
      const dx = xx + 0.5 - cx;
      const rad = dx < 0 ? (dy < 0 ? rr[0] : rr[3]) : (dy < 0 ? rr[1] : rr[2]);
      const qx = Math.abs(dx) - hw + rad, qy = ady - hh + rad;
      const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0;
      const d = Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - rad;
      let cov;
      if (blur) cov = artSoft_(d, blur);
      else {
        cov = 0.5 - d; cov = cov < 0 ? 0 : (cov > 1 ? 1 : cov);
        if (sw) { let inner = 0.5 - (d + sw); inner = inner < 0 ? 0 : (inner > 1 ? 1 : inner); cov -= inner; }
      }
      if (cov <= 0.0005) continue;
      cov *= al;
      let r0, g0, b0, a0;
      if (pt.c) { r0 = pt.c[0]; g0 = pt.c[1]; b0 = pt.c[2]; a0 = pt.c[3]; }
      else { pt.f(xx + 0.5, yy + 0.5, out); r0 = out[0]; g0 = out[1]; b0 = out[2]; a0 = out[3]; }
      const i = (yy * pw + xx) * 4, sa = a0 * cov, inv = 1 - sa;
      px[i] = r0 * cov + px[i] * inv; px[i + 1] = g0 * cov + px[i + 1] * inv; px[i + 2] = b0 * cov + px[i + 2] * inv; px[i + 3] = sa + px[i + 3] * inv;
    }
  }
};
ArtCanvas_.prototype.circle = function (cx, cy, r, p, o) { this.rrect(cx - r, cy - r, 2 * r, 2 * r, r, p, o); };
// a filled polygon (CSS px points), anti-aliased
ArtCanvas_.prototype.poly = function (pts, p, alpha) {
  const s = this.s;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  pts.forEach(function (q) { x0 = Math.min(x0, q[0] * s); y0 = Math.min(y0, q[1] * s); x1 = Math.max(x1, q[0] * s); y1 = Math.max(y1, q[1] * s); });
  const mx = Math.floor(x0) - 2, my = Math.floor(y0) - 2, mw = Math.ceil(x1) - mx + 4, mh = Math.ceil(y1) - my + 3;
  if (mw <= 0 || mh <= 0) return;
  const R = new ArtRaster_(mw, mh);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    R.line(a[0] * s - mx, a[1] * s - my, b[0] * s - mx, b[1] * s - my);
  }
  this.mask(R.coverage(), mw, mh, mx, my, p, alpha);
};
// a coverage mask (Float32Array mw × mh, device px) at device px (mx, my), in colour c (or a paint)
ArtCanvas_.prototype.mask = function (m, mw, mh, mx, my, p, alpha) {
  const pt = artPaint_(p, this.s), out = [0, 0, 0, 0], px = this.px, pw = this.pw, ph = this.ph, al = alpha === undefined ? 1 : alpha;
  for (let yy = 0; yy < mh; yy++) {
    const ty = my + yy;
    if (ty < 0 || ty >= ph) continue;
    for (let xx = 0; xx < mw; xx++) {
      const tx = mx + xx;
      if (tx < 0 || tx >= pw) continue;
      let cov = m[yy * mw + xx];
      if (cov <= 0.0005) continue;
      cov *= al;
      let r0, g0, b0, a0;
      if (pt.c) { r0 = pt.c[0]; g0 = pt.c[1]; b0 = pt.c[2]; a0 = pt.c[3]; }
      else { pt.f(tx + 0.5, ty + 0.5, out); r0 = out[0]; g0 = out[1]; b0 = out[2]; a0 = out[3]; }
      const i = (ty * pw + tx) * 4, sa = a0 * cov, inv = 1 - sa;
      px[i] = r0 * cov + px[i] * inv; px[i + 1] = g0 * cov + px[i + 1] * inv; px[i + 2] = b0 * cov + px[i + 2] * inv; px[i + 3] = sa + px[i + 3] * inv;
    }
  }
};
// a premultiplied RGBA image ({ w, h, d }) drawn into the CSS box (x, y, w, h), bilinear;
// o: { alpha, rot (degrees, around the centre), shadow: { y, blur, c } (CSS drop-shadow) } – the CHT logo
ArtCanvas_.prototype.image = function (img, x, y, w, h, o) {
  if (!img) return;
  o = o || {};
  const s = this.s;
  let src = img;
  while (src.w > w * s * 2 + 1 && src.h > h * s * 2 + 1) src = artHalf_(src);   // shrink a lot: box-filter halves first
  const a = (o.rot || 0) * Math.PI / 180, ca = Math.cos(a), sn = Math.sin(a);
  const cx = (x + w / 2) * s, cy = (y + h / 2) * s, hw = w * s / 2, hh = h * s / 2;
  const ex = Math.abs(hw * ca) + Math.abs(hh * sn), ey = Math.abs(hw * sn) + Math.abs(hh * ca);
  const x0 = Math.max(0, Math.floor(cx - ex - 1)), x1 = Math.min(this.pw, Math.ceil(cx + ex + 1));
  const y0 = Math.max(0, Math.floor(cy - ey - 1)), y1 = Math.min(this.ph, Math.ceil(cy + ey + 1));
  if (x1 <= x0 || y1 <= y0) return;
  const bw = x1 - x0, bh = y1 - y0, buf = new Float32Array(bw * bh * 4);
  const d = src.d, iw = src.w, ih = src.h, kx = iw / (2 * hw), ky = ih / (2 * hh);
  const g = function (X, Y, c) { if (X < 0 || Y < 0 || X >= iw || Y >= ih) return 0; return d[(Y * iw + X) * 4 + c]; };
  for (let yy = 0; yy < bh; yy++) {
    for (let xx = 0; xx < bw; xx++) {
      const dx = x0 + xx + 0.5 - cx, dy = y0 + yy + 0.5 - cy;
      const u = dx * ca + dy * sn, v = -dx * sn + dy * ca;   // back into the picture's own frame
      let cov = Math.min(1, hw - Math.abs(u) + 0.5) * Math.min(1, hh - Math.abs(v) + 0.5);
      if (cov <= 0) continue;
      const fx = (u + hw) * kx - 0.5, fy = (v + hh) * ky - 0.5;
      const xA = Math.floor(fx), yA = Math.floor(fy), tx = fx - xA, ty = fy - yA;
      const o4 = (yy * bw + xx) * 4;
      for (let c = 0; c < 4; c++) {
        buf[o4 + c] = ((g(xA, yA, c) * (1 - tx) + g(xA + 1, yA, c) * tx) * (1 - ty) + (g(xA, yA + 1, c) * (1 - tx) + g(xA + 1, yA + 1, c) * tx) * ty) * cov;
      }
    }
  }
  const al = o.alpha === undefined ? 1 : o.alpha;
  if (o.shadow) {   // drop-shadow(0 Ypx Bpx colour)
    const m = new Float32Array(bw * bh);
    for (let i = 0; i < bw * bh; i++) m[i] = buf[i * 4 + 3];
    const sg = o.shadow.blur * s / 2, pad = Math.ceil(sg * 3) + 1, big = artPadMask_(m, bw, bh, pad);
    artBlur_(big.m, big.w, big.h, sg);
    this.mask(big.m, big.w, big.h, x0 - pad, y0 - pad + Math.round(o.shadow.y * s), o.shadow.c, al);
  }
  const px = this.px, pw = this.pw;
  for (let yy = 0; yy < bh; yy++) {
    for (let xx = 0; xx < bw; xx++) {
      const o4 = (yy * bw + xx) * 4, sa = buf[o4 + 3] * al;
      if (sa <= 0.0005) continue;
      const i = ((y0 + yy) * pw + x0 + xx) * 4, inv = 1 - sa;
      px[i] = buf[o4] * al + px[i] * inv; px[i + 1] = buf[o4 + 1] * al + px[i + 1] * inv; px[i + 2] = buf[o4 + 2] * al + px[i + 2] * inv; px[i + 3] = sa + px[i + 3] * inv;
    }
  }
};
function artHalf_(img) {
  const w = Math.max(1, img.w >> 1), h = Math.max(1, img.h >> 1), d = new Float32Array(w * h * 4), s = img.d, iw = img.w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
    const a = ((2 * y) * iw + 2 * x) * 4 + c;
    d[(y * w + x) * 4 + c] = (s[a] + s[a + 4] + s[a + iw * 4] + s[a + iw * 4 + 4]) / 4;
  }
  return { w: w, h: h, d: d };
}
function artPadMask_(m, w, h, pad) {
  const W = w + 2 * pad, H = h + 2 * pad, out = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(y + pad) * W + x + pad] = m[y * w + x];
  return { m: out, w: W, h: H };
}
// Gaussian blur of a mask (three box blurs)
function artBlur_(m, w, h, sigma) {
  if (!(sigma > 0.3)) return;
  const n = 3, wIdeal = Math.sqrt(12 * sigma * sigma / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4), mm = Math.round(mIdeal);
  const tmp = new Float32Array(m.length);
  for (let i = 0; i < n; i++) {
    const r = ((i < mm ? wl : wl + 2) - 1) / 2;
    artBox_(m, tmp, w, h, r, true); artBox_(tmp, m, w, h, r, false);
  }
}
function artBox_(src, dst, w, h, r, horiz) {
  const k = 1 / (2 * r + 1);
  if (horiz) {
    for (let y = 0; y < h; y++) {
      let acc = 0; const o = y * w;
      for (let x = -r; x <= r; x++) acc += x >= 0 && x < w ? src[o + x] : 0;
      for (let x = 0; x < w; x++) {
        dst[o + x] = acc * k;
        const a = x + r + 1, b = x - r;
        acc += (a < w ? src[o + a] : 0) - (b >= 0 ? src[o + b] : 0);
      }
    }
  } else {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += y >= 0 && y < h ? src[y * w + x] : 0;
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = acc * k;
        const a = y + r + 1, b = y - r;
        acc += (a < h ? src[a * w + x] : 0) - (b >= 0 ? src[b * w + x] : 0);
      }
    }
  }
}
// grow a mask by r device px (the outlined text of the "outline" ink)
function artDilate_(m, w, h, r) {
  const tmp = new Float32Array(m.length), out = new Float32Array(m.length);
  const ri = Math.ceil(r);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = -ri; k <= ri; k++) { const xx = x + k; if (xx >= 0 && xx < w && m[y * w + xx] > v) v = m[y * w + xx]; }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let k = -ri; k <= ri; k++) { const yy = y + k; if (yy >= 0 && yy < h && tmp[yy * w + x] > v) v = tmp[yy * w + x]; }
    out[y * w + x] = v;
  }
  return out;
}

// ---- path rasterizer: signed-area accumulation (as in font-rs); lines in device px relative to the mask
function ArtRaster_(w, h) { this.w = w; this.h = h; this.a = new Float32Array(w * h + 4); }
ArtRaster_.prototype.line = function (x0, y0, x1, y1) {
  if (y0 === y1) return;
  let dir = 1;
  if (y0 > y1) { dir = -1; let t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  const dxdy = (x1 - x0) / (y1 - y0);
  let x = x0;
  if (y0 < 0) { x -= y0 * dxdy; y0 = 0; }
  if (y1 > this.h) y1 = this.h;
  if (y1 <= y0) return;
  const a = this.a, w = this.w;
  const yStart = Math.floor(y0), yEnd = Math.ceil(y1);
  for (let y = yStart; y < yEnd; y++) {
    const ls = y * w;
    const dy = Math.min(y + 1, y1) - Math.max(y, y0);
    const xnext = x + dxdy * dy;
    const d = dy * dir;
    let xa = x, xb = xnext;
    if (xa > xb) { const t = xa; xa = xb; xb = t; }
    if (xa < 0) xa = 0;
    if (xb > w - 2) xb = w - 2;
    if (xa > xb) xa = xb;
    const x0f = Math.floor(xa), x1c = Math.ceil(xb);
    if (x1c <= x0f + 1) {
      const xmf = 0.5 * (xa + xb) - x0f;
      a[ls + x0f] += d - d * xmf;
      a[ls + x0f + 1] += d * xmf;
    } else {
      const sc = 1 / (xb - xa);
      const x0r = xa - x0f;
      const a0 = 0.5 * sc * (1 - x0r) * (1 - x0r);
      const x1r = xb - x1c + 1;
      const am = 0.5 * sc * x1r * x1r;
      a[ls + x0f] += d * a0;
      if (x1c === x0f + 2) a[ls + x0f + 1] += d * (1 - a0 - am);
      else {
        const a1 = sc * (1.5 - x0r);
        a[ls + x0f + 1] += d * (a1 - a0);
        for (let xi = x0f + 2; xi < x1c - 1; xi++) a[ls + xi] += d * sc;
        const a2 = a1 + (x1c - x0f - 3) * sc;
        a[ls + x1c - 1] += d * (1 - a2 - am);
      }
      a[ls + x1c] += d * am;
    }
    x = xnext;
  }
};
ArtRaster_.prototype.quad = function (x0, y0, cx, cy, x1, y1) {
  const dd = Math.abs(x0 - 2 * cx + x1) + Math.abs(y0 - 2 * cy + y1);
  const n = Math.max(1, Math.min(16, Math.ceil(Math.sqrt(dd * 2))));
  let px = x0, py = y0;
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    const nx = u * u * x0 + 2 * u * t * cx + t * t * x1, ny = u * u * y0 + 2 * u * t * cy + t * t * y1;
    this.line(px, py, nx, ny); px = nx; py = ny;
  }
};
ArtRaster_.prototype.coverage = function () {
  const n = this.w * this.h, out = new Float32Array(n), a = this.a;
  let acc = 0;
  for (let i = 0; i < n; i++) { acc += a[i]; const v = Math.abs(acc); out[i] = v > 1 ? 1 : v; }
  return out;
};

// ---- fonts (Barlow Condensed / Semi Condensed, and the icons as an icon font): decoded once from ART_FONT_DATA
// (tools/art/build_art_data.py)
const ART_FONTS_ = {};
const ART_B64A_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function artVarReader_(s) {
  const map = {};
  for (let i = 0; i < 64; i++) map[ART_B64A_.charCodeAt(i)] = i;
  let pos = 0;
  const u = function () { let n = 0, sh = 0, d; do { d = map[s.charCodeAt(pos++)]; n += (d & 31) * Math.pow(2, sh); sh += 5; } while (d & 32); return n; };
  return { u: u, s: function () { const n = u(); return n % 2 ? -(n + 1) / 2 : n / 2; } };
}
function artFont_(key) {
  if (ART_FONTS_[key]) return ART_FONTS_[key];
  const rd = artVarReader_(ART_FONT_DATA[key]);
  const n = rd.u(), raw = [];
  for (let i = 0; i < n; i++) {
    const adv = rd.u(), hd = rd.u();
    if (hd % 2) {
      const comps = [];
      for (let k = 0; k < (hd - 1) / 2; k++) comps.push([rd.u(), rd.s(), rd.s()]);
      raw.push({ adv: adv, comps: comps });
    } else {
      const contours = [];
      let px = 0, py = 0;
      for (let k = 0; k < hd / 2; k++) {
        const np = rd.u(), pts = [];
        for (let j = 0; j < np; j++) {
          const v = rd.u(), on = v % 2, zz = (v - on) / 2;
          const dx = zz % 2 ? -(zz + 1) / 2 : zz / 2;
          px += dx; py += rd.s();
          pts.push(px, py, on);
        }
        contours.push(pts);
      }
      raw.push({ adv: adv, contours: contours });
    }
  }
  // TrueType contours → ops: [0 x y] move, [1 x y] line, [2 cx cy x y] quad (font units, y up)
  const opsOf = function (contours, ox, oy, ops) {
    contours.forEach(function (p) {
      const m = p.length / 3;
      if (!m) return;
      const X = function (i) { return p[(i % m) * 3] + ox; }, Y = function (i) { return p[(i % m) * 3 + 1] + oy; }, O = function (i) { return p[(i % m) * 3 + 2]; };
      let start = 0;
      while (start < m && !O(start)) start++;
      let sx, sy;
      if (start === m) { sx = (X(0) + X(1)) / 2; sy = (Y(0) + Y(1)) / 2; start = 0; }   // all off-curve
      else { sx = X(start); sy = Y(start); }
      ops.push(0, sx, sy);
      let cx = null, cy = null;
      for (let i = 1; i <= m; i++) {
        const k = start + i, x = X(k), y = Y(k);
        if (O(k)) {
          if (cx === null) ops.push(1, x, y); else { ops.push(2, cx, cy, x, y); cx = null; }
        } else {
          if (cx !== null) { const mx = (cx + x) / 2, my = (cy + y) / 2; ops.push(2, cx, cy, mx, my); }
          cx = x; cy = y;
        }
      }
      if (cx !== null) ops.push(2, cx, cy, sx, sy);
    });
  };
  const built = [];
  const build = function (i) {
    if (built[i]) return built[i];
    const g = raw[i], ops = [];
    if (g.comps) g.comps.forEach(function (c) { const b = build(c[0]); for (let k = 0; k < b.ops.length;) { const t = b.ops[k]; const cnt = t === 2 ? 4 : (t === 3 ? 0 : 2); ops.push(t); for (let j = 1; j <= cnt; j++) ops.push(b.ops[k + j] + (j % 2 ? c[1] : c[2])); k += cnt + 1; } });
    else opsOf(g.contours, 0, 0, ops);
    built[i] = { adv: g.adv, ops: ops };
    return built[i];
  };
  const cmap = {};
  const nc = rd.u();
  let cp = 0;
  for (let i = 0; i < nc; i++) { cp += rd.u(); cmap[cp] = rd.u(); }
  const kern = {};
  const nk = rd.u();
  for (let i = 0; i < nk; i++) { const a = rd.u(), b = rd.u(); kern[String.fromCharCode(a) + String.fromCharCode(b)] = rd.s(); }
  const tnum = [];
  for (let i = 0; i < 10; i++) tnum.push(rd.u());
  const m = { asc: rd.u(), desc: rd.s(), cap: rd.u(), x: rd.u() };
  const f = { key: key, m: m, kern: kern, glyph: {}, tnum: {} };
  Object.keys(cmap).forEach(function (c) { f.glyph[c] = cmap[c]; });
  f.get = function (code, tab) {
    let gi;
    if (tab && code >= 48 && code <= 57) gi = tnum[code - 48];
    else gi = f.glyph[code];
    return gi === undefined ? null : build(gi);
  };
  ART_FONTS_[key] = f;
  return f;
}
// a text style → the drawn font: st.font (c6, c7, c8i: Barlow Condensed 600, 700, 800 italic; b5, b6: Barlow Semi
// Condensed 500, 600; ic: the icons), or by st.weight (≥ 800: c8i, ≥ 700: c7, else c6)
function artFontKey_(st) {
  if (st && typeof st === 'object') {
    if (st.font) return st.font;
    st = st.weight || 700;
  }
  if (st >= 800) return 'c8i';
  if (st >= 700) return 'c7';
  return 'c6';
}
function artBase_(ch) { try { return ch.normalize('NFD').charAt(0); } catch (err) { return ch; } }
// only what the font can draw (emoji and other scripts are left out, as the bot's casino pictures do)
function artClean_(text, font) {
  const f = artFont_(font || 'c7');
  let out = '';
  for (const ch of String(text === undefined || text === null ? '' : text)) {
    const c = ch.codePointAt(0);
    if (c === 0x2192) { out += '→'; continue; }   // drawn by hand
    if (f.glyph[c] !== undefined) out += ch;
    else if (c === 9 || c === 10) out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}
// text style: { size, font (or weight), color (or a paint), ls (letter-spacing, em), tnum, caps, align, max (width: …), lh }
function artLayout_(text, st) {
  const key = artFontKey_(st);
  const f = artFont_(key);
  if (st.caps) text = String(text).toUpperCase();
  const k = st.size / 1000, ls = (st.ls || 0) * st.size;
  const items = [];
  let x = 0, prev = '';
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c === 0x2192) {   // →, not in the font subset: a hand-drawn arrow
      if (prev) x += ls;
      items.push({ arrow: true, x: x, w: 0.8 * st.size });
      x += 0.8 * st.size; prev = ch; continue;
    }
    const g = f.get(c, st.tnum);
    if (!g) continue;
    if (prev) {
      let kv = f.kern[prev + ch];
      if (kv === undefined) kv = f.kern[artBase_(prev) + artBase_(ch)];
      if (kv && !st.tnum) x += kv * k;
      x += ls;
    }
    items.push({ g: g, x: x });
    x += g.adv * k;
    prev = ch;
  }
  return { f: f, key: key, items: items, w: x, k: k };
}
function artMeasure_(text, st) { return artLayout_(text, st).w; }
// cut to a width with "…"
function artFit_(text, st, maxW) {
  text = String(text);
  if (!(maxW > 0) || artMeasure_(text, st) <= maxW) return text;
  const chars = Array.from(text);
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (artMeasure_(chars.slice(0, mid).join('').trimEnd() + '…', st) <= maxW) lo = mid; else hi = mid - 1;
  }
  return lo ? chars.slice(0, lo).join('').trimEnd() + '…' : '…';
}
// break a text into at most maxLines lines of maxW (the last one cut with "…")
function artWrap_(text, st, maxW, maxLines) {
  const words = String(text).split(' ');
  const lines = [];
  let cur = '';
  words.forEach(function (w) {
    const t = cur ? cur + ' ' + w : w;
    if (!cur || artMeasure_(t, st) <= maxW) cur = t; else { lines.push(cur); cur = w; }
  });
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const keep = lines.slice(0, maxLines);
    keep[maxLines - 1] = artFit_(lines.slice(maxLines - 1).join(' '), st, maxW);
    return keep;
  }
  return lines.map(function (l) { return artFit_(l, st, maxW); });
}
// the line box of CSS: line-height lh (×size); returns the baseline offset from the top of the line box
function artBaseline_(st, lh) {
  const f = artFont_(artFontKey_(st));
  const asc = f.m.asc / 1000 * st.size, desc = -f.m.desc / 1000 * st.size;
  return ((lh || 1.3) * st.size - (asc + desc)) / 2 + asc;
}
// the top of the line box of a text whose capitals are in the middle of a box (top, h)
function artCapTop_(st, top, h) {
  const f = artFont_(artFontKey_(st));
  return top + (h + f.m.cap / 1000 * st.size) / 2 - artBaseline_(st, st.lh);
}
// draw a text: (x, y) = top of its line box (CSS px); returns its width
ArtCanvas_.prototype.text = function (text, x, y, st) {
  text = String(text === undefined || text === null ? '' : text);
  if (st.max) text = artFit_(text, st, st.max);
  if (!text) return 0;
  const L = artLayout_(text, st);
  let left = x;
  if (st.align === 'center') left = x - L.w / 2;
  else if (st.align === 'right') left = x - L.w;
  const s = this.s, base = y + artBaseline_(st, st.lh);
  const k = L.k * s;
  const pad = 6 + (st.shadow ? 8 : 0) + (st.outline ? Math.ceil(st.outline * s) + 2 : 0) + (/i$/.test(L.key) ? Math.ceil(0.25 * st.size * s) : 0);
  const asc = L.f.m.asc / 1000 * st.size, desc = -L.f.m.desc / 1000 * st.size;
  const mx = Math.floor(left * s) - pad, my = Math.floor((base - asc - 2) * s) - pad;
  const mw = Math.ceil(L.w * s + 2 * pad + 4 * s), mh = Math.ceil((asc + desc + 4) * s + 2 * pad);
  const R = new ArtRaster_(mw, mh);
  const ox = left * s - mx, oy = base * s - my;
  L.items.forEach(function (it) {
    const gx = ox + it.x * s;
    if (it.arrow) {   // a simple arrow at the x-height middle
      const sz = st.size * s, th = Math.max(1.2, sz * (/^c[78]|b6/.test(L.key) ? 0.095 : 0.08)), mid = oy - 0.36 * sz, x0 = gx + 0.08 * sz, x1 = gx + it.w * s - 0.08 * sz;
      const hd = 0.26 * sz;
      const poly = [[x0, mid - th / 2], [x1 - hd * 0.9, mid - th / 2], [x1 - hd, mid - hd], [x1, mid], [x1 - hd, mid + hd], [x1 - hd * 0.9, mid + th / 2], [x0, mid + th / 2]];
      for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]; R.line(a[0], a[1], b[0], b[1]); }
      return;
    }
    const ops = it.g.ops;
    let sx = 0, sy = 0, cx0 = 0, cy0 = 0, open = false;
    for (let i = 0; i < ops.length;) {
      const t = ops[i];
      if (t === 0) {
        if (open) R.line(cx0, cy0, sx, sy);
        sx = gx + ops[i + 1] * k; sy = oy - ops[i + 2] * k; cx0 = sx; cy0 = sy; open = true; i += 3;
      } else if (t === 1) {
        const nx = gx + ops[i + 1] * k, ny = oy - ops[i + 2] * k; R.line(cx0, cy0, nx, ny); cx0 = nx; cy0 = ny; i += 3;
      } else {
        const qx = gx + ops[i + 1] * k, qy = oy - ops[i + 2] * k, nx = gx + ops[i + 3] * k, ny = oy - ops[i + 4] * k;
        R.quad(cx0, cy0, qx, qy, nx, ny); cx0 = nx; cy0 = ny; i += 5;
      }
    }
    if (open) R.line(cx0, cy0, sx, sy);
  });
  let cov = R.coverage();
  if (st.outline) {   // ink "outline": white text with a dark edge (-webkit-text-stroke, paint-order stroke)
    const o = artDilate_(cov, mw, mh, st.outline * s / 2);
    this.mask(o, mw, mh, mx, my, [20 / 255, 20 / 255, 24 / 255, 0.8]);
  } else if (st.shadow) {   // text-shadow: 0 1px 2px rgba(0, 0, 0, .35)
    const sh = new Float32Array(cov);
    artBlur_(sh, mw, mh, 1 * s);
    this.mask(sh, mw, mh, mx, my + Math.round(1 * s), [0, 0, 0, st.shadowAlpha || 0.35]);
  }
  this.mask(cov, mw, mh, mx, my, st.color || [1, 1, 1, 1]);
  return L.w;
};

// ---- PNG: encoder (own deflate: LZ77 + fixed Huffman codes, so it runs the same in Apps Script and node) ------
const ART_CRC_ = (function () {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function artCrc_(b, start, end, crc) {
  crc = crc === undefined ? -1 : crc;
  for (let i = start; i < end; i++) crc = ART_CRC_[(crc ^ b[i]) & 255] ^ (crc >>> 8);
  return crc;
}
function artDeflate_(data) {
  const n = data.length;
  let out = new Uint8Array(Math.max(1024, (n >> 2) + 1024)), op = 0, bitBuf = 0, bitCnt = 0;
  const grow = function () { const o = new Uint8Array(out.length * 2); o.set(out); out = o; };
  const bits = function (v, c) {   // LSB first
    bitBuf |= v << bitCnt; bitCnt += c;
    while (bitCnt >= 8) { if (op >= out.length) grow(); out[op++] = bitBuf & 255; bitBuf >>>= 8; bitCnt -= 8; }
  };
  const rev = function (v, c) { let r = 0; for (let i = 0; i < c; i++) { r = (r << 1) | (v & 1); v >>= 1; } return r; };
  // fixed Huffman literal/length codes, bit-reversed for LSB-first writing
  const litCode = new Int32Array(288), litLen = new Int32Array(288);
  for (let i = 0; i < 288; i++) {
    let code, len;
    if (i < 144) { code = 0x30 + i; len = 8; } else if (i < 256) { code = 0x190 + i - 144; len = 9; }
    else if (i < 280) { code = i - 256; len = 7; } else { code = 0xC0 + i - 280; len = 8; }
    litCode[i] = rev(code, len); litLen[i] = len;
  }
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const lenSym = new Int32Array(259), distCodeOf = function (d) { let c = 0; while (c < 29 && DBASE[c + 1] <= d) c++; return c; };
  for (let l = 3; l <= 258; l++) { let c = 0; while (c < 28 && LBASE[c + 1] <= l) c++; lenSym[l] = c; }
  const dRev = []; for (let i = 0; i < 30; i++) dRev.push(rev(i, 5));
  // zlib header
  out[op++] = 0x78; out[op++] = 0x01;
  bits(1, 1); bits(1, 2);   // final block, fixed Huffman
  const HBITS = 15, HSIZE = 1 << HBITS, WMASK = 32767;
  const head = new Int32Array(HSIZE).fill(-1), prev = new Int32Array(32768);
  const hashAt = function (i) { return ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & (HSIZE - 1); };
  let i = 0;
  while (i < n) {
    let bestLen = 0, bestDist = 0;
    if (i + 2 < n) {
      const h = hashAt(i);
      let cand = head[h], chain = 24;
      const maxLen = Math.min(258, n - i);
      while (cand >= 0 && i - cand <= 32768 && chain-- > 0) {
        if (data[cand + bestLen] === data[i + bestLen]) {
          let l = 0;
          while (l < maxLen && data[cand + l] === data[i + l]) l++;
          if (l > bestLen) { bestLen = l; bestDist = i - cand; if (l >= maxLen) break; }
        }
        const p = prev[cand & WMASK];
        if (p >= cand) break;
        cand = p;
      }
      prev[i & WMASK] = head[h]; head[h] = i;
    }
    if (bestLen >= 3) {
      const ls = lenSym[bestLen], sym = 257 + ls;
      bits(litCode[sym], litLen[sym]);
      if (LEXT[ls]) bits(bestLen - LBASE[ls], LEXT[ls]);
      const dc = distCodeOf(bestDist);
      bits(dRev[dc], 5);
      if (DEXT[dc]) bits(bestDist - DBASE[dc], DEXT[dc]);
      // index the skipped positions (cheaply: every one, short chains)
      const end = i + bestLen;
      for (let j = i + 1; j < end && j + 2 < n; j++) { const h = hashAt(j); prev[j & WMASK] = head[h]; head[h] = j; }
      i = end;
    } else {
      bits(litCode[data[i]], litLen[data[i]]);
      i++;
    }
  }
  bits(litCode[256], litLen[256]);
  if (bitCnt > 0) bits(0, 8 - bitCnt);
  // adler32
  let a = 1, b = 0;
  for (let k = 0; k < n;) {
    const e = Math.min(n, k + 5552);
    for (; k < e; k++) { a += data[k]; b += a; }
    a %= 65521; b %= 65521;
  }
  while (op + 4 > out.length) grow();
  out[op++] = (b >>> 8) & 255; out[op++] = b & 255; out[op++] = (a >>> 8) & 255; out[op++] = a & 255;
  return out.subarray(0, op);
}
// rgba: Uint8Array (straight alpha) → PNG bytes
function artPng_(rgba, w, h) {
  const stride = w * 4, raw = new Uint8Array((stride + 1) * h);
  const cand = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)];
  for (let y = 0; y < h; y++) {
    const r = y * stride, pr = r - stride;
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f];
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const v = rgba[r + x], left = x >= 4 ? rgba[r + x - 4] : 0, up = y ? rgba[pr + x] : 0, ul = x >= 4 && y ? rgba[pr + x - 4] : 0;
        let p;
        if (f === 0) p = v;
        else if (f === 1) p = v - left;
        else if (f === 2) p = v - up;
        else if (f === 3) p = v - ((left + up) >> 1);
        else { const pa = Math.abs(up - ul), pb = Math.abs(left - ul), pc = Math.abs(left + up - 2 * ul); p = v - (pa <= pb && pa <= pc ? left : (pb <= pc ? up : ul)); }
        p &= 255; c[x] = p; sum += p < 128 ? p : 256 - p;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    // the chosen filter again (the loop above may have stopped early)
    const o = y * (stride + 1);
    raw[o] = best;
    for (let x = 0; x < stride; x++) {
      const v = rgba[r + x], left = x >= 4 ? rgba[r + x - 4] : 0, up = y ? rgba[pr + x] : 0, ul = x >= 4 && y ? rgba[pr + x - 4] : 0;
      let p;
      if (best === 0) p = v; else if (best === 1) p = v - left; else if (best === 2) p = v - up; else if (best === 3) p = v - ((left + up) >> 1);
      else { const pa = Math.abs(up - ul), pb = Math.abs(left - ul), pc = Math.abs(left + up - 2 * ul); p = v - (pa <= pb && pa <= pc ? left : (pb <= pc ? up : ul)); }
      raw[o + 1 + x] = p & 255;
    }
  }
  const z = artDeflate_(raw);
  const chunks = [];
  const chunk = function (type, body) {
    const b = new Uint8Array(12 + body.length);
    const len = body.length;
    b[0] = len >>> 24; b[1] = (len >>> 16) & 255; b[2] = (len >>> 8) & 255; b[3] = len & 255;
    for (let k = 0; k < 4; k++) b[4 + k] = type.charCodeAt(k);
    b.set(body, 8);
    const c = artCrc_(b, 4, 8 + len) ^ -1;
    b[8 + len] = c >>> 24; b[9 + len] = (c >>> 16) & 255; b[10 + len] = (c >>> 8) & 255; b[11 + len] = c & 255;
    chunks.push(b);
  };
  const ihdr = new Uint8Array(13);
  ihdr[0] = w >>> 24; ihdr[1] = (w >>> 16) & 255; ihdr[2] = (w >>> 8) & 255; ihdr[3] = w & 255;
  ihdr[4] = h >>> 24; ihdr[5] = (h >>> 16) & 255; ihdr[6] = (h >>> 8) & 255; ihdr[7] = h & 255;
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  chunk('IHDR', ihdr); chunk('IDAT', z); chunk('IEND', new Uint8Array(0));
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  const total = 8 + chunks.reduce(function (s, c) { return s + c.length; }, 0);
  const png = new Uint8Array(total);
  png.set(sig, 0);
  let p = 8;
  chunks.forEach(function (c) { png.set(c, p); p += c.length; });
  return png;
}

// ---- PNG decoder (the icons and the CHT logo): inflate + unfilter; 8-bit grey / RGB / palette / grey+alpha / RGBA
function artInflate_(src, start) {
  let pos = start || 0, bitBuf = 0, bitCnt = 0;
  let out = new Uint8Array(Math.max(1024, src.length * 4)), op = 0;
  const need = function (k) { while (op + k > out.length) { const o = new Uint8Array(out.length * 2); o.set(out); out = o; } };
  const bits = function (c) {
    while (bitCnt < c) { if (pos >= src.length) throw new Error('inflate: vége'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
    const v = bitBuf & ((1 << c) - 1); bitBuf >>>= c; bitCnt -= c; return v;
  };
  const build = function (lens, n) {   // canonical Huffman → { counts, symbols }
    const counts = new Int32Array(16), offs = new Int32Array(16), syms = new Int32Array(n);
    for (let i = 0; i < n; i++) counts[lens[i]]++;
    counts[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    for (let i = 0; i < n; i++) if (lens[i]) syms[offs[lens[i]]++] = i;
    return { counts: counts, syms: syms };
  };
  const decode = function (t) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = t.counts[len];
      if (code - count < first) return t.syms[index + (code - first)];
      index += count; first += count; first <<= 1; code <<= 1;
    }
    throw new Error('inflate: rossz kód');
  };
  const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  let fixedL = null, fixedD = null;
  let final = 0;
  while (!final) {
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0;
      const len = src[pos] | (src[pos + 1] << 8); pos += 4;
      need(len); out.set(src.subarray(pos, pos + len), op); op += len; pos += len;
      continue;
    }
    let lt, dt;
    if (type === 1) {
      if (!fixedL) {
        const l = new Int32Array(288);
        for (let i = 0; i < 288; i++) l[i] = i < 144 ? 8 : (i < 256 ? 9 : (i < 280 ? 7 : 8));
        fixedL = build(l, 288);
        const d = new Int32Array(30).fill(5); fixedD = build(d, 30);
      }
      lt = fixedL; dt = fixedD;
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const ORD = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const cl = new Int32Array(19);
      for (let i = 0; i < hclen; i++) cl[ORD[i]] = bits(3);
      const ct = build(cl, 19);
      const lens = new Int32Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const sym = decode(ct);
        if (sym < 16) lens[i++] = sym;
        else if (sym === 16) { const r = 3 + bits(2), v = lens[i - 1]; for (let k = 0; k < r; k++) lens[i++] = v; }
        else if (sym === 17) { const r = 3 + bits(3); for (let k = 0; k < r; k++) lens[i++] = 0; }
        else { const r = 11 + bits(7); for (let k = 0; k < r; k++) lens[i++] = 0; }
      }
      lt = build(lens.subarray(0, hlit), hlit); dt = build(lens.subarray(hlit), hdist);
    } else throw new Error('inflate: blokk');
    for (;;) {
      const sym = decode(lt);
      if (sym < 256) { need(1); out[op++] = sym; }
      else if (sym === 256) break;
      else {
        const li = sym - 257, len = LB[li] + bits(LE[li]);
        const di = decode(dt), dist = DB[di] + bits(DE[di]);
        need(len);
        for (let k = 0; k < len; k++) { out[op] = out[op - dist]; op++; }
      }
    }
  }
  return out.subarray(0, op);
}
// PNG bytes → { w, h, d: premultiplied Float32Array } or null
function artPngDecode_(b) {
  if (!b || b.length < 33 || b[0] !== 137 || b[1] !== 80) return null;
  let pos = 8, w = 0, h = 0, depth = 0, ct = 0, inter = 0, pal = null, trns = null;
  const idat = [];
  while (pos + 8 <= b.length) {
    const len = ((b[pos] << 24) >>> 0) + (b[pos + 1] << 16) + (b[pos + 2] << 8) + b[pos + 3];
    const type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
    const body = b.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = ((body[0] << 24) >>> 0) + (body[1] << 16) + (body[2] << 8) + body[3]; h = ((body[4] << 24) >>> 0) + (body[5] << 16) + (body[6] << 8) + body[7]; depth = body[8]; ct = body[9]; inter = body[12]; }
    else if (type === 'PLTE') pal = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8 || inter || !w || !h || w * h > 4e6) return null;
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  if (!ch) return null;
  const total = idat.reduce(function (s, x) { return s + x.length; }, 0), z = new Uint8Array(total);
  let p = 0;
  idat.forEach(function (x) { z.set(x, p); p += x.length; });
  const raw = artInflate_(z, 2);
  const stride = w * ch, img = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], r = y * stride, src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const left = x >= ch ? img[r + x - ch] : 0, up = y ? img[r - stride + x] : 0, ul = x >= ch && y ? img[r - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += left; else if (f === 2) v += up; else if (f === 3) v += (left + up) >> 1;
      else if (f === 4) { const pa = Math.abs(up - ul), pb = Math.abs(left - ul), pc = Math.abs(left + up - 2 * ul); v += pa <= pb && pa <= pc ? left : (pb <= pc ? up : ul); }
      img[r + x] = v & 255;
    }
  }
  const d = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let r, g, bl, a = 255;
    if (ct === 6) { r = img[i * 4]; g = img[i * 4 + 1]; bl = img[i * 4 + 2]; a = img[i * 4 + 3]; }
    else if (ct === 2) { r = img[i * 3]; g = img[i * 3 + 1]; bl = img[i * 3 + 2]; if (trns && trns.length >= 6 && r === trns[1] && g === trns[3] && bl === trns[5]) a = 0; }
    else if (ct === 3) { const k = img[i]; r = pal[k * 3]; g = pal[k * 3 + 1]; bl = pal[k * 3 + 2]; if (trns && k < trns.length) a = trns[k]; }
    else if (ct === 4) { r = g = bl = img[i * 2]; a = img[i * 2 + 1]; }
    else { r = g = bl = img[i]; if (trns && trns.length >= 2 && r === trns[1]) a = 0; }
    const al = a / 255;
    d[i * 4] = r / 255 * al; d[i * 4 + 1] = g / 255 * al; d[i * 4 + 2] = bl / 255 * al; d[i * 4 + 3] = al;
  }
  return { w: w, h: h, d: d };
}
function artB64_(s) {
  const map = {}, A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < 64; i++) map[A.charCodeAt(i)] = i;
  s = String(s).replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor(s.length * 3 / 4));
  let o = 0;
  for (let i = 0; i + 1 < s.length; i += 4) {
    const a = map[s.charCodeAt(i)], b = map[s.charCodeAt(i + 1)], c = map[s.charCodeAt(i + 2)], d = map[s.charCodeAt(i + 3)];
    out[o++] = (a << 2) | (b >> 4);
    if (c !== undefined && o < out.length) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d !== undefined && o < out.length) out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
}
// ---- icons: Material Design Icons as the letters of the icon font (ART_ICON_CODES: name → its code), any colour
function artIconOk_(name) { return ART_ICON_CODES[name] !== undefined; }
ArtCanvas_.prototype.icon = function (name, x, y, size, p) {
  if (!artIconOk_(name)) return;
  this.text(String.fromCharCode(ART_ICON_CODES[name]), x, y, { font: 'ic', size: size, lh: 1, color: p || [1, 1, 1, 1] });
};

// ---- the finished picture: straight RGBA bytes
ArtCanvas_.prototype.pixels = function () {
  const n = this.pw * this.ph, out = new Uint8Array(n * 4), p = this.px;
  for (let i = 0; i < n; i++) {
    const a = p[i * 4 + 3];
    if (a <= 0.0005) continue;
    const k = 1 / a;
    out[i * 4] = Math.max(0, Math.min(255, Math.round(p[i * 4] * k * 255)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(p[i * 4 + 1] * k * 255)));
    out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(p[i * 4 + 2] * k * 255)));
    out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
  }
  return out;
};
// the canvas → PNG bytes
ArtCanvas_.prototype.png = function () {
  return { bytes: artPng_(this.pixels(), this.pw, this.ph), w: this.pw, h: this.ph };
};

// ---- the look: Assetto Corsa – black, white and red (the game's own colours); gold / silver / bronze for the places,
// purple for a record, green for a gain, yellow for One More Time (the timing screen's colours).
// Script Properties ART_STYLE (JSON; ?key=…&action=discord&do=style): accent (the red), texture (the carbon pattern), scale.
const ART_AC = {
  bg: '#0B0C0F', panel: '#171A20', panel2: '#21252D', line: '#2B3039', text: '#F4F5F7', soft: '#CDD1D8', muted: '#8E949F',
  dim: '#5F6571', red: '#E3132C', gold: '#F2B630', silver: '#C5CBD3', bronze: '#CD7E45', purple: '#A855F7', green: '#22C55E',
  yellow: '#FACC15', ink: '#0B0C0F'
};
const ART_STYLE_DEFAULT = { accent: '#E3132C', texture: true, scale: 2 };
function artStyleClean_(o) {
  o = o || {};
  const off = o.texture === false || o.texture === 0 || o.texture === '0' || o.texture === 'false' || o.texture === 'ki';
  return {
    accent: /^#[0-9a-fA-F]{6}$/.test(String(o.accent)) ? String(o.accent).toUpperCase() : ART_STYLE_DEFAULT.accent,
    texture: !off,
    scale: [1, 2, 3].indexOf(Number(o.scale)) >= 0 ? Number(o.scale) : 2
  };
}
function artStyle_() {
  let o = {};
  try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty('ART_STYLE') || '{}') || {}; } catch (err) { o = {}; }
  return artStyleClean_(o);
}
function artPalette_(st) {
  const P = {};
  Object.keys(ART_AC).forEach(function (k) { P[k] = artHex_(ART_AC[k]); });
  P.accent = artHex_(st.accent);
  P.medal = [P.gold, P.silver, P.bronze];
  return P;
}
const ART_WHITE_ = [1, 1, 1, 1];
// a metal: lighter at the top (a badge, a podium block)
function artMetal_(c, y, h) { return { lin: [0, y, 0, y + h], stops: [[0, artMix_(c, 0.62, ART_WHITE_)], [0.55, c], [1, artMix_(c, 0.78, ART_BLACK_)]] }; }

// ---- a board: what is drawn is collected first (the height is known only at the end), then drawn and saved
function ArtBoard_(w, kind, opt) {
  opt = opt || {};
  this.st = opt.style || artStyle_();
  this.P = artPalette_(this.st);
  this.W = w; this.kind = kind; this.tone = opt.tone || this.P.accent;
  this.pad = opt.pad || [14, 18, 12, 18];
  this.x = this.pad[3]; this.cw = w - this.pad[1] - this.pad[3]; this.y = this.pad[0];
  this.fixedH = opt.height || 0;
  this.deco = opt.deco || '';
  this.ops = [];
}
ArtBoard_.prototype.op = function (f) { this.ops.push(f); };
// a text style: size, font (c6 c7 c8i b5 b6), colour (or a paint) + { caps, ls, tnum, align, max, lh }
ArtBoard_.prototype.T = function (size, font, color, more) {
  return Object.assign({ size: size, font: font, color: color || this.P.text, lh: 1.25 }, more || {});
};
ArtBoard_.prototype.w = function (text, st) { return artMeasure_(st.max ? artFit_(text, st, st.max) : text, st); };
ArtBoard_.prototype.text = function (text, x, y, st) {
  text = String(text === undefined || text === null ? '' : text);
  const w = this.w(text, st);
  this.op(function (C, ox, oy) { C.text(text, x + ox, y + oy, st); });
  return w;
};
// a text with its capitals in the middle of a box (top, h)
ArtBoard_.prototype.ctext = function (text, x, top, h, st) { return this.text(text, x, artCapTop_(st, top, h), st); };
ArtBoard_.prototype.rr = function (x, y, w, h, r, paint, o) {
  this.op(function (C) { C.rrect(x, y, w, h, r, paint, o); });
};
ArtBoard_.prototype.poly = function (pts, paint) { this.op(function (C) { C.poly(pts, paint); }); };
ArtBoard_.prototype.icon = function (name, x, y, size, paint) {
  if (!artIconOk_(name)) return;
  this.op(function (C) { C.icon(name, x, y, size, paint); });
};
// a slanted badge (a parallelogram) with a text in it
ArtBoard_.prototype.badge = function (x, y, w, h, text, fill, color, o) {
  o = o || {};
  const sk = o.skew === undefined ? Math.round(h * 0.26) : o.skew;
  this.poly([[x + sk, y], [x + w, y], [x + w - sk, y + h], [x, y + h]], fill);
  if (text !== '' && text !== null && text !== undefined) {
    this.ctext(text, x + w / 2 + (o.dx || 0), y, h, this.T(o.size || h * 0.66, o.font || 'c8i', color, { caps: true, align: 'center', lh: 1, ls: o.ls || 0, tnum: true }));
  }
  return w;
};
// the place badge: 1–3 gold / silver / bronze, the others dark; n: a number or a text ('–')
ArtBoard_.prototype.place = function (x, y, n, h, w, o) {
  o = o || {};
  const P = this.P, i = Number(n), m = !o.plain && i >= 1 && i <= 3 ? P.medal[i - 1] : null;
  return this.badge(x, y, w || Math.round(h * 1.25), h, n === null || n === undefined ? '–' : String(n), m ? artMetal_(m, y, h) : (o.fill || P.panel2),
    m ? P.ink : (o.color || P.text), { size: o.size || h * 0.64 });
};
// a chip: a dark, slightly slanted label; parts: [{ t, st }], icon: { name, paint }; returns its width (h 24)
ArtBoard_.prototype.chipW = function (parts, icon) {
  const self = this;
  let w = 20 + (icon ? 21 : 0);
  parts.forEach(function (p, i) { w += self.w(p.t, p.st) + (i ? 6 : 0); });
  return w;
};
ArtBoard_.prototype.chip = function (x, y, parts, icon, o) {
  o = o || {};
  const self = this, h = o.h || 24, w = o.w || this.chipW(parts, icon);
  this.badge(x, y, w, h, '', o.fill || this.P.panel2, null, { skew: 5 });
  if (o.edge) this.poly([[x + 5, y], [x + 8, y], [x + 3, y + h], [x, y + h]], o.edge);
  let tx = x + 11;
  if (icon) { this.icon(icon.name, tx, y + (h - 15) / 2, 15, icon.paint || this.P.muted); tx += 21; }
  parts.forEach(function (p, i) { if (i) tx += 6; tx += self.ctext(p.t, tx, y, h, Object.assign({}, p.st, { max: Math.max(10, x + w - 8 - (o.reserve || 0) - tx) })); });
  return w;
};
// the header: a slanted tab (the kind of the picture), the title, the side text (right), a line under it
// h: { tab, title, side, sub, tone }
ArtBoard_.prototype.header = function (h) {
  const P = this.P, tone = h.tone || this.tone, top = this.y, tabH = 28, right = this.x + this.cw;
  let x = this.x, sideW = 0;
  if (h.side) {
    const sst = this.T(14, 'c7', P.muted, { caps: true, ls: 0.05, align: 'right', lh: 1, max: 220 });
    sideW = this.w(h.side, sst) + 16;
    this.ctext(h.side, right, top, tabH, sst);
  }
  if (h.tab) {
    const tst = this.T(15.5, 'c8i', P.text, { caps: true, ls: 0.05, align: 'center', lh: 1 });
    const sk = 8, tw = this.w(h.tab, tst) + 2 * sk + 16;
    this.poly([[x + sk, top], [x + tw, top], [x + tw - sk, top + tabH], [x, top + tabH]], artMetal_(tone, top, tabH));
    this.ctext(h.tab, x + tw / 2, top, tabH, tst);
    x += tw + 11;
  }
  if (h.title) this.ctext(h.title, x, top, tabH, this.T(24, 'c8i', P.text, { caps: true, ls: 0.01, lh: 1, max: right - sideW - x }));
  this.y = top + tabH;
  if (h.sub) {
    const st = this.T(13.5, 'b5', P.muted, { max: this.cw, lh: 1.2 });
    this.y += 6;
    this.text(h.sub, this.x, this.y, st);
    this.y += artLh_(st);
  }
  this.y += 9;
  this.rr(this.x, this.y, this.cw, 1, 0, P.line);
  this.rr(this.x, this.y - 0.5, 72, 2, 0, tone);
  this.y += 1;
};
// a small section title: icon + capitals
ArtBoard_.prototype.sec = function (text, iconName, mt, x, w) {
  const P = this.P, st = this.T(12.5, 'c7', P.muted, { caps: true, ls: 0.08, lh: 1.2, max: (w || this.cw) - 22 });
  x = x === undefined ? this.x : x;
  this.y += mt === undefined ? 12 : mt;
  let tx = x;
  if (iconName) { this.icon(iconName, tx, this.y + (artLh_(st) - 15) / 2, 15, this.tone); tx += 21; }
  this.text(text, tx, this.y, st);
  this.y += artLh_(st) + 6;
};
// the footer: a line, a small text on the left (1–2 lines), the CHT DRIFT JUDGE mark on the right
ArtBoard_.prototype.footer = function (text, lines) {
  const P = this.P, right = this.x + this.cw;
  this.y += 12;
  this.rr(this.x, this.y, this.cw, 1, 0, P.line);
  this.y += 7;
  const wst = this.T(13, 'c8i', P.muted, { caps: true, ls: 0.06, align: 'right', lh: 1.25 });
  const jw = this.text('Drift Judge', right, this.y, wst);
  const cw = this.text('CHT ', right - jw, this.y, Object.assign({}, wst, { color: P.accent }));
  this.icon('flag', right - jw - cw - 19, this.y + (artLh_(wst) - 15) / 2, 15, P.dim);
  let h = artLh_(wst);
  if (text) {
    const st = this.T(12, 'b5', P.dim, { lh: 1.25 }), maxW = this.cw - jw - cw - 44;
    const ls = artWrap_(text, st, maxW, lines || 1), self = this;
    ls.forEach(function (l, i) { self.text(l, self.x, self.y + 0.5 + i * artLh_(st), st); });
    h = Math.max(h, ls.length * artLh_(st));
  }
  this.y += h;
};
// the style made smaller (down to minSize) until the text fits maxW
function artShrink_(text, st, maxW, minSize) {
  let sz = st.size;
  while (sz > minSize && artMeasure_(text, Object.assign({}, st, { size: sz })) > maxW) sz -= 0.5;
  return Object.assign({}, st, { size: sz, max: maxW });
}
// a paragraph: wrapped lines; returns the height
ArtBoard_.prototype.para = function (text, x, y, st, maxW, maxLines) {
  const self = this, lines = artWrap_(text, st, maxW, maxLines || 3);
  lines.forEach(function (l, i) { self.text(l, x, y + i * artLh_(st), st); });
  return lines.length * artLh_(st);
};
// the background: black with the carbon pattern, the tone's glow, the checkered flag at the top right, the red edge
ArtBoard_.prototype.png = function (name) {
  const W = this.W, H = this.fixedH || Math.ceil(this.y + this.pad[2]);
  const C = new ArtCanvas_(W, H, this.st.scale);
  const P = this.P, tone = this.tone, R = 10;
  C.rrect(0, 0, W, H, R, P.bg);
  if (this.st.texture) C.rrect(0, 0, W, H, R, { carbon: 2.2, c: [1, 1, 1, 0.032] });
  C.rrect(0, 0, W, H, R, { rad: [0, 0, W * 0.62, H * 0.95], stops: [[0, artAlpha_(tone, 0.15)], [1, ART_CLEAR_]] });
  if (this.deco === 'stripes') {   // speed stripes at the bottom right
    C.rrect(W * 0.45, H * 0.35, W * 0.55, H * 0.65, [0, 0, R, 0], { stripes: [-60, 7, 11], c: artAlpha_(tone, 0.13), fade: [W * 0.5, H * 0.45, W, H] });
  }
  C.rrect(W - 210, 0, 210, 60, [0, R, 0, 0], { checker: 7, c: [1, 1, 1, 0.075], fade: [W - 210, 0, W - 20, 0] });
  C.rrect(R, 0, W * 0.7, 3, 0, { lin: [R, 0, W * 0.7 + R, 0], stops: [[0, tone], [0.5, artAlpha_(tone, 0.35)], [1, artAlpha_(tone, 0)]] });
  C.rrect(0, 0, W, H, R, [1, 1, 1, 0.07], { stroke: 1 });
  this.ops.forEach(function (f) { f(C, 0, 0); });
  const out = C.png();
  return artBlob_(out.bytes, name || 'kep.png');
};
function artBlob_(bytes, name) {
  const arr = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
  return Utilities.newBlob(arr, 'image/png', name);
}
// the line box height of a text style
function artLh_(st) { return st.size * (st.lh || 1.3); }

// ---- the CHT boards (each returns a PNG blob). The data comes from the Discord functions (dc…) above.
// the tests look at what was drawn: artTraceOn_() starts a list of { k: board, d: its data }
let ART_TRACE = null;
function artTraceOn_() { ART_TRACE = []; return ART_TRACE; }
function artTrace_(k, d) { if (ART_TRACE) ART_TRACE.push({ k: k, d: d }); }

// A ranking. d.mode: 'top' – the TOP 5 as a timing tower (place, driver + car, Line / Angle / Stílus, points, gap,
// the best per car under it); 'standings' – the championship table; else the result of a competition (podium blocks,
// the rest beside them, the judges' agreement).
// d: { tab, title, side, sub, entries: [{ name, value, score, line, angle, style, gap, sub, extra, rankText, muted }],
// section: { title, icon, rows: [{ left, mid, value }] }, chipsTitle, chipsIcon, chips: [{ text }], footer, empty }
function artLeaderboard_(d, file) {
  artTrace_('leaderboard', d);
  if (d.mode === 'top') return artTop_(d, file);
  if (d.mode === 'standings') return artStandings_(d, file);
  return artResult_(d, file);
}
function artEmpty_(B, text) {
  B.y += 12;
  B.rr(B.x, B.y, B.cw, 56, 4, B.P.panel);
  B.ctext(text, B.x + B.cw / 2, B.y, 56, B.T(15, 'b6', B.P.muted, { align: 'center' }));
  B.y += 56;
}
function artTop_(d, file) {
  const B = new ArtBoard_(600, 'top');
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'TOP 5', title: d.title, side: d.side, sub: d.sub });
  const rows = d.entries || [];
  if (!rows.length) { artEmpty_(B, d.empty || 'Még nincs eredmény.'); B.footer(d.footer); return B.png(file || 'top5.png'); }
  const nameX = x + 50, cL = x + 292, cA = x + 344, cS = x + 396, cP = x + 486, cG = x + cw - 10;
  const nameW = cL - 40 - nameX;
  B.y += 9;
  const hst = B.T(10.5, 'b6', P.dim, { caps: true, ls: 0.1, lh: 1.2 });
  B.text(d.subLabel || 'Pilóta / autó', nameX, B.y, hst);
  [['Line', cL], ['Angle', cA], ['Stílus', cS]].forEach(function (c) { B.text(c[0], c[1], B.y, Object.assign({}, hst, { align: 'center' })); });
  B.text('Pont', cP, B.y, Object.assign({}, hst, { align: 'right' }));
  B.text('Hátrány', cG, B.y, Object.assign({}, hst, { align: 'right' }));
  B.y += artLh_(hst) + 4;
  const rh = 35, gap = 3;
  const nst = B.T(17, 'c7', P.text, { caps: true, lh: 1.05, max: nameW }), sst = B.T(12, 'b5', P.muted, { lh: 1.15, max: nameW });
  const vst = B.T(15.5, 'c6', P.soft, { tnum: true, align: 'center', lh: 1 });
  rows.forEach(function (e, i) {
    const ry = B.y + i * (rh + gap), first = i === 0;
    B.rr(x, ry, cw, rh, 4, first ? { lin: [x, 0, x + cw, 0], stops: [[0, artMix_(P.gold, 0.24, P.panel)], [0.55, P.panel]] } : P.panel);
    B.place(x + 7, ry + 5, i + 1, 25, 33);
    if (e.sub) {
      const top = ry + (rh - artLh_(nst) - artLh_(sst) + 1) / 2;
      B.text(e.name, nameX, top, nst);
      B.text(e.sub, nameX, top + artLh_(nst) - 1, sst);
    } else B.ctext(e.name, nameX, ry, rh, nst);
    B.ctext(e.line || '–', cL, ry, rh, vst);
    B.ctext(e.angle || '–', cA, ry, rh, vst);
    B.ctext(e.style || '–', cS, ry, rh, vst);
    B.ctext(e.value, cP, ry, rh, B.T(25, 'c8i', first ? P.gold : P.text, { tnum: true, align: 'right', lh: 1 }));
    if (!first && e.gap) B.ctext('−' + e.gap, cG, ry, rh, B.T(14.5, 'c6', P.muted, { tnum: true, align: 'right', lh: 1 }));
    const k = Math.max(0, Math.min(1, (Number(e.score) || 0) / 100));
    if (k) B.rr(nameX, ry + rh - 2.5, (x + cw - 10 - nameX) * k, 2, 1, first ? artAlpha_(P.gold, 0.9) : artAlpha_(P.accent, 0.6));
  });
  B.y += rows.length * (rh + gap) - gap;
  const sec = d.section && d.section.rows ? d.section.rows : [];
  if (sec.length) {   // the title on the first line, then the chips (at most two lines; what does not fit: "+N")
    B.y += 11;
    const lst = B.T(12, 'c7', P.muted, { caps: true, ls: 0.08, lh: 1 });
    B.icon(d.section.icon || 'car', x, B.y + 4.5, 15, B.tone);
    const lw = 21 + B.ctext(d.section.title, x + 21, B.y, 24, lst) + 12;
    const cst = B.T(13.5, 'c7', P.text, { caps: true, lh: 1 }), mst = B.T(12.5, 'b5', P.muted, { lh: 1 }), vs = B.T(13.5, 'c7', P.gold, { tnum: true, lh: 1 });
    const h = 24, gx = 6, gy = 5;
    const chips = sec.map(function (e) { const parts = [{ t: e.left, st: cst }, { t: e.mid, st: mst }, { t: e.value, st: vs }]; return { parts: parts, w: B.chipW(parts) }; });
    let line = 0, cx = x + lw, shown = 0;
    const place = [];
    for (let i = 0; i < chips.length; i++) {
      const w = Math.min(chips[i].w, cw - (line ? 0 : lw));
      if (cx + w > x + cw) { line++; cx = x; }
      if (line >= 2) break;
      place.push({ c: chips[i], x: cx, y: B.y + line * (h + gy), w: w });
      cx += w + gx; shown++;
    }
    if (shown < chips.length) {
      const more = { t: '+' + (chips.length - shown), st: B.T(13.5, 'c7', P.muted, { lh: 1 }) };
      let last = place[place.length - 1];
      while (last && last.x + last.w + gx + B.chipW([more]) > x + cw) { place.pop(); shown--; more.t = '+' + (chips.length - shown); last = place[place.length - 1]; }
      place.push({ c: { parts: [more] }, x: last ? last.x + last.w + gx : x + lw, y: last ? last.y : B.y, w: B.chipW([more]) });
    }
    place.forEach(function (p) { B.chip(p.x, p.y, p.c.parts, null, { w: p.w }); });
    B.y = (place.length ? place[place.length - 1].y : B.y) + h;
  }
  B.footer(d.footer);
  return B.png(file || 'top5.png');
}
// the championship standings: a table (two columns when long), the leader in gold
function artStandings_(d, file) {
  const rows = d.entries || [];
  const two = rows.length > 6;
  const B = new ArtBoard_(600, 'standings');
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Bajnokság', title: d.title, side: d.side, sub: d.sub });
  if (!rows.length) { artEmpty_(B, d.empty || 'Még nincs eredmény.'); B.footer(d.footer, 2); return B.png(file || 'bajnoksag.png'); }
  B.y += 10;
  const cols = two ? 2 : 1, gx = 14, colW = (cw - gx * (cols - 1)) / cols, per = Math.ceil(rows.length / cols);
  const rh = two ? 27 : 30, gap = 3;
  const nst = B.T(two ? 15 : 16.5, 'c7', P.text, { caps: true, lh: 1 }), xst = B.T(12, 'b5', P.muted, { lh: 1, align: 'right' });
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < per; r++) {
      const i = c * per + r, e = rows[i];
      if (!e) continue;
      const cx = x + c * (colW + gx), ry = B.y + r * (rh + gap), first = i === 0;
      B.rr(cx, ry, colW, rh, 4, first ? { lin: [cx, 0, cx + colW, 0], stops: [[0, artMix_(P.gold, 0.24, P.panel)], [0.6, P.panel]] } : P.panel);
      B.place(cx + 5, ry + 4, i + 1, rh - 8, Math.round((rh - 8) * 1.3));
      const vw = B.ctext(e.value, cx + colW - 44, ry, rh, B.T(two ? 19 : 21, 'c8i', first ? P.gold : P.text, { tnum: true, align: 'right', lh: 1 }));
      B.ctext('pont', cx + colW - 40, ry, rh, B.T(11, 'b6', P.dim, { caps: true, ls: 0.06, lh: 1 }));
      let wx = cx + colW - 44 - vw - 12;
      if (e.wins || e.extra) {
        const ew = B.ctext(two ? String(e.wins || parseInt(e.extra, 10) || '') : e.extra, wx, ry, rh, Object.assign({}, xst, two ? { font: 'c7', size: 13, color: P.gold } : {}));
        B.icon('trophy', wx - ew - 16, ry + (rh - 13) / 2, 13, P.gold);
        wx -= ew + 23;
      }
      const nx = cx + 5 + Math.round((rh - 8) * 1.3) + 9;
      B.ctext(e.name, nx, ry, rh, Object.assign({}, nst, { max: wx - nx }));
    }
  }
  B.y += per * (rh + gap) - gap;
  B.footer(d.footer, 2);
  return B.png(file || 'bajnoksag.png');
}
// the result of a competition: the podium as three blocks (2 – 1 – 3), the rest beside them, the judges' agreement
function artResult_(d, file) {
  const entries = d.entries || [];
  const top = entries.slice(0, 3), rest = entries.slice(3);
  const side = rest.length <= 8;
  const B = new ArtBoard_(600, 'result');
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Végeredmény', title: d.title, side: d.side, sub: d.sub });
  if (!entries.length) { artEmpty_(B, d.empty || 'Még nincs eredmény.'); B.footer(d.footer); return B.png(file || 'vegeredmeny.png'); }
  B.y += 12;
  const podW = side ? 288 : cw, y0 = B.y;
  const podH = artPodium_(B, side ? x : x + (cw - 300) / 2, y0, side ? podW : 300, top, false);
  let listH = 0;
  if (rest.length) {
    const lx = side ? x + podW + 16 : x, lw = side ? cw - podW - 16 : cw;
    const cols = side ? 1 : (rest.length > 10 ? 3 : 2), gx = 10, colW = (lw - gx * (cols - 1)) / cols, per = Math.ceil(rest.length / cols);
    const rh = side ? (rest.length > 6 ? 24 : 27) : 26, gap = 3;
    listH = per * (rh + gap) - gap;
    const ly = side ? y0 + Math.max(0, (podH - listH) / 2) : y0 + podH + 14;
    const nst = B.T(cols > 2 ? 13.5 : 15, 'c7', P.text, { caps: true, lh: 1 }), vst = B.T(cols > 2 ? 11 : 12.5, 'c6', P.muted, { caps: true, ls: 0.03, align: 'right', lh: 1 });
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < per; r++) {
        const e = rest[c * per + r];
        if (!e) continue;
        const cx = lx + c * (colW + gx), ry = ly + r * (rh + gap);
        B.rr(cx, ry, colW, rh, 3, e.muted ? artAlpha_(P.panel, 0.55) : P.panel);
        const bw = Math.round((rh - 6) * (cols > 2 ? 1.75 : 1.55));
        B.place(cx + 4, ry + 3, (e.rankText || String(c * per + r + 4)).replace(/\.$/, ''), rh - 6, bw, { plain: true, size: (rh - 6) * 0.62 });
        const vw = B.ctext(e.value || '', cx + colW - 8, ry, rh, Object.assign({}, vst, { color: e.muted ? P.dim : (e.value === 'Kvali' ? P.muted : P.soft) }));
        B.ctext(e.name, cx + 4 + bw + 8, ry, rh, Object.assign({}, nst, { color: e.muted ? P.muted : P.text, max: colW - bw - 22 - vw }));
      }
    }
    if (!side) listH += podH + 14;
  }
  B.y = y0 + (side ? Math.max(podH, listH) : (rest.length ? listH : podH));
  if (d.chips && d.chips.length) {
    B.y += 14;
    const lst = B.T(12.5, 'c7', P.muted, { caps: true, ls: 0.08, lh: 1 });
    let cx = x;
    if (d.chipsTitle) {
      if (d.chipsIcon) { B.icon(d.chipsIcon, cx, B.y + (24 - 16) / 2, 16, B.tone); cx += 22; }
      cx += B.ctext(d.chipsTitle, cx, B.y, 24, lst) + 12;
    }
    const cst = B.T(13, 'c7', P.soft, { caps: true, lh: 1, tnum: true });
    let cy = B.y;
    d.chips.forEach(function (c) {
      const parts = [{ t: c.text, st: cst }], w = Math.min(B.chipW(parts), cw);
      if (cx + w > x + cw && cx > x) { cx = x; cy += 29; }
      B.chip(cx, cy, parts, null, { w: w });
      cx += w + 6;
    });
    B.y = cy + 24;
  }
  B.footer(d.footer);
  return B.png(file || 'vegeredmeny.png');
}
// the podium blocks (2 – 1 – 3) in (x, y, w); big: the Facebook picture. Returns the height.
function artPodium_(B, x, y, w, top, big) {
  const P = B.P, gap = big ? 14 : 9, bw = (w - 2 * gap) / 3;
  const hs = big ? [150, 112, 88] : [86, 64, 50];
  const order = [1, 0, 2];
  const nst = function (i) { return B.T(big ? (i ? 21 : 25) : (i ? 15 : 17), 'c8i', P.text, { caps: true, lh: 1.05, align: 'center' }); };
  const vst = B.T(big ? 14 : 11.5, 'b6', P.muted, { caps: true, ls: 0.05, lh: 1.2, align: 'center' });
  const xst = B.T(big ? 13.5 : 11, 'b5', P.dim, { lh: 1.2, align: 'center' });
  const icon = big ? 34 : 24;
  // the text above each block: name (one or two lines), the stage / points, the extra
  const textH = function (i, e) {
    if (!e) return 0;
    const lines = artWrap_(e.name, nst(i), bw + 6, 2).length;
    return lines * artLh_(nst(i)) + (e.value ? artLh_(vst) : 0) + (e.extra ? artLh_(xst) : 0) + (i === 0 ? icon + 4 : 0);
  };
  let H = 0;
  order.forEach(function (i) { H = Math.max(H, textH(i, top[i]) + 6 + hs[i]); });
  const base = y + H;
  order.forEach(function (i, k) {
    const e = top[i], bx = x + k * (bw + gap), h = hs[i], by = base - h, m = P.medal[i];
    // the block
    B.rr(bx, by, bw, h, [4, 4, 0, 0], { lin: [0, by, 0, base], stops: [[0, artMix_(m, 0.9, ART_WHITE_)], [0.18, m], [1, artMix_(m, 0.45, P.bg)]] });
    B.rr(bx, by, bw, 3, [4, 4, 0, 0], artMix_(m, 0.45, ART_WHITE_));
    B.rr(bx, by + h * 0.35, bw, h * 0.65, 0, { stripes: [-60, 5, 9], c: artAlpha_(ART_WHITE_, 0.06), fade: [0, by + h, 0, by + h * 0.35] });
    B.ctext(String(i + 1), bx + bw / 2, by + 4, Math.min(h - 8, big ? 80 : 48), B.T(big ? (i ? 56 : 72) : (i ? 32 : 40), 'c8i', artAlpha_(P.ink, 0.82), { align: 'center', lh: 1 }));
    if (!e) return;
    let ty = by - 6 - textH(i, e);
    if (i === 0) { B.icon('trophy', bx + (bw - icon) / 2, ty, icon, artMetal_(P.gold, ty, icon)); ty += icon + 4; }
    artWrap_(e.name, nst(i), bw + 6, 2).forEach(function (l) { B.text(l, bx + bw / 2, ty, nst(i)); ty += artLh_(nst(i)); });
    if (e.value) { B.text(e.value, bx + bw / 2, ty, Object.assign({}, vst, { color: i === 0 ? P.gold : P.muted })); ty += artLh_(vst); }
    if (e.extra) B.text(e.extra, bx + bw / 2, ty, xst);
  });
  return H;
}

// A card: the new track record (d.variant 'record') or the announcement of a competition ('announce').
function artCard_(d, file) {
  artTrace_('card', d);
  return d.variant === 'announce' ? artAnnounce_(d, file) : artRecord_(d, file);
}
// the new track record: purple (the timing screen's fastest), the driver on the left, the points in a box on the right
// d: { tab, title (track), side (layout), name, car, value, delta, prev, footer }
function artRecord_(d, file) {
  const purple = artHex_(ART_AC.purple);
  const B = new ArtBoard_(600, 'record', { tone: purple, deco: 'stripes' });
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Új pályacsúcs', title: d.title, side: d.side });
  B.y += 14;
  const y0 = B.y, boxW = 196, lw = cw - boxW - 22;
  const lab = B.T(11, 'b6', P.dim, { caps: true, ls: 0.14, lh: 1.2 });
  let y = y0;
  B.text('Pilóta', x, y, lab); y += artLh_(lab) + 1;
  let ns = 48;
  const nst = function (sz) { return B.T(sz, 'c8i', P.text, { caps: true, lh: 1.02 }); };
  while (ns > 28 && B.w(d.name, nst(ns)) > lw) ns -= 1;
  B.text(d.name, x, y, Object.assign(nst(ns), { max: lw })); y += artLh_(nst(ns)) + 5;
  if (d.car) {
    B.icon('car', x, y + 1, 19, purple);
    B.text(d.car, x + 26, y, B.T(17, 'c7', P.soft, { caps: true, lh: 1.2, max: lw - 26 }));
    y += artLh_(B.T(17, 'c7', P.soft, { lh: 1.2 }));
  }
  if (d.prev) {
    y += 12;
    B.text('Az előző csúcs', x, y, lab); y += artLh_(lab) + 1;
    B.text(d.prev, x, y, B.T(15.5, 'c7', P.muted, { caps: true, lh: 1.2, max: lw }));
    y += artLh_(B.T(15.5, 'c7', P.muted, { lh: 1.2 }));
  }
  const bx = x + cw - boxW, bh = Math.max(y - y0, d.delta ? 132 : 112);
  B.rr(bx, y0, boxW, bh, 6, { lin: [0, y0, 0, y0 + bh], stops: [[0, artMix_(purple, 0.3, P.panel)], [1, artMix_(purple, 0.08, P.panel)]] });
  B.rr(bx, y0, boxW, bh, 6, artAlpha_(purple, 0.7), { stroke: 1.5 });
  const pl = B.T(11, 'b6', artMix_(purple, 0.55, ART_WHITE_), { caps: true, ls: 0.16, align: 'center', lh: 1.2 });
  B.text('Pont', bx + boxW / 2, y0 + 11, pl);
  const vy = y0 + 11 + artLh_(pl) + 2;
  B.text(d.value, bx + boxW / 2, vy, B.T(58, 'c8i', { lin: [0, vy, 0, vy + 58], stops: [[0, ART_WHITE_], [1, artMix_(purple, 0.45, ART_WHITE_)]] }, { tnum: true, align: 'center', lh: 1 }));
  if (d.delta) {
    const gst = B.T(16, 'c7', P.green, { tnum: true, lh: 1 }), parts = [{ t: d.delta, st: gst }];
    const w = B.chipW(parts, { name: 'up' }), cy = y0 + bh - 34;
    B.chip(bx + (boxW - w) / 2, cy, parts, { name: 'up', paint: P.green }, { w: w, fill: artMix_(P.green, 0.16, P.panel) });
  }
  B.y = y0 + bh;
  B.footer(d.footer);
  return B.png(file || 'palyacsucs.png');
}
// the announcement: the competition's name big, when and which championship in two boxes, the format in three columns
// d: { tab, title (track · layout), name, start, season, items: [{ icon, label, value }], note, footer }
function artAnnounce_(d, file) {
  const B = new ArtBoard_(600, 'announce', { deco: 'stripes' });
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Új verseny', title: d.title, side: d.side });
  B.y += 12;
  const tst = B.T(36, 'c8i', P.text, { caps: true, lh: 1.0 });
  artWrap_(d.name, tst, cw, 2).forEach(function (l) { B.text(l, x, B.y, tst); B.y += artLh_(tst); });
  const boxes = [];
  if (d.start) boxes.push({ icon: 'calendar', label: 'Időpont', value: d.start });
  if (d.season) boxes.push({ icon: 'trophy', label: 'Bajnokság', value: d.season });
  if (boxes.length) {
    B.y += 12;
    const gx = 10, bw = (cw - gx * (boxes.length - 1)) / boxes.length, bh = 54;
    const lab = B.T(10.5, 'b6', P.dim, { caps: true, ls: 0.12, lh: 1.2 }), vst = B.T(19, 'c7', P.text, { caps: true, lh: 1.1 });
    boxes.forEach(function (b, i) {
      const bx = x + i * (bw + gx);
      B.rr(bx, B.y, bw, bh, 4, P.panel);
      B.rr(bx, B.y, 3, bh, [4, 0, 0, 4], B.tone);
      B.icon(b.icon, bx + 14, B.y + (bh - 24) / 2, 24, B.tone);
      B.text(b.label, bx + 48, B.y + 8, lab);
      B.text(b.value, bx + 48, B.y + 8 + artLh_(lab), artShrink_(b.value, vst, bw - 58, 14));
    });
    B.y += bh;
  }
  const items = d.items || [];
  if (items.length) {
    B.y += 14;
    const gx = 14, iw = (cw - gx * (items.length - 1)) / items.length;
    const lab = B.T(10.5, 'b6', P.dim, { caps: true, ls: 0.12, lh: 1.2 }), vst = B.T(14, 'b5', P.soft, { lh: 1.25 });
    let h = 0;
    items.forEach(function (it, i) {
      const ix = x + i * (iw + gx);
      B.icon(it.icon, ix, B.y + 1, 17, P.muted);
      B.text(it.label, ix + 24, B.y + 2, lab);
      const ph = B.para(it.value, ix, B.y + 22, vst, iw, 2);
      h = Math.max(h, 22 + ph);
    });
    B.y += h;
  }
  if (d.note) { B.y += 10; B.y += B.para(d.note, x, B.y, B.T(14, 'b5', P.muted, { lh: 1.25 }), cw, 2); }
  B.footer(d.footer);
  return B.png(file || 'bejelento.png');
}

// The weekly summary: four number tiles, what happened, the week's best three.
// d: { tab, title (the dates), kpis: [{ value, label }], facts: [{ icon, value, label, sub }], lists: [{ title, icon, entries, empty }], footer }
function artStats_(d, file) {
  artTrace_('stats', d);
  const B = new ArtBoard_(600, 'stats');
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Heti összefoglaló', title: d.title, side: d.side });
  if (d.kpis && d.kpis.length) {
    B.y += 12;
    const n = d.kpis.length, gx = 8, w = (cw - gx * (n - 1)) / n, h = 56;
    const nst = B.T(30, 'c8i', P.text, { tnum: true, lh: 1 }), lst = B.T(11, 'b6', P.muted, { caps: true, ls: 0.1, lh: 1.2 });
    d.kpis.forEach(function (k, i) {
      const kx = x + i * (w + gx);
      B.rr(kx, B.y, w, h, 4, P.panel);
      B.rr(kx, B.y, w, 2, [4, 4, 0, 0], i === 0 ? B.tone : P.line);
      B.text(k.value, kx + 12, B.y + 8, Object.assign({}, nst, { max: w - 20 }));
      B.text(k.label, kx + 12, B.y + 8 + 30 + 2, Object.assign({}, lst, { max: w - 20 }));
    });
    B.y += h;
  }
  const facts = d.facts || [], list = d.lists && d.lists[0];
  const y0 = B.y + 6;
  let leftH = 0, rightH = 0;
  const two = facts.length && list;
  const lw = two ? 300 : cw, rx = two ? x + lw + 16 : x, rw = two ? cw - lw - 16 : cw;
  if (facts.length) {
    B.y = y0;
    B.sec('A hét eseményei', 'flash', 8, x, lw);
    const vst = B.T(15.5, 'c7', P.text, { caps: true, lh: 1.15 }), lst = B.T(13, 'b5', P.muted, { lh: 1.15 }), sst = B.T(12, 'b5', P.dim, { lh: 1.2 });
    facts.forEach(function (f) {
      B.icon(f.icon, x, B.y + 1, 17, B.tone);
      const vw = B.text(f.value, x + 24, B.y, Object.assign({}, vst, { max: lw - 24 }));
      B.text(f.label, x + 24 + vw + 6, B.y + 2, Object.assign({}, lst, { max: Math.max(10, lw - 30 - vw) }));
      B.y += artLh_(vst);
      if (f.sub) { B.text(f.sub, x + 24, B.y, Object.assign({}, sst, { max: lw - 24 })); B.y += artLh_(sst); }
      B.y += 6;
    });
    leftH = B.y - y0 - 6;
  }
  if (list) {
    B.y = y0;
    B.sec(list.title, list.icon || 'trophy', 8, rx, rw);
    if (!list.entries.length) { const st = B.T(13, 'b5', P.muted, { lh: 1.25 }); B.y += B.para(list.empty || '', rx, B.y, st, rw, 2); }
    const rh = 34, nst = B.T(15, 'c7', P.text, { caps: true, lh: 1.05 }), est = B.T(11.5, 'b5', P.muted, { lh: 1.15 });
    list.entries.forEach(function (e, i) {
      const ry = B.y;
      B.rr(rx, ry, rw, rh, 3, P.panel);
      B.place(rx + 5, ry + 6, i + 1, 22, 28);
      const vw = B.ctext(e.value, rx + rw - 8, ry, rh, B.T(19, 'c8i', i === 0 ? P.gold : P.text, { tnum: true, align: 'right', lh: 1 }));
      const nx = rx + 42, mw = rw - 42 - vw - 14;
      if (e.extra) {
        const top = ry + (rh - artLh_(nst) - artLh_(est)) / 2;
        B.text(e.name, nx, top, Object.assign({}, nst, { max: mw }));
        B.text(e.extra, nx, top + artLh_(nst), Object.assign({}, est, { max: mw }));
      } else B.ctext(e.name, nx, ry, rh, Object.assign({}, nst, { max: mw }));
      B.y += rh + 4;
    });
    rightH = B.y - y0 - 4;
  }
  B.y = y0 + Math.max(leftH, rightH);
  B.footer(d.footer);
  return B.png(file || 'heti.png');
}

// The qualifying, live: who drives now, who is next, best and second run (two columns when long).
// d: { tab, title, side, sub, now, next, rows: [{ place, name, best, second, bestZero, secondZero, out, why }], footer }
function artQuali_(d, file) {
  artTrace_('quali', d);
  const rows = d.rows || [];
  const two = rows.length > 8;
  const B = new ArtBoard_(600, 'quali');
  const P = B.P, x = B.x, cw = B.cw;
  B.header({ tab: d.tab || 'Kvalifikáció', title: d.title, side: d.side, sub: d.sub });
  if (d.now || d.next) {
    B.y += 10;
    let cx = x;
    const nst = B.T(13.5, 'c7', P.text, { caps: true, lh: 1 }), kst = B.T(12, 'c8i', P.text, { caps: true, ls: 0.06, lh: 1 });
    if (d.now) {
      const parts = [{ t: 'Most', st: kst }, { t: d.now, st: nst }];
      const w = B.chipW(parts) + 14;
      B.chip(cx, B.y, parts, null, { w: w, reserve: 14, fill: artMix_(P.accent, 0.3, P.panel2) });
      B.rr(cx + w - 14, B.y + 8.5, 7, 7, 3.5, P.accent);   // the "live" dot
      cx += w + 8;
    }
    if (d.next) {
      const parts = [{ t: 'Készül', st: Object.assign({}, kst, { color: P.muted }) }, { t: d.next, st: nst }];
      B.chip(cx, B.y, parts, { name: 'stopwatch' });
    }
    B.y += 24;
  }
  B.y += 10;
  const cols = two ? 2 : 1, gx = 14, colW = (cw - gx * (cols - 1)) / cols, per = Math.ceil(rows.length / cols);
  const rh = two ? 27 : 30, gap = 3;
  const cBest = colW - (two ? 60 : 70), cSec = colW - (two ? 8 : 10);
  const hst = B.T(10.5, 'b6', P.dim, { caps: true, ls: 0.1, lh: 1.2, align: 'right' });
  for (let c = 0; c < cols; c++) {
    const cx = x + c * (colW + gx);
    B.text('Pilóta', cx + 50, B.y, Object.assign({}, hst, { align: 'left' }));
    B.text('Legjobb', cx + cBest, B.y, hst);
    B.text('Másik', cx + cSec, B.y, hst);
  }
  B.y += artLh_(hst) + 4;
  const nst = B.T(two ? 14.5 : 16.5, 'c7', P.text, { caps: true, lh: 1 });
  const bst = B.T(two ? 17 : 20, 'c8i', P.text, { tnum: true, align: 'right', lh: 1 }), sst = B.T(two ? 13.5 : 15, 'c6', P.muted, { tnum: true, align: 'right', lh: 1 });
  const zst = B.T(12.5, 'c7', P.accent, { caps: true, ls: 0.04, align: 'right', lh: 1 });
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < per; r++) {
      const q = rows[c * per + r];
      if (!q) continue;
      const cx = x + c * (colW + gx), ry = B.y + r * (rh + gap);
      B.rr(cx, ry, colW, rh, 3, q.out ? artAlpha_(P.panel, 0.55) : P.panel);
      B.place(cx + 5, ry + 4, q.out ? '–' : q.place, rh - 8, 34, q.out ? { plain: true, color: P.dim } : {});
      let nmax = cBest - (two ? 56 : 70) - 50;
      if (q.out) {
        const ww = B.ctext(q.why || 'kiesett', cx + cSec, ry, rh, Object.assign({}, zst, { color: artMix_(P.accent, 0.7, P.muted), max: colW * 0.5 }));
        nmax = cSec - ww - 14 - 50;
      }
      B.ctext(q.name, cx + 50, ry, rh, Object.assign({}, nst, { color: q.out ? P.muted : P.text, max: nmax }));
      if (!q.out) {
        B.ctext(q.bestZero ? 'nullás' : (q.best || '–'), cx + cBest, ry, rh, q.bestZero ? zst : bst);
        B.ctext(q.secondZero ? 'nullás' : (q.second || '–'), cx + cSec, ry, rh, q.secondZero ? zst : sst);
      }
    }
  }
  B.y += per * (rh + gap) - gap;
  B.footer(d.footer);
  return B.png(file || 'kvalifikacio.png');
}

// The tandem bracket (live, and at the end): one column a round, the winner of a battle white with a red edge, the
// battle now outlined in red with an ÉLŐ tag, the champion in gold with the trophy at the end. Top 32: the two halves
// face each other. d: { tab, title, side, sub, rounds: [{ name, battles: [{ a, b, seedA, seedB, winner, omt, current, bye }] }], champion, footer }
function artBracket_(d, file) {
  artTrace_('bracket', d);
  const rounds = d.rounds || [];
  const first = rounds.length ? rounds[0].battles.length : 1;
  const mirror = first >= 16;
  const BW = 136, BH = 46, GX = 20, GY = 8, CHW = 112;
  const half = mirror ? rounds.length - 1 : rounds.length;
  const W0 = mirror ? 2 * half * (BW + GX) + BW : rounds.length * (BW + GX) + CHW;
  const B = new ArtBoard_(Math.max(600, W0 + 34), 'bracket');
  const P = B.P;
  B.header({ tab: d.tab || 'Tandem', title: d.title, side: d.side, sub: d.sub });
  B.y += 12;
  const tst = B.T(11, 'b6', P.dim, { caps: true, ls: 0.12, align: 'center', lh: 1.2 });
  const top = B.y + artLh_(tst) + 6;
  const rows0 = mirror ? first / 2 : first;
  const areaH = rows0 * BH + (rows0 - 1) * GY;
  const ox = B.x + (B.cw - W0) / 2;
  const pos = [];
  rounds.forEach(function (round, r) {
    pos[r] = [];
    const n = round.battles.length;
    round.battles.forEach(function (b, i) {
      let col, idx, cnt, right = false;
      if (!mirror) { col = r; idx = i; cnt = n; }
      else if (r === rounds.length - 1) { col = half; idx = 0; cnt = 1; }
      else { right = i >= n / 2; idx = right ? i - n / 2 : i; cnt = n / 2; col = right ? 2 * half - r : r; }
      const slot = areaH / cnt;
      pos[r][i] = { x: ox + col * (BW + GX), y: top + slot * (idx + 0.5), right: right };
    });
  });
  rounds.forEach(function (round, r) {
    const cols = mirror && r < rounds.length - 1 ? [r, 2 * half - r] : [mirror ? half : r];
    cols.forEach(function (col) { B.text(round.name || '', ox + col * (BW + GX) + BW / 2, B.y, tst); });
  });
  // connectors: the winner's way in red
  rounds.forEach(function (round, r) {
    if (r + 1 >= rounds.length) return;
    round.battles.forEach(function (b, i) {
      const a = pos[r][i], t = pos[r + 1][Math.floor(i / 2)];
      if (!a || !t) return;
      const fromX = a.right ? a.x : a.x + BW, toX = t.right || (mirror && r + 1 === rounds.length - 1 && a.right) ? t.x + BW : t.x;
      const midX = (fromX + toX) / 2;
      const c = b.winner && b.a && b.b ? artAlpha_(P.accent, 0.8) : P.line;
      B.rr(Math.min(fromX, midX), a.y - 1, Math.abs(midX - fromX), 2, 0, c);
      B.rr(midX - 1, Math.min(a.y, t.y) - 1, 2, Math.abs(t.y - a.y) + 2, 0, c);
      B.rr(Math.min(midX, toX), t.y - 1, Math.abs(toX - midX), 2, 0, c);
    });
  });
  const nst = B.T(13.5, 'c7', P.soft, { caps: true, lh: 1 }), wst = B.T(13.5, 'c7', P.text, { caps: true, lh: 1 }), lst = B.T(13.5, 'c6', P.dim, { caps: true, lh: 1 });
  const sdst = B.T(11, 'c6', P.dim, { align: 'center', tnum: true, lh: 1 });
  rounds.forEach(function (round, r) {
    round.battles.forEach(function (b, i) {
      const p = pos[r][i];
      if (!p) return;
      const x = p.x, y = p.y - BH / 2;
      if (b.current) B.rr(x - 1, y - 1, BW + 2, BH + 2, 4, artAlpha_(P.accent, 0.45), { blur: 14 });
      B.rr(x, y, BW, BH, 3, P.panel);
      B.rr(x, y, 20, BH, [3, 0, 0, 3], P.panel2);
      B.rr(x + 20, y + BH / 2 - 0.5, BW - 20, 1, 0, P.line);
      if (b.current) B.rr(x, y, BW, BH, 3, P.accent, { stroke: 1.5 });
      ['a', 'b'].forEach(function (sd, k) {
        const ry = y + k * BH / 2, rh = BH / 2;
        const name = b[sd], seed = sd === 'a' ? b.seedA : b.seedB;
        const won = b.winner === sd, lost = b.winner && b.winner !== sd;
        if (won) B.rr(x + 20, ry + 3, 3, rh - 6, 1, P.accent);
        if (seed) B.ctext(String(seed), x + 10, ry, rh, sdst);
        const st = Object.assign({}, won ? wst : (lost || !name ? lst : nst), { max: BW - 36 });
        B.ctext(name || (b.bye ? 'bye' : '…'), x + 29, ry, rh, st);
      });
      if (b.current) B.badge(x + BW - 44, y - 9, 40, 16, 'Élő', P.accent, P.text, { size: 10.5, skew: 4 });
      if (b.omt) B.badge(x + BW - 35, y + BH / 2 - 5.5, 31, 11, 'OMT', P.yellow, P.ink, { size: 8.5, skew: 3 });   // on the line between the two: no name under it
    });
  });
  if (!mirror) {
    const last = pos[rounds.length - 1] && pos[rounds.length - 1][0];
    if (last) {
      const cx = ox + rounds.length * (BW + GX), cy = last.y, has = !!d.champion, h = 58;
      B.rr(ox + (rounds.length - 1) * (BW + GX) + BW, cy - 1, GX, 2, 0, has ? artAlpha_(P.accent, 0.8) : P.line);
      B.rr(cx, cy - h / 2, CHW, h, 4, has ? { lin: [0, cy - h / 2, 0, cy + h / 2], stops: [[0, artMix_(P.gold, 0.3, P.panel)], [1, artMix_(P.gold, 0.1, P.panel)]] } : P.panel);
      B.rr(cx, cy - h / 2, CHW, h, 4, has ? artAlpha_(P.gold, 0.8) : P.line, { stroke: 1.5 });
      const kst = B.T(11, 'c8i', has ? P.gold : P.dim, { caps: true, ls: 0.12, lh: 1.2 });
      const kw = B.w('Győztes', kst);
      if (has) B.icon('trophy', cx + (CHW - kw - 20) / 2, cy - h / 2 + 8, 15, P.gold);
      B.text('Győztes', cx + (CHW - kw - 20) / 2 + (has ? 20 : 10), cy - h / 2 + 8, kst);
      B.ctext(d.champion || '?', cx + CHW / 2, cy - h / 2 + 24, 28, B.T(17, 'c8i', has ? P.text : P.dim, { caps: true, align: 'center', lh: 1, max: CHW - 12 }));
    }
  } else if (d.champion) {
    const c = pos[rounds.length - 1][0];
    B.icon('trophy', c.x + BW / 2 - 12, c.y - BH / 2 - 30, 24, P.gold);
  }
  B.y = top + areaH;
  B.footer(d.footer);
  return B.png(file || 'agrajz.png');
}

// The square Facebook picture (1080 × 1080): a poster – the tab, the title, the podium blocks, the 4th–8th place, the logo.
// d: { kicker, title, sub, entries (place order), rest: ['4. Name', …], footer, logo (picture) }
function artFacebook_(d, file) {
  artTrace_('facebook', d);
  const st = Object.assign({}, artStyle_(), { scale: 2 });
  const B = new ArtBoard_(540, 'facebook', { style: st, height: 540, pad: [30, 30, 26, 30], deco: 'stripes' });
  const P = B.P, cx = 270;
  let y = 34;
  if (d.logo) { B.op(function (C) { const s = Math.min(64 / d.logo.w, 64 / d.logo.h); C.image(d.logo, 26, 24, d.logo.w * s, d.logo.h * s); }); }
  const kst = B.T(17, 'c8i', P.text, { caps: true, ls: 0.06, align: 'center', lh: 1 });
  const kw = B.w(d.kicker || 'Végeredmény', kst) + 44;
  B.poly([[cx - kw / 2 + 9, y], [cx + kw / 2, y], [cx + kw / 2 - 9, y + 30], [cx - kw / 2, y + 30]], artMetal_(P.accent, y, 30));
  B.ctext(d.kicker || 'Végeredmény', cx, y, 30, kst);
  y += 30 + 12;
  const tst = B.T(36, 'c8i', P.text, { caps: true, align: 'center', lh: 1.02 });
  artWrap_(d.title, tst, 470, 2).forEach(function (l) { B.text(l, cx, y, tst); y += artLh_(tst); });
  const sst = B.T(16, 'b5', P.muted, { align: 'center', max: 470, lh: 1.25 });
  y += 4;
  B.text(d.sub, cx, y, sst); y += artLh_(sst) + 16;
  const podH = artPodium_(B, 40, y, 460, d.entries.slice(0, 3), true);
  y += podH;
  B.rr(40, y, 460, 2, 0, P.line);
  y += 16;
  const rest = d.rest || [];
  if (rest.length) {
    const rst = B.T(17, 'c7', P.soft, { caps: true, lh: 1.2 });
    const cols = rest.length > 3 ? 2 : 1, per = Math.ceil(rest.length / cols);
    for (let c = 0; c < cols; c++) for (let r = 0; r < per; r++) {
      const t = rest[c * per + r];
      if (!t) continue;
      const m = String(t).match(/^(\d+)\.\s*(.*)$/), num = m ? m[1] : '', name = m ? m[2] : String(t);
      const x = cols === 1 ? cx - 110 : (c === 0 ? 60 : 290), ry = y + r * 27;
      if (num) B.place(x, ry + 1, num, 20, 30, { plain: true, size: 13 });
      B.text(name, x + 38, ry, Object.assign({}, rst, { max: cols === 1 ? 260 : 190 }));
    }
  }
  const wst = B.T(16, 'c8i', P.muted, { caps: true, ls: 0.08, align: 'center', lh: 1 });
  const fy = 540 - 34;
  const jw = B.w('Drift Judge', wst), chw = B.w('CHT ', wst), tot = jw + chw;
  B.text('CHT ', cx - tot / 2 + chw / 2, fy, Object.assign({}, wst, { color: P.accent }));
  B.text('Drift Judge', cx + tot / 2 - jw / 2, fy, wst);
  if (d.footer) B.text(d.footer, cx, fy - 22, B.T(13, 'b5', P.dim, { align: 'center', max: 460 }));
  return B.png(file || 'facebook.png');
}

// @@ART-DATA-BEGIN — written by tools/art/build_art_data.py (Barlow: SIL OFL 1.1; icons: Material Design Icons, Pictogrammers, Apache 2.0)
const ART_FONT_DATA = {"c6":"9MoOEZ4oBADWrCyGAKXAnSAWABJrCxGCVvBArLA2BANaxSoqBIWtBApNAsBAJVxSnqBBHARrBAzLAKyVoNZA9NAYADKnH4TCGOADFjH3ToOFAAAtCiG6LoOFAAAzD8B6LoOFAAA5D2TApOCrBkSP6MuGBqFBqVAsF8MqG1KA4KAgNpGBrFBXAJaPTAzLHuBABYByBAmC-E4CjEA-DA-E3CBlCBrWAlCgF3ChEAkEAgF4CBmCByBAKcOVA1LHUAcNBJBXApF-MtG3KApOFEAAqCyV6LpOFEAAwC8E6LpOFEAA7EiY6LpOFEAA-EoT6L4OEQ0HAaOBKBoqBAKcOVAtVA4KA8MvGBtFB7TAtF6MvG3KArVAOgNoGVAxHCkEAkFqDF4CBgTA6CiFqDrEArHASABJBze4OFJAAiFqY2L7PDSAAzNCsBsyB-lBaNTA_aASABJB5LAJVAhQAUAcNBJB5EAJaNTA_PASABJB7LAJVAhbAUAcNBJB3EAJaNTAzoBASAaOBKBoqBAKcOVA1oBAUAcNBJB3EzNFMAAwC6E6LzNFMAA-EmT6LzNFMAAzD-B6L7PC0BoqBqrBcOVAtLAUAcNBJB_qBAjEyCvEyJvCrKCuBABYD4EAa1BDoDA8CiBU6BB6BDM7S-aCGSBBFFpaAJaNTArLASAaOBKBoqBAKcOVA9MAoBANTpRlYEFUCBGBsDAYZAFAUABKByTzNClCsyB-lBaNTA_aASABJB5LAJVAhQAUAcNBJB5EAJaNTA_PASABJB7LAJVAhbAUAcNBJB3EAJaNTArPAKAPDqF1CBjCArB8CjBlCGNAoBAFTVlCBFAPjBF2CLrCAqEAmGuCB-CA-C5E0CIECILA_NASAaOBKBoqBAKcOVA1oBAUAcNBJB3E7PEe4sB4rB8MvGBtFB7TAtF6MvG3KArVASAaOBKB2TAKTAnCASAaOBKB4CAKcOVApCAUABKB2RAKcOVAtVAclJrMA6CiFqDrEArHASABJB7LAJVApGAUAcNBJB3CAJaNTAnGASABJB7NAJVAxHCkEAkFqDF4CuOCzBkSP6MmGBkFBkWAkF8MmG1KA0KAkNlGBlFBtCAJaNTAvLASAaOBKByCAoCiF4CjEAiEA-E3CBnCBnWAnCgF3ClEAkEAkF4CBoCBgGAKTAzHASAaOBKByEAKcOVApVAUAcNBJBxLAjFiNlGzKAtOFTAAtCmG6LtOFTAA7EiY6LtOFTAA-EoT6L9OCsBsmBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB2RAKTA7PASABJB1RAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBzRAJVA9PAUABKB0R9OEoCg6B2kBcNBJBvDAJaNTA7DASABJBzeAJaNTAvLASAaOBKB2RAKTA7PASABJB1RAJaNTAvLASAaOBKB0eAKTA3DASAaOBKBwDAKcOVA5DAUABKBgGAKcOVAxLAUAcNBJB_FAJVA9PAUABKBgGAKcOVAxLAUAcNBJB_FAJVA9DAM-SzLBKBgGAKTA7PASABJB_FAJVA9PA9OFXAA7EwY8LgHCQ0HAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAgHFaAA-E8L6LgHFaAAzDrF6LvGFaPAmF6KAgHFaAApE-Q6L7NCe8OP2MmGBkFB0EAKcOVAxLAUAcNBJB3EAlC4E3C9DA8DA8E4CBmCBqgBAKcOVAxLAUAcNBJBlgBAjF6MlGrKA7NFfAA7Eme8L9OCtB0HAaOBKBoqBAKcOVAxLAUAcNBJBnRAHQBJG5SyRUSpBAtMAcAQPLL3SxRCHBDpUhYEDBHAPnBArMAqBALS3OiSCGOBHD_ElEGHBDBpNAJaNTAvLA_MCX0HAaOBKBoqBAKcOVAxLAUAcNBJBtkBAJVAhbAUAcNBJB3EAJaNTAzoBA_MFiBAAqCqO6LhNFiBAAjF4XAzOC5B4boGVAhbAUAcNBJB3EAJaNTAzoBASAaOBKBgMAGOEHDrGvCSFLAOATKnFiDKKBGAIVK9NyFMEBIBsWAKcOVAxLAUAcNBJBrQAFQDJEpQuGQGRAQAVJlFlDQLBDAHTJ3XrJKBBJBlM7PCmBoqBqrBcOVAtLAUAcNBJBnqBAJaNTAjNAmBALUzSwaCGSBBFFpaAJaNTArLASAaOBKBoqBAKcOVA9MAoBANT5SpaEFUCBGBka7PFmBAAqC-WiM7PFmBAAwCoGiMzOEOsSPiNwGBsFBgVAsFkNwG5KA4KAoNvGBrFB_UArFmNvG3KAOoEoGoF-CBsCB0VAsCmF-CnEAmEAiF9CBrCBzVArCkF9CpEAzOFpBAAhFyb4LzOFpBAAzDmC4LtOEkBkoBALUzK-RGILAzGASABJB3RAJaNTAvLASAaOBKBoqBAKcOVAxXA0GAkKlD0F5FB3DA7D-FzFrFtBOBFJpM5SEDBFARrBA_LANiUwlBBJBtMAJVA1HAwEA0FwDBgDAgDyFyDvEAzHAtOFsBAAqCsV6LtOFsBAAwC2E6LyNC5BgRP2MoGBiFB0BAKcOVAtLAUAcNBJBnBAtC8E_C9DA8DAgF6CBqCA0B2CsC-EkCvFgCmGoCyHwDiF-EBoDAmFwMkGpKAsKA4MtGBpFBvBAJaNTAnLASAaOBKB0BAuC6E-C_DA2DA2E1CBrCAnCkFjDxH3C0H5C4HxDoEnEB9CApF2MtGrKAyNFvBAAqCyU6LyNFvBAAwC6D6LyNCtCwyB2GuJhGjIbWDRH4E3CB5CA9CiGtCvEAqCA3CMmBGFWVmCEY1BDkCF8CmBBsBAmCrFyCTGiIYuJ-FBqEB0BAKcOVAtLAUAcNBJBnBAtC8E_C9DA8DAgF6CBqCA0B2CsC-EkCvFgCmGoCyHwDiF-EBoDAmFwMkGpKAsKA4MtGBpFBvBAJaNTAnLASAaOBKB0BAuC6E-C_DA2DA2E1CBrCAnCkFjDxH3C0H5C4HxDoEnEB9CyNFvBAA7EgX6LkOCeo0B4rBcNBJB3EAJaNTA7PASABJBtkBAJaNTAvLASAaOBKBukBAKTA_OASAaOBKB4EAKcOVA1uBAkOC6Bk1B-lBaNTA7PASABJBjLAJVApHAUAcNBJB9CAJaNTAnHASABJBnUAJaNTAvLASAaOBKBoUAKTA3IASAaOBKB-CAKcOVA5IAUABKBkLAKTA_OASAaOBKB4EAKcOVA1uBAUAcNBJB3EkOF0BAAiF-X2L-OCekTP6M-GB2FB8eAKcOVAxLAUAcNBJBzfAvCgFjDlEAkEAgFkDBwCB0fAKcOVAxLAUAcNBJB7eA1F-M9GzKA-OF3BAA9EkX6L-OF3BAAhF-b6L-OF3BAAzDyC6L-OC1BgnBqrBcOVAxLAUAcNBJB7eA_EiKzGzIXTF2ErCBhCArB8ClBlCGNAoBAFTVlCBFAPjBF2CLrCAuEAmGuCB-CA4CtE0CIECILAmIeqJwGB8EB8eAKcOVAxLAUAcNBJBzfAvCgFjDlEAkEAgFkDBwCB0f-OF3BAAgFsV6L-OF3BAApE8Y6L5UCrB4TADWzQoqBDIAStBAhMAwBAFV5IhaEFQAFG9HiaEWxBAhKAwBAFVxIhaEFQAFG9HiaEWxBA1LA0BAHZ7PnqBCVvBAzKAuBADWrIyaCIOADH3HxaCVvBA3KAyUF-BAA7Eke6LoOCfkWCaOBKBiRDMrR0YCEBGAStBAhMAsBANTtJhQEFQAFGtJiQMUtBAhMAYAYNHNrRzYDLBhRAJaNTAvLAoOFgCAA7E-X6LoOFgCAA_EiY6L2MCmBgEAaOBKBgFAQNOhcueEEGIHAvaASAaOBKB4EAKcOVAhpBAUAcNBJB_EANLP_bteCDIHJAxaAUAcNBJB3EAJaNTA_oBA2MFjCAAqC6T6L2MFjCAAwCiD6L2MFjCAA-EuR6LyNEpBslBugBoM3FB1EBnVAJaNTAvLASAaOBKBmBAGOEHFqExCrIAiHA6KiEBsFA0FkN4EpLAxGAUABKB0BAoCuE2CrDAyCAuD1BLtBCXvBAjMAuBAFYUoEkMkFlJAN8B9a4FsCBkCByDAKTAvGAmEAmFpCBlCA9BgE9BlDAxNFnCAAtCqFAuGDqCmMAACO-U-jBWQRMtHuGQQtBAhJAgBAQRPLnJtGSNjBAjHAxNFnCAAzDmBAxNE-BhwB3HoBAFTVlCBFAPjBF2CLrCAqEAmGuCB8CAqD1F6CMEGILA7BASAaOBKBmBAGOEHFqExCrIAiHA6KiEBsFA0FkN4EpLAxGAUABKB0BAoCuE2CrDAyCAuD1BLtBCXvBAjMAuBAFYUoEkMkFlJA8JAoM3FB1EBnVDXDA2G9CBtCArB8ClBlCGNmSoN4FsCBkCByDAKTAvGAmEAmFpCBlCA9BgE9BlDAnICXwKwiB2HwDP8CBEAUtBA9EAwBAFXMrBwD1BxCAwCAwD2BNsBIYtBA9EA0BAHXO7C6HvD7FAmNCrB0QP6LwFB2EB0MAyE8LyFpKAoKAgMtFBlEBbAJaNTAvLHuBABYBUAyBqEqCrDAqDAmEvCB9BBxLA9BoEvCtDAsDAsEqCB0BBUAKcOVAxLBUAcNBJBjBApE-LpFnKAmNFuCAAqC0UA4JCYgDorBBCAOpBA1IAoBAVPtE7DMHNIpE8DUQpBA5IAcAUNPNnItGSPjBA7MAmBAPQ7HuGmNFuCAAwC-DAmNFuCAA7EkXAmNFuCAA-EqSA1NEjBsiBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKBYAGOEHDuElC3GAqIAmJwFB0EB2MA4EsJsFpIA8CAgGhBtClBIDQEBGB0MOuEnlBgE-BR0BBqNO0B-D-B_CAuDAmEtCB_BBxLA_BoEtCxDA1NF0CAAjFmmBA1NE_Bs1BunBcNBJB9CAJaNTAnDASABJB9hBAJaNTAvLASAaOBKBYAGOEHDuElC3GAqIAmJwFB0EB2MA4EsJsFpIA8CAgGhBtClBIDQEBGBqEAKTA7MASAaOBKB-CAKcOVA9MAUABKBoDAKcOVAxLAUAcNBJBnDAJVApDAO6W1hBgE-BR0BBqNO0B-D-B_CAuDAmEtCB_BBxLA_BoEtCxDA2FCQgFAaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLAqNEhBgxB4NaNTAzbASABJB5CA9BoEvCtDA8CAkE6BVuBMUpBAlLHUAcNDLarE-K1E7JAmKA6LuFB2EB2MAyE8LyFpKAoKA8LxFBxEBnINuZkMmEvCB9BB5CAJVAlOAUABKB6CAgCmEuCvDAqNF4CAAiFmXBqNF4CAA-EmSAqNF4CAA8E6TA3NCtBopBugBsItFB_EB_VA5DyCxEyJ5C_JA6BABYB0EAYxBAkFCgD0CB4CBiVAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBnBAFUBNIoEwC1HAqNE5BgxB4NaNTAzbASABJB5CA9BoEvCtDA8CAkE6BVuBMUpBAlLHUAcNDLa7D2IxE3HPKAHFyEpCBhCFRQhB0CZ5BENAoBAFTVlCBHANfF2CLrCAuEAmGwCB-CA6CpEwCQIXEqHYqImFB8DB2MAyE8LyFpKAoKA8LxFBxEBnINuZkMmEvCB9BB5CAJVAlOAUABKB6CAgCmEuCvDAvNEpBsiBwfcOVAxLAUAcNBJB_dA3GmMpH3PA2CArBCuBCBYB6EAa1BDkHB0H8B4C0DB-CBWAGOCHFiE1CzHAqIA2IuFB2EBoMA6E8IqFpIA0HAlE1CIFQCBGBsBOiE_YkEuCB-BBmLAgCiEuCrDAqDAmEvCB9BBlLA9BoEtCtDAvNF-CAAtCqFAvNF-CAA7EmXAvNF-CAA-EsSA3NCoBopBugBsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBhNAFUBNIoEwC1HA3NCkCopBugBsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBshBAKTAjEASAaOBKB-CAKcOVAlEAUABKB6DAKcOVAxLAUAcNBJB5DAJVAhMAUAcNBJB9CAJaNTA_LASABJBlEAFUBNIoEwC1HA3NFiDAA7EiY-K3GEMwJqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAQmGpkBaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLA2FF3CAA9E-NAnNFlDAArDoNA2FF3CAAzD1GAhHH3C0BA-EmMAmF2LA2FF3CAApE0PAzGEMkJqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAV6SjxBBYB2EAYxBAwFC0E8CB2CBmgBAKcOVAxLAUAcNBJBlgBAlEmD9E2K3CzKC0GF6EAA7EmQAxNCtB0GAaOBKBoqBAKcOVAxLAUAcNBJBnWAHQAJG1N4KQQpBAhMAcAQRPL_M5JGHFFhP7TEDBFARrBA7LAmBALUnJkOCGOCDF7FrEGHBDBpJAJaNTAvLAnGCQkGAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAnGFuDAAqCwN6L7LFuDAAjFuWCiHFuDaA9DM2iBhLCyBgqBwYBDAJXJrMtDKDBHBlTAJaNTAvLASAaOBKB-OAGOGHDnFvBODLAaALOzDuDCEBIAMZI5KgDMEBIBuUAKcOVAxLAUAcNBJBlQAFQDJC1G-BQEJAcARN5DtDnMCQ8L0kBaOBKBwDAKcOVA5XAUAcNBJBvDAJaNTA3XA3NCoBopBugBsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBnBAFUBNIoEwC1HA3NF0DAAqCkVA3NF0DAAwCsEAwNEO0QP6LwFB2EByMA0EgMyFpKAsKAgMxFBzEBxMA1E6LvFvKAOwDqGsEuCBgCBwLA-BqEwCvDAuDAmEtCB_BBvLA_BoEtCxDAwNF3DAA9E4VAsECc5Q5KANfF2CLrCAyEAiGuCB-CAoD5F6CYMlBAlGAQAYHBDAHTJ6EtCBjCFPQf0Cb5BENAoBAFRVnCwNF3DAAhFwaAwNF3DAAzDkBAzGD-EuLtkB3GD8DEyN5JCkBojBqgB9BTgBJHT_B5FCXzBK2BIvBAuBAnBFuDHqEtDBrCB1RAJaNTAvLASAaOBKBseAKcOVAxLAUAcNBJB7CAHQBFIsDiE1HA5JF-DAAqCqSA5JF-DAAwCyBAuMC4BwPL2L4EBiEBOAKcOVA5KAUAcNBJBJAvB0E_BtDAoDA4D8BBuBAoBmD2B2Dc7EgBiHsBiJoEBmEAsEkL-ExJA4JAsLlFBrEAJaNTAvKASAaOBKBMAwBiEgCjDAmDA6DhCBtBAlBgDzB4DdtEdoFhBkHhCsF5DB5CAlE2L7E_JAvMFhEAAqC2TAvMFhEAAwCgDAvMCsCkvBmFqIzErHVWDRH4E3CB5CA9CmGtCvEA2CAnCKmBGFWVoCIYxBF4BD0CcRiBYqC7F-CTG6HS6IyEBwDBOAKcOVA5KAUAcNBJBJAvB0E_BtDAoDA4D8BBuBAoBmD2B2Dc7EgBiHsBiJoEBmEAsEkL-ExJA4JAsLlFBrEAJaNTAvKASAaOBKBMAwBiEgCjDAmDA6DhCBtBAlBgDzB4DdtEdoFhBkHhCsF5DB5CvMFhEAA7EmWA6IC0BwgBobaNTA3HASABJBrQAlCoD1BpDCdAUAcNBJB5EAJaNTAnEAuIAyIkDBqEBiTAKTArEASAaOBKB0DAKcOVAtEAUABKB8GAKcOVAhLAUAcNBJB7GAJVA5HAUAcNBJBzD6ICwC0gB-RaNTA7HASABJBhHAlCoD1BpDCdAUAcNBJB5EAJaNTAnEAuIAyIkDBqEB4JAKTAjEASAaOBKBgDAKcOVAlEAUABKBmEAKTArEASAaOBKB0DAKcOVAtEAUABKB8GAKcOVAhLAUAcNBJB7GAJVA5HAUAcNBJBzDAJaNTA3HASABJBlEAJVA9HAUAcNBJB_C6IFmEAAjFsXCACkBqNklB-CSjCUaI-BUuBKfA6CA7BtBaTnBM_DuBiBMRU4BgCsF-BpDAgCAwDXpCVQDgCV8BLhBAgDA5BsBYYpBNhErBUFBNALPNiC3B6FxB3CA2NCnB0iBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKBsBAGOEHFyD1C_HAyHAqJyEB4EBqWAKcOVAxLAUAcNBJB3UA1EpHA0DAgE2CBqCBuU3NFqEAA9E4VA3NFqEAAhFwaA3NFqEAAzDmBAtOFTAAkF2VPvNGOgkBmrBYPPLrHvGSPnBA_IAeAOSRMpJwGUOlBAlHApBW1LcOVAxLAUAcNBJB_dA3GmMpH3PA2CArBCuBCBYB6EAa1BDkHB0H8B4C0DB-CBWAGOCHFiE1CzHAqIA2IuFB2EBoMA6E8IqFpIA0HAlE1CIFQCBGBsBOiE_YkEuCB-BBmLAgCiEuCrDAqDAmEvCB9BBlLA9BoEtCtDA9OFhBAAkFyXAxNFtDAAkFuVA_MFiBAAkFgUAnGFuDAAkFyKA7PFmBAAkFwXA3NF0DAAkFuVAtOFsBAAkFqWA5JF-DAAkF4KAkOF0BAAlF6UA6ICrCwgBobaNTA3HASABJBrQAlCoD1BpDCdAUAcNBJB5EAJaNTA_BAKAGHJD0DrCBxCAXLXahC2F3B3DAqCA3CMmBGFWVoCIYxBFkCF8CmBBsBAoCrFwCTGqDayDmDB2CBiTAKTArEASAaOBKB0DAKcOVAtEAUABKB8GAKcOVAhLAUAcNBJB7GAJVA5HAUAcNBJBzD0GCV6F5MBYB2EAYxBAwFC0E8CB2CBmgBAKcOVAxLAUAcNBJBlgBAlEmD9E2K3CzKCACYyjB-jBSORO9HuGQQpBA9MAkBAVPpItGILBBANnBA3IAmBATQnE-DKKLJrE9DSPnBAzIAACQ6Z2lBaOBKBwDAKcOVA5XAUAcNBJBvDAJaNTA3XAACXqW0jB2HwDP8CBEAUtBA9EAsBAJXMrBwD1BxCAsCAwD2BRsBEYxBA9EAwBADXO7C6HvD7FAACMuNqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAAF-EOA-EpKAAEMiTwjBuIqEBkDAkDwIoEpGAkGAwInEBjDAjDuIpEjGAM4C-DgEiCBuBAwB-DgC3CA6CA-D_BBvBAtBgEhC9CAAEOunB-jBSONOpGsGQSpBAtJAcAQPLL3GrGSRnBAzIAOsRAOQNM5GsGQStBA5IAcAQPLL7GtGOPrBAzIAADwCvTAADqCAAADpCxNjvBACb6QnLFWVoCEW1BDkCD8CiBBqBAoC7EqCSKBIAEYIRAlGAkBAZL0F3CBrDAfHPehCyF3B3DAmCA3CMACdX3KAPjBF2CLrCAuEAiGwCB-CAmD5F6CYMlBAhGAQAYHBDAHTJ2EnCBlCANFFQhB0CZ5BENAoBAFRVnC3NC-B5vB3HoBAFTVlCBFAPjBF2CLrCAqEAmGuCB8CAqDxF6CMEGILA_BASAaOBKBsBAGOEHFyD1C_HAyHAqJyEB4EBqWAKcOVAxLAUAcNBJB3UA1EpHA0DAgE2CBqCBuUAKcOVAxLAUAcNBJBzeARbL6F3CBnCANFFMhB0CZ9BE3NFqEAAgFgUA3NFqEAApEuXAwSCrBgQAHWrNweBIAStBAhLAwBAFVxGtTEFQAFG9GuTEWxBA5JAwBAFVhHvTEFQAFG1GwTEWxBA9KD0BALZrNreGVrBAnLAuBADWzGoSCGOADFvGnSCVvBA7KAwSFqFAA7EkcAzMCjB4EtMOOBKBwEAKYORAkEC4Ee8C2CVyCDM3PgfBIAStBApMAwBAFV1H1UEFQAFGtH2UEWxBAtMD4BALZ3Q5gBqCtEmFrEuJ7B7IATAzMFsFAA7EoWAwLCkB8DAaOBKBqFAQROxVgSMMXAzTASAaOBKBiFAKcOVAlkBAUAcNBJBpFAPPNjW_RKLZAtVAUAcNBJBhFAJaNTAnlBAwLFuFAAqC4SAwLFuFAAwCiCAwLFuFAA-EuQAoOEZ4oBADWrCyGAKXAnSAWABJrCxGCVvBArLA2BANaxSoqBIWtBApNAsBAJVxSnqBBHARrBAzLAKyVoNZA9NAYADKnH4TCGOADFjH3T_WE4B83C-lBaNTA7aASABJB5LAJVA9PAUAcNBJB5EAJaNTA7PASABJB7LAJVA9aAUAcNBJB3EAJaNTAzoBASAaOBKBwGAKTArUAOAHHrF3GKRrBAjMAaAOQJM5jBqqBQSpBA5uBAUAcNBJB3ELu8B3YMHJA1PAUABKF-TAIOAHFjQ9ToOFyFAAwHuV6LoOFyFAAvM-X6LoOFyFAAxMgY6LoOFyFAAqJqR6LoOFyFAAyM4U6LoOFyFAA-LmY6LuOGWs2BoGqNnG3KA_VASAaOBKBoqBAKcOVA5TA8LAwN_FB3FAtGjJ3CSFNF8ExBwFnFBzDNihBwZBJBzLAJVAtGAkFA4FkDB8CAgD2FoDjFArGANoMlf4FwDBmDAoD2F2D_EAnHASABJB_MAJVApHApOCrBkSP6MuGBqFBqVAsF8MqG1KA4KAgNpGBrFBXAJaPTAzLHuBABYByBAmC-E4CjEA-DA-E3CBlCBrWAlCgF3ChEAkEAgF4CBmCByBAKcOVA1LHUAcNBJBXApF-MtG3KApOChCw0BwfaPTAzLHuBABYByBAmC-E4CjEA-DA-E3CBlCBrWAlCgF3ChEAkEAgF4CBmCByBAKcOVA1LHUAcNBJBXAxE2JjGrIZWDRH4E3CB5CA9CiGtCvEAuCA3CMiBGFWVmCEY1BD4BD0CaRiBEGBMAmCrFyCTGqIa2JiGB0EBqVAsF8MqG1KA4KAgNpGBrFBX4OEQ0HAaOBKBoqBAKcOVAtVA4KA8MvGBtFB7TAtF6MvG3KArVAOgNoGVAxHCkEAkFqDF4CBgTA6CiFqDrEArHASABJBzezNCsBsyB-lBaNTA_aASABJB5LAJVAhQAUAcNBJB5EAJaNTA_PASABJB7LAJVAhbAUAcNBJB3EAJaNTAzoBASAaOBKBoqBAKcOVA1oBAUAcNBJB3EzNF-FAAwHwV6LzNF-FAAvMgY6LzNF-FAAxMiY6LzNF-FAAqJsR6L7PEe4sB4rB8MvGBtFB7TAtF6MvG3KArVASAaOBKB2TAKTAnCASAaOBKB4CAKcOVApCAUABKB2RAKcOVAtVAclJrMA6CiFqDrEArHASABJB7LAJVApGAUAcNBJB3CAJaNTAnGASABJB7NAJVAxHCkEAkFqDF4CvPC9CsmB4F8DiCN6BIYtBBtLXYBUNDLqBpEuL7EzIA6JA6LuGBqFB4EAKTAnGASAaOBKBuCAKcOVApGAUABKBwCAKTAnGASAaOBKBsCAKcOVApGAUABKBgFAsF8LqG9JA8IA0LhFpBrEBDARrBDvLVHAiBAHWG6B6DmCjDAmDA-D3CBlCBvFAJVA5SAYAYNHNzBrCKTnBA3QASABJBvCAJVA9OAYAUNHNzBtCKTnBA3MASABJBpFAlCgE3CpDA_MClBoyB-lBaNTA7aASABJB5LAJVA9PAUAcNBJB5EAJaNTA7PASABJB1RAJaNTAvLASAaOBKBoqBAKcOVAxoBAUAcNBJB3EuOCzBkSP6MmGBkFBkWAkF8MmG1KA0KAkNlGBlFBtCAJaNTAvLASAaOBKByCAoCiF4CjEAiEA-E3CBnCBnWAnCgF3ClEAkEAkF4CBoCBgGAKTAzHASAaOBKByEAKcOVApVAUAcNBJBxLAjFiNlGzKA9OCsBsmBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB2RAKTA7PASABJB1RAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBzRAJVA9PAUABKB0RgHCQ0HAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAgHFoGAAwHmO6LgHFoGAAvM2Q6LgHFoGAAxM4Q6LgHFoGAAqJiK6L7NCe8OP2MmGBkFB0EAKcOVAxLAUAcNBJB3EAlC4E3C9DA8DA8E4CBmCBqgBAKcOVAxLAUAcNBJBlgBAjF6MlGrKA9OCtB0HAaOBKBoqBAKcOVAxLAUAcNBJBnRAHQBJG5SyRUSpBAtMAcAQPLL3SxRCHBDpUhYEDBHAPnBArMAqBALS3OiSCGOBHD_ElEGHBDBpNAJaNTAvLA_MCX0HAaOBKBoqBAKcOVAxLAUAcNBJBtkBAJVAhbAUAcNBJB3EAJaNTAzoBA6QCuB0uB4rBpBAxLAUAcNBJBnqBAJaNTAvLASAaOBKBwdAIOAHF7K7JSPPAOATQ7K8JGGOABHBvdAJaNTAvLASAaOBKBoqBAKcOVAxLAoBAVPlM1KMHNI9L2K7PCmBoqBqrBcOVAtLAUAcNBJBnqBAJaNTAjNAmBALUzSwaCGSBBFFpaAJaNTArLASAaOBKBoqBAKcOVA9MAoBANT5SpaEFUCBGBka7PFxGAA-L2ZiMzOEOsSPiNwGBsFBgVAsFkNwG5KA4KAoNvGBrFB_UArFmNvG3KAOoEoGoF-CBsCB0VAsCmF-CnEAmEAiF9CBrCBzVArCkF9CpEAyVEgCoyC-lBaNTA_aASABJB5LAJVAhQAUAcNBJB5EAJaNTA_PASABJB7LAJVAhbAUAcNBJB3EAJaNTAzoBASAaOBKBYAGOCHD6EjCrHAuFAmJgDyFsFBwDBgVAwD0FsFoJgDxFAsHA9EjCIDQCBGBYAKcOVA1oBAUAcNBJB3EO6wBvgBoF-CBsCB0VAsCmF-CnEAmEAiF9CBrCBzVArCkF9CpEAzOFzGAAwH4V4LzOFzGAAvMoY4LzOFzGAAxMqY4LzOFzGAAqJ0R4L1SGnBg3BisBTT7DvECHFD8C1CBvDB_UArFmNvG3KAiHArFuBSGHJ7CjDOTvBKrG0BmBKVWpE6EEIDE6C2CBwDBgVAsFkNwG5KAsHApFvBUFJK9CkDIKkBIVHhG7BM3hB_ZAHQAJG9PyRIILGyC0BvEAmEAiF9CBrCM9SrHAIOAHF7PxRGHNF0CzBtEAoEAoF-CBsCzOFzGAA-LwY4LpOEXomB6rBkKnD0F7FB3DAzF6L7G3JAzKASABJBrRAJaNTAvLASAaOBKBqqBAKcOVAxXANoC1T0FyDBiDAkDyF2DzEAvHASABJB5MAJVAxHAnOEb8mBosB4M3GBtFBrUApEmIlGnHjBOBBHBvFAJaNTAvLASAaOBKBwFAIPCiHmBmIkGBqEBsUAuF4M4GtKAO5ItLAqC6E8C7DA6DA2E7CBpCB7VApC4E7C9DA8DA8E8CBqCtOEkBkoBALUzK-RGILAzGASABJB3RAJaNTAvLASAaOBKBoqBAKcOVAxXA0GAkKlD0F5FB3DA7D-FzFrFtBOBFJpM5SEDBFARrBA_LANiUwlBBJBtMAJVA1HAwEA0FwDBgDAgDyFyDvEAzHAyNC5BgRP2MoGBiFB0BAKcOVAtLAUAcNBJBnBAtC8E_C9DA8DAgF6CBqCA0B2CsC-EkCvFgCmGoCyHwDiF-EBoDAmFwMkGpKAsKA4MtGBpFBvBAJaNTAnLASAaOBKB0BAuC6E-C_DA2DA2E1CBrCAnCkFjDxH3C0H5C4HxDoEnEB9CApF2MtGrKAkOCeo0B4rBcNBJB3EAJaNTA7PASABJBtkBAJaNTAvLASAaOBKBukBAKTA_OASAaOBKB4EAKcOVA1uBApOEekmB2iBoKnD0F7FB5DA1F-L7G3JAvKASABJBjIAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJB_HAJVA9JANoC1T0FyDBiDAkDyF0DzEAvHASABJB3MAJVAxHA-OCekTP6M-GB2FB8eAKcOVAxLAUAcNBJBzfAvCgFjDlEAkEAgFkDBwCB0fAKcOVAxLAUAcNBJB7eA1F-M9GzKA-OFhHAAwHkW6L-OFhHAAvM0Y6L-OFhHAAxM2Y6L-OFhHAAqJgS6L3OCX0VAHW7RoqBDIAStBA1MAwBAFVtKheEFQAFGlKieEWxBApMA0BALZ_RnqBGVrBA3MA5UCrB4TADWzQoqBDIAStBAhMAwBAFV5IhaEFQAFG9HiaEWxBAhKAwBAFVxIhaEFQAFG9HiaEWxBA1LA0BAHZ7PnqBCVvBAzKAuBADWrIyaCIOADH3HxaCVvBA3KAsOCsBkEAOQJMlR6UEGDGjR6UCEBIAQpBA9LAoBANThKxNEFQAFG9JyNMUpBA5LAcAQPHLjR5UCFFFlR5UEDBHAPnBAzLAqBALU7JwNCGOADF_JvNKTrBA3LAoOCfkWCaOBKBiRDMrR0YCEBGAStBAhMAsBANTtJhQEFQAFGtJiQMUtBAhMAYAYNHNrRzYDLBhRAJaNTAvLAoOFpHAAwHuV6L2MCmBgEAaOBKBgFAQNOhcueEEGIHAvaASAaOBKB4EAKcOVAhpBAUAcNBJB_EANLP_bteCDIHJAxaAUAcNBJB3EAJaNTA_oBAyNEpBslBugBoM3FB1EBnVAJaNTAvLASAaOBKBmBAGOEHFqExCrIAiHA6KiEBsFA0FkN4EpLAxGAUABKB0BAoCuE2CrDAyCAuD1BLtBCXvBAjMAuBAFYUoEkMkFlJAN8B9a4FsCBkCByDAKTAvGAmEAmFpCBlCA9BgE9BlDAxNFsHAAwH4UAxNFsHAAvMmXAuGDwHmMAACO-U-jBWQRMtHuGQQtBAhJAgBAQRPLnJtGSNjBAjHAxNFsHAAxMqXAiVG_B0DPBsJAuFgMsElLAxHAUABKBoCAoCiE2C3DA6CAqE1BPrBCXvBAvLGuBABYQmEwM-EhJAgFAkH1B5C3BQFNG0FuDtKA4JAgMzFBvEBrIAJaNTA7bASABJB1CA3BsErCtDA4CA8D4BdoBUWlBBpLTwBDDVelE2KxE_IAmGAmJsCrByBCMHFqB3B-KrCrHANkcmTVApOAUABKB4CA-BqEwCrDAuDAmEtCB_BB3CN6U7N0FoCB8BByDAKTArGAqEAiFjCB_BA9BgE9BpDAxNFsHAAqJyQAlSG2B4jCWBHANnBArMAiBAXOzDuCKGPD-IvDzLA2KAqMwFBoFAkEwH6FxGyCQGLI-FmEuD-DBqCA8E0L6F1JAsGAgK1C4F7EBlDA7D6HxF3GxCOFNHQLpE7CxGtEIDQAFEkDmC1CyCYWtBLxItCoBNXRmEhEvE_CKHJFkD9B9GzEOqoB4kB6DtCB9BArB8BnC1DzCMJRG8DyBkEkDB6BA8BiEsCjDAN8D_f9FuCQGLIzEgDzI0FKIPFuHjDBrDAlCoF7C5EAxNFsHAAyMgUA9MCZsE6SWOJOtPuXMUpBA5JAoBANTxPtXEDBFARrBAnJAmBALUrJ-PCGOCDHvJ9PKTnBAnJAgPChB0lBqNyEcnDeiDeuDcjCA6EAvDrCaTjBMjG8BiBMNUgC2C4IsDpFA4CAwEb1CXsDhBoEdxCAoCAoDmBxBiBcUpBLxGhCoBNTR6CxC2HlD3EApLCqCoT2YaOBKB-FAGOEHDjK_CODHAWAPOzCuCGIBEAMZI1KkDIEAIHCzKiDiBMVU1CyCIKoBGVFhKhDIDQEBGB-FAKcOVAxFAUAcNBJD9FAFQDJEhKiDQEJAcARN1CxCIHBDAJXJvKhDGBAHJDxKjDoBLTT3CxCKJiBDTG_JiDGEODBFF9FAJaNTAvFA3XE2C4_BioBgRvEwJlIBrFAxBLzByBhG2M5GrJA-HAnEwCOGLH6BpBuFlB3CAqGAqH4DB-CAiBVgCRiCIwBZwCoCkHtMA0BA0DTxBVcJBOBEEWxBAhHAwBADZ_CvLCLBXAjCgEnCpDAwEAkGyEhB4DMuBBoBAmE-GoGyMsDnIA-IA2P1EuKpInBnFKvBBrBAxEwHxGoMrDhHAsJAxH0CUGNAYANLpDzCIFBJAJTHuExBiM7B_GA-JA-PyEiJuIB2FAgCR2B0BwGwNqK0U4F5LAUyG_dsD4BRuBNqBFUpBmFJiBMsByC4BrCAqCAuD3BLrBLpBWtCBNf_DCvBwC1BtCAxNFsHAA-LuXA1NEjBwoBugBsJrFB3EB1MAzEmJvFrIA2GAvEmCGEODBFBXAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBzMAFUBNIsCiB8FgB5CAOoD1ImEuCvDA-CA-D9BPzBBpNQzBgE9BhDAwDAoEuCBgCByLiMCO9tBUATrBAvLAmBALUzZoqBDIAUtBAxLAoBANT1ZnqBrFCQoE_EaOBKBgzBAKcOVAxLAUAcNBJB_yBAJaNTAvLA_JCxBgTzIqH6DB2DBmNAiF7GSqBEBUBqEAWtBE8GSB-EB8MA2DsH6DhHA9IAUAcNBJB3EAJaNTAvCA6CAqDnCB9BB5KA1FzG1BOFRF0G5BB1FBhLA_BsDlC9CAxCAUAcNBJB5EAJaNTA7IA_JCyB9EzISAaOBKB6EAKcOVAxCAgDAsDmCBgCBiLA2FxG6BUGTGuG4BB0FB6KA-BuDoC7CAvCASAaOBKB4EAKcOVAhJAgHAsH7DBzDB7MA9E5GRsBDBTBrEATrBDqDJqD3CBxCBlNAzDqH7D_GAqKCeoEzIaOBKBy4BAKcOVApXAUAcNBJB3EAJaNTAzJASABJB7sBAJVA1JAUAcNBJB5EAJaNTAnXAqKCe4lBlIaNTAjXASAaOBKB6EAKcOVAxJAUABKB8sBAKTAvJASAaOBKB4EAKcOVAlXAUAcNBJBx4BrFEQoEiYaOBKB-VAKcOVAxLAUAcNBJB9VAJaNTAvLAQShdaOBKB2VAKcOVAxLAUAcNBJB1VAJaNTAvLAuJCO4OoJiHkCmE0DBiCAoDkJwExGAsGAkJvEBnDAhCmEzDiHjCjEAmNCrB0QP6LwFB2EB0MAyE8LyFpKAoKAgMtFBlEBbAJaNTAvLHuBABYBUAyBqEqCrDAqDAmEvCB9BBxLA9BoEvCtDAsDAsEqCB0BBUAKcOVAxLBUAcNBJBjBApE-LpFnKAmNChCkxB0VaNTAvLHuBABYBUAyBqEqCrDAqDAmEvCB9BBxLA9BoEvCtDAsDAsEqCB0BBUAKcOVAxLBUAcNBJBjBA1D2I_E3HVWDRH0ExCB_CA9CiGtCvEAuCA3CMiBGFWVmCIYxBF4BD0CeRgBEGBMAmCrFyCTG6HW6IoFBgEB0MAyE8LyFpKAoKAgMtFBlEBbsECZUnLFWVoCEW1BDkCD8CiBBqBAoC7EqCSKBIAEYIRAlGAkBAZL4F5CBnDA9CiGtCvEAqCA3CMmNClCkxBobaNTAvLHuBABYBUAyBqEqCrDAqDAmEvCB9BBxLA9BoEvCtDAsDAsEqCB0BBUAKcOVAxLBUAcNBJBjBAzDqI9EvHXSDBHNnEAJaNTAnJASAaOBKNoEAITEqHYqIoFB8DB0MA4DsIoFtHaUEBILoEAKcOVApJAUAcNBJLnEAHVDsHZwI_EBvDBb8HFwM6MvPwM6MlkBnGCN8E1FaOFMpDgOEWtBAhKA0BALZjG_NGVrBA3GAnZGQ0lBPyU8F2LqKBqGAoG4LmK0U6F5MA4MA0U5F8LlKBnGApG6LpKyU7F3MAQsKkE4Q6E0JuIBkFAiFyJqI2Q4ErKAqKA2Q3EyJpIBhFAjFwJtI8Q5EtKArBmF0HqGkDByCB2JAyCsGiDtFAsFA0GhDBxCBBAJaPTA3EDuBABYBSAaqCkB7BA2BAmCjBBZBpKAboChB5BAgCAoCiBBcBQAKcOVA5EDUAcNBJBBAxCyGjDrFAjREsCs8BmPzD9CCHJFhI_DQHBJAHPHjHjDOHTAOAPI3H6DGGTD6F5BrHA-GA3F0BOELFrHzDOHPASAPIjHkDOIBIAKRIxH2DMGHIiEkDB6DA0D5DiDIKLE7HgEOIBKAIRIhHiDQIVAQARHxH3DMDRCkG6BtHA4HAlG_BUBJE9H-DQIVAUANHlHhDQFBJAJPHvInEGDFJsD_CBtDM2oB7CsIlE5FA8FAoIkEB-CA-CqImE3FA6FAmIlEB9C1NEjBsiBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKBYAGOEHDuElC3GAqIAmJwFB0EB2MA4EsJsFpIA8CAgGhBtClBIDQEBGB0MOuEnlBgE-BR0BBqNO0B-D-B_CAuDAmEtCB_BBxLA_BoEtCxDAnLEQ4Q8dmJ4CqF4EB8CA6CsF2EoJ4C1FA0FAsJ3CsF1EB5CA7CqF3EqJ3CzFAMwE6EoGoDBqCAqCmGoDvEAuEAmGnDBpCApCoGnDxEA6KDxM0UA3NGMoYiayEqCB0BA0B0EoCpDAoDA0EpCBxBAzByEpCnDAQmXhJaOBKBgEAKcOVAptBAUAcNBJB_DAJaNTAntBAMsTjLyEqCB0BA0B0EoCpDAoDA0EpCBxBAzByEpCnDAyNCzCwyB2GqJhG7HZSDBHF3DAJaNTA7HASAaOBKF4DAKPC-HamJ-FBoEB0BAKcOVAtLAUAcNBJBnBAtC8E_C9DA8DAgF6CBqCA0B2CsC-EkCvFgCmGoCyHwDiF-EBoDAuEoJ8FhIYUEBIDkEAKcOVA5HAUAcNBJHlEAJRB8HboJjGBtEBvBAJaNTAnLASAaOBKB0BAuC6E-C_DA2DA2E1CBrCAnCkFjDxH3C0H5C4HxDoEnEB9C2FCQgFAaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLAqNEhBgxB4NaNTAzbASABJB5CA9BoEvCtDA8CAkE6BVuBMUpBAlLHUAcNDLarE-K1E7JAmKA6LuFB2EB2MAyE8LyFpKAoKA8LxFBxEBnINuZkMmEvCB9BB5CAJVAlOAUABKB6CAgCmEuCvDAqNFyIAAwHwUAqNFyIAAvMgXAqNFyIAAxMiXAqNFyIAAqJsQAyNGoB8nB-WZFkElBlCtC0C9CB1DApD_BvCuCrDyK5DrHAmHAyK4DvCsD6B0CBoDA2DpC0C8BwC5EsBQGPGiEqBnCqCuC2CBqDA0DxCuCwC4CsKgD9GA4GAsK9C1C3C4CzCBvDAnDvCzCmCpCjEpBV3U4LajBB3BA7BpB1BcpBwDvBtCA0CA0DyBduBgBwBB8BAkCnBqBaqBuDuBvCAmCAqDpBbjBU0OxYB0BAsCjB2BWwByD2BzCAyCAyD3BXzBezBBjCA9BZzBU3B8D9B5CA8CAgEgCV6B7OGoBgrB-WVFoElBpCrC4C9CB3DApD_BvCyCrD-K5DzHAqHAmL4DzCsD6B2CBmDAwDtC8CgCuC9EsBUGTGmEsBrCqCyC4CBmDAwDxCwC4C4C8KiDhHA8GA4K9C5C3C8CxCBxDApDzCzCqCnCnErBU2W6KB7BAhCpBtBgBrB4DvB5CA4CAgEyBhBsBYmBMoBBgBAgCrBsBeqB6DwBzCAqFAnC9CUwQ_XByBA-BnBkCawB-D2B3CA2CAiE1Bb1Be5BB9BA1BZ7BY1BkE_BlDAkDAsEiCZ4BnVH7KAA7K0OA7KodAxSCQoE0OaOBKB4EAKcOVAtgCAUAcNBJB3EAJaNTArgCA5LCQoE0OaOBKB4EAKcOVAxlBAUAcNBJB3EAJaNTAvlBA3NF-JAwG-JAtF7NE8BtyBsmBAPnBFnHfWDNH0DrDkEvHFxEBlLA1E6LvFvKAqKA6LwFB2EBmLA-CoF0EgJ0C1FAsFAlDtBQHDKmBwC7C0CGIPBnJlBPBeALUb0BDIAQpBGlHeICIIDEuEoD_BoBOMBEAOtBA5KAkBAZNlDlC9BnBEDMDJCxJqBRCgBANTd5BOqPrQqEwCvDAuDAmEtCB_BBjKA_BoEtCxDAwDAsEwCB-BBkKtIEQ8L4OaOBKvBwbAKcOVAxLAUAcNBJrBvbAJaNTAzIAMQzO-EwCB-BA-BgFuC9DA8DA8EtCB9BA9B-EvC3DAtIEM0UosBgFvCB9BA9B6EtC7DA6DA-EuCB-BA-BgFwC9DAQ6FhPcOVA1IAUAcNBJtBvbAJaNTAvLASAaOBKxBwbjJC0BogB-fcNBJB1DAJaNTA3HASABJB1ZAJaNTArLASAaOBKB2ZAKTA_DASAaOBKB2DAKcOVAhEAUABKByBA0FoK0EpLBhBAUAcNBJHnEAJaNTATA2DBuDpCBrCBnBAJVA5HAsNC_BgyBmQB1CAxCP5BSzE2L_E3JAmJAuL4EnB4EL4BAYxBAxLAwBAFXALJXwB7DhGAkDA8DgCV6BQyBBuCAqCX2BS0B6D6B7CA-FA3B7CKVnBAzLASAaOBKB6YAKcOVA5oBAUAcNBJB3EAJaNTAjbASABJBlMAFQBJEkCkBkGqBtDAwHAkJ5EdrE7OChCg1BkSFDYrBBjDAlDPnBaxE-L_E_JAyJA6L4ErB2EKwBBKBEAUtBA1LAsBAFXNlBwB5D9GAsDAoEgCV4BU0BBuCAqCX2B2BuDrGA6GA3B7CKVnBAzLASAaOBKB6YAKcOVApqBAUAcNBJB3EAJaNTAzcASABJDpMAFQBJEkCmB0GsB1DA4HAwJ1ElBnErOC1Bw2B-RcNBJBhFAJaNTA3DASABJBpKAJaNTAvLASAaOBKBqKAKTA3eASAaOBKBiEASJMtRgaMUpBAxMAYAYNHN_PxYCLVA5OAUABKBwHAKcOVAxLAUAcNBJBvHAJVA5DA2IC1B4gBiLcNBJB5CAJaNTAvBASABJB1FAJaNTAvGASAaOBKB2FAKTAnRASAaOBKBoCASJMhK-OMUpBAlHAYAYNHN7I9NCLVA9GAUABKB6DAKcOVAxGAUAcNBJB5DAJVAxBA7OC1B43B-RcNBJBhFAJaNTA7DASABJBpKAJaNTAvLASAaOBKBqKAKTAjfASAaOBKBiEASJM5RgaMUpBAtMAYAYNHNnQxYCLVAlPAUABKBwHAKcOVAxLAUAcNBJBvHAJVA9DA-GCO2QASORO5zBsqBQQpBAtHAcAUNPN7zBrqBOPnBAnHAvNEpBsiBwfcOVAxLAUAcNBJB_dA3GmMpH3PA2CArBCuBCBYB6EAa1BDkHB0H8B4C0DB-CBWAGOCHFiE1CzHAqIA2IuFB2EBoMA6E8IqFpIA0HAlE1CIFQCBGBsBOiE_YkEuCB-BBmLAgCiEuCrDAqDAmEvCB9BBlLA9BoEtCtDAiOC6B0GCaOBKBgeAuGwLgHtKAwKAgMpGJrFApGjIxCWFZFsEtB8EvFB5DA9FyMzGvLAvBASAaOBKB2EAKcOVAxBC4EAoF2DBsDAsD2E2DjEE3BASAaOBKBmEAKcOVAxBA0DAoE-CB2CA-CuEqD7DAyDA6DlDB9CBlfAJaNTAvLCuGDqJmMAACPvBukBAPrBAnHAiBATQjJsGKKBEAQtBAhJAsBARPtHtG3NCY0EyDHAeABWBqFAUlBItgBkHYGXGrgBkHiBKBSBqFAOgBKZFttB1KkBHBTBhFARjBJrtBzKvOEW9emHAPrBA_JAmBATQ7K8JGMBEAIJI9K8JUQpBAhKAcAYPPLnL5JCFFFpL5JW9TLAPrBA_JAmBATQ7K8JGMBEAIJI9K8JUQpBAhKAcAYPPLnL5JCFFFpL5JvOFvJAAvJ6JAqJCW5dmHAPrBA_JAmBATQ3K8JGMBEAIJI5K8JUQpBAhKAcAYPPLjL5JCFFFlL5J3JCWgI2GWQRMlL6JIGHGjL6JHMAQtBA9JAoBAVP9K7JIDBLAJHF7K7JSPnBA7JA3NCoBopBugBsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBhNAFUBNIoEwC1HAlKCQoE2PaOBKB4EAKcOVA9eAUAcNBJB3EAJaNTA7eA3GEMwJqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAQmGpkBaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLA2FFxIAAwH8MA2FFxIAAvMsPA2FFxIAAxMuPA2FFxIAAqJ4IAzGEMkJqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAV6SjxBBYB2EAYxBAwFC0E8CB2CBmgBAKcOVAxLAUAcNBJBlgBAlEmD9E2K3CzKCxNCtB0GAaOBKBoqBAKcOVAxLAUAcNBJBnWAHQAJG1N4KQQpBAhMAcAQRPL_M5JGHFFhP7TEDBFARrBA7LAmBALUnJkOCGOCDF7FrEGHBDBpJAJaNTAvLAnGCQkGAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLA3NCY0zB6DeJXGrtB0KiBKBSBiFAUlBIttB2KQEJAgBABVBpFARjBJrgBjHWFZFtgBjHkBHBTBpF3NCa4yBoWcNBJBpEBNDABvFAJaNTAjIASAaOBKBmFAKTA7iBASAaOBKBgEAKcOVAptBA5UC_BwlCugBsI1FBhFB9UAJaNTArLASAaOBKBuUAsC2D0CnDAuDA-DzCBpCBvUAJaNTArLASAaOBKBuUAsC6D0CjDAuDA-DzCBpCBvUAJaNTArLASAaOBKBueAKcOVAtLAUAcNBJBfAFQDJGwCoBoGkBhDAoJAtE9DMHZOwCgC0H4B9DAnMCQ8L0kBaOBKBwDAKcOVA5XAUAcNBJBvDAJaNTA3XA3NCQoE4QaOBKBgEAKcOVAptBAUAcNBJB_DAJaNTAntBA2LCN0T4rBYNHNnI5MKTnBAzIAyBANapF6MIWtBA1LAlMC3B0sBoaBHAJPHvL3FGDAHJD1L5FQLBDAHTJ3F7COHPAGAXIzL6FGEOAHDzL5FOHTAOAPI3F8COMBEAIRI5L8FQIPIzL4FOIBKAIRI5F8CQIRAUANH1L5FIDQAJE1L6FQIRAUANH5F7C3NCoBopBugBsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBnBAFUBNIoEwC1HAnNErBhwBwKAhFqM9FjKAuJA-LgGBgFByBAKcOVAxLAUAcNBJBlBAjCkE5C9CAwDAsE4CBmCBsGAGOEHDyDzBrFAyIA2KwFbyESiCBqCAkCN-BQ4E8LmF9JAkJAwL5EpB1EU7BBhCTuOjDBiCA8BLqCqBkEjGAiDA-DnCThCGvBBvCApCVjCU3B8D7B9CAgDA8D-BR8B7OEsBl0BwKA_E6M_FzKA2JAyMgGBgFBwBAKcOVAxLAUAcNBJBjBAjC0E5CpDAgEA8E4CBmCBoIAGOEHFmCpByGvBzDA6HA6J-EbwEW4BB0CAiBRgDY4EoMmFlKAwJA8L1EtB3EU5BBlCU-TjJoEgCZ6BUyBB2CAkCPiCS-BqEkCrDAuDAuElCThCKjCB7BArCZhCY3BoE7BpDA3NEiBsVwnB3BrBaXnBQzDsBeMNUwBgCkF-BlDAkDA9DtBUF8BT0BLdA4CA1BsBMKoBGRHxDpBgBNPR2B_B2F3B7CAuBA2CS_BUWI6BUqBKbAoBoRhHsItFB_EBnVAJaNTAvLASAaOBKB2UAoC2DwCvDAyDA-DzCBpCBvUAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBnBAFUBNIoEwC1HA-SE8C0mCoaaNTAzHAWABJjCvHAJRA5FAUAcNBJB1EAJaNTAzHAWABJzChJCVvBAvLCuBAFa1C8IAKPAjNAWABJzChJCVvBAvLCuBAFa1C8IAKPA7FASAaOBKB2EAKcOVA5HAYABKlCwHAKPA7FASAaOBKB4EAKcOVA5HAYABK1CiJEWxBAxLBwBADZzC7IAJRAlNAYABK1CiJEWxBAxLBwBADZzC7IAJRA5FAUAcNBJB3EMua7IBKlCwHAKPAjNAWABJjCvHAJRAlNAwNEO0QP6LwFB2EByMA0EgMyFpKAsKAgMxFBzEBxMA1E6LvFvKAOwDqGsEuCBgCBwLA-BqEwCvDAuDAmEtCB_BBvLA_BoEtCxDAwNFmKAAwH2UAwNFmKAAvMmXAwNFmKAAxMoXAnVGtB4wCiOaNTA3bASABJBjDA_BoEtCxDA8CA8D8BZuBMUpBApLHUAcNDLarE-K3E7JAyJA3FyDKGLF2FxD3JAqKA6LwFB2EByMA0EgMyFpKA4JA5FzDMHNI4F0D1JAoKA8LxFBzEB7HO6tBsJqEuCvDAuDAmEtCB_BBxLA_BoEtCxDAwDAsEuCBgCByLNoUuEmEtCB_BB9CAJVApOAUABKB-CA-BqEwCrDAwNFmKAAqJyQAyICaoO4rBhBAhMAUAcNBJBnqBAJaNTAvLASAaOBKBojBAEKIHBnKfLAqBABWLmEAUhBIlLwC5ECagHoaVAlHAUAcNBJB3YAJaNTAzGASAaOBKB8UAEKIHBrCHLAmBABWBiCAUlBI1CW5EDtKAwR7OCckc4rBpBAhMAUAcNBJBnqBAJaNTAvLASAaOBKBmjBAEOGHBzRpDGBLAOASMBKF-EAUlBIhSoEqVHuKAAmJyMAhMuaA5VHuKAAmJyMAkJmaA-IGpB9VqjBUABKBqBAuBuC6BvCAyBAyCdPZKTnBA3GESAaOFMQwCgIgD5FA4GAkI3DBjDB3NAJaNTAzGAuBABWBEAGOEHFuCnBzEAiFAuH4CByDA0DsI6CxHAMkB7IwDwBBsBB8BAKTA_DA6CAqDrBBpBArC9EAQuOhHcOVAtcAUAcNBJBtCAJaNTArcASAaOBKBuCiJGOkLwW-H0DBkDBqIAgDgI2D9GA8GA8H1DB_CBpIAjD6HzD7GAOoCkEgD2BBoBByHAqB-C2BnCAmCA-C1BBpBBxHAnBgD1BpCAQ2O1KaOBKBuCAKcOVAtcAUAcNBJBtCAJaNTArcAuOGoBgzBqgBPTzDvDCHFF8CrCBjDBxMA1E6LvFvKA2EA3DSOEHJzCzCGJmBFTGnHoCiBMRUlDiDIIHGuDsCB0DByMA0EgMyFpKAoFAlEXUAFG9C6CIKoBEVFtHnCMme_RUBFI1KyKIKPCuBM7BAuDAmEtCB_BB5GM0PmBSCDH7JxJGJVDwBDdAwDAsEuCBgCB0FwNFmKAA-LuXA5NEjBkpBugBoJtFB1EBzMA5EmJrFrIA6CA-FiBrCmBGEODBFBzMAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBXAFUBNIsEgC1GAOoD1ImEwCvDAqDAiEvCB_BBxLA_BkEtCtDAwDAoEuCBgCByLyPCkBh2B4rBUAcNBJB32BAJaNTAjJASAaOBKBoxBAKTAjHASABJBnxBAJaNTAnJASAaOBKBmbAITE2IamKwHByFAgE4FuG0K0DhHA3ICaoN_FPQ2F4E-GsNBgIAiIkH0N5F2EQQpBApLAcAUPHLyEjFmGnNBzHAvHkGjN5EjFEDBFAHWJTArLA3ICZ0VwvBRP4F1EkHtNB9HAhIiHzN7F3EOPnBAnLAaAOQJM0EoFkGmNByHAyHiGgNzEmFCEBIAQpBAtLAkYKQsUoZyIyC-EsEB0CAyCgFsE0IyClFAgFA0IxCgFrEBxCAzC-ErEuIxCjFAOiFnZOQNMxtBsqBQQtBApHAcAQPLLvtBrqBOPrBAnHAM4IkdkGqDBsCAqCmGqDrEAuEAmGnDBrCArCoGpDxEAQsoB1duIyC-EsEB0CAyCgFsEwIyClFAkFAwIxCgFrEBxCAzC-ErEuIxCjFAMwE8DoGqDBsCAsCmGoDvEAuEAmGnDBrCArCoGpDxEAzGDwMuLtkB3GD7KEyN3NCsB4yBsWcNBJB_DAJaNTAvQASABJBnIAJaNTA_HASAaOBKBoIAKTAvQASAaOBKBgEAKcOVAxQAUABKBoIAKcOVAhIAUAcNBJBnIAJVAxQA3NF9KA6D-JAzP5NEjBsiBwfcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB0MAGOEHDqClB-FhB7CAmIAqJuFB4EB0MA2EoJuFtIA4GAxElCIDQEBGBYOuEtZgE-BR0BBqNO0B-DgC_CAuDAmEvCB_BBxLA_BoEtCxDA9MErB4RsNaOBKByCAgD4E0D1EkCgE6BgE-CBmCAuCuE-C3DAiEA2EhDBvCBpBAVvBAvLISAaQBKBeAyDgGyF4KiDhHAoKAoMtGBpFA5C-C9DmEvCrDxBuDxBqDpCB1BBjCAJaNTAvLAM8BtN6EwCB-BA-B8EuC9DA8DAgFtCB9BA9B-EvC7DA9MEMsfqf8EvCB9BA9B6EtC7DA6DA-EuCB-BA-BgFwC9DArBsGtNcNBJBxCA_C2EzDzEjC-D5B-D9CBlCAtC0E9C1DAkEA4EiDBwCBqBAWxBAxLHUAcPBJBdAxD-FxF2KhD_GAmKAmMuGBqFA6CgD-DoEwCtDyBwDyBsDqCB2BBkCAKcOVAxLAyJEOwE6deOBKnBoMAYtBA9KAsBABXnBnMAJeNTA7HAOsTAeOBKnBoMAYtBA9KAsBABXnBnMAJeNTA7HA1JDlLA3jB8JENkBkeWOJOtIkMMUpBApIA4BALZ7FlMKTnBA7KANoSASOJOpIkMMUpBAlIA4BALZzFjMKVnBA_KA8JENsT4rBUNHNnIjMKTnBAjIA2BANa1FkMMWpBAhLAN4TAYNHNrIjMKTnBAnIA2BANa9FmMMUpBA9KAlFCNgBkeSOJOlIkMMUpBAxIA4BALZrFjMGVrBAvLAlFCN0T4rBUNHNjIjMKTnBAzIAyBANapFkMIWtBA1LA4SDpIAA4ECOwEgeeOBKnBmMAYtBA1LAsBABXrBlMAJeNTAvIA5JCkBojBqgB9BTgBJHT_B5FCXzBK2BIvBAuBAnBFuDHqEtDBrCB1RAJaNTAvLASAaOBKBseAKcOVAxLAUAcNBJB7CAHQBFIsDiE1HAzNIQoiBusBwLnD0GxFBtDAxDyG3FuLpD_GA-GAuLqDyG4FByDAuD0GyFwLoDhHAQoF1VwIuC8EqEB2CAwC6EmEyIuCjFAmFAuItC6ElEBvCA1C8EpEwItCpFAiBwIuJjDbKDFH9C1DEDBFARrBArCAmBALU3C0DGILAXASABJBtDAJaNTAjCASAaOBKB-JAKcOVAhHAoDA8D_BBxBNuKsBBJBlCAJVAhCAoBAwBaBSAUuBanBA_BAuMC4BwPL2L4EBiEBOAKcOVA5KAUAcNBJBJAvB0E_BtDAoDA4D8BBuBAoBmD2B2Dc7EgBiHsBiJoEBmEAsEkL-ExJA4JAsLlFBrEAJaNTAvKASAaOBKBMAwBiEgCjDAmDA6DhCBtBAlBgDzB4DdtEdoFhBkHhCsF5DB5CAlE2L7E_JA9KENwV4rBYNHNrI5MKTnBAnIAyBANaxF6MIWtBAlLAN8TAUNHNvI5MKTnBAjIA2BANa5F6MIWtBAlLAjNEtC0Q3M6LyFByEBeAKcOVAxLAUAcNBJBNA9BgEtClDAkDAkEuCB6BAyB-DsCiF0BzEkBuFuBuG4C3BiC2BgCB4CAoDtDwC0CiClEiBYITGqK6DBwFA-CwF0EgK0CtGA0JAgM5FB1EBVAJaNTAvLASAaOBKBMAgC-DyCjDAmDA-DxCB7BAnCwF3ClGvBkGvBsGhCpCxBsDtCBnDAlDvCpC-C7C7EhBWHZF4EzBkFnEBhDAxEmMzFzJAS0EuXhCgCoBsBB2BAiC_BqBeW-Ca3BAiCAiDlBbZmBnBB3BA5BpBlB8B9BtEA6GEM0JqUmF6CBiCA-B0F6C1DA0DA0F5CB9BAhCmF5C_DAN6H7ZaOFMtC2NIWpBAlKA0BALZrF1NCVvBA3GAoMCf8KANa1UqkBIMXA7QASABJBnCAJaNTA7IASAaOBKFiIAKcOVAtqBAUAcNBJBhFAHHT7UtkBKTrBAjMA7OCgBsQAWQJM1WokBIMXA3TASABJBnCAJaNTA7IASAaOBKFiIAKcOVAltBAUAcNBJBhFAPHLzWtkBKTnBArMAtNErBkyB6PBpCAtBHzCS3E6LlF3JAmJAuL6EjB2EW2BBoCDqUAiFsM-FlKAwJAgM_FB_EBxBAJaNTAvLASAaOBKBmBAkCiE6C7CAuDAqE3CBlCBtGAFQDJE0D2BtFA0IA4KvFdxET-NzFB4BA0BT6CuB0D7FA-CA6D9BT7BOlCBhCA5BNrCU_B8DjClDAkDA8DoCViC7OEtB81BuQB9CA5BLnCW3EmMlF_JAyJA6L4EnB2EKqBG4BBeDqUCgF8MgGxKA8JAwM_FB_EBvBAJaNTAvLASAaOBKBkBAmCyE4CnDA6DA6E3CBlCBnIAFQDJGoCqB0GwBxDAgIA0J9EhBvEU-NhGBmCAsCXiCW4BmE8BjDAmDAmE_BX5BSzBBzCAtCR3BU9BsEjCtDAwDAsEmCRiCiMCOkDAWQJM1ZoqBMUpBAxLAYAYPHLzZnqBKTnBAvLAoGAgQCmCsawGIHNAtgBAUAcNBJB3EAJaNTAnvBASAaOBKB-EAQdOgEgCBuEBiFAKTAzGASAaOBKBsEAKcOVA1GAUABKBwGAmGkM-GtKA0IAkL9EhC1EFHAPnBDjLVHAmBAHW2BoEjGA-HABxGB5GAJVA5QAUAcNBJBrEAJaNTA3QASABJB_EAhC6BrDrBhB6IC0BwgBobaNTA3HASABJBrQAlCoD1BpDCdAUAcNBJB5EAJaNTAnEAuIAyIkDBqEBiTAKTArEASAaOBKB0DAKcOVAtEAUABKB8GAKcOVAhLAUAcNBJB7GAJVA5HAUAcNBJBzDxNEkB4oBugB4IpFB5EBzMA3EyItFrIAuDAqGwBjC2BGGOABHBrOAJaNTAvLASAaOBKB42BAKcOVAxLAUAcNBJB3NAFJAMANKgEiD5HAOwC3ImEwCrDAqDAmEvCB9BBxLA9BoEvCtDAsDAoEwCB-BByLqNCkCswB2QBhDAhDblCuBnEyKzEjJAuJA-LiFXsEGsBH0CAYxBAxLAwBABXIjCJhBU9BgEhClDAgDAgE-BV6BU8BBgDAmDbkCW0B2D4B7CA6BAvBRWHLAGAXI7FgDOIBKAINI1P0KIEKILA3XASAaOBKB2EAKcOVAxoBAUAcNBJB9EANTPnO3JOLZBkFJsHnEpBlDzICiCof0JBtBA3BTtBSvC-G7CvFA-FAyHsDL4CCSBkBAYxBAxGAwBABXATFJIpBsCtB9BAoDAhBiCUyBBqBAsBLmBeqCvDAeATHSFPAOAPIjD2BOIBKAKNGhJyFIEGILAvNASAaOBKB0CAKcOVA5XAUAcNBJB7CAPTNnH3EKJRBkDNkEjDR_BzID6LAwR7OCnCo0B4QBjDAhDT1BCDBHiBjE-L7EnJAyJAuMiFbsEKqBH2CAYxBAxLAwBABXEpBR5BU9BsEjCxDAsDAsE-BZ4BYoCB2CAmDfkCayBmE6BjDAyBA7BTOFTAOAPI3FiDOIBKAINI1QwKIEGILAzZASAaOBKB4EAKcOVAtqBAUAcNBJB_EAPTNrQtKGDIHNA8FGwI_DhBpDjYH7LAAmJmRAkJ6eAACkBqNklB-CSjCUaI-BUuBKfA6CA7BtBaTnBM_DuBiBMRU4BgCsF-BpDAgCAwDXpCVQDgCV8BLhBAgDA5BsBYYpBNhErBUFBNALPNiC3B6FxB3CA0QEe0CooBaOBKBgCAKcOVAxYAUAcNBJB_BAJaNTA3HASABJBrRAJaNTAjFASAaOBKBsRAKTArHAuBk0BwDpBAlFAUAcNBJBtUAJaNTAjFASAaOBKBoOAIOCHFzErEOPLAOAPQ3EuEGGOBBHBpOAJaNTAjFASAaOBKBuUAKcOVApFAsBARRxFjFMHNI1FmFpNC1BgVwGIHNAtbAUAcNBJB3EAJaNTAzrBASAaOBKBgFASVM9EqD8EoDsJ4GpD2CoHgGB-DAwCqE8CzDAyDAmE5CFpCBtCAJaNTA3LASAaOBKB2CQgF0MkGhKA8JAkMtGBnFAjDmEjGzEvDiDvCyI_FrBd2DvC3BnBiICzBgDAaOBKB8CASVMtDmCgBW4GwEpC6BkEuDBoCAuBuCyB7BA6BAqCxBBnBBlBAJaNTAzGASAaOBKBsBImD0HyDpGAoGAwH1DB1DA7B-BnD_B5B2BtBzG_E7BpBGDIHNAtNAUAcNBJBzCAJaNTA3ZA7OCyB0XwGIHNA9cAUAcNBJB3EAJaNTArtBASAaOBKBgFASVMtH-E8L6HlEoD4H8FBiEAwC6E8C_DA6DAyE5CBpCBtCAJaNTAzLASAaOBKB2CMgFkNkGtKAoKAwMtGBnFAjDuElGzErDuErDjKxG_EpD2NCnB0iBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKBsBAGOEHFyD1C_HAyHAqJyEB4EBqWAKcOVAxLAUAcNBJB3UA1EpHA0DAgE2CBqCBuU3NFjMAAwH2UA3NFjMAAvMmXA3NFjMAAxMqXA3NFjMAAqJyQA1MCQgDAaOBKBiEAKcOVAtrBAUAcNBJBhEAJaNTArrBAoGAlKDxJAAiIDhMAyazID6LA0a7NCvBkjBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKBsBAGOEHFyD1C_HA7BASEBLBhLAJaNTAvLASAaOBKB-qBAKcOVAxLAUAcNBJB3UA1EpHA0DAgE2CBqCBuU5EDtKAyaACYyjB-jBSORO9HuGQQpBA9MAkBAVPpItGILBBANnBA3IAmBATQnE-DKKLJrE9DSPnBAzIAACMuNqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAAFwMOAwMpKAAEMiTwjBuIqEBkDAkDwIoEpGAkGAwInEBjDAjDuIpEjGAM4C-DgEiCBuBAwB-DgC3CA6CA-D_BBvBAtBgEhC9CA_MCXgSALUnPyeBIAStBA5MAwBAFVxHtTEFQAFGtHuTEWxBA5MD4BALZjPteKTrBAnNAwSCrBgQAHWrNweBIAStBAhLAwBAFVxGtTEFQAFG9GuTEWxBA5JAwBAFVhHvTEFQAFG1GwTEWxBA9KD0BALZrNreGVrBAnLAuBADWzGoSCGOADFvGnSCVvBA7KAhNCqB4CASONOxO-OEGDGvO8OGIBEAQtBAxMAoBARR5HvIMLNM9HwIQSpBAxMAcAUNLNvO7OCFFFxO9OIHBDAPrBAvMAmBAPS7H2IKMLN3HzIORnBAvMAzMCjB4EtMOOBKBwEAKYORAkEC4Ee8C2CVyCDM3PgfBIAStBApMAwBAFV1H1UEFQAFGtH2UEWxBAtMD4BALZ3Q5gBqCtEmFrEuJ7B7IATAzMF2MAAwH4TAzMF2MAAxMqWAwQCzCg5B4rBYNHNjPtVCLVAhNAUAcNBJBzCAJaNTAnPASABJB9CAJVApPAUAcNBJBzCAJaNTAnPASABJBjIAJaNTAvLASAaOBKBkIAKTAjPASAaOBKB0CAKcOVAlPAUABKB-CAKTAjPASAaOBKB0CAKcOVA9MAYAHMjPuVCEBGAStBAhMAsBANTtJhQEFQAFGtJiQMUtBAhMAwLCkB8DAaOBKBqFAQROxVgSMMXAzTASAaOBKBiFAKcOVAlkBAUAcNBJBpFAPPNjW_RKLZAtVAUAcNBJBhFAJaNTAnlBAiOEOwRV2M2GBuFB8UAuF4M2GxKA0KA8M1GBtFB7UAtF6M1GzKAOkEqG8E-CBuCB4VAuC6E-CjEA-DA2E9CBtCB3VAtC4E9ChEA7OEO8SViN2GBuFB8UAuFkN2G1KA8KAoN1GBtFB7UAtFmN1G7KAOsEqGoF-CBuCB4VAuCmF-CrEAiEAiF9CBtCB3VAtCkF9ClEAnKgB1LB-IBiLBlKBwIB6KB0HBpLB4KB5KB4HB9KBpIBxJB7KB0LB7MBsKBgMB5LBjJBhJByLBwLB3IBiKBoIBvLB6JB8IBrJBgLB5HByFB6FB7FB9FB-FBlGBmGBnGBoGBtGBuGBvGBwGBxGBzGB7GB8GB9GB-GB_GBhHBmHBnHBoHBpHBrHBgIB8HBhIB2HBoMBpJBsHB7HBkIBsIByIBgJBnJBwJByJB3JB4JB5JB8JBhKBmKB2KB_KBqLBsLB3LBjMBzMB0MB1MB2MB6MB-HB9HB_HB3HiBpMB_IBnIB2LBrIB5MBiIBuLBuIBqIByKBsJB7JBqMBrLB9JBtIB-KBrMBsMBvHBtMB3KB8KBmIBuMBzKBtJBxKBwKB9LBhLB3FB0FB1FB5FB2FB4FBzFB8FBiGB_FBgGBhGBsGBpGBqGBrGBjGByGB4GB1GB2GB6GB3GBgKB5GBlHBiHBjHBkHBqHBgHBoJBzHBtHBuHB6HBxHB1HByHBlIB2IBzIB0IB1IB2JBzJB0JB1JB9IBkKBrKBnKBoKB1KBpKBvIB0KBnMBkMBlMBmMB3MB4LB4MBCBrCBBBoCBDBsCBFBvCBHByCBIBzCBGBxCBKB1CBLB2CBPB7CDOB6CBRB9CBNB5CBVBgDBUB_CBWBhDBuEBvEBZBkDBYBjDBeBqDBcBoDCmDBdBpDBbBxICnDBgBBsDBwEBxECjBBvDByEBzEBkBBwDCxDBlBByDBnBB1DB0EB1EBoBB2DCQB8CBrBB7DC4DBqBB6DB0GBqKBtBB_DB2EB3EBuBBgEBwBBiEBzBBlEByBBkEBxBBjEB4EB5EB2BBoEB1BBnEB9BBpFB6BBtEB4BBrEB8BBoFB5BBsEB7BBnFB_BBrFBhCBtFBiCBkCBvFBmCBxFBlCBwF10H7IB6IEmLBnLBoLCkLBlLBjLEjIE5IM_JBtLGuJBvJyDkG2D_LwH-JieiBtBvBiBhC1CiBqClDiBhDdiBjDvBiBkDvBiBlDvBiBmDIiBtDHiBuDHiBvDvBiBwDHiByDHiBzDnBiB0DIiBhG1CiBhHdiBpHvBiBzHvBiB2HvBnBtBvBnBhC1CnBqClDnBhDdnBjDvBnBkDvBnBlDvBnBmDInBtDHnBuDHnBvDvBnBwDHnByDHnBzDnBnB0DInBhG1CnBhHdnBpHvBnBzHvBnB2HvBrByBVrB3B3BsBtBHsBwBvCsB3B9BsBrCRsBsCRsB0ClDsB2ChCsB3ChCsB4CUsB5CnEsBjDHsBkDHsBlDHsBnDHsBvDHsBxDHsB2DhBsB3DhBsB5DhBsBpHHsBzHHsB2HHtBiBLtBnBLtBsBHtBuBHtB2DdtB3DdtB4DftB5DduBtBHuBwBvCuB3B9BuBrCRuBsCRuB0ClDuB2ChCuB3ChCuB4CUuB5CnEuBjDHuBkDHuBlDHuBnDHuBvDHuBxDHuB2DhBuB3DhBuB5DhBuBpHHuBzHHuB2HHvBtBrDvBhCxEvBiCTvBjC5BvBkCTvBlCTvBmCTvBnC5BvBrCZvBsChBvBuCTvBvC5BvBwCTvBxC5BvByCRvBzCRvBhDzDvBjDrDvBkDrDvBlDrDvBnDfvBtDVvBuDVvBvDrDvBwDVvBxDfvByDVvBzD3BvB1DhBvB2DtBvB3DtBvB5DtBvB6DhBvBhGxEvBpGTvBzG5BvB2G5BvBhHzDvBpHrDvBzHrDvB2HrDvB6HhBvB8HhBxBxBZxByBGyBxBpBzBxBxB0BxBlD0B3BnD1BxBZ2BxBhB3BsBhD3BuBhD3BvB7E3BxBH4BxBrB5BxBrBhCiB1ChCnB1ChCvBOhChCsBhCjCfhCnCfhCqCGhCvCfhCxCfhCzCtBhC0C1DhC2CpEhC3CpEhC4CIhC5C_ChCmDJhCzDFhC0DJhC1DVhC2DhChC3DhChC4DahC5DhChChGsBhCzGfhC2GfhC6HVhC8HViCsBRiCuBRiCvBHiChCnBiCiCHiCkCHiClCHiCmCHiCrCHiCuCHiCwCHiC2CpBiC3CpBiC4CrBiC5C1BiCzDRiC2DLiC3DLiC5DLiChGnBiCpGHjCsBHjCtBNjCuBHjChCPjC4CVjC5CTjCjDNjCkDNjClDNjCvDNjC2DLjC3DLjC5DLjChGPjCpHNjCzHNjC2HNkCsBRkCuBRkCvBHkChCnBkCiCHkCkCHkClCHkCmCHkCrCHkCuCHkCwCHkC2CpBkC3CpBkC4CrBkC5C1BkCzDRkC2DLkC3DLkC5DLkChGnBkCpGHlCtBHlChCmBlCqCalCjDHlCkDHlClDHlCvDHlCzDHlChGmBlCpHHlCzHHlC2HHmCtB9BmCvB9CmChCnCmCqCRmChDtBmCjD9BmCkD9BmClD9BmCmDLmCnD9BmCtD9BmCuD9BmCvD9BmCwD9BmCxD9BmCyD9BmCzDzBmC0DLmC1DfmC2DhBmC3DhBmC4DhBmC5DhBmC6DhBmChGnCmChHtBmCpH9BmCzH9BmC2H9BmC6HfmC8HfnCsBHnCtBNnCuBHnChCPnC4CVnC5CTnCjDNnCkDNnClDNnCvDNnC2DLnC3DLnC5DLnChGPnCpHNnCzHNnC2HNoCiCHoCkCHoClCHoCmCHoCuCHoCwCHoCpGHqCsBRqCuBRqCvBbqChCVqCiCRqCjCHqCkCRqClCRqCmCRqCnCHqCuCRqCvCHqCwCRqCxCHqChGVqCpGRqCzGHqC2GHrCsBSrCuBSrCvBSrChCarCjCfrCnCfrCvCfrCxCfrCzChBrChGarCzGfrC2GfsCsBSsCuBSsCvBSsC_BVsChC0BsCjCFsCnCFsCvCFsCxCFsCzCFsC0C1EsC5C9BsCmDXsC0DXsChG0BsCzGFsC2GFvCsBHvCtBNvCuBHvChCPvC4CVvC5CTvCjDNvCkDNvClDNvCvDNvC2DLvC3DLvC5DLvChGPvCpHNvCzHNvC2HNwCsBzBwCuBzBwCvBzDwChC9BwCqC5CwC2CVwC3CVwC4ChBwC5ChBwChG9BxCsBHxCtBNxCuBHxC_BWxChCPxC4CTxC5CVxCjDNxCkDNxClDNxCvDNxC2DLxC3DLxC5DLxChGPxCpHNxCzHNxC2HNyCvBSyChCQyCzCIyC5CrByChGQzCsBHzCuBHzCiCHzCkCHzClCHzCmCHzCuCHzCwCHzC0CRzC2CXzC3CXzC4CzBzC5CtBzC2DLzC3DLzC5DLzCpGH0CsB3C0CtB9D0CuB3C0CvBZ0C_BuB0ChC_C0CjCvB0CnCvB0CsCH0CvCvB0CxCvB0ChDvC0CjD9D0CkD9D0ClD9D0CmDV0CnDzD0CtD1B0CuD1B0CvD9D0CwD1B0CxDzD0CyD1B0CzDjD0C0DV0C1Df0C2D7B0C3D7B0C4DZ0C5D7B0C6DtB0ChG_C0CzGvB0C2GvB0ChHvC0CpH9D0CzH9D0C2H9D0C6Hf0C8Hf1CsBR1CuBR1CvBb1ChCV1CiCR1CjCH1CkCR1ClCR1CmCR1CnCH1CuCR1CvCH1CwCR1CxCH1ChGV1CpGR1CzGH1C2GH2CsB9B2CtB5C2CuB9B2CvB5C2ChCjE2CjCb2CnCb2CqC3B2CvCb2CxCb2CyCH2CzCZ2ChDvB2CjD5C2CkD5C2ClD5C2CmDZ2CnDhC2CtDhB2CuDhB2CvD5C2CwDhB2CxDhC2CyDhB2CzDrC2C0DZ2C1DL2C2DT2C3DT2C4DhB2C5DT2C6DV2ChGjE2CzGb2C2Gb2ChHvB2CpH5C2CzH5C2C2H5C2C6HL2C8HL3CsB9B3CtB5C3CuB9B3CvB5C3ChCjE3CjCb3CnCb3CqC3B3CvCb3CxCb3CyCH3CzCZ3ChDvB3CjD5C3CkD5C3ClD5C3CmDZ3CnDhC3CtDhB3CuDhB3CvD5C3CwDhB3CxDhC3CyDhB3CzDrC3C0DZ3C1DL3C2DT3C3DT3C4DhB3C5DT3C6DV3ChGjE3CzGb3C2Gb3ChHvB3CpH5C3CzH5C3C2H5C3C6HL3C8HL4CsBI4CtBV4CuBI4ChCI4CjCX4CnCX4CqCL4CvCX4CxCX4CzCzB4CjDV4CkDV4ClDV4CmDV4CnDV4CvDV4CxDV4CzDV4C0DV4C1DV4C2DrC4C3DrC4C5DrC4ChGI4CzGX4C2GX4CpHV4CzHV4C2HV4C6HV4C8HV5CsBnE5CtBpD5CuBnE5CvB5C5ChC9D5CiCZ5CjCjB5CkCZ5ClCZ5CmCZ5CnCjB5CqC5C5CsCH5CuCZ5CvCjB5CwCZ5CxCjB5CyCJ5CzCrB5CjDpD5CkDpD5ClDpD5CmDtB5CnDlD5CtD9B5CuD9B5CvDpD5CwD9B5CxDlD5CyD9B5CzDH5C0DtB5C1D3B5C2DjC5C3DjC5C4DhB5C5DjC5C6DhB5ChG9D5CpGZ5CzGjB5C2GjB5CpHpD5CzHpD5C2HpD5C6H3B5C8H3BhDiBZhDnBZhDsBHhDuBHhD2DVhD3DVhD5DViDiBJiDnBJiDsBRiDuBRiD2DLiD3DLiD4DViD5DLjDsBHjDuBHjDmDJjD0DJjD2DfjD3DfjD4DVjD5DflDiBTlDnBTlDsBHlDuBHlDhDJlDmDFlD0DFlD2DVlD3DVlD5DVlDhHJmDiBImDnBImDnDRmDxDRnDpDInD2DRnD3DRnD5DRoDiBJoDnBJoDsBRoDuBRoD2DLoD3DLoD4DVoD5DLpDqDLrDtBjBrDjDjBrDkDjBrDlDjBrDmDVrDnDhBrDvDjBrDxDhBrDzDhBrD0DVrDpHjBrDzHjBrD2HjBtDiBJtDnBJtDsBRtDuBRtD2DLtD3DLtD4DVtD5DLuDiBJuDnBJuDsBRuDuBRuD2DLuD3DLuD4DVuD5DLvDiBLvDnBLvDsBHvDuBHvD2DdvD3DdvD4DfvD5DdwDiBJwDnBJwDsBRwDuBRwD2DLwD3DLwD4DVwD5DLxDpDIxD2DRxD3DRxD5DRyDiBIyDnBIyDtBLyDhDHyDjDLyDkDLyDlDLyDnDTyDvDLyDxDTyD2DQyD3DQyD5DQyDhHHyDpHLyDzHLyD2HLzDiBZzDnBZzDzDdzD2DhBzD3DhBzD4DVzD5DhB0DiBI0DnBI2DsBhB2DtBZ2DuBhB2DvBtB2DhDV2DjDZ2DkDZ2DlDZ2DnDnB2DvDZ2DxDnB2DzDX2D2DS2D3DS2D5DS2DhHV2DpHZ2DzHZ2D2HZ3DsBhB3DtBZ3DuBhB3DvBtB3DhDV3DjDZ3DkDZ3DlDZ3DnDnB3DvDZ3DxDnB3DzDX3D2DS3D3DS3D5DS3DhHV3DpHZ3DzHZ3D2HZ4DtBf4DjDf4DkDf4DlDf4DvDf4DpHf4DzHf4D2Hf5DsBhB5DtBZ5DuBhB5DvBtB5DhDV5DjDZ5DkDZ5DlDZ5DnDnB5DvDZ5DxDnB5DzDX5D2DS5D3DS5D5DS5DhHV5DpHZ5DzHZ5D2HZ6DvBWhGiB1ChGnB1ChGvBOhGhCsBhGjCfhGnCfhGqCGhGvCfhGxCfhGzCtBhG0C1DhG2CpEhG3CpEhG4CIhG5C_ChGmDJhGzDFhG0DJhG1DVhG2DhChG3DhChG4DahG5DhChGhGsBhGzGfhG2GfhG6HVhG8HVzGsBHzGtBNzGuBHzGhCPzG4CVzG5CTzGjDNzGkDNzGlDNzGvDNzG2DLzG3DLzG5DLzGhGPzGpHNzGzHNzG2HN2GsBH2GtBN2GuBH2GhCP2G4CV2G5CT2GjDN2GkDN2GlDN2GvDN2G2DL2G3DL2G5DL2GhGP2GpHN2GzHN2G2HN6GsBR6GuBR6GvBb6GhCV6GiCR6GjCH6GkCR6GlCR6GmCR6GnCH6GuCR6GvCH6GwCR6GxCH6GhGV6GpGR6GzGH6G2GH8GsBR8GuBR8GvBb8GhCV8GiCR8GjCH8GkCR8GlCR8GmCR8GnCH8GuCR8GvCH8GwCR8GxCH8GhGV8GpGR8GzGH8G2GHhHiBJhHnBJhHsBRhHuBRhH2DLhH3DLhH4DVhH5DLpHiBTpHnBTpHsBHpHuBHpHhDJpHmDFpH0DFpH2DVpH3DVpH5DVpHhHJzHiBLzHnBLzHsBHzHuBHzH2DdzH3DdzH4DfzH5Dd2HiBL2HnBL2HsBH2HuBH2H2Dd2H3Dd2H4Df2H5Dd8MvKiM8LlJiJzLxL4IjKofvM8V_P","c7":"9MiPEZ4oBADW_BgGAKXA7PAWABJ_B_FCVvBAzOAyBANatSoqBIWtBA9QAsBAJVpSnqBFHARrBA_OAKuS6NRApLAUADK7FiRCGOADFzFhRiPFAAAtC2G0LiPFAAAzDsE0LiPFAAA5DsUAwOCrB8RPyN2GB0FBoUAyF0N0GpLAsLA0NzGBxFBVAJaNTAzOJuBABWB0BA6B-DoCrDAmDA-DnCB5BBxVA5BgElCpDAsDAgEmCB6BB2BAKcOVA1OJUAcNBJBTAzF2N1GnLAwOFEAAqC0W0LwOFEAAwCwE0LwOFEAA7E8Y0LwOFEAA-EiU0L8OEQsGAaOBKBoqBAKcOVA1WAsLA4NzGBvFBvTAvF2NzGrLAzWAOkQyHVA1FCsDCoE4CFoCBsSAsCmE4CzDAvFASABJB_b8OFJAAiFgZyL6PDSAA2NCsBszB0kBaNTAjaASABJB7JAJVAhPAUAcNBJBhGAJaNTA_OASABJB9JAJVAlaAUAcNBJBhGAJaNTA7qBASAaOBKBoqBAKcOVA9qBAUAcNBJBhG2NFMAAwCmE0L2NFMAA-E4T0L2NFMAAzDyD0LiQCuBopBqrBcOVAxOAUAcNBJB_qBAtE-C5EiLzC7LCuBABYDiGAW1BAsEAsC8BBoCDM3PyYCGSABFF_XAJaNTAvOASAaOBKBoqBAKcOVAtQAoBANTlPnXIHNAUABKDiX2NClCszB0kBaNTAjaASABJB7JAJVAhPAUAcNBJBhGAJaNTA_OASABJB9JAJVAlaAUAcNBJBhGAJaNTA3PAKAPDiFxCB5BAlBwChB5BENAoBAFRZ7CBHANfFyCNnDA2EAqGwCBgDAgDxEwCIECILAjOASAaOBKBoqBAKcOVA9qBAUAcNBJBhG6PEe8sB4rB4NzGBvFBvTAvF2NzGrLAzWASAaOBKBqTAKTA3BASAaOBKByDAKcOVA5BAUABKBoRAKcOVA1WAcxH1MAqCqE6CzDArFASABJBjKAJVA1EAUAcNBJBxDAJaNTAzEASABJBlMAJVAxFCsDCsE2CFqCzOCzB8RPyNuGBsFBkVAsF0NuGpLAoLA4NvGBrFBrCAJaNTAzOASAaOBKBwCA8B-DqCrDAmDA-DpCB7BBnVA7BgEpCpDAsDAgEqCB8BBgFAKTAvFASAaOBKByFAKcOVApWAUAcNBJBxLArF2NtGnLAzOFTAAtCmG0LzOFTAA7E8Y0LzOFTAA-EiU0LgPCsB8kBqrBcOVA1OAUAcNBJBnqBAJaNTAzOASAaOBKBiRAKTAvMASABJBhRAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB_QAJVAxMAUABKBgRgPEoC07B2lBcNBJBvEAJaNTA7DASABJBzeAJaNTAzOASAaOBKBiRAKTAvMASABJBhRAJaNTAzOASAaOBKB0eAKTA3DASAaOBKBwEAKcOVA5DAUABKBgFAKcOVA1OAUAcNBJB_EAJVAxMAUABKBgFAKcOVA1OAUAcNBJB_EAJVA9DAMiW_LBKBsFAKTAvMASABJBrFAJVAxMAgPFXAA7EmZ2LmHCQsGAaOBKBoqBAKcOVA1OAUAcNBJBnqBAJaNTAzOAmHFaAA-E0M0LmHFaAAzDvD0L6GFaJAmF2LAmHFaAApEyR0LkOCeoPPuNuGBqFBqEAKcOVA1OAUAcNBJBtEA5B4DnClDAoDA8DoCB6BB8fAKcOVA1OAUAcNBJB3fApFyNtGjLAkOFfAA7Emf2LrPCtBsGAaOBKBoqBAKcOVA1OAUAcNBJB3PAHUBFIlQgQUSlBAxPAcAUNLNvS_RCHBD1TzXEDBHAPnBAzPAqBALS_MsQCGOBHDzDnDGHBDBxMAJaNTAzOAqNCXsGAaOBKBoqBAKcOVA1OAUAcNBJBjjBAJVApaAUAcNBJBhGAJaNTA_qBAqNFiBAAqCsP0LtNFiBAAjFyZAsPC5BsfyHVApaAUAcNBJBhGAJaNTA_qBASAaOBKB2KAGOEHDrFlCWHHAOATK3G-DOMBEAIVKxOgGMEBIBkWAKcOVA1OAUAcNBJBzOAFQDJEtO8FYIJAQAVJ1G_DQLBDAHTJrXzJKBBJBhLiQCmBopBqrBcOVAxOAUAcNBJBnqBAJaNTAvQAmBALUvPmYCGSBBFF_XAJaNTAvOASAaOBKBoqBAKcOVAtQAoBANT1PlYEFUCBGDgYiQFmBAAqCgY4LiQFmBAAwC8F4L5OEOgSP2N4GB0FBgUA0F4N4GxLAwLA8N3GBzFB_TAzF6N3GvLAOwDyHoEuCBgCB4UAgCmEuCvDAuDAiEtCB_BB3UA_BkEtCxDA5OFpBAAhFycyL5OFpBAAzDiEyL3OEkB0mBALUzJoRGILAnEASABJBhRAJaNTAzOASAaOBKBoqBAKcOVApZA8GA4KpD8F_FB7DA1DyFzF_ExBGBGFFDxLtSFHATrBA_OAN6QmkBBJB1KAJVA1FA8DA8EiDByCA0C6EiD7DAzFA3OFsBAAqCsW0L3OFsBAAwCoE0L8NC5B4UP-K8C-FmFBsDB6BAKcOVAtOAUAcNBJBrBA9BgErChDAgDAgEoCB6BA8B-E2CnH0CmGoC2HwDuFkFBsDAqFoNsG9KAgLAsNzGBrFBvBAJaNTArOASAaOBKB2BA-B6DqCjDA-CA2DlCB9BA7B4E7ChHxC4H7C8HxDsEpEB_CAvFuNvG_KA8NFvBAAqC4V0L8NFvBAAwC0D0L8NCvCw0B-G2JnGnIbKACHJDwEvCB_CAZLZejC6F3B7DAmDAzCOmBGFWZ8CIYxBF8BDwCgBBmBAgCjFuCXGmIcyJ-FBoEB6BAKcOVAtOAUAcNBJBrBA9BgErChDAgDAgEoCB6BA8B-E2CnH0CmGoC2HwDuFkFBsDAqFoNsG9KAgLAsNzGBrFBvBAJaNTArOASAaOBKB2BA-B6DqCjDA-CA2DlCB9BA7B4E7ChHxC4H7C8HxDsEpEB_C8NFvBAA7EgY0L0OCe02B4rBcNBJBhGAJaNTAzPASABJBjjBAJaNTAzOASAaOBKBkjBAKTA_OASAaOBKBiGAKcOVAxxBA0OC6Bw3B0kBaNTAzPASABJB_JAJVAlGAUAcNBJB5DAJaNTAjGASABJBlTAJaNTAzOASAaOBKBmTAKTAzHASAaOBKB6DAKcOVA1HAUABKBgKAKTA_OASAaOBKBiGAKcOVAxxBAUAcNBJBhG0OF0BAAiFkZyL_OCe4SPyNiHB8FByeAKcOVA1OAUAcNBJBtfA_BgEvCpDAoDA8DwCBgCBufAKcOVA1OAUAcNBJBxeA7FyNhHjLA_OF3BAA9EsX0L_OF3BAAhF4c0L_OF3BAAzDoE0L_OC1BklBqrBcOVA1OAUAcNBJBxeA_EmK3G3IbTFyEpCB5BAlBwChB5BENAoBAFRZ7CBHANfFyCNrDAyEAuGuCBgDA6CtE0CIEGIHAuIiByJ0GB8EByeAKcOVA1OAUAcNBJBtfA_BgEvCpDAoDA8DwCBgCBuf_OF3BAAgF0V0L_OF3BAApEsZ0LxVCrB4TAHW7QoqBDIAStBApPAwBAFVlHvWEHQAFI5GwWEWxBA1MAwBAFVtHvWEHQAFItGwWEWxBA5OA0BAHZ7PnqBCVvBAvNAuBADWrHkXCIOADHzGjXCVvBArNAoVF-BAA7Eqf0L6OCf0VCaOBKBoQDMvRuZCEBGAStBAtPAsBANT5H9OEFQAFG5H-OMUtBAtPAYAYNHNzRtZDLBnQAJaNTAzOA6OFgCAA7EiZ0L6OFgCAA_EwZ0L8MCmBsDAaOBKBqGAQNO5a6bEGGGLAjZASAaOBKBiGAKcOVAhrBAUAcNBJBpGANLP3a5bCFIFNAlZAUAcNBJBhGAJaNTA_qBA8MFjCAAqC6U0L8MFjCAAwC2C0L8MFjCAA-EoS0L-NEpB0mB0gBoN3FB1EBtVAJaNTAzOASAaOBKBsBAGOEHFiEzCzIDmHAyKgEB0FA6F8MsElMA5FAUABKByBA2ByDmC3CAiCA6CpBLlBCXvBA_OCuBABYUyEgNuFhKAN0Bpa0E-BB0BB-CAKTAjFAqDAiE9BB1BAxBkDzB1CA9NFnCAAtCwFA8GDqCqNAACP2XgkBWQRMtHsGQQtBA1LAoBABNAFLJzJrGWNfAnJA9NFnCAAzDoDA9NE9B9yBL-FzCBjCAjBwCf9BENAoBAFTZ7CBFAPjBFuDNrCA2EAqGwCBgDAmD1F8CIEGILAjDASAaOBKBsBAGOEHFiEzCzIDmHAyKgEB0FA6F8MsElMA5FAUABKByBA2ByDmC3CAiCA6CpBLlBCXvBA_OCuBABYUyEgNuFhKA0KAoN3FB1EBlWNmWqG0E-BB0BB-CAKTAjFAqDAiE9BB1BAxBkDzB1CAsICXwKqiBiI0DPgDBEAUtBApGAwBAFXMnBgDvBpCAoCAkDwBNoBIYtBApGAwBABXS_CiIzDrGAyNCrBwQPyM0FB8EBkMA4E0M4FhLAgLA0MzFBvEBjBAJaNTAzOJuBABYBYAsBqD8BzCA2CAmD_BBzBB3KAzBoD_B5CA0CAsD-BBqBBaAKcOVA1OBUAcNBJBtBAzEyMvF_KAyNFuCAAqC4VArKCY0CorBBCAOpBA9KAsBARR5DvDMHNI5DwDUSlBAhLAcAUNPNnIvGSPjBAjQAmBAPQ7HwGyNFuCAAwC0DAyNFuCAA7EgYAyNFuCAA-EmTA9NEjBohBqrBcOVA1OAUAcNBJBnqBAJaNTAzOASAaOBKBgBAGOCHDmErC_GAyIA2IyFB-EBkMAiF8IuFxIA4CAgGhBxCrBIDQCBGB2MOyD9jBoDwBNoBBwMKoBmDwBnCAyCAmD_BBxBB7KAxBoD_B1CA9NF0CAAjFioBA9NE_Bk3BgoBcNBJB5DAJaNTA_CASABJBzhBAJaNTAzOASAaOBKBgBAGOCHDmErC_GAyIA2IyFB-EBkMAiF8IuFxIA4CAgGhBxCrBIDQCBGBiEAKTA7KASAaOBKB6DAKcOVA9KAUABKB2CAKcOVA1OAUAcNBJB1CAJVAhDAO6Y9gBoDwBNoBBwMKoBmDwBnCAyCAmD_BBxBB7KAxBoD_B1CA-FCQ8DAaOBKB0eAKcOVA1OAUAcNBJBzeAJaNTAzOA0NEhBkzB4NaNTAvbASABJBpCAxBsDhC1CAsCAgDyBRmBMUpBAtOLUAcNDLa5EyL9E3KAiLAuMyFB-EBkMA4E0M4FhLAgLA0M3FB3EBhINmagLqD_BBxBBtCAJVA5KAUABKBuCAyBqDgCzCA0NF4CAAiFkYB0NF4CAA-EkTA0NF4CAA8EoUA_NCuB0zBjE6C3EiL7CzLCyBABYB-FAY1BA0DAwDoBciCB6BBsUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKB0eAKcOVA1OAUAcNBJBlBAFQDJGoEyCpHAwIAwIzFBhFB9V0NE4BkzB4NaNTAvbASABJBpCAxBsDhC1CAsCAgDyBRmBMUpBAtOLUAcNDLSjE-I9EnIRGAPDqEpCB3BAjBwChB5BENAoBAFRZ7CBHANfFyCNnDA2EAqGwCBiDA6ClEuCQIXE6HcyIoFBiEBkMA4E0M4FhLAgLA0M3FB3EBhINmagLqD_BBxBBtCAJVA5KAUABKBuCAyBqDgCzCA5NEpBshB2fcOVA1OAUAcNBJB7dA9GiNvH_QAqDA7BCuBCBYBkGAa1BDsHD0H2B0CsDB4CAGOAHFmCvBqGlB_CAyIAuIyFB-EB8LAiF0IuFxIA0HAhE5CIFQEBGBuBOqD_XsDgCByBByKAyBqDgCzCAyCAmD_BBxBBxKAxBoD_B1CA5NF-CAAtCwFA5NF-CAA7EkYA5NF-CAA-EqTA_NCoBkrB0gBwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB5MAFUARIgEsClHA_NCkCkrB0gBwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKBohBAKTA3DASAaOBKB6DAKcOVA5DAUABKBiDAKcOVA1OAUAcNBJBhDAJVAhKAUAcNBJB5DAJaNTA_JASABJB5DAFUARIgEsClHA_NFiDAA7EiZgL7GEMsJ4jByF6CBkCAmCwF4CtEAsEAsF3CBlCAjCuF5CnEAQ2H3jBaOBKB0eAKcOVA1OAUAcNBJBzeAJaNTAzOA-FF3CAA9EqOAvNFlDAArDsNA-FF3CAAzD3EAhHH3CoBA-E2MAmFkMA-FF3CAApEqQA5GEMoJ4jByF6CBkCAmCwF4CtEAsEAwF3CBlCAjCyF5CnEAVuUvwBBYBiGAY1BB0FBwE2CB0CBsfAKcOVA1OAUAcNBJBrfA1EqDnF-L7CvMC7GF6EAA7EgRAhOCtB0FAaOBKBoqBAKcOVA1OAUAcNBJB1UAHQBJG9KuJQQtBAhPAcAUPPLvNvKGHFFpPtTEDBFARrBAjPAmBALU_HsMCGOCDFjEnDGHBDB1IAJaNTAzOAxGCQkFAaOBKBoqBAKcOVA1OAUAcNBJBnqBAJaNTAzOAxGFuDAAqC2O0L2MFuDAAjFwYCjHFuDQA9DEmiBjMCyB0uB2YBDANbHjNzDOFBFBjTAJaNTAzOASAaOBKBkOAGOEHBjFtBODLAWAPOvEqEGIBEAMZIxLmDQGBGBkUAKcOVA1OAUAcNBJB_OAFQFJE1G6BQEJAYARL9ErEvKCQgIqkBaOBKBwEAKcOVAxYAUAcNBJBvEAJaNTAvYA_NCoBkrB0gBwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKB0eAKcOVA1OAUAcNBJBlBAFUARIgEsClHA_NF0DAAqCmWA_NF0DAAwCgEA6NEOwQPyM0FB8EBkMA4E4M4FhLAkLA4M3FB3EBjMA7EyMzFnLAO4C0HwDgCByBB6KAyBuDgC3CA2CAqD_BBxBB5KAxBsD_B5CA6NF3DAA9EoWA3ECahS7KANfFuDNvCA2EAqGwCBgDAoD5F6CYMlBA9HAoBABLAHTJ2EnCB9BAjBwCf5BENAoBAFTZ7C6NF3DAAhF0bA6NF3DAAzDkDA_GD-EuM_jBhHD8DCuNkKCkB8kBwgB9BTgBJHTrCpHCVzBGqBI_BA6BArBH6CHuD9CB9BBlRAJaNTAzOASAaOBKByeAKcOVA1OAUAcNBJBtCAHMBJGsD2DlHAkKF-DAAqCqTAkKF-DAAwCkBA8MC3B0PNyMiFBoEBOAKcOVA5NAUAcNBJBFApB4D1B5CAwCA8CuBBkBAsB2EyB6FiBjBG6GoBqJuEBmEAyEgMoFhKAsKAkMvFB1EAJaNTArNASAaOBKBQAoBiDyBvCAyCA-C1BBjBAvBkF1BpFfsFf0HhCwF5DB7CApEyMhFvKA9MFhEAAqC8UA9MFhEAAwC4CA9MCtCsxBsF2I3EzHXWDRHwEzCB7CAZLZejC6F3B7DAqCAvDOmBGFWZ8CEW1BDwBDoCaRcYkCzF2CXGiIWiJ4EB0DBOAKcOVA5NAUAcNBJBFApB4D1B5CAwCA8CuBBkBAsB2EyB6FiBjBG6GoBqJuEBmEAyEgMoFhKAsKAkMvFB1EAJaNTArNASAaOBKBQAoBiDyBvCAyCA-C1BBjBAvBkF1BpFfsFf0HhCwF5DB7C9MFhEAA7EkXAjJC0BgiBsaaNTA_GASABJB7OA5B4CrB5CCdAUAcNBJBjGAJaNTA_EAiJAmJiDBqEBoSAKTAjEASAaOBKB2EAKcOVAlEAUABKB-GAKcOVAhOAUAcNBJB9GAJVAhHAUAcNBJB1EjJCwCsiBoRaNTArHASABJB3FA5B4CrB5CCdAUAcNBJBjGAJaNTA_EAiJAmJiDBqEBkJAKTA_DASAaOBKB6DAKcOVAhEAUABKBmDAKTAjEASAaOBKB2EAKcOVAlEAUABKB-GAKcOVAhOAUAcNBJB9GAJVAhHAUAcNBJB1EAJaNTA_GASABJBlDAJVAtHAUAcNBJB5DjJFmEAAjF4ZCAChB-O0kBjEkBiBI6CcnBA2CA3BrBaTnBMnF8BeMNU0BmC8FkCxDA4DApEtBIDgCT8BLhBA8CA1BoBcYpBNhF3BUFBLALTPiC7BiG3B_CA_NCpBwhB2fcOVA1OAUAcNBJBzeAJaNTAzOASAaOBKBiBAGOEHF6BpByFhB3DAuHA2JyEB4EBwWAKcOVA1OAUAcNBJBxUA5B8C9B5CA4CAoDkCB6BBsU_NFqEAA9EmWA_NFqEAAhFybA_NFqEAAzDkDAzOFTAAkFmWP5NGP0mBgrBYPPLvHrGOPnBAzLAmBABOAINI1JsGYOhBApJApBqEpLcOVA1OAUAcNBJB7dA9GiNvH_QAqDA7BCuBCBYBkGAa1BDsHD0H2B0CsDB4CAGOAHFmCvBqGlB_CAyIAuIyFB-EB8LAiF0IuFxIA0HAhE5CIFQEBGBuBOqD_XsDgCByBByKAyBqDgCzCAyCAmD_BBxBBxKAxBoD_B1CArPFhBAAkFoYAhOFtDAAkFkWAqNFiBAAkFuUAxGFuDAAkFsLAiQFmBAAkFmYA_NF0DAAkF-VA3OFsBAAkF4WAkKF-DAAkFuLA0OF0BAAlFiWAjJCvCgiBsaaNTA_GASABJB7OA5B4CrB5CCdAUAcNBJBjGAJaNTA7BAKAGHJDwDpCBvCAbLZehC2F3B7DAqDAzCOmBGFWZ8CEMYGoBAJA8CAVwBEGBOAe6CsCzCkBTGuDayDkDB0CBoSAKTAjEASAaOBKB2EAKcOVAlEAUABKB-GAKcOVAhOAUAcNBJB9GAJVAhHAUAcNBJB1E7GCV-G3MBYBiGAY1BB0FBwE2CB0CBsfAKcOVA1OAUAcNBJBrfA1EqDnF-L7CvMCACYqmB8jBSORO9HwGQQpBAlQAkBAVPpIvGILBBANnBA_KAmBAPS3DwDKKLJ3DvDSRnBA7KAACQyailBaOBKBwEAKcOVAxYAUAcNBJBvEAJaNTAvYAACX-WqjBiI0DPgDBEAUtBApGAwBABXMnBkDvBpCAkCAoDyBNmBEYxBApGAwBADXO9CmI1DnGAACMiP4jByF6CBkCAmCwF4CtEAsEAwF3CBlCAjCyF5CnEAAF-EQA-E_KAAEM2TmjB6IuEBqDAqD8IuExGAwGAgJtEBpDAnD-IvEvGAMwC0E4D6BBqBAsB2D6BvCAuCAyD5BBrBApB0D5BxCAAEO2qBgkBSONO9FqGQSpBAhMAcAUPLLzGpGSRnBAjLAO8SASQNM1GqGQStBAlLAcAUPLLzGpGSRnBAjLAADwC1UAADqCAAADpCzO7uBACZiSpLFWZ8CEY1BDsDHd4BYiCvF0CSKBGAOtBA5HAkBAZL0F3CBrDAhBHPejC6F3B7DAqCAvDOACab5KAPjBFuDNrCAyEAuGwCBgDAoD5F6CYMlBA9HAkBABLAJTHyEpCB5BAlBsCf9BENAoBAFTZ7C_NCgChxBjHoBAFTZ7CBFAPjBFuDNrCA2EAqGwCBgDAmD1F8CIEGILAnDASAaOBKBiBAGOEHF6BpByFhB3DAuHA2JyEB4EBwWAKcOVA1OAUAcNBJBxUA5B8C9B5CA4CAoDkCB6BBsUAKcOVA1OAUAcNBJB5eARbL6FxCBjCALFFMboCXxBE_NFqEAAgFuUA_NFqEAApEmYAlTCrB4PAHWvN2eBIAStBA9NAwBAFVtFjREFQAFGxFkREWxBAtMAwBAFV9FlREFQCFGpFkREWxBA5ND0BALZrNxeGVrBAnOAuBADWrF8PCGOADFjF7PCVvBA3NAlTFqFAA7EsdAnNChBwEtMOOBKB4FAYlBAwGCwF-BNgDDM3PmfBIAStBA5PAwBAFV5FxSEHQAFIxFySEWxBA5PD4BALZvQtgBuCxEyFxE6KjCnKATAmNFsFAA7EuXA1LCkBkDAaOBKB4GAQROxTsPMMXArRASAaOBKBuGAKcOVA1lBAUAcNBJB1GAPPNnUrPKLZA1TAUAcNBJBvGAJaNTAjnBA1LFuFAAqC2TA1LFuFAAwCyBA1LFuFAA-EkRAiPEZ4oBADW_BgGAKXA7PAWABJ_B_FCVvBAzOAyBANatSoqBIWtBA9QAsBAJVpSnqBFHARrBA_OAKuS6NRApLAUADK7FiRCGOADFzFhRzXE4Bg7C0kBaNTA_ZASABJB7JAJVA9OAUAcNBJBhGAJaNTA7OASABJB9JAJVAhaAUAcNBJBhGAJaNTA7qBASAaOBKB-FAKTAzSAKAHH3ElGKRrBAvPAaAOQJMljBqqBMStBAxyBAUAcNBJBhGKi8BjXVAhNAUABKFwRAIOAHFvNvRiPFyFAAwHkX0LiPFyFAAvMsZ0LiPFyFAAxM4Z0LiPFyFAAqJ4S0LiPFyFAAyM4V0LiPFyFAA-LuZ0L2OGV43BoG-NnGjLAzXASAaOBKBoqBAKcOVA9UAwMAkO_FB9FAlGvI5COFNF8JvDB7GNygBkYBJB5JAJVAxEAoEA4E2CBuCAyCyE4CrEAvEAN0Jxc4EgDB4CA4C2EoD_DAzFASABJBjLAJVAxFAwOCrB8RPyN2GB0FBoUAyF0N0GpLAsLA0NzGBxFBVAJaNTAzOJuBABWB0BA6B-DoCrDAmDA-DnCB5BBxVA5BgElCpDAsDAgEmCB6BB2BAKcOVA1OJUAcNBJBTAzF2N1GnLAwOChCk2BifaNTAzOJuBABWB0BA6B-DoCrDAmDA-DnCB5BBxVA5BgElCpDAsDAgEmCB6BB2BAKcOVA1OJUAcNBJBTA3E6JrGzIbWDRHwEvCB_CAZLZejC6F3B7DAmDAzCOiBGFWZ8CEW1BD4BDwCiBBkBAgCjFuCXGuIc-JqGB4EBoUAyF0N0GpLAsLA0NzGBxFBV8OEQsGAaOBKBoqBAKcOVA1WAsLA4NzGBvFBvTAvF2NzGrLAzWAOkQyHVA1FCsDCoE4CFoCBsSAsCmE4CzDAvFASABJB_b2NCsBszB0kBaNTAjaASABJB7JAJVAhPAUAcNBJBhGAJaNTA_OASABJB9JAJVAlaAUAcNBJBhGAJaNTA7qBASAaOBKBoqBAKcOVA9qBAUAcNBJBhG2NF-FAAwHqW0L2NF-FAAvMyY0L2NF-FAAxM-Y0L2NF-FAAqJ-R0L6PEe8sB4rB4NzGBvFBvTAvF2NzGrLAzWASAaOBKBqTAKTA3BASAaOBKByDAKcOVA5BAUABKBoRAKcOVA1WAcxH1MAqCqE6CzDArFASABJBjKAJVA1EAUAcNBJBxDAJaNTAzEASABJBlMAJVAxFCsDCsE2CFqC0PC9C8lBiH8C0BNsBEaxBDpOfYBUNDLyBrE-L_E_IAuKAyM2GB0FB8DAKTAjGASAaOBKBkDAKcOVAlGAUABKB4BAKTAjGASAaOBKBkDAKcOVAlGAUABKBkEA0F0MyGxKAsJAkMjFtBzEBFAPnBDvObHAiBAHYGuB-C2BnCAuCA-CnCB5BB1EAJVA1RAYAYPHL7BjDKTnBArPASABJB3BAJVA5NAYAYPHL_BjDKTnBArLASABJBzEA5BgDlCxCAlNClBozB0kBaNTA_ZASABJB7JAJVA9OAUAcNBJBhGAJaNTA7OASABJBhRAJaNTAzOASAaOBKBoqBAKcOVA5qBAUAcNBJBhGzOCzB8RPyNuGBsFBkVAsF0NuGpLAoLA4NvGBrFBrCAJaNTAzOASAaOBKBwCA8B-DqCrDAmDA-DpCB7BBnVA7BgEpCpDAsDAgEqCB8BBgFAKTAvFASAaOBKByFAKcOVApWAUAcNBJBxLArF2NtGnLAgPCsB8kBqrBcOVA1OAUAcNBJBnqBAJaNTAzOASAaOBKBiRAKTAvMASABJBhRAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB_QAJVAxMAUABKBgRmHCQsGAaOBKBoqBAKcOVA1OAUAcNBJBnqBAJaNTAzOAmHFoGAAwHmP0LmHFoGAAvMuR0LmHFoGAAxM6R0LmHFoGAAqJ8K0LkOCeoPPuNuGBqFBqEAKcOVA1OAUAcNBJBtEA5B4DnClDAoDA8DoCB6BB8fAKcOVA1OAUAcNBJB3fApFyNtGjLArPCtBsGAaOBKBoqBAKcOVA1OAUAcNBJB3PAHUBFIlQgQUSlBAxPAcAUNLNvS_RCHBD1TzXEDBHAPnBAzPAqBALS_MsQCGOBHDzDnDGHBDBxMAJaNTAzOAqNCXsGAaOBKBoqBAKcOVA1OAUAcNBJBjjBAJVApaAUAcNBJBhGAJaNTA_qBAkRCuBguB4rBtBAxOAUAcNBJBnqBAJaNTAzOASAaOBKBicAIOAHF3JzISPLAKATQ3J0IGGOABHBhcAJaNTAzOASAaOBKBoqBAKcOVAtOAoBAVPlL9JMHNI5K-JiQCmBopBqrBcOVAxOAUAcNBJBnqBAJaNTAvQAmBALUvPmYCGSBBFF_XAJaNTAvOASAaOBKBoqBAKcOVAtQAoBANT1PlYEFUCBGDgYiQFxGAA-Lsa4L5OEOgSP2N4GB0FBgUA0F4N4GxLAwLA8N3GBzFB_TAzF6N3GvLAOwDyHoEuCBgCB4UAgCmEuCvDAuDAiEtCB_BB3UA_BkEtCxDAzVEgCgzC0kBaNTA_ZASABJB7JAJVA9OAUAcNBJBhGAJaNTA7OASABJB9JAJVAhaAUAcNBJBhGAJaNTA3qBASAaOBKBMAGOEHD2E5B3GAqFAyJkD2F0FB0DBgUA0D4F0F0JkDtFA4GA5E5BIDQEBGBMAKcOVA5qBAUAcNBJBhGO-xB7doEuCBgCB4UAgCmEuCvDAuDAiEtCB_BB3UA_BkEtCxDA5OFzGAAwH6WyL5OFzGAAvMgZyL5OFzGAAxMsZyL5OFzGAAqJuSyLqREoB04B8rBTTnExECHFDgD5CBzDB_TAzF6N3GvLA6GAvFqBGCKDDDjDnDGJiBHTI3HuCiBMVUlE0EEIDE6C4CB0DBgUA0F4N4GxLA4GAtFnBUDJKhDmDUWtBLhItCOnS_LAgCmEuCvDAuDAiEtCB_BB3UA_BkEtCxDAwDAoEuCBgC5OFzGAA-LkZyLxOEXgnB6rB4KrD8FhGB7DA5FuM_GjKArJASABJBzQAJaNTAzOASAaOBKBqqBAKcOVApZANgBnT8EiDB2CA4C6EkD_DAvFASABJB_KAJVAxFAtOEc8nBosBwNhHB3FBjTArEiIrGjHpBOBBHBpFAJaNTAzOASAaOBKBqFAIPCiHqBiIsGBsEBkTA6DkG6FkLmDpHAO7G7gBA9B4DrClDAkDA8DsCB-BBgVA-B6DsCjDAiDA2DrCB9B3OEkB0mBALUzJoRGILAnEASABJBhRAJaNTAzOASAaOBKBoqBAKcOVApZA8GA4KpD8F_FB7DA1DyFzF_ExBGBGFFDxLtSFHATrBA_OAN6QmkBBJB1KAJVA1FA8DA8EiDByCA0C6EiD7DAzFA8NC5B4UP-K8C-FmFBsDB6BAKcOVAtOAUAcNBJBrBA9BgErChDAgDAgEoCB6BA8B-E2CnH0CmGoC2HwDuFkFBsDAqFoNsG9KAgLAsNzGBrFBvBAJaNTArOASAaOBKB2BA-B6DqCjDA-CA2DlCB9BA7B4E7ChHxC4H7C8HxDsEpEB_CAvFuNvG_KA0OCe02B4rBcNBJBhGAJaNTAzPASABJBjjBAJaNTAzOASAaOBKBkjBAKTA_OASAaOBKBiGAKcOVAxxBAxOEf8mBgjB4KpD8FhGB9DA5DyF7FmKlD3GAnJASABJB3HAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB1HAJVAtIANkBnT4EiDB4CA4C6EkD7DAvFASABJBhLAJVAxFA_OCe4SPyNiHB8FByeAKcOVA1OAUAcNBJBtfA_BgEvCpDAoDA8DwCBgCBufAKcOVA1OAUAcNBJBxeA7FyNhHjLA_OFhHAAwHgX0L_OFhHAAvMoZ0L_OFhHAAxM0Z0L_OFhHAAqJ0S0LoPCXgVAHW7RoqBDIAStBAlQAwBAFV1IvbEHQAFItIwbEWxBA1PA0BALZ_RnqBGVrBAjQAxVCrB4TAHW7QoqBDIAStBApPAwBAFVlHvWEHQAFI5GwWEWxBA1MAwBAFVtHvWEHQAFItGwWEWxBA5OA0BAHZ7PnqBCVvBAvNAuBADWrHkXCIOADHzGjXCVvBArNA7OCsBwDAOQJMhR6UEGDG_Q6UCEBIAQpBAhPAoBANTtI_LEFQAFGtIgMMUpBA9OAcAQPHL_Q5UCFFFhR5UEDBHAPnBA7OAmBALUrI-LCGOADFvI9LKTnBA7OA6OCf0VCaOBKBoQDMvRuZCEBGAStBAtPAsBANT5H9OEFQAFG5H-OMUtBAtPAYAYNHNzRtZDLBnQAJaNTAzOA6OFpHAAwH8W0L8MCmBsDAaOBKBqGAQNO5a6bEGGGLAjZASAaOBKBiGAKcOVAhrBAUAcNBJBpGANLP3a5bCFIFNAlZAUAcNBJBhGAJaNTA_qBA-NEpB0mB0gBoN3FB1EBtVAJaNTAzOASAaOBKBsBAGOEHFiEzCzIDmHAyKgEB0FA6F8MsElMA5FAUABKByBA2ByDmC3CAiCA6CpBLlBCXvBA_OCuBABYUyEgNuFhKAN0Bpa0E-BB0BB-CAKTAjFAqDAiE9BB1BAxBkDzB1CA9NFsHAAwH-VA9NFsHAAvMmYA8GDwHqNAACP2XgkBWQRMtHsGQQtBA1LAoBABNAFLJzJrGWNfAnJA9NFsHAAxMyYAuVGhCkOPmL8DB4FA0FoMiEhMAtGAUABKBiCA4BqDkC_CAmCAuDpBPjBGVnBA3OGuBABYQwEoNoF5JA4EAkHvBlDvBQHRIgGgDlKAsKA0M5FB1EBtIAJaNTAvbASABJB9BAvBsD7B1CAkCAkDsBVeUWlBBpOTwBDDVatEmL7E3JAuGAqJoCnBuBCCCGDBmBxBuLpC3HAN0eqTVA5KAUABKBsCAyBqDgCzCA2CAmD9BBzBBrCNiXhNwE4BBwBBoDAKTAjFAuDA-D7BB1BAzBoDzB1CA9NFsHAAqJyRA7SG0BonCWBHANnBA7PAiBAXO_C-BKGPDiJ_CvLAqLA-M0FBuFAiEkH0FpGsCQGLI2F8DqD6DBqCAkF0MkGtKA8GAgL7CoGlFBrDA7D2HxF3GrCSFRHtDlC9DxChCnBQHNI4C6BhD6CUWtBL9KhDoBLTVuElE3EjDKFNHxK1GNqqBqjBiD9BBzBAjBwB9BhDjCMFREwGwCB6CAyBqD-BzCANkCpdpF0BQILGvDoC3H6EKIPFuFtCBvCA5BsEtClEA9NFsHAAyMyUAmNCZgE0SWOJOhP0XMUpBApMAoBANTtPzXEDBFARrBA3LAqBALU7HsOCGOADF7HrOKTrBAzLAqPCiBomB0MmEanDcaIuDkB-CSrBAqCAiEnBvBhBaTjBM7HsCiBMNUgC-CsJ6D1FA4CA0EZxCX0DjB0DbpCA4DAhDmCcUpBLtIxCoBLTV-C5CuIzDjFApLCqCwS4YaOBKFmFAGOEHD_IzCODHASATOvDkDGIBEAMZI1J4CIEAIHCzJ2CmBOZSxDqDMKkBGVF9I3CIDQEBGDoFAKcOVAhHAUAcNBJDnFAFQDJE9I4CQEJAcARNxDpDIHBDAJXJvJ1CGBAHJDxJ3CkBLTTvDpDKJiBDTG7I4CGEODBFFlFAJaNTA_GA3XE2CkgC-oBsRxE0JpIBtFAvBLzByBlGmN9G3JAqIAvEyCOGLH6BrByFhBzCA2GAiHgEB6CAqBViCN0BMkCV0BoB6DkHyDtGAwBA4DTtBXcJBOBGEWxBA9IAwBADZ7C9KCNBXA9B0DhC5CAkEAoFoEdsDMqBBmBAgE2GgGiMoD3HA2IAmPxEiKhInBjFKvBBpBAtEsHpG0LjDxGAsIApHwCUGJAYANLlEtDIDBJALTHqKtD_MA-JAqQ0EqJ0IB4FA8BR2B0B0G8NwKoV8FhMASiHzd0CsBNmBhBgEMkCV2BIkB-BuB_BA-BA6CtBHjBapDDVf5DGlBkCrBhCA9NFsHAA-LqYA9NEjB8qB0gB8ItFBhFBjMA9E2IxFzIA-GAnEsCGEOBBFBfAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB1MADJAQARKoEkCxGAOGxJmDgCzCAmCAmDvBLnBBvMMnBoDvBpCA0CAoDgCByBB8K_MCQ8xBYBFARrBAzOAmBALUvboqBCEBGAStBA1OAoBANTxbnqB6FCQ0D_EaOBKBgzBAKcOVA1OAUAcNBJB_yBAJaNTAzOA4KCxBoUlJiIiEB2DB-MAkFjHOuBEBWBuFAYxBCkHQBgFB2MA2DkIgEtHAtKAUAcNBJBhGAJaNTAnCAyCAqDlCB3BBhKA9F_G1BSFVFgH7BB7FBpKA3BsDlC1CApCAUAcNBJBjGAJaNTArKA4KCxBhFlJSAaOBKBkGAKcOVApCA0CAwDmCB4BBqKA8F9G8BUGTG6G2BB-FBiKA4BuDmCzCAnCASAaOBKBiGAKcOVAxKAsHAkIhEBzDB1MAhFhHNwBBBXBtFAVvBD-GNBjFB9MA1DiIhErHA5KCesElJaOBKB25BAKcOVAxZAUAcNBJBhGAJaNTA3IASABJBrrBAJVA5IAUAcNBJBjGAJaNTAvZA5KCewnB3IaNTAvZASAaOBKBkGAKcOVA5IAUABKBsrBAKTA3IASAaOBKBiGAKcOVAxZAUAcNBJB15B6FEQ0DiYaOBKB-VAKcOVA1OAUAcNBJB9VAJaNTAzOAQShdaOBKB4VAKcOVA1OAUAcNBJB3VAJaNTAzOAyJCQ8OkJuHmCqE6DBmCAmCsE4DwHkCtEAsEAsHjCsE3DBlCAlCqE5DqHlCrEAyNCrBwQPyM0FB8EBkMA4E0M4FhLAgLA0MzFBvEBjBAJaNTAzOJuBABYBYAsBqD8BzCA2CAmD_BBzBB3KAzBoD_B5CA0CAsD-BBqBBaAKcOVA1OBUAcNBJBtBAzEyMvF_KAyNChCkzBiVaNTAzOJuBABYBYAsBqD8BzCA2CAmD_BBzBB3KAzBoD_B5CA0CAsD-BBqBBaAKcOVA1OBUAcNBJBtBA7D6IlFjIZWDRHsExCB7CAbLXejC6F3B7DAmDAzCOmBGFWZ8CEW1BDwBDoCaRcYgC3F8CTGmIYiJqFBkEBkMA4E0M4FhLAgLA0MzFBvEBjB3ECZYpLFWZ8CEY1BDsDHd4BYiCvF0CSKBGAOtBA5HAkBAZL4F5CBnDAbLXejC6F3B7DAqCAvDOyNChCkzB2aaNTAzOJuBABYBYAsBqD8BzCA2CAmD_BBzBB3KAzBoD_B5CA0CAsD-BBqBBaAKcOVA1OBUAcNBJBtBA5DuIjFzHZSDBHNpEAXrBA7LAqBABYNqEAITEyHcqIqFB-DBkMA8DsIqF1HcUEBILsEAYtBA9LAsBABXLpEAHVD0HbwInFBzDBjBzIFwMkOlPwMkO1jBzGCNwEjGaOFM5CwOIWpBA5MA4BALZzGvOKVnBAzIA3YGQ0kBPyU8F2LqKBsGAoG4LkK0U6F5MA4MA4U5F4LjKBnGArG2LpKyU7F7MAQgK8EkQyEkJkIBgFA8EiJ8HiQyE_JA-JA-PxEiJ7HB7EA_EkJjIgQxEhKAoBqF8G6GoDB4CBmJA2C8GmD1FA0FAgHlDB1CAJaPTAnGDuBABWBSAY6BevBAuBA2BdBXB7JAX4BdxBA0BA4BeBYBQAYxBApGDUAcNBJA3C-GnDzFA3REsC0-BsPnD7CCHJFlIhEQHBJAHPH_I_DOHTAOAPI3H6DGGTD-FxB7GAyGA3FuBOELFrH1DOHPAKAXI_IgEOIBIAKRI1H6DMGHIyD-CB4DAwDpD-CIKLEjIiEOIBKAIRIlJ-DQIVAQARH1H5DMFRE8F0BhHAsHAhG3BUBJEhI-DQIRAUARHhJ9DQHBHAJPHzIpEGDFJgD7CBpDMioBxCsH1DlFAkFAsH0DB0CAyCqH2DjFAiFAqH1DBxC9NEjBohBqrBcOVA1OAUAcNBJBnqBAJaNTAzOASAaOBKBgBAGOCHDmErC_GAyIA2IyFB-EBkMAiF8IuFxIA4CAgGhBxCrBIDQCBGB2MOyD9jBoDwBNoBBwMKoBmDwBnCAyCAmD_BBxBB7KAxBoD_B1CAnLEQ0QwdqJ6CuF6EB-CA8CwF6EsJ4C5FA4FAwJ3CwF5EB7CA9CuF5EuJ5C3FAMgE2FsF6CBiCAiCqF6C_DA6DAuF5CBhCAhCwF5C9DAxLDxMmWA2NGMgY4ZiFyCB4BA4BkFwCxDAwDAgFvCB3BA3B-ExCvDAQyXzJaOBKBkFAKcOVA9tBAUAcNBJBjFAJaNTA7tBAMwTnLiFyCB4BA4BkFwCxDAwDAgFvCB3BA3B-ExCvDA8NCyCw0B-G2JlGjIbSDBHFvDAJaNTAjKASAaOBKF0DAIPC2HgBiJ8FBkEB6BAKcOVAtOAUAcNBJBrBA9BgErChDAgDAgEoCB6BA8B-E2CnH0CmGoC2HwDuFkFBsDAsEoJgGhIeQCBKDiEAKcOVAhKAUAcNBJDhEAJRBkIdsJnGBtEBvBAJaNTArOASAaOBKB2BA-B6DqCjDA-CA2DlCB9BA7B4E7ChHxC4H7C8HxDsEpEB_C-FCQ8DAaOBKB0eAKcOVA1OAUAcNBJBzeAJaNTAzOA0NEhBkzB4NaNTAvbASABJBpCAxBsDhC1CAsCAgDyBRmBMUpBAtOLUAcNDLa5EyL9E3KAiLAuMyFB-EBkMA4E0M4FhLAgLA0M3FB3EBhINmagLqD_BBxBBtCAJVA5KAUABKBuCAyBqDgCzCA0NFyIAAwH2VA0NFyIAAvM-XA0NFyIAAxMqYA0NFyIAAqJqRA4NGoBgqB6WVFkEpBhCrCwC1CBzDA7C_B7CyCtDuL9DzHAyHAuL8DzCwD-ByCBmDAwDpC0C4BsC1EuBYGXGqEwB7BoCqC4CBiDAsDtCuC0C-CsLqDtHAoHAoLlD5C_CwCzCBnDAhDrC1C6BnCvEtBUqViKBtBAtBdtBQnB8CvBlCAkCAgDyBRoBYoBBwBA0BbkBSmB6CuB_BAiCA6CtBTpBUgMlWBkBA8BXsBSsB6CyBjCAmCA-CzBPtBStBBxBA3BRnBQvBgD3BtCAsCAkD6BNyByPGoBguB6WZFsErBlCnC0C1CB1DAjD_BzC2CtD-L9DjIA6HAiM8D3CwD-B0CBkDAqDtC8CkCuC1EqBUGTIqEsBnCsCuC0CBkDAoDxCwC8C-C4LsD1HAwHA8LlD9C_C0CxCBpDAjDvCzCmCpCrEtBWiX8JBlBA1BhBlBUnBsDvBtCAwCAwDuBVqBEIUoBEaBQAwBfmBSoBuDuBrCAqCAqDvBXpBUgOxWByBAoBbgCSuBuDwBvCAqCAuDxBXvBW7BBjBAfV_BUvBsD3B5CA4CA0D6BVyBlWH7KAA7KmPA7KseAxSCQ8DgOaOBKBiGAKcOVAlhCAUAcNBJBhGAJaNTAjhCA8LCQ8DgOaOBKBiGAKcOVA1mBAUAcNBJBhGAJaNTAzmBA2NF-JAkG-JArFhOE7B9zB8lBAPjBF3GbWDNH8D1D8DvHFrEBrKA7EyMzFnLAiLAyM0FB8EBsKAiDwF4EwJ2C5FA8EAtChBQFDKmBiCnCmCGKPDvJlBPBeALUjBmCDIAQpBGlHeYELI-CuCrDmCKKBGAOpBA5NAoBARN0C7BhCrBEDMDJCtJmBRCgBANThBrCO6R7QuDgC3CA2CAqD_BBxBB_IAzBsD_B5CA4CAwDiCByBBgJ3IEQoLgPaOBK7BobAKcOVA1OAUAcNBJ3BnbAJaNTA_KAMsB9OyF6CBkCAmCwF4CtEAsEAsF3CBlCAjCuF5CnEA3IEM4VosBwF5CBjCAjCqF3CrEAqEAuF4CBkCAmC0F4CpEAQiHrPcOVAhLAUAcNBJ5BnbAJaNTAzOASAaOBK9BobqJCzB4hBkgBcNBJB1EAJaNTA7GASABJB7YAJaNTAvOASAaOBKB8YAKTA3DASAaOBKB2EAKcOVA5DAUABKB2BA0FsLqEtMDRAUAcNBJD_EAJaNTAHAqGBB5DBjBAJVA9GA3NC_Bg0BkPBvBAhCL7BO5EyMrFzKA-JAmMgFnB-EL4BAYxBA1OAwBAFXALJTkBjD5EAwCAkD2BRwBM0BB6BAqBP8BOuBiDwBrCA2EArBlCKVnBA3OASAaOBKBqZAKcOVAlsBAUAcNBJBhGAJaNTArbASABJBvKAFQDJGkCiB4FkBpDAgIA0JnFR1EyPCkCo4BuRFDQrBBpCA9CLhBS5EiNpF_KAqKA2M-ErB8EK2BBGBEAUtBA1OAwBAFXADNdQxB0DvB5CA8CA0D2BRuBQwBBgCA0BTyBSuBuDwB3CA2FArBnCSTjBA3OASAaOBKBqZAKcOVAhuBAUAcNBJBhGAJaNTAndASABJBxKAFQDJEkCiBsGoBxDAsIAgKjFdzEkPC1B85BgTcNBJBtGAJaNTA7DASABJB_JAJaNTAzOASAaOBKBgKAKTAnfASAaOBKBkFASJM1QoZMUpBA9PAYAYNHN_OvXCLVA1LAUABKBwGAKcOVA1OAUAcNBJBvGAJVA9DAmJC1B8iB2LcNBJBzDAJaNTAvBASABJBvFAJaNTArIASAaOBKBwFAKTA3RASAaOBKB8CASJM1JwOMUpBAhJAYAYPHLnIpNCLVApFAUABKBmDAKcOVAtIAUAcNBJBlDAJVAxBAyPC1Bg7BgTcNBJBtGAJaNTA_DASABJB_JAJaNTAzOASAaOBKBgKAKTAzfASAaOBKBkFASJMhRoZMUpBA5PAYAYNHNnPvXCLVAhMAUABKBwGAKcOVA1OAUAcNBJBvGAJVAhEA8GCOyRASORO9yBsqBQQpBAtJAcAUNPN7yBrqBOPnBArJA5NEpBshB2fcOVA1OAUAcNBJB7dA9GiNvH_QAqDA7BCuBCBYBkGAa1BDsHD0H2B0CsDB4CAGOAHFmCvBqGlB_CAyIAuIyFB-EB8LAiF0IuFxIA0HAhE5CIFQEBGBuBOqD_XsDgCByBByKAyBqDgCzCAyCAmD_BBxBBxKAxBoD_B1CAtOC6B0FCaOBKBudA2GoMqHlLAoLA8MrGFtFA9F_HzCWFVFwEtBgFxFB1DAhGqN3GnMATASAaOBKBgGAKcQVAVA8DAwEoDB-CA-CiEoDzDCTASAaOBKBuFAKcOVANAkDAwDyCBqCCqCyD0C_CA6CAiDzCBvCB7eAJaNTAzOC8GDqJqNAACPzBwkBAPrBArJAeAXOvJsGKKBGAOpBA1LAoBARPxHrG2NCYwEqDLAiBABWB6GAUlBIhemGYGXG_dkGiBKBSB6GAOgBMZFhuBzKkBHBTBpGARjBJ_tBzKrOEX8eqHBDAPnBAjMAiBATSjK6JGMBEAIJIlK6JUSlBAlMAcAQPLLnK5JCFFFpK5JXwUHBDAPnBAjMAiBATSjK6JGMBEAIJIlK6JUSlBAlMAcAQPLLrK5JCFFFtK5JrOFvJAAvJkKAkJCXkeqHBDAPnBAjMAiBATSjK6JGMBEAIJIlK6JUSlBAlMAcAQPLLnK5JCFFFpK5JsJCX0G2GOQNMtK6JEGDGrK6JGIBEAQpBAlMAoBARRlK5JIDBLAJHFjK5JORnBAjMA_NCoBkrB0gBwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJB5MAFUARIgEsClHArKCQ8D2OaOBKBiGAKcOVAtgBAUAcNBJBhGAJaNTArgBA7GEMsJ4jByF6CBkCAmCwF4CtEAsEAsF3CBlCAjCuF5CnEAQ2H3jBaOBKB0eAKcOVA1OAUAcNBJBzeAJaNTAzOA-FFxIAAwH-NA-FFxIAAvMmQA-FFxIAAxMyQA-FFxIAAqJ0JA5GEMoJ4jByF6CBkCAmCwF4CtEAsEAwF3CBlCAjCyF5CnEAVuUvwBBYBiGAY1BB0FBwE2CB0CBsfAKcOVA1OAUAcNBJBrfA1EqDnF-L7CvMChOCtB0FAaOBKBoqBAKcOVA1OAUAcNBJB1UAHQBJG9KuJQQtBAhPAcAUPPLvNvKGHFFpPtTEDBFARrBAjPAmBALU_HsMCGOCDFjEnDGHBDB1IAJaNTAzOAxGCQkFAaOBKBoqBAKcOVA1OAUAcNBJBnqBAJaNTAzOA2NCY8zByDeLXG_tB0KiBKBSBqGAUlBIhuB0KICNAkBABVB5GARjBJ_djGWFZFhelGkBHBTB5G2NCagzB0WcNBJBtFBNDAB_EAJaNTArKASAaOBKB2EAKTAnhBASAaOBKBkFAKcOVA9tBAjVCgC0nC0gBwI3FBlFB9UAJaNTAzOASAaOBKBsUA8B-CiCvCA2CAiDhCB7BBrUAJaNTAvOASAaOBKBsUA8B-CiCvCA2CAiDhCB7BBrUAJaNTAzOASAaOBKB0eAKcOVA1OAUAcNBJBZAFQDJEwCoBgGgB5CA4JApE7DJBMARM0CgCsHyB5DAvKCQgIqkBaOBKBwEAKcOVAxYAUAcNBJBvEAJaNTAvYA2NCQ8DgQaOBKBkFAKcOVA9tBAUAcNBJBjFAJaNTA7tBAkOCNwW4rBYNHN3IpNKTnBA_KAyBANalFqNEWxBA1OAvMC4BouBgaBJAHPH_KvFGDAHJDlLxFQFBJAHPHrH1DOHPAGAXIjLyFGEOAHDjLxFOHPAGAXIrH2DOMBEAIRIlLyFIEAIHE_KwFOIBIAKRIpH0DQIRAUANHlLxFIDQAJElLyFQIRAUANHpHzD_NCoBkrB0gBwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKB0eAKcOVA1OAUAcNBJBlBAFUARIgEsClHAzNErBwyByFiNhG7KAmKA2MiGBkFB8BAKcOVA1OAUAcNBJBrBA1BkDnCpCA4CAsDmCB4BBoGAGOCHD-D1BnFA2IAyK4FT6EK2BBgCAsBJsCM-E4MuF1KAgKAsM_ElB9EQ_BBtBFlUU2R2QBkCAqCHyBK0BiD4BvCAuCAiD7BL1BGvBBlCAtBNtCQtBgDzBtCAsCAkD2BRwByPEsBt3B2KAjF2NhGnLAyKAyNkGBiFB8BAKcOVA1OAUAcNBJBrBA1BgEnC1CAoDAgEmCB4BBwHAGOEHFmClBqGpBvDAqIAmKqFX6EOoBBuCAwBNoCQ-EkNuFpLAsKA8M9EpB9EQ5BB1BUiWpI0D2BRwBQwBBoCAyBLqCO0ByD2B7CA-CA2D5BPzBG7CBbAlCR1BQtB4DzB5CA_NEfkW8mB3BpBWXnBQ7E6BeMNUsBkC0FmCtDA0DAhEtB0BRgCRpBA4CAxBoBgBWlBN1E1BkBLPT-BjCiG9BjDAyBA6CS_BSaI2CcrBAoBwSnGwIzFBhFBlVAJaNTAzOASAaOBKBwUA6B6CgC3CA6CAiDhCB7BBrUAJaNTAzOASAaOBKB0eAKcOVA1OAUAcNBJBlBAFUARIgEsClHAoTE8C4oC2ZaNTAzHAWABJ3BlGAJRApFAUAcNBJB_FAJaNTAvHAWABJrCnICVvBAzOAuBAFatCkIAKPArKAWABJrCnICVvBAzOAuBAFatCkIAKPAvFASAaOBKBgGAKcOVA5HAYABK5BmGAKPArFASAaOBKBiGAKcOVA1HAYABKtCoIEWxBA1OAwBADZrCjIAJRAtKAYABKtCoIEWxBA1OAwBADZrCjIAJRAtFAUAcNBJBhGMmdxHBK5BmGAKPArKAWABJ3BlGAJRAtKA6NEOwQPyM0FB8EBkMA4E4M4FhLAkLA4M3FB3EBjMA7EyMzFnLAO4C0HwDgCByBB6KAyBuDgC3CA2CAqD_BBxBB5KAxBsD_B5CA6NFmKAAwH8VA6NFmKAAvMkYA6NFmKAAxMwYAzVGsBgzCyNaNTAvbASABJBlCAxBsD_B1CAsCAgDyBVoBMWpBBpONwBDDVW1E2LhF3KA2JAzFqDKGPFyFpD7JAiLAyM0FB8EBkMA4E4M4FhLA0JA9FtDQFNG8FuDxJAgLA0M3FB3EBnIOixBoJuD-B3CA2CAqD_BBxBB7KAxBsD_B5CA4CAwDgCByBB8KN8WyDqD_BBxBBlCAJVA9KAUABKBmCAyBqDgC3CA6NFmKAAqJwRA8ICZwN4rBdAlPAUAcNBJBnqBAJaNTAzOASAaOBKBkiBAITAzJRHAqBABWLsFAUlBIpKiC9ECZsGoaVA9IAUAcNBJB3YAJaNTArIASAaOBKBmUAKTB_BDHAqBABYB2CAUlBIpCU9EDtKAwRyPCcoc4rBpBAlPAUAcNBJBnqBAJaNTAzOASAaOBKB2hBAEOGHBzRlDGBLAOASMBKFoGAUlBIhSqEzVHuKAAmJ6MAhMyaAsWHuKAAmJ6MAkJsaAkJGqBxVsjBUABKBiBAmBiCwB_BAqBA-BXLTOTjBAzIGSAaOFMUyCsIoDlGAkHA0I3DBjDB7NAJaNTArIASAaKBIBCAGOCHDmChBrEAmFA-H6CB2DA2D0I4ChIAMgBrIgDmBBkBBqBAKTArDAmCA2ChBBfA7B9DAQuP1HcOVAheAUAcNBJB3CAJaNTA_dASAaOBKB4CnJGOgLsWqI2DBoDBiIAiDwI6DpHAoHAoI3DBjDBhIAnDmI1DnHAO4B8EwCuBBgBBmHAkBqCsB7BA6BAuCrBBjBBlHAhBwCrB9BAQuP3LaOBKB4CAKcOVA9dAUAcNBJB3CAJaNTA7dApOEoBk1B6fTTzDvDCHFDsCpCB7CBjMA7EyMzFnLAmEAnEQOEHJzCzCGJmBFTGrJ8CmBMVUpDiDEIDG-CuCBqDBkMA4E4M4FhLAgFAxEVUDFK5C2CIKoBEVFtJ7COmSjJuDgC3CA2CAqD_BBxBB5KAxBsD_B5CA4CAwDgCByBB6K6NFmKAA-LoYAgOEkBsrB0gB8IxFB7EBlMAhF-ItFvIA2CA-FiBvCsBGGODBFB1MAJaNTAzOASAaOBKBoqBAKcOVA1OAUAcNBJBfADJAQARKoEiCxGAOCvJmDgC3CAyCAmD_BBzBB5KAzBoD_B1CA4CAoDgCB0BB6KiQCkBp5B4rBUAcNBJB32BAJaNTA3LASAaOBKBiwBAKTA3FASABJBhwBAJaNTA3LASAaOBKBobAKPC6IcqKuHBwFAiEgGsGkL0DpHA3JCXwO1FPQmG6EyHgNBkIAmI0HoNpG4EQQpBAtOAcAUPLLqLtMBpNApNtLpMIHBDAPrBArOA3JCYsYuvBRPoG5E0HhNBjIAjIyHnNnG3EOPnBArOAaASQNMsLqMBuNA0HqGyM_EuFGIBEAQtBAtOA-XKQ4TyY-I0CmFyEB2CA2CoFwEgJ2CpFAoFA8I1CkFvEB1CA1CiFxE6IzCnFAOiGxYOQNMxtBsqBQQtBAtJAcAQPLLvtBrqBOPrBArJAMwJkd0FkDBmCAmC2FiDjEAmEA6FhDBlCAnC8FhDpEAQ0oB1d6I2CmFyEB2CA2CoFwE8I0CpFAoFA8IzCoFvEB1CA1CmFxE6I1CnFAMoE0E4FkDBmCAmC6FiDjEAmEA2FhDBlCAnC4FhDpEA_GDwMuM_jBhHD7KCuN2NCsBgzB4WcNBJBjFAJaNTA3PASABJB5HAJaNTAnKASAaOBKB6HAKTAzPASAaOBKBkFAKcOVA1PAUABKB8HAKcOVApKAUAcNBJB7HAJVA5PA2NF9KA6E-JApPgOEjBohB2fcOVA1OAUAcNBJBnqBAJaNTAzOASAaOBKB2MAGOCHDuCrB-FhB3CAuIA6IuFBiFBmMA8E4IyF1IA8GAtEpCIDQCBGBeOyDpYoDyBNoBBuMKoBmDyBnCAyCAmD_BBzBB5KAzBoD_B1CA1NErB4R8NaOBKBgCAkDkF6D9EkCgE4B4DyCB8BAgC6DuCjDAyDAmExCBjCBfAVvBAzOKSAaOBKBUA4DwG6F4LmD1HAkLAoN1GBvFA3CiD9DqEvCvDvByDxBqDnCBzBBtBAJaNTAvOAMgD_NuF4CBmCAmCwF2CpEAsEAwF3CBjCAjCuF5CrEA1NEMshBsfwF3CBlCAjCuF3CrEAqEAuF4CBkCAkC0F6CpEArB8H_NcNBJB_BAjDiF5D7EjC-D3B2DxCB7BA_B8DtCpDA0DAkEyCBkCBgBAWxBA1OJUAcNBJBTA3DuG5F2LlDzHAiLAmN2GBwFA4CkD-DsEwCxDwB0DyBsDoCB0BBuBAKcOVAxOA6KEOwEudeOBKzB2MAYtBA5NA0BAHXzB1MALaLXA_JAOoWAeOBKzB2MAYtBA5NA0BAHXzB1MALaLXA_JA9KDlLA3jBgLENkB0dWOJO5I0MMUpBAxKA0BALZrFzMGVrBA7NANoUASOJOxI0MMUpBAxKA0BALZjFzMGVrBA_NAgLENgW4rBUNHNzIzMKTnBAvKAyBANapF0MIWtBAhOAN4VAUNHNzIzMKTnBAzKAyBANaxF0MIWtBA9NA8FCNgB0dSOJOxI0MMUpBAlLA0BALZjFzMGVrBAzOA8FCNwW4rBUNHNzIzMKTnBA_KAyBANalF0MIWtBA1OA4SDpIAAqFCOsEydeOBKvB0MAYtBA5OA0BAHX3BzMCJaNTA_KAkKCkB8kBwgB9BTgBJHTrCpHCVzBGqBI_BA6BArBH6CHuD9CB9BBlRAJaNTAzOASAaOBKByeAKcOVA1OAUAcNBJBtCAHMBJGsD2DlHAyNIQoiBssB4LnD0GzFBvDAzDyG7F2LpDjHAiHAyLqDyG8FB0DAwD0G0F0LoDlHAO4HvVoKmFB-DAuC2EgEmIqC_EA-EAmIpCyE_DBtCA_DkKjF5HAiB8IiJ_CbOBJJ1C1DEDBFARrBAjDAmBALUrCwDGILAHASABJBpDAJaNTA3CASAaOBKBiKAKcOVAtHAoDAkEjCBxBNuKmBBJB7BAJVA1BAkBAsBYBQASqBWjBAzBA8MC3B0PNyMiFBoEBOAKcOVA5NAUAcNBJBFApB4D1B5CAwCA8CuBBkBAsB2EyB6FiBjBG6GoBqJuEBmEAyEgMoFhKAsKAkMvFB1EAJaNTArNASAaOBKBQAoBiDyBvCAyCA-C1BBjBAvBkF1BpFfsFf0HhCwF5DB7CApEyMhFvKA8LEN0X4rBYNHNzIpNKTnBAvKAyBANalFqNEWxBAhOAN8VAYNHN7IpNKTnBAvKAyBANatFqNIWtBAhOA1NEwC8Q1M6M2FByEBiBAKcOVA1OAUAcNBJBNAtBsD7BxCA0CAsD8BBsBA4B2GyC_G8ByFyB6GgDzBiC2BgCBwCA2B0B4C9BqBwC8B9DiBIEAIHC6EgCmFsEB8CAgDgG4E0K2ChHAwKAgN9FB5EBVAJaNTAzOASAaOBKBIAyBmDiCzCA2CAmD_BBtBA9BkFtChGtB0G3B4GlCtCxBsDpCBjDAjDvCpCyCzC_EpBKBAHJDgF5B8EhEB_CA3EiN3FzKAS8DuY1ByBgBgBBuBA2BzBkBWQuCUrBA2BAuCbTTiBbBzBAvBlBdsBvB1DAoHEM8JyT-FkDBqCAmCwGmDlEAkEAwGlDBlCApC-FjDzEAN6JzZFYlCqOEKcOVA5MA0BALZ_FpOGVrBA3IA3MCgB8KAWQJMtU-iBIMXA3NASABJBlCAJaNTAnLASAaOBKFqJAKcOVA9sBAUAcNBJBrGAHHTzUjjBKTnBAvPAyPCgBgQAWOJOxW-iBIMXA_QASABJBlCAJaNTAnLASAaOBKFqJAKcOVAlwBAUAcNBJBrGAPHL3WjjBKTnBAvPA4NErBk0B6PBlCArBHrCK9E2MtFzKA-JAqMgFjB-EOqBBkCHmUAkFkNiG9KAkKA8MjGBhFB7BAJaNTAzOASAaOBKBsBA2BmDoCjCA2CAuDlCB3BBpGAFQBJEkE4BpFA4IA0K3FR5EUqR3DBWA2BPmCKuB-C0BrCAuCAiD1BLvBKtCBpBAvBNrCMzBkD3BxCAwCAkD8BN2ByPEsB84BiQBtCAvBLnCO9EmNtF_KAqKA6M-EnB-EOmCBqBHmUAkF4NiGpLA0KAwNjGBhFB7BAJaNTAzOASAaOBKBsBA2B6DoCzCAmDA-DlCB3BBvHAFQBJEoCmBsGqBtDAwIAkKrFZ3EUqR3EB2BAmCP2BSuBuD0B3CA6CAuD1BTvBK7BB7BA_BN7BQxB0D3B9CAgDA0D6BN0B_MCO4CAWOJOtboqBMUpBA1OAYAYNHNrbnqBKTnBAzOAoGAlQCoCwc6HIHNAtfAUAcNBJBhGAJaNTArxBASAaOBKBoGAQZOgCgB0B6CBkCB4DAKTArGASAaOBKB0FAKcOVAtGAUABKBoFAsG8MoHhLAoJA8LrFlC_EBFARnBBjOZHAmBAHWa8B6C8BrCAmDA-C5CB5CB1FAJVApQAUAcNBJBzFAJaNTAnQASABJB3DA3D_ClCjJC0BgiBsaaNTA_GASABJB7OA5B4CrB5CCdAUAcNBJBjGAJaNTA_EAiJAmJiDBqEBoSAKTAjEASAaOBKB2EAKcOVAlEAUABKB-GAKcOVAhOAUAcNBJB9GAJVAhHAUAcNBJB1E6NEjB8qB0gB0ItFBhFBjMA9EuIxFzIA-HA3DmDGGOBBHBpOAJaNTAzOASAaOBKB42BAKcOVA1OAUAcNBJBxNADJAMARO8D8CxHAOOxJmDgC3CAyCAmD_BBzBB3KAzBoD_B1CA4CAoDgCB0BB4K0NClCwyBkQBnCA3CP9BevE6LlF_JAqKA-MwFPyEK2BB-BAYxBA1OAwBABXAtBNnBMzBoD5B1CAwCAoD4BRwBMmCBqCA-CT2BOuBiDyBrCA6BA7BZWHHAOATKvH6DOIBKAINIlPqJIEGILAvWASAaOBKBgGAKcOVAhrBAUAcNBJBnGAPTN_N5ICDAHJAwFH0HvEdrD6IChC8gBkJBZAzBLjBK1CyHnD_FAqGAmIyDH6CCSBiBAYxBApIAwBABXANFJMpCpDAwBA0BeJeQ4BBYAaHwBSgC_CAeAbJSHTAOALI_DkCOMBGAIRIxI8EUMfAzMASAaOBKBqDAKcOVAhZAUAcNBJBxDATTJvG9DOJVDgDR8DpDJ9B6ID6LAwRyPClCw3BqQBvCAzCPzBCDBHarEiNpF_JAyKAyNuFX0EK8BB6BAYxBA1OAwBABXAvBNnBUzB4D5BhDA8CA4D4BVuBUsCBmCA2Cb-BSqByD2B3CA-BA_BZWHHAOATKrH8DOMBGAIRItQmJUMfA7YASAaOBKBiGAKcOVAttBAUAcNBJBpGARTJ7PnJSLtBA8FAoIrEZrD5YH7LAAmJ0RAkJmfAAChB-O0kBjEkBiBI6CcnBA2CA3BrBaTnBMnF8BeMNU0BmC8FkCxDA4DApEtBIDgCT8BLhBA8CA1BoBcYpBNhF3BUFBLALTPiC7BiG3B_CA-QEesC0nBaOBKB0CAKcOVA9ZAUAcNBJBzCAJaNTA3HASABJB3QAJaNTAvGASAaOBKB4QAKTArHAuB80BkEpBAxGAUAcNBJBtUAJaNTAzGASAaOBKBuNAIOAHF_DvDSPHAGATQjE0DGGOABHBxNAJaNTAvGASAaOBKBuUAKcOVA1GAoBAVP9ErEMHNIhFsE2NCzBsY6HIHNAlaAUAcNBJBhGAJaNTAnuBASAaOBKBqGASVMgFqDhCmBgLiH1E0D4GsFB2DAkCqDqC7CA6CAuDpCF5BBxCAJaNTA7OASAaOBKB-CQkF4NmG1KAwKA8MzGBtFAnDiE7FzErDuDxCvItF7F3DqICzB4CAaOBKB0DASVMwDkCHDsHwE9CoC8DgDBmCAmB6BoBvBAuBA-BnBBfBnBAJaNTArIASAaOBKBwBIoDkI0D5GA0GA8H3DB9DA7B2BhD7B1BqC9B7DzCzDtCGDIHNAxMAUAcNBJBrDAJaNTAnbAyPCyBsb6HIHNAhcAUAcNBJBhGAJaNTArwBASAaOBKBqGASVMhI-EkL4G9EuDsHuFB2DAkCiEqCnDAmDA-DpCB5BBxCAJaNTA3OASAaOBKB-CQiFoOoGhLAgLAsN1GBrFAlDqE_F3ElD6EtDrI7E7FxD_NCpBwhB2fcOVA1OAUAcNBJBzeAJaNTAzOASAaOBKBiBAGOEHF6BpByFhB3DAuHA2JyEB4EBwWAKcOVA1OAUAcNBJBxUA5B8C9B5CA4CAoDkCB6BBsU_NFjMAAwH6VA_NFjMAAvMiYA_NFjMAAxMuYA_NFjMAAqJuRAlNCQ0CAaOBKBmFAKcOVAluBAUAcNBJBlFAJaNTAjuBAoGArKDxJAAqIDhMAga6ID6LAgaiOCvB8hB2fcOVA1OAUAcNBJBzeAJaNTAzOASAaOBKBiBAGOCHF6BnB-EfnDBSABJB_KAJaNTAzOASAaOBKBkrBAKcOVA1OAUAcNBJBxUA3D1FA4CAkDkCB6BBsU9EDtKAgaACYqmB8jBSORO9HwGQQpBAlQAkBAVPpIvGILBBANnBA_KAmBAPS3DwDKKLJ3DvDSRnBA7KAACMiP4jByF6CBkCAmCwF4CtEAsEAwF3CBlCAjCyF5CnEAAFwMQAwM_KAAEM2TmjB6IuEBqDAqD8IuExGAwGAgJtEBpDAnD-IvEvGAMwC0E4D6BBqBAsB2D6BvCAuCAyD5BBrBApB0D5BxCA0NCXwRALUjP4eBIAStBAlQAwBAFV5FlREFQAFG1FmREWxBAlQD4BALZ_OzeKTrBA3QAlTCrB4PAHWvN2eBIAStBA9NAwBAFVtFjREFQAFGxFkREWxBAtMAwBAFV9FlREFQCFGpFkREWxBA5ND0BALZrNxeGVrBAnOAuBADWrF8PCGOADFjF7PCVvBA3NA3NCqBsCASONOpOgPEGDGnOgPGIBEAQtBAhQAoBARRlGhHMLNMlGiHQSpBA9PAcAUNLNnO_OCFFFpO_OIHBDAPrBA7PAqBALSjGqHKQLPjGpHKRrBA_PAnNChBwEtMOOBKB4FAYlBAwGCwF-BNgDDM3PmfBIAStBA5PAwBAFV5FxSEHQAFIxFySEWxBA5PD4BALZvQtgBuCxEyFxE6KjCnKATAmNF2MAAwHmVAmNF2MAAxM6XAzQCzCg7B4rBYNHN_OxVCLVA9LAUAcNBJBrDAJaNTAvOASABJBrCAJVAxOAUAcNBJBrDAJaNTAvOASABJBhHAJaNTAzOASAaOBKBiHAKTAzOASAaOBKBsDAKcOVA1OAUABKBsCAKTAzOASAaOBKBsDAKcOVAhMAYAHM3OyVCEBGASpBAtPAsBANT5H9OEFQAFG5H-OMUtBAtPA1LCkBkDAaOBKB4GAQROxTsPMMXArRASAaOBKBuGAKcOVA1lBAUAcNBJB1GAPPNnUrPKLZA1TAUAcNBJBvGAJaNTAjnBAlOEQoRVuN-GB2FB8TA2FwN-GhLAoHAoLjDkG3FB3DB7TA3DiG3FmLjDnHAOkDyH8DwCBiCB8UAiC6DwCjDAiDA2DvCBhCB7UAhC4DvClDAyPESwXVuLkDqG4FB4DB8TA4DsG4FwLkDxHAwHA0LjDsG3FB3DB7TA3DqG3FyLjDvHAOwDyHsEwCBiCB8UAiCqEwCvDAuDAmEvCBhCB7UAhCoEvCxDAnKgB1LB-IBiLBlKBwIB6KB0HBpLB4KB5KB4HB9KBpIBxJB7KB0LB7MBsKBgMB5LBjJBhJByLBwLB3IBiKBoIBvLB6JB8IBrJBgLB5HByFB6FB7FB9FB-FBlGBmGBnGBoGBtGBuGBvGBwGBxGBzGB7GB8GB9GB-GB_GBhHBmHBnHBoHBpHBrHBgIB8HBhIB2HBoMBpJBsHB7HBkIBsIByIBgJBnJBwJByJB3JB4JB5JB8JBhKBmKB2KB_KBqLBsLB3LBjMBzMB0MB1MB2MB6MB-HB9HB_HB3HiBpMB_IBnIB2LBrIB5MBiIBuLBuIBqIByKBsJB7JBqMBrLB9JBtIB-KBrMBsMBvHBtMB3KB8KBmIBuMBzKBtJBxKBwKB9LBhLB3FB0FB1FB5FB2FB4FBzFB8FBiGB_FBgGBhGBsGBpGBqGBrGBjGByGB4GB1GB2GB6GB3GBgKB5GBlHBiHBjHBkHBqHBgHBoJBzHBtHBuHB6HBxHB1HByHBlIB2IBzIB0IB1IB2JBzJB0JB1JB9IBkKBrKBnKBoKB1KBpKBvIB0KBnMBkMBlMBmMB3MB4LB4MBCBrCBBBoCBDBsCBFBvCBHByCBIBzCBGBxCBKB1CBLB2CBPB7CDOB6CBRB9CBNB5CBVBgDBUB_CBWBhDBuEBvEBZBkDBYBjDBeBqDBcBoDCmDBdBpDBbBxICnDBgBBsDBwEBxECjBBvDByEBzEBkBBwDCxDBlBByDBnBB1DB0EB1EBoBB2DCQB8CBrBB7DC4DBqBB6DB0GBqKBtBB_DB2EB3EBuBBgEBwBBiEBzBBlEByBBkEBxBBjEB4EB5EB2BBoEB1BBnEB9BBpFB6BBtEB4BBrEB8BBoFB5BBsEB7BBnFB_BBrFBhCBtFBiCBkCBvFBmCBxFBlCBwF10H7IB6IEmLBnLBoLCkLBlLBjLEjIE5IM_JBtLGuJBvJyDkG2D_LwH-JheiBtBtBiBhChDiBqChEiBhDfiBjDtBiBkDtBiBlDtBiBmDGiBtDFiBuDFiBvDtBiBwDFiByDFiBzDnBiB0DGiBhGhDiBhHfiBpHtBiBzHtBiB2HtBnBtBtBnBhChDnBqChEnBhDfnBjDtBnBkDtBnBlDtBnBmDGnBtDFnBuDFnBvDtBnBwDFnByDFnBzDnBnB0DGnBhGhDnBhHfnBpHtBnBzHtBnB2HtBrByBbrB3BnCsBtBFsBwB1CsB3BjCsBrCLsBsCLsB0CrDsB2CtCsB3CtCsB4CUsB5C3EsBjDFsBkDFsBlDFsBnDFsBvDFsBxDFsB2DrBsB3DrBsB5DrBsBpHFsBzHFsB2HFtBiBNtBnBNtBsBFtBuBFtB2DftB3DftB4DnBtB5DfuBtBFuBwB1CuB3BjCuBrCLuBsCLuB0CrDuB2CtCuB3CtCuB4CUuB5C3EuBjDFuBkDFuBlDFuBnDFuBvDFuBxDFuB2DrBuB3DrBuB5DrBuBpHFuBzHFuB2HFvBtB1DvBhC9EvBiCLvBjC5BvBkCLvBlCLvBmCLvBnC5BvBrCPvBsCVvBuCLvBvC5BvBwCLvBxC5BvByCLvBzCLvBhDjEvBjD1DvBkD1DvBlD1DvBnDhBvBtDbvBuDbvBvD1DvBwDbvBxDhBvByDbvBzDnCvB1DrBvB2D5BvB3D5BvB5D5BvB6DrBvBhG9EvBpGLvBzG5BvB2G5BvBhHjEvBpH1DvBzH1DvB2H1DvB6HrBvB8HrBxBxBPxByBIyBxBbzBxBf0BxBrD0B3BvD1BxBP2BxBV3BsB7C3BuB7C3BvBrF3BxBF4BxBb5BxBbhCiBhDhCnBhDhCvBQhChCchCjClBhCnClBhCvClBhCxClBhCzCxBhC0C1DhC2C3EhC3C3EhC4CGhC5CvDhCmDLhCzDHhC0DLhC1DbhC2DzChC3DzChC4DQhC5DzChChGchCzGlBhC2GlBhC6HbhC8HbiCsBLiCuBLiCvBFiChCnBiCiCFiCkCFiClCFiCmCFiCrCFiCuCFiCwCFiC2CvBiC3CvBiC4C3BiC5CjCiCzDLiC2DNiC3DNiC5DNiChGnBiCpGFjCsBFjCtBJjCuBFjChCTjC4CbjC5CZjCjDJjCkDJjClDJjCvDJjC2DNjC3DNjC5DNjChGTjCpHJjCzHJjC2HJkCsBLkCuBLkCvBFkChCnBkCiCFkCkCFkClCFkCmCFkCrCFkCuCFkCwCFkC2CvBkC3CvBkC4C3BkC5CjCkCzDLkC2DNkC3DNkC5DNkChGnBkCpGFlCtBFlChCgBlCqCQlCjDFlCkDFlClDFlCvDFlCzDFlChGgBlCpHFlCzHFlC2HFmCtBjCmCvBtDmChCxCmCqCLmChD5BmCjDjCmCkDjCmClDjCmCmDNmCnDjCmCtDjCmCuDjCmCvDjCmCwDjCmCxDjCmCyDjCmCzD1BmC0DNmC1DhBmC2DrBmC3DrBmC4DrBmC5DrBmC6DrBmChGxCmChH5BmCpHjCmCzHjCmC2HjCmC6HhBmC8HhBnCsBFnCtBJnCuBFnChCTnC4CbnC5CZnCjDJnCkDJnClDJnCvDJnC2DNnC3DNnC5DNnChGTnCpHJnCzHJnC2HJoCiCFoCkCFoClCFoCmCFoCuCFoCwCFoCpGFqCsBLqCuBLqCvBZqChCbqCiCLqCjCFqCkCLqClCLqCmCLqCnCFqCuCLqCvCFqCwCLqCxCFqChGbqCpGLqCzGFqC2GFrCsBMrCuBMrCvBMrChCQrCjCpBrCnCpBrCvCpBrCxCpBrCzCrBrChGQrCzGpBrC2GpBsCsBMsCuBMsCvBMsC_BbsChCiBsCjCHsCnCHsCvCHsCxCHsC0CjFsC5CjCsCmDZsC0DZsChGiBsCzGHsC2GHvCsBFvCtBJvCuBFvChCTvC4CbvC5CZvCjDJvCkDJvClDJvCvDJvC2DNvC3DNvC5DNvChGTvCpHJvCzHJvC2HJwCsBhBwCuBhBwCvBjEwChCjCwCqCxDwC2CbwC3CbwC4CrBwC5CrBwChGjCxCsBFxCtBJxCuBFxC_BcxChCTxC4CZxC5CbxCjDJxCkDJxClDJxCvDJxC2DNxC3DNxC5DNxChGTxCpHJxCzHJxC2HJyCvBMyChCKyCzCGyC2CHyC3CHyC5C3ByChGKzCsBFzCuBFzCiCFzCkCFzClCFzCmCFzCuCFzCwCFzC0CLzC2CdzC3CdzC4C3BzC5CxBzC2DNzC3DNzC5DNzCpGF0CsB1C0CtBpE0CuB1C0CvBP0C_B6B0ChCtD0CjClB0CnClB0CsCF0CvClB0CxClB0ChDjD0CjDpE0CkDpE0ClDpE0CmDb0CnDjE0CtD5B0CuD5B0CvDpE0CwD5B0CxDjE0CyD5B0CzD9D0C0Db0C1DhB0C2D7B0C3D7B0C4DP0C5D7B0C6D5B0ChGtD0CzGlB0C2GlB0ChHjD0CpHpE0CzHpE0C2HpE0C6HhB0C8HhB1CsBL1CuBL1CvBZ1ChCb1CiCL1CjCF1CkCL1ClCL1CmCL1CnCF1CuCL1CvCF1CwCL1CxCF1ChGb1CpGL1CzGF1C2GF2CsBjC2CtBhD2CuBjC2CvBxD2ChC1E2CjChB2CnChB2CqClC2CvChB2CxChB2CyCF2CzCd2ChD7B2CjDhD2CkDhD2ClDhD2CmDf2CnDjC2CtDrB2CuDrB2CvDhD2CwDrB2CxDjC2CyDrB2CzD1C2C0Df2C1DP2C2DZ2C3DZ2C4DrB2C5DZ2C6Db2ChG1E2CzGhB2C2GhB2ChH7B2CpHhD2CzHhD2C2HhD2C6HP2C8HP3CsBjC3CtBhD3CuBjC3CvBxD3ChC1E3CjChB3CnChB3CqClC3CvChB3CxChB3CyCF3CzCd3ChD7B3CjDhD3CkDhD3ClDhD3CmDf3CnDjC3CtDrB3CuDrB3CvDhD3CwDrB3CxDjC3CyDrB3CzD1C3C0Df3C1DP3C2DZ3C3DZ3C4DrB3C5DZ3C6Db3ChG1E3CzGhB3C2GhB3ChH7B3CpHhD3CzHhD3C2HhD3C6HP3C8HP4CsBG4CtBb4CuBG4ChCG4CjCf4CnCf4CqCN4CvCf4CxCf4CzC3B4CjDb4CkDb4ClDb4CmDb4CnDb4CvDb4CxDb4CzDb4C0Db4C1Db4C2D7C4C3D7C4C5D7C4ChGG4CzGf4C2Gf4CpHb4CzHb4C2Hb4C6Hb4C8Hb5CsB1E5CtB1D5CuB1E5CvBxD5ChCpE5CiCP5CjCtB5CkCP5ClCP5CmCP5CnCtB5CqCxD5CsCF5CuCP5CvCtB5CwCP5CxCtB5CyCL5CzC1B5CjD1D5CkD1D5ClD1D5CmD5B5CnDrD5CtDjC5CuDjC5CvD1D5CwDjC5CxDrD5CyDjC5CzDF5C0D5B5C1DlC5C2D1C5C3D1C5C4DrB5C5D1C5C6DrB5ChGpE5CpGP5CzGtB5C2GtB5CpH1D5CzH1D5C2H1D5C6HlC5C8HlChDiBPhDnBPhDsBFhDuBFhD2DbhD3DbhD5DbiDiBFiDnBFiDsBLiDuBLiD2DNiD3DNiD4DbiD5DNjDsBFjDuBFjDmDLjD0DLjD2DpBjD3DpBjD4DbjD5DpBlDiBTlDnBTlDsBFlDuBFlDhDLlDmDFlD0DFlD2DblD3DblD5DblDhHLmDiBGmDnBGmDnDLmDxDLnDpDGnD2DLnD3DLnD5DLoDiBFoDnBFoDsBLoDuBLoD2DNoD3DNoD4DboD5DNpDqDNrDtBrBrDjDrBrDkDrBrDlDrBrDmDbrDnDrBrDvDrBrDxDrBrDzDrBrD0DbrDpHrBrDzHrBrD2HrBtDiBFtDnBFtDsBLtDuBLtD2DNtD3DNtD4DbtD5DNuDiBFuDnBFuDsBLuDuBLuD2DNuD3DNuD4DbuD5DNvDiBNvDnBNvDsBFvDuBFvD2DfvD3DfvD4DnBvD5DfwDiBFwDnBFwDsBLwDuBLwD2DNwD3DNwD4DbwD5DNxDpDGxD2DLxD3DLxD5DLyDiBGyDnBGyDtBNyDhDJyDjDNyDkDNyDlDNyDnDXyDvDNyDxDXyD2DKyD3DKyD5DKyDhHJyDpHNyDzHNyD2HNzDiBdzDnBdzDzDTzD2DrBzD3DrBzD4DbzD5DrB0DiBG0DnBG2DsBrB2DtBf2DuBrB2DvB5B2DhDb2DjDf2DkDf2DlDf2DnDtB2DvDf2DxDtB2DzDf2D2DM2D3DM2D5DM2DhHb2DpHf2DzHf2D2Hf3DsBrB3DtBf3DuBrB3DvB5B3DhDb3DjDf3DkDf3DlDf3DnDtB3DvDf3DxDtB3DzDf3D2DM3D3DM3D5DM3DhHb3DpHf3DzHf3D2Hf4DtBpB4DjDpB4DkDpB4DlDpB4DvDpB4DpHpB4DzHpB4D2HpB5DsBrB5DtBf5DuBrB5DvB5B5DhDb5DjDf5DkDf5DlDf5DnDtB5DvDf5DxDtB5DzDf5D2DM5D3DM5D5DM5DhHb5DpHf5DzHf5D2Hf6DvBchGiBhDhGnBhDhGvBQhGhCchGjClBhGnClBhGvClBhGxClBhGzCxBhG0C1DhG2C3EhG3C3EhG4CGhG5CvDhGmDLhGzDHhG0DLhG1DbhG2DzChG3DzChG4DQhG5DzChGhGchGzGlBhG2GlBhG6HbhG8HbzGsBFzGtBJzGuBFzGhCTzG4CbzG5CZzGjDJzGkDJzGlDJzGvDJzG2DNzG3DNzG5DNzGhGTzGpHJzGzHJzG2HJ2GsBF2GtBJ2GuBF2GhCT2G4Cb2G5CZ2GjDJ2GkDJ2GlDJ2GvDJ2G2DN2G3DN2G5DN2GhGT2GpHJ2GzHJ2G2HJ6GsBL6GuBL6GvBZ6GhCb6GiCL6GjCF6GkCL6GlCL6GmCL6GnCF6GuCL6GvCF6GwCL6GxCF6GhGb6GpGL6GzGF6G2GF8GsBL8GuBL8GvBZ8GhCb8GiCL8GjCF8GkCL8GlCL8GmCL8GnCF8GuCL8GvCF8GwCL8GxCF8GhGb8GpGL8GzGF8G2GFhHiBFhHnBFhHsBLhHuBLhH2DNhH3DNhH4DbhH5DNpHiBTpHnBTpHsBFpHuBFpHhDLpHmDFpH0DFpH2DbpH3DbpH5DbpHhHLzHiBNzHnBNzHsBFzHuBFzH2DfzH3DfzH4DnBzH5Df2HiBN2HnBN2HsBF2HuBF2H2Df2H3Df2H4DnB2H5Df8MvKiM8LlJiJzLxL4IjKofvM8ViQ","c8i":"9MtPEaklBABWHuFEEOGHAjNAWABJ3CtFKVrBAnRAuBARa9boqBMWtBA5TAwBABVhHnqBBFATrBAzRAKqLuONAlIAUABKboOAIOAHHvHnOtPFAAAtCyIuLtPFAAAzDiIuLtPFAAA5DuUAoOCuB0PP-L4FBgFAWJsB5EmTsB8FwP8GxLAwKAkM1FB9EATHvBDRCJaNTArRLqBAFYR2BIuBuC2BrCAqCAmD1BLtBjF5UGrBsC1BtCAsCAsD2BNsBN6BEKcOVAlRLsBABXHRqB5FyP_GvLAoOFEAAqCsYuLoOFEAAwCsFuLoOFEAA7EoauLoOFEAA-E0VuLxOES0CAWOFKtKoqBEKcOVAlXA4KAoMzFB7EARHnB3EjTqBxFyP3G3LAjXAQ4U8IZAtDC0CCgEmCR6BpE4REKBSAwB6C4BrCAnDAOAHJjGrZxOFJAAiFoasLqPDSAAsNCrBg5BqjBaNTArYAOAHJ7B7HAJRAtNAUAYNDJ7BtHAJeNTAnNAOAHJ7B9HGJZAtYAUAYNDJ3BrHCJeNTAzrBASAWOFKtKoqBEKcOVA1rBAsBABX7BrHsNFMAAwC6EuLsNFMAA-EkVuLsNFMAAzDuGuL6PCvBsvBqrBcOVAhRAUAYNDJvK_qBmB5EuEhF6M5C_MESAWOFK5BsHEMgBKhBA4DA0C0BR-BBM7GmWAGSCBHjFzVCJaNTA_QASAWOFKtKoqBEKcOVAhTAsBAJT5G7VAFUAFIlF2VsNCkCg5BqjBaNTArYAOAHJ7B7HAJRAtNAUAYNDJ7BtHAJeNTAnNAOAHJ7B9HGJZAtYAUAYNDJ3BrHCJeNTArPAKAPD-FzCB3BAtB1CAdAUAUFBLDxDAVnBFmDPrDA6DAuF4BPkCDaAsD9FgDIEAILA7NASAWOFKtKoqBEKcOVA1rBAsBABX7BrHqPEgBgzB4rBoMzFB5EATHnBzEjTqBxF2P3GzLAnXASAWOFK1E8SIKXAjBASAWOFKlBsEEKcOVAlBAUABKlE8QEKcOVApXAetC_MEKBQAyB6C4BvCAnDASABJjCtIAJRAlDAUAYNDJjBrECJaNTA_CAOAHJvCtKGJZAtDC0CCgEmCR6BrOC5B0PPiMyFB6EASJsBhFmUoB0FwP0GxLAwKAoMzFB5EARHrBTpCCJaNTAnRASAWOFKVuCFUAoBuCwBjCAqCAmD7BLvB_EnUDVAnBwCtBhCAsCAsD8BNwBhBgEIKXAjDASAWOFK1B0GAKgBOVAtWAUAYNDJ7CzLmBzFyP1GvLArOFTAAtCuHuLrOFTAA7EoauLrOFTAA-E0VuL1OCrBwqBqrBgBOVAlRAsBABXrKnqBCJeNTAjRASAWOFKhEsQAKPA3IAOAHJ_DrQCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJ_DpQAJRA5IAQAJKhEqQ1OEoCwiC0mBYNDJrBtFAJeNTA3DASABJvHzeCJeNTAjRASAWOFKhEsQAKPA3IAOAHJ_DrQCJaNTAnRASAWOFKxH0eIKXA3DASAWOFKpBuFEKgBOVA5DAIAMGBEhBiEEKcOVApRAUAYNDJfhEAJRA5IAQAJKhBiEAKgBOVAlRAsBABXfhEGJZA5DAMybnMJKlB2EAKPA3IAOAHJjB1EAJRA5IA1OFXAA7EyawLkHCQ0CAWOFKtKoqBEKcOVApRAUAYNDJrKnqBCJaNTAnRAkHFaAA-EuOuLkHFaAAzDHuL_GFaDAmFmMAkHFaAApEiTuLgOChB0NPiM0FB4EAQJoBhBiEEKcOVApRAUAYNDJflEDTAjBsCrBhCAoCAsD4BJsB5HwfEKcOVApRAUAYNDJzHrfqBtFyP1GrLAgOFfAA7EygBwLqPCuB0CAWOFKtKoqBEKcOVApRAUAYNDJvDjOAHQAJGpQsOUSpBAlSAcAQNPN_VrSCBGFFD5MnXFHAHaLTAnSAqBAHSnH0OCGOAHF3CnCGHBD7C5LCJaNTAnRAnNCX0CAWOFKtKoqBEKcOVApRAUAYNDJnI5hBGJZA5YAUAYNDJ7BrHAJeNTA_rBAnNFiBAAqCsRuLrNFiBAAjFyaA1PC3B4hB8IRA9YAsBABX7BrHCJaNTAjsBASAWOFKpCqJAQXJzE7BWHLAKATK3G4EKKBGAKZIlQuGECNKtF-VEKcOVApRAUAYNDJjD5MCFQDJEtNqFYINAUANJ1G5EMHBHAHXJzY5JOBBJvC_J6PCmBsvBqrBcOVAhRAUAYNDJrKnqBAJeNTAnTAmBAHU3G4VAGSCBHjFzVCJaNTA_QASAWOFKtKoqBEKcOVAhTAsBAJT5G7VAFUAFIlF2V6PFmBAAqC4ZwL6PFmBAAwC4GwLwOES4PPiM6FBiFAWJsB1E8SwB-F0PgH5LA0KAsM7FBhFATHrB3E7SqB9F6P_G3LAR8E8IwD-BR2B5E4TEKBQAqBuCwBrCAyCAuD_BLzB7E3TDVArBwCxBtCAwOFpBAAhFieuLwOFpBAAzDkHuLzOElBwhBADUjEyQCIPA3BAOAHJ_DrQCJaNTAnRASAWOFKtKoqBEKcOVAlaA0JAkLjGBjFAvBHZavDqGxF7E1BGBGFFD9FlSBDAXrBA3RANmE8iBHJjC7IAJRAtDA4DA4EiDB2CA6BmD-B7CArDAzOFsBAAqCiYuLzOFsBAAwCiFuL5NC-BkPP6LuFBwEASJkBN-BEKgBOVA9QAsBABXLtBDTAlBsCtB9BAsCAsD-BByBAmB6DoCvFoCmFkCmGkDyEyEB-CAiEoHsG4MwDhIAkKAgM1FB3EARHnBLvBCJeNTA3QAqBABYR4BIsBqC4BnCAqCAqDjCBzBApB8DtClFjCsG1CsGpD8D5DBtCAPHnBqBzFqPzGjLA5NFvBAAqC2XuL5NFvBAAwC4EuL5NC3Cg0BiH-KnGvIdKAGHJDkDlCBrCAnBfrB6C7D7IAmDA_CQmBGNW1ByDEMcGkBAJAsCAdoBIQBIA6B_DgCXG-Gc6HiFB0DAQJkBN-BEKgBOVA9QAsBABXLtBDTAlBsCtB9BAsCAsD-BByBAmB6DoCvFoCmFkCmGkDyEyEB-CAiEoHsG4MwDhIAkKAgM1FB3EARHnBLvBCJeNTA3QAqBABYR4BIsBqC4BnCAqCAqDjCBzBApB8DtClFjCsG1CsGpD8D5DBtCAPHnB5NFvBAA7E0ZuL2OCd4_B4rBYNDJ3BrHCJaNTAjPASABJrI5hBAJeNTAjRAqBABYtI6hBAKPAvOASAWOFK5BsHEKgBOVA5yBA2OC4Bw-BqjBaNTAjPASABJnC7IAJVA5EAsBABXnBzEAJeNTA3EAWABJvElSAJeNTAjRAqBABYxEmSAKPArGASAWOFKlB0EEKcOVAtGAUABKpC8IAKPAvOASAWOFK5BsHEKgBOVA5yBAUAYNDJ3BrH2OF0BAAiF-asLyOCgBoQP6LgGBiFAuBJYtHoeEKcOVApRAUAYNDJzHnfDVAnBsCtBhCAsCAkD8BNwB5HofAKgBOVAlRAsBABXvHneuB_FyPnHrLAyOF3BAA9EoYuLyOF3BAAhFkeuLyOF3BAAzDmHuLyOC2BsqBqrBgBOVAlRAsBABXvHnemB_EqL3GzIhBXF6CnB-CpCFbEnBtCAdAUAUFBLBxDAVrBFmDPrDAiEA2FiCBuCAuD1FgDQKTEiHe-HyFBkEAWJwBtHoeEKcOVApRAUAYNDJzHnfDVAnBsCtBhCAsCAkD8BNwB5HofyOF3BAAgFyWuLyOF3BAApEwauLtVCqBsQABWjGoqBAaxBA5RAwBABVNxUAFUAFGxKyUMWtBAlOAsBABVhBxUEFQABGlKyUEWtBAxRAwBALZ_ZnqBKVrBAvPAqBABWbsVAGSADFvKrVKVnBAvPAoVF-BAA7E-gBuL9OCdsREBY9DsPDMvKoaBIAUtBAlSAkBAJV5C3NAHUAFItJ4NUWlBApSAYAQPLL3XnaDL7DrPAJeNTAjRA9OFgCAA7E6auL9OFgCAA_EwbuL2MClBMAWOFK9B0HAIQSFE5emZEGGGHAjXASAWOFK9BsHAKgBOVA1rBAUAYNDJ7BzHCNTP7elZKLZApXAsBABX7BrHCJaNTAzrBA2MFjCAAqC0WuL2MFjCAAwC0DuL2MFjCAA-E8TuL3NEiB4kB8fcOVApRAUAYNDJzH5eCJaNTAnRASAWOFKR0BAIOAHFmE9CvHAqOABiIAsBNsB9C2L4C6KxQAwHA9C_CEHQCFIN2BQ-HlX4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BA7NFnCAAtCyFAjHDqCiOAACQuTkkBBMAINI1IoGUQpBAxNAkBABLAJPH_KnGWNjBA7KA7NFnCAAzDkFA6NE1BwxBBbJ6G3CB9BAzBlDENAkBABRBvDAVnBHmDPnDAqEA2FkCB0CAyDhHsDMEGILArEASAWOFKN0BEIOAHFuE9CnHAqOABkIAqBNsB9C2L4C6KxQAwHA5C_CIHQCBIR2BEKcOVApRAUAYNDJzH_eSuU6H0CwBNoBtCiKEGBOAe6BmBzBA6BAyCvBLnBrChKCHBLAf8BjB1BApICWkQkiBqH4DJkDIYtBAtHAsBABXEjBoCrB9BA8BAgDsBVkBMYtBAtHAwBAHXmBjDmJ3DrGAwNCvBoOPuL6EBqEASJkB9C2LoB8EsO-FtLAsKAwL9EBjEANHjBHrBCJaNTArRLqBAFYJeIiB-BwB3BA6BA2CxBHlBvChKGnB8BvB9BA8BA0CwBJkBJeEKcOVApRBUAYNDJL1BmB_EiO1FvLAwNFuCAAqCoWA0KCZsKgrBBIAQtBA1MAkBANRtClDMHNI9DmDYSlBA5MAkBABLAFLJzJzGSPnBAzSAmBALQ_F0GwNFuCAAwCoDAwNFuCAA7EkYAwNFuCAA-EwTA3NEiBwnBqrBcOVApRAUAYNDJrKnqBCJaNTAnRASAWOFKNoBAGOCHDuEzCjHAqOABiIAsBNsB9C2L4C6KxQAkHApD3CIFQCBGlD8MQ2KziB4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BA3NF0CAAjF2oBA3NE-B0-ByoBYNDJjBzECJaNTAvCASABJnIrhBCJaNTAnRASAWOFKNoBAGOCHDuEzCjHAqOABiIAsBNsB9C2L4C6KxQAkHApD3CIFQCBGhBgEAKPA3IASAWOFKlB0EEKcOVA5IAUABKRkCEKcOVApRAUAYNDJPjCAJRAxCAQqhBlgB4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BA_FCQMAWOFKxH6eEKcOVApRAUAYNDJvH5eCJaNTAnRAxNEkBw0B4NeNTAraAOAHJL7BGnB8BvB9BAkDA5BmCMWtBAxQPUAYNDL6BnFiNlFvLAuKAuL6EBqEASJkB9C2LoB8EsO-FtLAsKAwL9EBnEAPHjB_B9HPyX8J2CxBHlBP9BGJZAlHAQAJKN-BEGBOAe6BmBzBAxNF4CAAiFoYAxNF4CAA-EuTAxNF4CAA8EkUA5NCwBwwB3DuDjF2MrDvNEyBAJY5BmHIaxBD8EAoDgCRmChFuUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFK1H6eEKcOVApRAUAYNDJLnBAFQBJGsEyC9GAsHAoHpEB_DAnBLtBjFtUxNE6Bw0B4NeNTAraAOAHJL7BGnB8BvB9BAkDA5BmCMWtBAxQPUAYNDL2BvE2JjFvITGAPDyFrCJ7BMnBlCAhBAUAUFDLBxDAVnBFmDPrDAmEA2FkCByCAoD1FgDQITE-GYyHwEBwDASJkB9C2LoB8EsO-FtLAsKAwL9EBnEAPHjB_B9HPyX8J2CxBHlBP9BGJZAlHAQAJKN-BEGBOAe6BmBzBA2NEpB4kB8fcOVApRAUAYNDJnH1d2BjHiP5HvRA-BAvEEuBCJY5BuHEMgBMVB9CBoIAsG-ChBkDAIOCLFuEvC_GAqOABkIAqBNsB9CyL4C6KxQAsHAhD5CEFQCFGNwBQ-H_W4CwBJmBtC-JEGBOAe-BmBzBA2BAyCvBHnBvC9JGnB4BtB9BA2NF-CAAtCwFA2NF-CAA7EqYA2NF-CAA-E2TA5NCsBgwB6gBoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJjD1MADJAMAZMoEoCtGA5NCoCgwB6gBoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFKlIkhBIKXAnDASAWOFKlB2EEKcOVApDAQAJKRqCEKcOVApRAUAYNDJPpCGJZA9HAUAYNDJjB1ECJaNTA7HAOAHJbxDADJAMAZMoEoCtGA5NFiDAA7E2akL4GEMsPmjB-E0CBiCA2C8GwDhFAkEAkFvCBhCA1C6GzDjFAQyRljBWOFK1H6eEKcOVApRAUAYNDJzH5eCJaNTAnRA_FF3CAA9EoOAqNFlDAArDkNA_FF3CAAzD3CA6GH3CcA-E4MAmFkMA_FF3CAApEwQA4GEM0PmjBiF0CBiCA2CgHwDhFAkEAkFvCBhCA1C6GzDjFAXugB5vBWOFK9BqHEOkBIlBAoFA0EuCVsCxH0eEKcOVApRAUAYNDJvHzemBlF2EvF2N_C7NE8GF6EAA7EqRAjOCvB8BAWOFKtKoqBEKcOVApRAUAYNDJzEjTCHQBJGlKgIYSlBA1RAkBABLAFLJjQlLKFFHlK9SFHAHaLTAzRAiBALU_D2KAISAHF3ClCCBGFBD_BhICJaNTAnRA1GCQ0BAWOFKtKoqBEKcOVApRAUAYNDJrKnqBCJaNTAnRA1GFuDAAqC4QuLjNFuDAAjF6ZC-GFuDIA9DgE0hB4MCvBo1B8YBFANfJzO5DOFBF3E_SAJeNTAjRAqBABYtDoNAGOGHDjFrBWDDAeADOjEoFDIAQhBK5MsDMEJI5E4TEKgBOVAlRAUAYNDJrD7NANZGxG4BQENAYANLxErFwICQwKgkBWOFKtBwFEKcOVAxYAUAYNDJrBvFCJaNTAvYA5NCsBgwB6gBoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFK1H6eEKcOVApRAUAYNDJLnBADJAMAZMoEoCtGA5NF0DAAqCyWA5NF0DAAwCyDA3NESsOPyL6EBqEASJkB9C2LoB-EsO8FxLAwKA0L9EBnEAPHjB7C1LmBhFmO3FzLAPkE-I4CwBNoBtCgKFSAgB-BmB3BA-BA2CvBHnBvC_JGnBgCvB9BA3NF3DAA9EgWA9ECY0NpLnBHmDPnDAqEAyFmCB2CAyDhHoDYMlBAtJAkBABJAHXLuFrCB3BAzBlDENAkBABRBvD3NF3DAAhF8bA3NF3DAAzDgFAkHD-E2IxjBkHD8D0BsNmKCkB0qB4gBlCVYLHR_E5IKVrBG2BInBAiCA7BLmCLqDrCLtBjE1QCJaNTAnRASAWOFK1H4eEKcOVApRAUAYNDJP_BCHMBJGgEqD5GAmKF-DAAqC2TAmKF-DAAwCWA9MC7B0NP2L2EB-DAaFOFMEKcOVApQAUAYNDJBDGjB0CpB9BA8BAoCmBBeAgB-DmB_DWrCMyFgB2HiEBwDAeFQoB4E4NwFpKA0JAkL_EBlEAPHjBGVrBA3PASAWOFKBQIgB6BmB3BAiCAqCxBBdAlB0EvB5DTsHnBgJ1DBvDA_EyO_FzLA9MFhEAAqCsVA9MFhEAAwCsCA9MCzCgyBsGmKzFzIdKAGHJDgDlCBnCAnBfrBuBjCmG5B7DAqDA_CQmBGNW5ByDMWxBD0CDhBuBIQBIA2BzD-BXGiHW-HuEBoDAYFOFMEKcOVApQAUAYNDJBDGjB0CpB9BA8BAoCmBBeAgB-DmB_DWrCMyFgB2HiEBwDAeFQoB4E4NwFpKA0JAkL_EBlEAPHjBGVrBA3PASAWOFKBQIgB6BmB3BAiCAqCxBBdAlB0EvB5DTsHnBgJ1DBvD9MFhEAA7EoXAiJC3BomByZaNTAnGASABJnDrNDVAhBkCZhCCRAsBABX7BtHCJaNTAvFAyIA6IuCBsDAQJgBtEwRAKTA7DASAWOFKtB2FEKcOVAhEAIAMGBE5B-GAKgBOVAtQAUAYNDJ3B9GAJRApGAUAYNDJrB1FiJCzC4kBwQaNTA7GAWABJfpEDVAhBkCZhCCRAsBABX7BtHCJaNTAvFAyIA6IuCBsDAQJgBlCuIAKPA3DASAaOFKlB0EEKgBOVA5DAUABKVqCAKTA7DASAWOFKtB2FEKcOVAhEAIAMGBE5B-GAKgBOVAtQAUAYNDJ3B9GAJRApGAUAYNDJrB1FCJaNTAnGASABJTpCAJVA9GAUAYNDJjBzEiJFmEAAjFsbCACjBiJkkBzDgBaI2BUmBIbAqCA7BpBOJiBFPIzFoCaMRUgCsC4GsC1DA0DAhEtBMD0BT0BJdA0CA9BkBcWlBLxFlCQHBHALXRyChC2G5BrDA5NCqBglB8fcOVApRAUAYNDJzH5eCJaNTAnRASAWOFKJaAOXLiClBqFdvDAuGAuI4DB-DAQJoB1F0WEKcOVApRAUAYNDJ_EpUCJBPA_BpDAoEAZ8ChFoU5NFqEAA9E-VA5NFqEAAhF4bA5NFqEAAzD8EArOFTAAkF8VP2NGQswB6qBBLAFLJzInGSPnBAzNAeABOAINIhLoGcOlBA9KApBqK9KcOVApRAUAYNDJnH1d2BjHiP5HvRA-BAvEEuBCJY5BuHEMgBMVB9CBoIAsG-ChBkDAIOCLFuEvC_GAqOABkIAqBNsB9CyL4C6KxQAsHAhD5CEFQCFGNwBQ-H_W4CwBJmBtC-JEGBOAe-BmBzBA2BAyCvBHnBvC9JGnB4BtB9BAqPFhBAAkFmYAjOFtDAAkFkWAnNFiBAAkFoUA1GFuDAAkF4LA6PFmBAAkFiYA5NF0DAAkF4VAzOFsBAAkFwWAmKF-DAAkF4LA2OF0BAAlF0WAiJCvComByZaNTAnGASABJnDrNDVAhBkCZhCCRAsBABX7BtHCJaNTAzBAKAGHFDoC_BB_BArBbjBuBjCuG5B7DAmDA_CQmBGNW5ByDMWxBD0CDhBuBIQBIA2BjEmCPG-CU-CuCBgCAeFQtEwRAKTA7DASAWOFKtB2FEKcOVAhEAIAMGBE5B-GAKgBOVAtQAUAYNDJ3B9GAJRApGAUAYNDJrB1F8GCX2MzMWOFK9BqHEOkBIlBAoFA0EuCVsCxH0eEKcOVApRAUAYNDJvHzemBlF2EvF2N_C7NEACZ6hB4jBBMAINIpJ0GUQpBA1SAkBARPtGzGEDBFARrBA3MAiBALSrCmDKKLJ7DlDWRjBAzMAACQ-TwkBWOFKpBuFEKgBOVAxYAUAYNDJrBtFCJaNTAvYAACW6QgjBmH4DJkDEYxBAtHAsBABXAjBoCrBhCA8BAgDsBVkBMYtBAtHAwBAHXqBjDiJ3DvGAACM2JmjBiF0CBiCA2CgHwDhFAoEAgFvCBjCAzC-GzD7EAAF-EUA-EpLAAEOiN6iB2H-DBgDAwC8EoEoIwC5EAgGA4H9DB_CAxC2EnEmItC3EAM0DqF4D-BBqBAiByCsBjCAuCAyD7BBrBAhB4CrBhCAAEOqmBkkBOOROhHmGQSpBAlOAcAQNPN7HlGSRjBAnNAO4TAOQRM5HmGYSpBAlNAYAUNPN7HlGWRjBAjNAADwCnVAADqCAAADpC9UzuBACa6XpLFW5BwDMWxBD4CDhBuBIQBGA0B3DgCOIBIAOtBAxJAgBAZLgEtCB3CApBbnB-C9D7IAqDA_CQACY-FpLnBHmDPnDAqEAyFmCB2CAyDhHoDYMlBAtJAkBABJAHXLuFrCB3BAzBlDENAkBABRBvD5NC9BkxBBbJ6G3CB9BAzBlDENAkBABRBvDAVnBHmDPrDAqEAyFkCB0CAyDlHsDIEGILArEASAWOFKJaAOXLiClBqFdvDAuGAuI4DB-DAQJoB1F0WEKcOVApRAUAYNDJ_EpUCJBPA_BpDAoEAZ8ChFoUEKcOVApRAUAYNDJzH_e5NFqEAAgFoUA5NFqEAApEmYAnTCrBwMABWvF8eBEAWxBAtQAsBABVFzPAFUAFGhI0PEWxBA1OAsBABVRzPEHUCBG9H0PMWpBAlQDwBAPZvU3eKVrBA3QAuBABWTsNCIOADH_GrNKVrBA_PAnTFqFAA7E2dAtNCgB6BtMJY1BgHIYlBAsGAgGwBRoCBMzHsfBEAW1BAxSAoBABVDtQCFYCFG1HsQMWpBAxSD0BAPZvXhgByD1EiH5EuMpCjLAXAtNFsFAA7E8XAuLClBAAWOFKhCkIAKZU5T4MIECILAzOASAWOFK9B8HEKcOVAlmBAUAYNDJ_BjICPXN3U3MGDEHNAtRAsBABX_B7HCJaNTA3nBAuLFuFAAqCgUAuLFuFAAwCiBAuLFuFAA-EqRAtPEaklBABWHuFEEOGHAjNAWABJ3CtFKVrBAnRAuBARa9boqBMWtBA5TAwBABVhHnqBBFATrBAzRAKqLuONAlIAUABKboOAIOAHHvHnOwXE5BwhDqjBaNTArYAOAHJ7B7HAJRAtNAUAYNDJ7BtHAJeNTAnNAOAHJ7B9HGJZAtYAUAYNDJ7BrHAJeNTAzrBASAWOFKtBsFAKTAvQAKAHHrFxFOTrBA_RAaAKQNM5rBqqBEIkBKRA10BAUAYNDJ3BrHKq_BlVVAtKAQAJK1DiPEGSCHFvOhPtPFyFAAwHuZuLtPFyFAAvMqbuLtPFyFAAxMgcuLtPFyFAAqJgVuLtPFyFAAyMuXuLtPFyFAA-LsbuLvOGZ82BuG6PtGnLAvYASAWOFKtKoqBEKcOVAtVAsLA8M_EB_EArBHXuB_FnI5CSFNFgH7CBjFATHrBNuZuWHJ7B_HGJZApCA8DAsE6CBwCA0BiD2B_CAnCANY9Z0EkDB6CA6B-CkCzCA3DASABJnCnJGJZA1DAoOCuB0PP-L4FBgFAWJsB5EmTsB8FwP8GxLAwKAkM1FB9EATHvBDRCJaNTArRLqBAFYR2BIuBuC2BrCAqCAmD1BLtBjF5UGrBsC1BtCAsCAsD2BNsBN6BEKcOVAlRLsBABXHRqB5FyP_GvLAoOCoCk7ByeaLTArRLqBAFYR2BIuBuC2BrCAqCAmD1BLtBjF5UGrBsC1BtCAsCAsD2BNsBN6BEKcOVAlRLsBABXHRiB7EuLxG3IfKAGHJDkDlCBtCAtBbjBuBjCuG3B7DAqDA_CQmBGNW5ByDEMcGkBAJAsCAZoBIQBKA2B7DiCXGmHe-HsFBgEAWJsB5EmTsB8FwP8GxLAwKAkM1FB9EATHvBDTxOES0CAWOFKtKoqBEKcOVAlXA4KAoMzFB7EARHnB3EjTqBxFyP3G3LAjXAQ4U8IZAtDC0CCgEmCR6BpE4REKBSAwB6C4BrCAnDAOAHJjGrZsNCrBg5BqjBaNTArYAOAHJ7B7HAJRAtNAUAYNDJ7BtHAJeNTAnNAOAHJ7B9HGJZAtYAUAYNDJ3BrHCJeNTAzrBASAWOFKtKoqBEKcOVA1rBAsBABX7BrHsNF-FAAwH6XuLsNF-FAAvM2ZuLsNF-FAAxMsauLsNF-FAAqJsTuLqPEgBgzB4rBoMzFB5EATHnBzEjTqBxF2P3GzLAnXASAWOFK1E8SIKXAjBASAWOFKlBsEEKcOVAlBAUABKlE8QEKcOVApXAetC_MEKBQAyB6C4BvCAnDASABJjCtIAJRAlDAUAYNDJjBrECJaNTA_CAOAHJvCtKGJZAtDC0CCgEmCR6BqPC8ColBsIpBkCMYtBDxQnBsBDLX6CtEuNhFjJAyJAiL2FB-EAWJwBZiDAKPA7FASAWOFKhB6DAKgBOVA5FAQAJKJiBAKPA7FASAWOFKd4DEKcOVA9FAUABKdoDsB8FwO8G9KAwJAkLpFJ1EBDARrBDrRhBHAiBABYAiBuBmBvBAyBAmC1BLtBf_DAJVA5PAwBAPZ_C5DSTnBAnNASABJHhBGJZAhMAYAQPHLjD5DSTjBArJAWABJf9DGrBsB1B1BA-MCkBg5BqjBaNTArYAOAHJ7B7HAJRAtNAUAYNDJ7BtHAJeNTAnNAOAHJ_DrQCJaNTAnRASAWOFKtKoqBEKcOVA1rBAsBABX7BrHrOC5B0PPiMyFB6EASJsBhFmUoB0FwP0GxLAwKAoMzFB5EARHrBTpCCJaNTAnRASAWOFKVuCFUAoBuCwBjCAqCAmD7BLvB_EnUDVAnBwCtBhCAsCAsD8BNwBhBgEIKXAjDASAWOFK1B0GAKgBOVAtWAUAYNDJ7CzLmBzFyP1GvLA1OCrBwqBqrBgBOVAlRAsBABXrKnqBCJeNTAjRASAWOFKhEsQAKPA3IAOAHJ_DrQCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJ_DpQAJRA5IAQAJKhEqQkHCQ0CAWOFKtKoqBEKcOVApRAUAYNDJrKnqBCJaNTAnRAkHFoGAAwHkRuLkHFoGAAvMiTuLkHFoGAAxM4TuLkHFoGAAqJ2MuLgOChB0NPiM0FB4EAQJoBhBiEEKcOVApRAUAYNDJflEDTAjBsCrBhCAoCAsD4BJsB5HwfEKcOVApRAUAYNDJzHrfqBtFyP1GrLAqPCuB0CAWOFKtKoqBEKcOVApRAUAYNDJvDjOAHQAJGpQsOUSpBAlSAcAQNPN_VrSCBGFFD5MnXFHAHaLTAnSAqBAHSnH0OCGOAHF3CnCGHBD7C5LCJaNTAnRAnNCX0CAWOFKtKoqBEKcOVApRAUAYNDJnI5hBGJZA5YAUAYNDJ7BrHAJeNTA_rBA9QCuBw0B4rBtBA9QAUAYNDJrKnqBCJaNTAnRASAWOFK1G6aEISCHFrKzHOPHAKALQzG0HGGKADHzG7aCJaNTAnRASAWOFKtKoqBEKcOVAhRAkBAVPtHhJMHNI5LiJ6PCmBsvBqrBcOVAhRAUAYNDJrKnqBAJeNTAnTAmBAHU3G4VAGSCBHjFzVCJaNTA_QASAWOFKtKoqBEKcOVAhTAsBAJT5G7VAFUAFIlF2V6PFxGAA-L2bwLwOES4PPiM6FBiFAWJsB1E8SwB-F0PgH5LA0KAsM7FBhFATHrB3E7SqB9F6P_G3LAR8E8IwD-BR2B5E4TEKBQAqBuCwBrCAyCAuD_BLzB7E3TDVArBwCxBtCAgVEgCw3CqjBeNTArYASABJ_B7HAJVAtNAsBABX7BtHCJaNTAvNASABJ_B9HAJRAtYAUAYNDJ3BrHCJaNTAzrBAqBABUFGAGOEHDuEvB_FA2EAiI0C2E-EBoDAUJwB1E8SgB6DoH8FoKoDpFAgGA5DvBIDQEBGBCEKgBOVA1rBAUAYNDJ7BrHRm4BnbwD-BR2B5E4TEKBQAqBuCwBrCAyCAuD_BLzB7E3TDVArBwCxBtCAwOFzGAAwHwYuLwOFzGAAvMuauLwOFzGAAxMkbuLwOFzGAAqJiUuL1PEvB0gC8rBBJAFLJzFvEGFFF8BjCB5CARHrB3E7SqB9F6P_G3LAuGAzEiBCCOBDDrEvDKJmBFPIrIgDeOZS5FyEIGDG2BoCB0CASJsB1E8SwB8F4PiH5LAkGA5EfQDJItEuDMKkBEVFxI_CQ_XpMEIBSAqByCwBnCAyCAuD_BPzB7E3TKzB0C_B1CA0CAwDgCR0BwOFzGAA-LuauLrOEYwxB4rBoLlGBlFAvBHZuB9FqOlHnKA7HAOAHJ7D7PCJaNTAnRASAWOFKtKoqBEKcOVApaANqE5S4EmDB8CA8BmDgC7CArDASABJrCpJAJRAxDAlOEfgvBosB8LhGBjFAvBHXrE7RiBtEqJvGnHtBKDHHnBlFCJaNTAnRASAWOFKpBmFIGTGuFoBiGsFB0DAUJwBtE8RwBiGwPsHtLAQ7MtgBDVAnBoCvB9BAsCAoD-BNwB9EkUFWAoBqCwB_BAiCAmD9BHvBzOElBwhBADUjEyQCIPA3BAOAHJ_DrQCJaNTAnRASAWOFKtKoqBEKcOVAlaA0JAkLjGBjFAvBHZavDqGxF7E1BGBGFFD9FlSBDAXrBA3RANmE8iBHJjC7IAJRAtDA4DA4EiDB2CA6BmD-B7CArDA5NC-BkPP6LuFBwEASJkBN-BEKgBOVA9QAsBABXLtBDTAlBsCtB9BAsCAsD-BByBAmB6DoCvFoCmFkCmGkDyEyEB-CAiEoHsG4MwDhIAkKAgM1FB3EARHnBLvBCJeNTA3QAqBABYR4BIsBqC4BnCAqCAqDjCBzBApB8DtClFjCsG1CsGpD8D5DBtCAPHnBqBzFqPzGjLA2OCd4_B4rBYNDJ3BrHCJaNTAjPASABJrI5hBAJeNTAjRAqBABYtI6hBAKPAvOASAWOFK5BsHEKgBOVA5yBArOEfsvBsjBkLnGBjFAvBHZqB_FqOnHrKA3HASABJ7BrHCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJ3BpHGJZA5GANqE5S8EkDB8CA8BmDiC7CAnDAWABJnCpJGJZApDAyOCgBoQP6LgGBiFAuBJYtHoeEKcOVApRAUAYNDJzHnfDVAnBsCtBhCAsCAkD8BNwB5HofAKgBOVAlRAsBABXvHneuB_FyPnHrLAyOFhHAAwH0YuLyOFhHAAvMwauLyOFhHAAxMmbuLyOFhHAAqJkUuLqPCXgSAWMBK7GoqBAaxBA5SAsBABVd9YAHUCBG1M-YMWtBApSAwBAPZzbnqBKVrBAjTAtVCqBsQABWjGoqBAaxBA5RAwBABVNxUAFUAFGxKyUMWtBAlOAsBABVhBxUEFQABGlKyUEWtBAxRAwBALZ_ZnqBKVrBAvPAqBABWbsVAGSADFvKrVKVnBAvPA7OCqBQAKQNMtV6UEGDGjL6UDIAIcMVAxRAkBANThEpKAHUAFI9IqKUUlBAxRAcAMPLLrV5UDLlL5UFHATrBArRAiBAHUjEoKAIOBDFnJnKKTrBArRA9OCdsREBY9DsPDMvKoaBIAUtBAlSAkBAJV5C3NAHUAFItJ4NUWlBApSAYAQPLL3XnaDL7DrPAJeNTAjRA9OFpHAAwH-YuL2MClBMAWOFK9B0HAIQSFE5emZEGGGHAjXASAWOFK9BsHAKgBOVA1rBAUAYNDJ7BzHCNTP7elZKLZApXAsBABX7BrHCJaNTAzrBA3NEiB4kB8fcOVApRAUAYNDJzH5eCJaNTAnRASAWOFKR0BAIOAHFmE9CvHAqOABiIAsBNsB9C2L4C6KxQAwHA9C_CEHQCFIN2BQ-HlX4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BA7NFsHAAwHwWA7NFsHAAvMsYAjHDwHiOAACQuTkkBBMAINI1IoGUQpBAxNAkBABLAJPH_KnGWNjBA7KA7NFsHAAxMiZAlVGnC4LP-JiDB2EAsBJYgB-D8GmE4KuBlIApFAUABKR8BIoBiCyBjCAyBA2CdTZGVrBArRGqBAFY4B6E8OyFlKA0EA0GpBhDpBMFRG8G0C1JA4JAoLhFBnEAfDPjCzICJeNTAraASABJLlBGjBgCvB9BAwBAsCgBVYQKYKVB1QRUAUNDL6B5EyMjFjKAyGA6IiCXqBGGBAqBrBmMlC7HAN8kBuTRApHAUABKR-BIoB6BwB7BA6BA2CxBHlBP9BMybnM4DqBJkBZ8CAKPA7DAyCAuD9BB1BA_B5DA7NFsHAAqJgSA9SG7BgmCWBFAFWJTAzSAmBAPO_BuBCITD2JzC3KAuKA6L6EB0EASJsBgBgE8HyFpGkCQEHKuD8C2CuDB0BAQJkBoBqF8OwG5KAkKAwM1FB3EAzEiJjG3HxCOFNHMLhBXpEpDQHNKgEqC5CqCYWpBL5L3DkBLXT6F1EnF9COHJFwBhBkDrC1BnB5ClCO2iB-hB6ChCBvBARgBtBxBrBMFRE4CiBkDoCBqBAkBmCoB3BAO6EtapDWUILGuBgBLMzFiEGIPFqE7BB9BArBsD5BxDG7NFsHAAyMuUAjNCY0FsSOQJMlU8XUUlBAlOAoBAJT5I7XBHATrBA7NAqBADU7C6MCGOADFnJ5MOTrBA3NAlPCiBgmB-L6DarCYSIqDmByCSnBAmEA7DlCeTfMzI-CeMRU4CmD8KoE9FA0CAkEZpCZUFsDlB8CRtBAsDAxDmCcUlBLlJlDgBNTRyDhDmKjErFA_KCoC8U4YWOFKlBuEEGOGHDnInCTDSAPOnD6DCEBGAMdKhJuCUGTGzHqCiBOZUlFgEQKkBGRFhHrCIDMEFGhBuEAKgBOVApIAUAYNDJjBtEALZG9HsCQENAYANNlD_DEDBHANbH3IpCWHVF1HrCUFBJAFLJjFhEKJiBDTG3GsCGEODBFjBtECJaNTAnIAhXE3CwlC6pBgP9DsIjHB3EA1CvBjDiDpG-O_G7JAqIA_DwCKGPHmCrB2FfvCAmGA2F0DBwCAQJcdgClBuCMiBoBmCFIoCgEgIyDpGA8DAhCvBULFOJKMWpBAtKAwBALZjFnKShBBjBAtBwCrBlCAsDAsFgExBgDkBsCBgCA8E2L2F3JAmIAuPtEqL7HvC9EmBvCBrCAzDgG_EsJtCpFAkEA8GqBtDkBQGRAQANL5DpEEDBFANbHmLvD7LA6IAiO8D-HsHB-EA-C5B2DoD4GsQ0KwWgGhMATyOpdkCkBVe9B8DkByCVeEIBOAqBvCAuBAiChBTd7B7D3BvDCHBLAtB1CA7NFsHAA-LuYA3NEjBs3B6gBBhIAnBLvB7C1LyC5KzQA-GArD0CGEOBBFLnBCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJjD7MADFAMAlBSwEoCpGASmGrLBMAgB6BkBvBA-BAyCvBLnBrChKCFBNAdgClB1BA8BAwCwBNoBtCiKvNCP5xBUATrBAjRAiBAHU7RoqBBGAKYMVAlRAkBAJT9RnqBjGCQW_EWOFKxMgzBEKcOVApRAUAYNDJvM_yBCJaNTAnRAnLC3B0Q3JqHuDBkDAcFQlD2MIgBBOA6DjGKuBCJY1B0GAW1BEoHMtBkFhDwMgB2DwJoExHAxLAUAYNDJ3BtHCJaNTA7BAmCA6DjCLxBnCpJuBhGzH7BSFVFsFvBBrEARHvBrCxJKxB4CjCtCA5BAUAYNDJ3BtHCJaNTAzLAnLC3BF3JSAWOFK9BuHEKcOVA9BAsCA4DkCNyBtCyJwBiGxH8BUGTGmFwBBsEASJwBpCqJMyB2CkCnCA_BASAWOFK9BuHEKcOVA1LA0GAwHvDBhDAbDP_CvMGfBNA3DhGJwBBHXzBzGGXrBBiHLrBlFjD1Me1DuJnEvHA9KCfO3JWOFKxO86BEKcOVAhbAUAYNDJ3BtHCJaNTA7HAGAKFBDnK7pBGJZA5HAUAYNDJ3BtHCJaNTAjbA9KCcsjBpJaNTA_aAqBABY9BuHEKcOVA5HAQAJKpK8pBAKPA3HAqBABY9BuHEKcOVAhbAUAcNDJvO76BjGEQsGiYWOFKtF-VEKcOVApRAUAYNDJrF9VCJaNTAnRAQ2HhdWOFKtF8VEKcOVApRAUAYNDJrF7VCJaNTAnRAtJCOwMiJmIoEBkDAyCoFqEwIyC9EAkGAkIlEBjDAvCiFrEuIzC3EAwNCvBoOPuL6EBqEASJkB9C2LoB8EsO-FtLAsKAwL9EBjEANHjBHrBCJaNTArRLqBAFYJeIiB-BwB3BA6BA2CxBHlBvChKGnB8BvB9BA8BA0CwBJkBJeEKcOVApRBUAYNDJL1BmB_EiO1FvLAwNClCk2BwUaNTArRLqBAFYJeIiB-BwB3BA6BA2CxBHlBvChKGnB8BvB9BA8BA0CwBJkBJeEKcOVApRBUAYNDJL1BelEmKrFvIZWDNHgD_BBvCArBbnB6C7D7IAqDA_CQmBGNW9ByDEW1BDwCFpBuBIQBIA2B3DiCXGmHW2HwEByDASJkB9C2LoB8EsO-FtLAsKAwL9EBjEANHjBHrB9ECamEpLFW5BwDMWxBD4CDhBuBIQBGA0B3DgCOIBIAOtBAxJAgBAZLgEtCB3CApBbnB-C9D7IAqDA_CQwNClCw3BkaaNTArRLqBAFYJeIiB-BwB3BA6BA2CxBHlBvChKGnB8BvB9BA8BA0CwBJkBJeEKcOVApRBUAYNDJL1Be_DyJpF3HdSDBHTpECXvBA7NAmBAFYtBsEIITEyGc-GsEBqDAQJoB9C2LgB8D0JuF9HgBUEBIVuEIYpBAhOAsBAHXzBtEAHRD0GbgHvEBlDANHjBHrBhJFwMmN7OwM2KjjB4GCOexGNYhGgPEKgBOVA9OAYAUNHLrK_OSVjBAnKAwXGUghBPuR-EyJ8IB2FA0BNyBwBmG8NkKsV4FtMAsLA4R9E4J1IBvFAtBLvByBvG6NpKuV7FvMAU4K0FgQsEsK6HlB8EIaBwBAiEmHuGiN0DvIAmJA-PpEmKvHjBzEKpBBnBAnEoHxGgN1DxIAtBqDiG-F8CBuCAWFMhC0IY8C4HsD5FAoFAkG5CBtCATDLCJaNTAnHDuBAFWFSBIAQiBUjBAiBAuBZDRrCtJBJAhBlCAoBA0BYFUFQEKcOVApHFsBADTS7C-HvD3FA5REsCohCuQvE1DKHNFlHlEMFBHAJTJ7L3EOHTASALIvG6DGGTD-FtBrGAmGA7EqBOCLDnI1DOHPASALIvJ4EKKBGAIVK1I8DMGHI2BoCBuCAoE1E6DIKLE7GkEOIBGAMZI5L6EQIVAUANHxG5DEFVEgGuBxGA4GAxFxBUBJE1I-DQIRAUANH1J5EMFBHAJTJ7JtEGDBJsBhCBhCNumBvEsF3C9DAsEAgHmDVoCFWAiCqF4C_DAyEAqH1DBvC3NEiBwnBqrBcOVApRAUAYNDJrKnqBCJaNTAnRASAWOFKNoBAGOCHDuEzCjHAqOABiIAsBNsB9C2L4C6KxQAkHApD3CIFQCBGlD8MQ2KziB4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BA8KEO0Skd-JoFBgEAoDsGyFwKqDlGA8HAkKnFB9DApDqGxF2KpDjGAMoF0GkF4CB-BAyByDiC_CAqDAqF5CB7BAxB4DhC9CA8LDxMiXAoNGM8auZyEqCB4BAiCoGkDlEAsDA0EpCB3BAhCmGjD_DAPqalKBY1BoGEKcOVAhtBAUAYNDJvBnGCJeNTA7sBAMoQrLyEsCB4BAiCsGkDhEAsDA0ErCB1BAhCqGlD7DA5NC1Cg0BkHiLpGrIdWDBHPnDCJaNTA_LAqBABYhBwDEIPCqGgBmH-EBuDASJkBN-BEKgBOVA9QAsBABXLtBDTAlBsCtB9BAsCAsD-BByBAmB6DoCvFoCmFkCmGkDyEyEB-CAgFgLoH9ImBQCBIdgEEKcOVA5LAsBABXjB7DAJNBgHd8HpFB5DAPHnBLvBCJeNTA3QAqBABYR4BIsBqC4BnCAqCAqDjCBzBApB8DtClFjCsG1CsGpD8D5DBtCAPHnB_FCQMAWOFKxH6eEKcOVApRAUAYNDJvH5eCJaNTAnRAxNEkBw0B4NeNTAraAOAHJL7BGnB8BvB9BAkDA5BmCMWtBAxQPUAYNDL6BnFiNlFvLAuKAuL6EBqEASJkB9C2LoB8EsO-FtLAsKAwL9EBnEAPHjB_B9HPyX8J2CxBHlBP9BGJZAlHAQAJKN-BEGBOAe6BmBzBAxNFyIAAwHmWAxNFyIAAvMiYAxNFyIAAxM4YAxNFyIAAqJ2RAxNGuB0tB0WVD4DpBtBrCgB7BB_BATHvBS9C7C3CuDvD6MjE3HA2HA-KiE7ByDSqBBgCAyBJaYsD1CwCsCuC5EqBUGPI6DsBnBuCe6BB6BAWJoBYoD5CsCsDkD4M0D5HAwHAgLtD9BpDkB1BBjCAlE3DjDyCrCvEtBUiSsJLhBGxBFTAlB8BrB1BA4BA0CuBRmBY4BBKIuBDSAmB2BsB3BAyBAuCtBTjBU0DzUFcMyBDeEoB6BuB3BAyBAyCvBTnBW9BBJKrBBlBAnB8BtB1BA8BA0CyBVqB5PGwB8yB2WVF8DlB1BvCoBhCBlCAPHnBanD3CtCyDvDuNjEnIAmIAyLiE7ByDasBBiCAcJsBgBwD1CsC0CuC9EqBUGPI-DqBvByCiB6BBkCAiBFQgBsD1CmC0DmDsN0DhIA8HAwLtDlCpDwBhCB9BAPHjBa_C_CxCqCnC7EvBXuU8IDRCJBTAbFLIlBsCrBhCAkCAkDsBZmBc6BFKFcAQHUGkBqCuB_BA-BAiDtBblBUtG1TEcB0BCqBuCsBjCA-BAiDrBbrBCLWlBDVGfBtBEnBsCxBpCAoCAsDyBZqBtWH7KAA7KoPA7KyeA_RCQoEuNWOFK5BqHEKcOVAhgCAUAYNDJ7BpHCJaNTA7_BA0LCQoEuNWOFK5BqHEKcOVA1mBAUAYNDJ3BpHCJeNTAvmBAoNF-JW4F-JTpF6NEiC16BulBARrBHjGXSDFHoEzFB9FAlCP9BrCvJmBjFiO1F3LAuKAyL6EBqEASJkBtCwJYkD8GgFoK4C5FAsDAhCRIDMEDGGUzByCCITBzJjBLBeAHUT4CBEAUpBGhHcUEDIqBuBrDqDGIBEAStBApQAkBAJJEDEDFB0CvCVPADMDJChJkBRCgBAJTR9COqYpR6BwB_BA-BA6CxBHlB7B7HGlBgCxB9BAgCA4CwBNoB9B8H5IEO0LoPWOFKtEgbIYtBApRAwBAHXzI_aCJaNTA_MAMmBlPiF0CBiCA0C8GwDlFAgEAkFvCB_BA1C6GzD_EA5IEMkeosBkFzCBhCAzC-GxD7EAmEAiFyCBiCA0CgH0DhFAO6L1PcOVAhNAUAYNDJzE9aCXvBAjRAuBAFY9I-aoJCyB4nBqgBYNDJrB1FCJaNTA7FASABJ_FhYCJaNTAjRASAWOFKhGiYAKTAnDASAWOFKtB2FEKcOVApDAYABKR8BoBmF0LmE9KA5DBUAUNDJrB1FGXjBAyCBmDzBHpBHfAJRA9FA0NC_B41B8PPjCfxDqB_E2O1FjLAqKAqLmFBmFJ4BIYtBApRAkBAFRBLBVArCxDAkEAhByCMeR8BEQIoBBWEkB-BsB7BAqDAnBvBSVjBArRASAWOFKpG4ZEKcOVAhuBAUAYNDJ3BrHCJaNTA3aASABJnC5IAFQBJE4EgC9FAwHAoI1EBnEATHnB5PCjCt7B4QApBP1BW_CLRyBhF-OzFzLA2KAiMkFDiFF-BIYtBApRAoBABRFLBZMnCtEAsCAoDsBViBQqBN0BMiBBgBAqBuCyBvCA6BAiDbXVWTjBArRASAWOFKtG4ZAKgBOVApwBAUAYNDJ7BrHAJeNTA_cAGAKFBDnC_IAFQBJEwCgBoGmBhDAkIA8I9EBtEDnBtPC1Bk-BkUYNDJ_B7HCJaNTA_DASABJrC1JCJaNTAnRASAWOFKtC2JAKTA3eASAWOFKxBoGIUJIxVwYUUlBAtSAYAQPHL7SrWKLZApIAUABKtBsFEKcOVApRAUAYNDJrBrFAJVAhEAsJC0B0kBqMYNDJjBtEAJeNTAvBAOAHJnBpFCJaNTA7JASAWOFKpBqFIKXAzRAqBABYdyDIUJItMiOMUpBAxKAYAQPHLrK1MKLZA1DAUABKV0CEKgBOVA5JAUAYNDJTzCAJRA1BA5PC0Bg_BkUYNDJ7B7HCJaNTA_DAOAHJrC1JAJeNTAjRAqBABYtC2JIKXAnfASAWOFKxBmGIYJG5VwYUUlBAxSAYAUNLNjTrWKLZA1IAIAMGBEtBsFAKgBOVAlRAsBABXrBrFAJRAhEAzGCQyUABMAINI96BsqBUQpBAlLAkBABLAFLJ76BrqBSPnBA_KA2NEpB4kB8fcOVApRAUAYNDJnH1d2BjHiP5HvRA-BAvEEuBCJY5BuHEMgBMVB9CBoIAsG-ChBkDAIOCLFuEvC_GAqOABkIAqBNsB9CyL4C6KxQAsHAhD5CEFQCFGNwBQ-H_W4CwBJmBtC-JEGBOAe-BmBzBA2BAyCvBHnBvC9JGnB4BtB9BApOC5B8BCWOFKlH8c0BgH0OyH1LAwKA4LtFB1EARHnBqBzFnIzCSHRF4GtCB3FAxBHZuBlGqP7GzMAaABY9BsHAKNGMIkBAFAoDIkEyDB-CA6B6CiCrCCOAOOFK1ByGIYVA4CAsD0CBqCAsBiCwB_BAiCA2CjCP9BvHzeCJaNTAnRCjHDqJiOAACR4E8kBBFARvBA_KAeAXO7HoGGIBEAIcKVAxNAoBANP1FnGoNCYkCiDHAiBAJWlCqIEUlBI9bmFYGXGnZmFeIFUlCqIEOgBKVF1qBtKcHBT7BzHGRjBJzvBtK4NEWwduHBFARrBA7NAiBALSvG6JDMAMNIpL6JUSpBA5NAcAQNPN3L5JCFFF9G5JWoUDBFARrBA7NAiBALSvG6JDMAMNIpL6JUSpBA5NAcAQNPN3L5JCFFF9G5J4NFvJAAvJiKA1ICWkduHBFARrBA7NAiBALSvG6JBIAIJQpL6JUSpBA5NAcAQNPNzL5JCFFF5G5J5ICVwE2GOORO1L6JIGDG7G6JDIAUxBA5NAkBANRxG5JBHAHHPnL5JSRnBA3NA5NCsBgwB6gBoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFKtKoqBEKcOVApRAUAYNDJjD1MADJAMAZMoEoCtGAnKCQoE2NWOFK9BsHEKcOVAhhBAUAYNDJ7BrHAJeNTA_gBA4GEMsPmjB-E0CBiCA2C8GwDhFAkEAkFvCBhCA1C6GzDjFAQyRljBWOFK1H6eEKcOVApRAUAYNDJzH5eCJaNTAnRA_FFxIAAwH0OA_FFxIAAvMwQA_FFxIAAxMmRA_FFxIAAqJkKA4GEM0PmjBiF0CBiCA2CgHwDhFAkEAkFvCBhCA1C6GzDjFAXugB5vBWOFK9BqHEOkBIlBAoFA0EuCVsCxH0eEKcOVApRAUAYNDJvHzemBlF2EvF2N_C7NEjOCvB8BAWOFKtKoqBEKcOVApRAUAYNDJzEjTCHQBJGlKgIYSlBA1RAkBABLAFLJjQlLKFFHlK9SFHAHaLTAzRAiBALU_D2KAISAHF3ClCCBGFBD_BhICJaNTAnRA1GCQ0BAWOFKtKoqBEKcOVApRAUAYNDJrKnqBCJaNTAnRAoNCY4wBqDeJTGzqBuKaIBU9B0HISlBK1vBuKQEJAkBAHVjCpIATnBH7blFWFZFpZlFgBHDTjCpIoNCW4FyWcOVAhtBAUAYNDJ7CxLCJaNTAjMASAWOFKhBoEIKXA3eAqBABY1BoG5UCjCozC6gBBrIAnBLtBnF_UCJaNTAnRASAWOFKhFoUEIBQAiB2BkBvBAiEAX7C_EpUCJaNTAnRASAWOFKhFoUEIBQAiB2BkBvBA-BAuCvBLrB_EpUCJaNTAnRASAWOFK1H6eEKcOVApRAUAYNDJDTCFQDJE8EiClGA0JApD1DABJAQARMsFsD1IAwICQwKgkBWOFKtBwFEKcOVAxYAUAYNDJrBvFCJaNTAvYAoNCPgEoPBY1BoGEKcOVAhtBAUAYNDJvBnGCJeNTA7sBAjQCNghB4rBUPLLnM5NSTjBAjNAuBANapI6NMWtBApRAtMC0BsyB2ZBHAHTJvLnFKFJJ9InFMFBHAHTJ3JvEWHHAGAXI7IoFKGTFrLnFWHLAKAPIzHwEGEBKAKRIxLoFQILI7IoFKGBIAIVK5JwEQIVAQANH9InFMFVGxLoFQIRAQANH1HvE5NCsBgwB6gBoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFK1H6eEKcOVApRAUAYNDJLnBADJAMAZMoEoCtGAxNEwBoyB2F-OlGjLA2JAyLoFBwEAQJkBVoCEKcOVApRAUAYNDJLxBDTAf8BpBpBA8BA4C0BNqBtBgGEGOCHDuE3BnFA2HA2IgFBsEAkBFSEeRkCIkBZoCsBkF0O2FpLAkKA0L_EB9EAvBL7B7EhUTyT0MwCqBRmBdoDMwBNgCIoB-BuB3BA6BAyCvBTnBLxBP7BCLP7CClBgCpB5BA5PEyB83B0F2PjGzLAiKAqMoFByEAiBFQVoCEKcOVApRAUAYNDJLzBKnB0CzBhCAwCAwD0BJoB1B4GEGOCHDuChBqGlBjDAiIA6IgFBwEAcFQAkBN8BIUQ0BNmB0BiFoP4F5LA0KAkM9EB9EBxBAhBHZzEhUTyUyMoDuBVkBMYVwCQgCFwBAoBuCsBrCAqCAmDtBPnBSpBPjCTpDEjB0CrBpCA5NEhBkdomB7BpBOJiBFPIrFoCaORSgCsCwGsC1DA0DA5DtBMD0BT0BJdA0CA1BkBoBYdNpFlCkBLXTyCpC-G_BrDA2CAvDgBWI2BUmBIXAsBsQtFoHpEB_DAnBLtBnFhVCJaNTAnRASAWOFKhFsUEKBQAgCnDA-BAyCvBLrB_EpUCJaNTAnRASAWOFK1H6eEKcOVApRAUAYNDJLnBADJAMAZMoEoCtGA_SE9CssCkZeNTArHAWABJvC7EGJVA5EAUAYNDJ3BpHCJeNTAnHAWABJ7DtHKVrBAnRAuBANa9DqHAKLAvHAWABJ7DtHKVrBAnRAuBANa9DqHAKLA7EASAWOFK5BqHEKcOVAtHAUAJKxC8EAKLA3EASAWOFK5BsHEKcOVAtHAIAQGBE9DwHMWtBApRBwBALZ7DpHAJNAtHAUAJK9DwHMWtBApRBwBALZ7DpHGJVA9EAUAYNDJ3BrHN2gBnGJKxC8EAKLAvHAGAOFBDvC7EGJVAtHA3NESsOPyL6EBqEASJkB9C2LoB-EsO8FxLAwKA0L9EBnEAPHjB7C1LmBhFmO3FzLAPkE-I4CwBNoBtCgKFSAgB-BmB3BA-BA2CvBHnBvC_JGnBgCvB9BA3NFmKAAwHsWA3NFmKAAvMoYA3NFmKAAxM-YAqVGwB0zC2NaNTAvaASABJP5BGnB8BvBhCAoDAxBoCQUpBA1QPUAUNDL6DtKzWAmJA_EkDCEKAHDyGjDrJAuKAyL6EBqEASJkB9C2LoB-EsO8FxLAwJA9EnDQHNIwGoDtJAsKAsL9EBnEAPHjB7B_HQixBsHBOAeiCmBzBA-BA2CvBHnBvChKGlBgCxB9BAgCA4CwBNoBtCiKNwZ4C2CxBHlBP5BAJRApHAUABKR6BIoB6BwB7BA3NFmKAAqJ8RA9ICYwU4rBhBA5RAUAYNDJrKnqBCJaNTAnRASAWOFKlI-gBAKPAjJHqBAFWtB0GEUpBG1J2B8ECZkJoahBApKAUAYNDJ_F3YCJaNTA7JASAWOFK5EwTAKPA3BBSAWOFKdqDAWlBIlCQ8EDtKkCwR5PCb8jB4rBlBA5RAUAYNDJrKnqBCJaNTAnRASAWOFKhIqgBAEOGHB7RjDPBOASMFKhCyHIUhBI1SqEoVHuKAAmJ2MAhM8ZApWHuKAAmJ2MAkJ6ZAhJGtB1aujBQAJKFcFSAWqBanBA-BAfdOTnBA_JGSAWOFMoB4CsJsDtGA4GAgInDB3CARDJvD_NCJaNTA_JAOAWIBEAGOCHDqCZvDA6EAiHsCBkDAaFOgB4DoJ0CpIANiB5HwCcFaFWIKXArCA2BAqCXDVBHAf5CAQiStIgBOVA1eAUAYNDJX7CAJeNTAzeASAWOFKV8CkJGSoOqWqHiDB6CAYFO9B6HYmDwJ8DxHA4GAwHpDB3CATDL7B5HarDmJ1DvHAO4C0FgCiBJc1B4GIcuBkBrBAuBA-BjBHbzB3GGbwBhBxBAQ-S1MWOFKV8CEKcOVA5eAUAYNDJX7CAJeNTAzeA9NEuBw7BqgBXRnF7DCDBH0B1BBlCAPHjB7C1LmBhFmO3FzLAqEAnEQOEHJvEtDOJiBDPG_ImDSGBKAINI5E4DIGDGyB6BBuCAiBFS9C2LoB-EsO8FxLAwEA1ETUBFItEqDMKkBGVFpJnDP_X_KAgB-BmB3BA6BA6CxBHlBvC_JGnBgCvB9BAgCA4CwBNoBtCgK3NFmKAA-LoYA6NEjB43B6gBBhIApBLtB7C1L2C5KvQAiHAnD4CGGOBBFjD7MCJaNTAnRASAWOFKtKoqBEKcOVAlRAUAcNDJLnBADJAMAhBQsEkCtGAQiGrK2BwB3BA-BA2CvBHnBrChKCFBNAdgClB1BA4BA0CwBJoBxCiKiQClB9iC4rBUAYNDJrN32BCJaNTA7NASAWOFKxL6uBAKPAnEAWABJvL5uBCJaNTA7NASAWOFK5GqbAKPCqHciI-FBwEA0BJa0BoGoP6HpLAtKCcsLtFLO6IkIB2KAyDdyD4DoPlR2KYOhBA9QAcAQPPLqGrFyJpM7B5HelEBnDAnFwD3I9ChEEDBFAHWJTA_QAtKCb0jBqvBNNgJlIB3KAtDbvD6DvPjRvKONnBA7QAaAOQRMwGwFwJoM9B4HgBqEBkDAqFuD2I7CiEDIAIcMVA9QAiXKO4T6X2JkFB6DAiDkGqFoKkD9FAoHA4JjFB3DAhDiGpFiKlD3FAQ-M5XBMAINIx2BsqBUQtBAhLAkBABLAFLJv2BrqBSPrBA_KAMoRidkGuDBoCA6BuEuCrDAiEAmGrDBpCA5BwEtCxDAOkexd2JiFB4DAiDoGsFoKmD5FAoHA4JjFB3DAhDiGpFiKlD3FAMsFoFoGqDBqCA6ByEwCrDAiEAmGtDBnCA5BwEtCxDAkHDwM2IxjBkHD7K0BsNoNCtB80BkXYNDJvBnGCJaNTArOASABJ7BrHCJaNTAnMASAWOFK9BsHAKTAnOASAWOFKxBoGEKcOVAtOAIAMGBE9BuHAKgBOVApMAUAYNDJ7BtHAJRAtOAoNF9KW6F-J5B9O6NEiB4kB8fcOVApRAUAYNDJrKnqBCJaNTAnRASAWOFKlD8MEGOCLFuE3CjHAqOABiIAoBNwB9C2L0C6K1QAgHAtDzCIDQCBGNoBQ-HlX4CwBJoBtCiKEGBOAe-BmBzBA2BAyCvBHnBvChKGnB4BvB5BAgOEtBoSqOWOFKNwBcsDsG-DxFiCwE2BkEwCB8BAsByCyBrCA-CA-DlCP3BDVCVvBAjRMSAWQFKBGgB-DsIiGkNsDhIA0KAkM5FB7EATHnBW5CiE9DiFvC3DtB2DtB-DlCLxBHbCJaNTAjRAMcxOiF0CBiCA2C8GwDhFAoEAkFvCBjCAzCiHzD7EAgOEMknBwfkFzCBhCA1C-GvD_EAmEAiFwCBkCA0CkH0D9EAsBsGxOBXLvBarDqG9DzFhCuE1BiEvCB7BArB0CxBtCAgDAgEmCR4BFWEWxBAlRLUAYPDJBFe9DqIhGiNrD_HAuKAiM4FB8EASJsBY6CkE-DkFwC5DuBgEyB4DiCNyBJcAKgBOVAhRA2LEO8IidWOBKxBkNAYxBAlQAwBALX_EjNCJeNTAjMAOsYAWOBKtBkNAY1BAlQAwBALXnFjNCJeNTA7LA5LDlLrE1jB5LEN4FmdSORO9LiNUUlBAxMAwBAPZnIhNKVrBAnQAM4UAZc5LiNMUpBAxMAwBALZ_HhNKVrBArQA5LEMghB4rBXb3LhNKTrBArMAuBAJalIiNMWtBAtQAMgYAXb7LhNSTjBAvMAuBARalIiNMWtBAtQAsGCN4FmdSORO9LiNUUlBAlNAwBAPZjIhNKVrBA_QAsGCNghB4rBQPLL_LhNSTjBA_MAuBAJalIiNMWtBApRAmSDpIAA2FCOsIkdHYxBkNAYxBAlRAYAULDLrFlNCJeLTA3MAmKCkB0qB4gBlCVYLHR_E5IKVrBG2BInBAiCA7BLmCLqDrCLtBjE1QCJaNTAnRASAWOFK1H4eEKcOVApRAUAYNDJP_BCHMBJGgEqD5GAkNITopBqsBgK5CwF7EBjDAhBDRa3D-H9FiMrDjHA6JAiMmGB-EASJsBcwD8H2FkMoDlHAPgCrV4KgFhB-DEMBWAmDmIiEzGAmFAyIxC-EtEBzCAtDgIlE1GAiB0LmJzDrBOBBJ1BzDBFAVrBA3DAiBAHUnBuDACGGDAGAKFBDXnDCJaNTAvDASAWOFKxCmKEKcOVA5HAgDAwD3BBtBOrJOOAHJLzBAJRApBAcAsBWFOBEAOeSbA9MC7B0NP2L2EB-DAaFOFMEKcOVApQAUAYNDJBDGjB0CpB9BA8BAoCmBBeAgB-DmB_DWrCMyFgB2HiEBwDAeFQoB4E4NwFpKA0JAkL_EBlEAPHjBGVrBA3PASAWOFKBQIgB6BmB3BAiCAqCxBBdAlB0EvB5DTsHnBgJ1DBvDA_EyO_FzLAuMENwhB4rBUPLLjM5NSTjBArMAuBANalI6NMWtBAxQANkXAUNLNnM5NSTjBAvMAuBANatI6NMWtBAxQA5NEzCkMzM-LgFBkEAcFONkBEKcOVApRAUAYNDJDLGfkCpBhCAgCAkDwBBgBAoByFqCnG-BqF0BiGoDjBiCWoBBuBAoCwCuD1CyBwCwBhEoBUGLI2DiC-D0DBoCAsDkHwF0MkD9HAgKAkMlFBpEAPHfDXCJeNTAjRAqBABYFIIkBmCwB_BA-BA2CvBHdKxBgEhCpFxBkG5B4GtChCvBkC9BB_BAzD7D_CiDzC_ErBKBAHJD4D5B0DnDBnCAzDmHzFyMhD3HAUkJwZxBgBgBaNkBBOAiBbUmBa7BAuCArBfiBZHjBCHBNAVVTIN8BPpBAuHEN0M6S2FgDBmCA6B8DmDoG8BlDAkEAgGhDBnCA3C2H_DrFAOiRpZNY1F8OEKgBOVA9OAYAYNLL_J7OKVrBAvKA5MCfoHAOQJM5b0hBMMXAnKAOAHJPjCCJaNTArNASAWOFK5CyKEKcOVAhuBAUAcNDJ7B1HPbjc5hBKTnBAnSA5PCf4LAZc9d0hBMMXAzNAOAHJPjCCJaNTArNASAWOFK5CyKEKcOVAxxBAUAYNDJ7BzHGXHFre5hBSTjBAjSA1NEuB81B-PPlCbtDuBjFyO1FjLAuKAyLoFNkFAsBNyB5EkUkBmFgPkGlLA0JA4LnFBtEAPHjBTpCCJaNTAnRASAWOFKN0BFUAe6BqBnBA6BA2CxBLpBvBjGALZI4E6BhFA8HA0I_EBrEAjBDRQ7UnCVqDEkB-BsBzBA6BAyCrBPlBfnDXvDCnBgCrB9BA8BAwCuBRoB5PEyBs7BwPP3BLvBGVHnByBjFmP1FzLA6KAiMiFBkFA8BIeFK5EiUkBmF4PmG5LAkKAoMlFBxEAPHjBPnCCJaNTAnRASAWOFKN0BIoBuC0B7BAuCAuDzBLnBzB3GAFQBJEwCiBoGmBhDAkIA8I9EBrEAhBDPU6UnDJgBM2BB0BAkBuCsBjCAqCAiDtBTjBOjBPjCS5CBZAlB0CpBlCAsCAkDuBVoBvNCOAASONO1mBoqBUUlBAhRAYAUNLNzmBnqBKTnBAjRAiGA6PCjCod8IZA1dAUAYNDJ3BrHCJaNTA_xBASAWOFK9ByHIUVKkCiB8BuCN8BVyCIKXA7FAqBABY5B6GEKcOVA9FAYABKhBgE0B2G8OuHpLA0JA8K3FZpFAVrBD7QdHAeAHWKoDvDAiCBqCnCTrCjBxEAJRAtPAsBABX3B5GCJaNTArPAOAHJTxCaxD_C5BiJC3BomByZaNTAnGASABJnDrNDVAhBkCZhCCRAsBABX7BtHCJaNTAvFAyIA6IuCBsDAQJgBtEwRAKTA7DASAWOFKtB2FEKcOVAhEAIAMGBE5B-GAKgBOVAtQAUAYNDJ3B9GAJRApGAUAYNDJrB1F2NEkBk3B6gBB_HApBLvB7C1LyC5KvQAuHA7CgDGGOBDHrDjOCJaNTAnRASAWOFKtN42BEKcOVApRAUAYNDJjDjNBBABFAIAdOoE0ChHASqGrLBMAgB6BkBvBA-BAyCvBLnBrChKCFBNAdgClB1BA8BAwCwBNoBtCiKwNClC40B2QPzCnBhEyB1EqO5FrKAiKAiMmFBoEAaFOEiBRoCIYtBAlRAsBABTAVKpBBRAnBgCrB9BAgCA8CuBVoBlBiEJsBMwBBuBAiBiCoB3BA-BArCfWHLAGAXIzH4EKKBGAIVKpQ-HUMXA7UASAWOFK5BqHEKcOVApsBAUAYNDJ3BxHCNbN_O5HOLVAsFFsG7EPtD4ICiClhBwIKvBPdW7C2IvDrGAmGAuHmDB0CFaNwBEKcOVA1JAoBABPBXGdkBhBpBAoBAsBcNcEKR6BMoBBYBKAuBjCAeAjBNSHTAOALIjEyCKKBGAIVKhJkEIECILArLAqBABYlBkEAKgBOVAtZAsBABXjBpEGTXJnGnDKHNDsCT0C9CB3BDZ4ID6LkCwR5PCnCsgC4rBYNDJ7BxHCPbNvQ_HOLZA8FB8G5EHvDA7BP5BGhBWpCHTyB1EqP7FzKAiLA-M8FZ6EIiCJoBIYtBApRAoBABTATKrBBLErB0CvBxCAwCAwDyBVkBc6BRqCQ2BBqCAiB2CyBrCAeAuCRjBNOHTAOALIzH2EKKBEAMZIxR-HMEGILArXASAWOFK5BsHEKcOVAlvBA2YH7LAAmJwRAkJ0eAACjBiJkkBzDgBaI2BUmBIbAqCA7BpBOJiBFPIzFoCaMRUgCsC4GsC1DA0DAhEtBMD0BT0BJdA0CA9BkBcWlBLxFlCQHBHALXRyChC2G5BrDA3QEcwIgnBBYdoDEKcOVApaAsBABXbnDCJaNTAnHAOAHJ7DjQCJaNTA3HASAaOFKhEkQAKPAjHAtBg1B4EpBA5HAUAYNDJ_EtUCJaNTA3HAqBABYlD0MEIOCHFjE5COLLDDAjDuDCGOBDHjD3MCJaNTA7HASAWOFKhFuUEKcOVAhIAkBANPtDvDEFQAFGhFwD2NCzB0akJEHNApYAUAYNDJ3BrHCJaNTAvvBAqBABY9B0HEKZUhIoEgN6GhFoDgE2CkEuEBiCAyC7DA-BA-C3BHrBT1CCJaNTAvRASAWOFKZkDgCmF4PsGhLA0JAwL1FB3EATHrBarDqFzFnFnDiExCzJ9ErF5CpIC3BCAWOFKhBsEEQZOxF8CoH4D1C0BkE0CRiCFSAWiBWbAiBAuBdHVLrBCJaNTA7JASAWOFKN0BkBqDoJ2DhHAkGAgH_CBnDANHnBO9BmC7C_BvBmCzB_DlCWNiCnBrBZKDIHNA9KAUAYNDJfjECJaNTA7bA5PC0BgekJEHJA1aAUAYNDJ3BrHCJeNTA_xBASAWOFK9B0HAOdOhKmF8MyGxE0CwE4CsEsEB-BAqByCsBrCAuCAyD3BDrBX1CCJaNTArRASAaOFKZkDgCmFsQsGxLAoKAgM1FB5EARHrBarDyF1FvFhDyG5D7NzG5NCqBglB8fcOVApRAUAYNDJzH5eCJaNTAnRASAWOFKJaAOXLiClBqFdvDAuGAuI4DB-DAQJoB1F0WEKcOVApRAUAYNDJ_EpUCJBPA_BpDAoEAZ8ChFoU5NFjMAAwHoWA5NFjMAAvMmYA5NFjMAAxM8YA5NFjMAAqJ6RAoNCPGAWOFKxBoGEKcOVAtvBAsBABXzBnGCJaNTArvBAiGAnKDxJAApIDhMkDuZ4ID6LkDuZ8NCuBolB8fcOVApRAUAYNDJzH5eCJaNTAnRASAWOFKJaAOXJ6C1BrEJODHHzChLCJaNTAnRASAWOFK1KqrBEKcOVApRAUAYNDJ_EpUCJBPA_BtDAkEAZ8ChFoU8EDtKkDuZACZ6hB4jBBMAINIpJ0GUQpBA1SAkBARPtGzGEDBFARrBA3MAiBALSrCmDKKLJ7DlDWRjBAzMAACM2JmjBiF0CBiCA2CgHwDhFAoEAgFvCBjCAzC-GzD7EAAFwMUAwMpLAAEOiN6iB2H-DBgDAwC8EoEoIwC5EAgGA4H9DB_CAxC2EnEmItC3EAM0DqF4D-BBqBAiByCsBjCAuCAyD7BBrBAhB4CrBhCA6NCXkOADU_G-eBEAWxBA9SAoBABVJxPCFYABG9HyPMWpBA9SD0BAPZjW5eOTrBAvTAnTCrBwMABWvF8eBEAWxBAtQAsBABVFzPAFUAFGhI0PEWxBA1OAsBABVRzPEHUCBG9H0PMWpBAlQDwBAPZvU3eKVrBA3QAuBABWTsNCIOADH_GrNKVrBA_PAgOCrBKAOOROpRkPIGDG7JiPCEBGAStBA5SAsBAFRhD3FINRO5F4FUSpBA1SAcAQNPNnRhPGFFF9JjPEDBFARvBAzSAmBAHS_C-FAGOADF7F9FORrBAzSAtNCgB6BtMJY1BgHIYlBAsGAgGwBRoCBMzHsfBEAW1BAxSAoBABVDtQCFYCFG1HsQMWpBAxSD0BAPZvXhgByD1EiH5EuMpCjLAXAtNF2MAAwHgWAtNF2MAAxMyYAmQCxCskC4rBXbvTzVCLRAxKAUAYNDJflECJaNTAvNAOAHJL3BAJRAxNAUAYNDJfjECJaNTAvNASABJvB_FCJaNTAnRASAWOFKxBgGAKTAvNASAWOFKhBkEEKcOVAxNAYABKN4BIKXAzNASAWOFKlBmEAKgBOVAxKAUABMzI0VDIAUtBApSAkBAJV1C3NEHQAFI1J4NMWtBAhSAuLClBAAWOFKhCkIAKZU5T4MIECILAzOASAWOFK9B8HEKcOVAlmBAUAYNDJ_BjICPXN3U3MGDEHNAtRAsBABX_B7HCJaNTA3nBA7NES8OX2LgGBiFAUJwB1E8SwB-FsPoHpLAkKA4L9FBhFAtBHXzE7SuB_FqPlHnLASsE-IgDgCR0B9EkUEKBUAoB-BuB7BAmCA-C_BLzB_EjUCHBRAnBkCxB9BA5PESkSXmMgGBiFAUJwB1E8SsB-FgQoH5LA4KAwMhGBjFATHrBzE7SuB9FiQnH7LAOgF-I4DgCR0B9EkUM0B2CgC3CAyCA2D_BLzB_EjUKzB4C_B1CAnKgB1LB-IBiLBlKBwIB6KB0HBpLB4KB5KB4HB9KBpIBxJB7KB0LB7MBsKBgMB5LBjJBhJByLBwLB3IBiKBoIBvLB6JB8IBrJBgLB5HByFB6FB7FB9FB-FBlGBmGBnGBoGBtGBuGBvGBwGBxGBzGB7GB8GB9GB-GB_GBhHBmHBnHBoHBpHBrHBgIB8HBhIB2HBoMBpJBsHB7HBkIBsIByIBgJBnJBwJByJB3JB4JB5JB8JBhKBmKB2KB_KBqLBsLB3LBjMBzMB0MB1MB2MB6MB-HB9HB_HB3HiBpMB_IBnIB2LBrIB5MBiIBuLBuIBqIByKBsJB7JBqMBrLB9JBtIB-KBrMBsMBvHBtMB3KB8KBmIBuMBzKBtJBxKBwKB9LBhLB3FB0FB1FB5FB2FB4FBzFB8FBiGB_FBgGBhGBsGBpGBqGBrGBjGByGB4GB1GB2GB6GB3GBgKB5GBlHBiHBjHBkHBqHBgHBoJBzHBtHBuHB6HBxHB1HByHBlIB2IBzIB0IB1IB2JBzJB0JB1JB9IBkKBrKBnKBoKB1KBpKBvIB0KBnMBkMBlMBmMB3MB4LB4MBCBrCBBBoCBDBsCBFBvCBHByCBIBzCBGBxCBKB1CBLB2CBPB7CDOB6CBRB9CBNB5CBVBgDBUB_CBWBhDBuEBvEBZBkDBYBjDBeBqDBcBoDCmDBdBpDBbBxICnDBgBBsDBwEBxECjBBvDByEBzEBkBBwDCxDBlBByDBnBB1DB0EB1EBoBB2DCQB8CBrBB7DC4DBqBB6DB0GBqKBtBB_DB2EB3EBuBBgEBwBBiEBzBBlEByBBkEBxBBjEB4EB5EB2BBoEB1BBnEB9BBpFB6BBtEB4BBrEB8BBoFB5BBsEB7BBnFB_BBrFBhCBtFBiCBkCBvFBmCBxFBlCBwF10H7IB6IEmLBnLBoLCkLBlLBjLEjIE5IM_JBtLGuJBvJyDkG2D_LwH-J6XiBtBpBiBhCtDiBqC7EiBjDpBiBkDpBiBlDpBiBvDpBiBzDnBiBhGtDiBhHjBiBpHpBiBzHpBiB2HpBnBtBpBnBhCtDnBqC7EnBjDpBnBkDpBnBlDpBnBvDpBnBzDnBnBhGtDnBhHjBnBpHpBnBzHpBnB2HpBrByBhBrB3B1CsBwB7CsB3BpCsBrCFsBsCFsB0CxDsB2C5CsB3C5CsB4CUsB5ClFsB2DzBsB3DzBsB5DzBtBiBRtBnBRtB2DftB3DftB4DvBtB5DfuBwB7CuB3BpCuBrCFuBsCFuB0CxDuB2C5CuB3C5CuB4CUuB5ClFuB2DzBuB3DzBuB5DzBvBtBhEvBhCpFvBiCFvBjC7BvBkCFvBlCFvBmCFvBnC7BvBrCHvBsCJvBuCFvBvC7BvBwCFvBxC7BvByCFvBzCFvBhDlBvBjDhEvBkDhEvBlDhEvBnDlBvBtDhBvBuDhBvBvDhEvBwDhBvBxDlBvByDhBvBzD1CvB1DzBvB2DlCvB3DlCvB5DlCvB6DzBvBhGpFvBpGFvBzG7BvB2G7BvBhHxEvBpHhEvBzHhEvB2HhEvB6HzBvB8HzBxBxBHxByBIyBxBLzBxBP0BxBvD0B3B1D1BxBH2BxBJ3BsB1C3BuB1C3BvB5F4BxBN5BxBNhCiBtDhCnBtDhCtBFhCvBShChCOhCjCpBhCnCpBhCvCpBhCxCpBhCzCzBhC0C1DhC2ClFhC3ClFhC5C9DhCjDFhCkDFhClDFhCmDPhCvDFhCzDJhC0DPhC1DhBhC2DlDhC3DlDhC4DIhC5DlDhChGOhCzGpBhC2GpBhCpHFhCzHFhC2HFhC6HhBhC8HhBiCsBFiCuBFiChClBiC2C1BiC3C1BiC4CjCiC5CzCiCzDHiC2DRiC3DRiC5DRiChGlBjChCXjC4CfjC5CfjC2DRjC3DRjC5DRjChGXkCsBFkCuBFkChClBkC2C1BkC3C1BkC4CjCkC5CzCkCzDHkC2DRkC3DRkC5DRkChGlBlChCalCqCIlChGamCtBpCmCvB9DmChC5CmCqCFmChDnCmCjDpCmCkDpCmClDpCmCmDRmCnDnCmCtDpCmCuDpCmCvDpCmCwDpCmCxDnCmCyDpCmCzD5BmC0DRmC1DlBmC2DzBmC3DzBmC4DzBmC5DzBmC6DzBmChG5CmChHnCmCpHpCmCzHpCmC2HpCmC6HlBmC8HlBnChCXnC4CfnC5CfnC2DRnC3DRnC5DRnChGXqCsBFqCuBFqCvBVqChChBqCiCFqCkCFqClCFqCmCFqCuCFqCwCFqChGhBqCpGFrCsBGrCuBGrCvBGrChCIrCjCxBrCnCxBrCvCxBrCxCxBrCzCzBrChGIrCzGxBrC2GxBsCsBGsCuBGsCvBGsC_BhBsChCQsCjCHsCnCHsCvCHsCxCHsC0CvFsC5CpCsCmDdsC0DdsChGQsCzGHsC2GHvChCXvC4CfvC5CfvC2DRvC3DRvC5DRvChGXwCsBPwCuBPwCvBxEwChCpCwCqCpEwC2ChBwC3ChBwC4CzBwC5CzBwChGpCxC_BiBxChCXxC4CfxC5ChBxC2DRxC3DRxC5DRxChGXyCvBGyC2CNyC3CNyC5CjCzC0CFzC2CjBzC3CjBzC4C7BzC5C3BzC2DRzC3DRzC5DR0CsBxC0CtB1E0CuBxC0CvBH0C_BmC0ChC9D0CjCd0CnCd0CvCd0CxCd0ChDxE0CjD1E0CkD1E0ClD1E0CmDhB0CnDxE0CtD7B0CuD7B0CvD1E0CwD7B0CxDxE0CyD7B0CzD3E0C0DhB0C1DlB0C2D7B0C3D7B0C4DH0C5D7B0C6DlC0ChG9D0CzGd0C2Gd0ChH5D0CpH1E0CzH1E0C2H1E0C6HlB0C8HlB1CsBF1CuBF1CvBV1ChChB1CiCF1CkCF1ClCF1CmCF1CuCF1CwCF1ChGhB1CpGF2CsBpC2CtBpD2CuBpC2CvBpE2ChClF2CjCnB2CnCnB2CqC1C2CvCnB2CxCnB2CzCjB2ChDnC2CjDpD2CkDpD2ClDpD2CmDnB2CnDnC2CtDzB2CuDzB2CvDpD2CwDzB2CxDnC2CyDzB2CzD_C2C0DnB2C1DT2C2Df2C3Df2C4DzB2C5Df2C6DhB2ChGlF2CzGnB2C2GnB2ChHlC2CpHpD2CzHpD2C2HpD2C6HT2C8HT3CsBpC3CtBpD3CuBpC3CvBpE3ChClF3CjCnB3CnCnB3CqC1C3CvCnB3CxCnB3CzCjB3ChDnC3CjDpD3CkDpD3ClDpD3CmDnB3CnDnC3CtDzB3CuDzB3CvDpD3CwDzB3CxDnC3CyDzB3CzD_C3C0DnB3C1DT3C2Df3C3Df3C4DzB3C5Df3C6DhB3ChGlF3CzGnB3C2GnB3ChHlC3CpHpD3CzHpD3C2HpD3C6HT3C8HT4CtBhB4CjClB4CnClB4CqCR4CvClB4CxClB4CzC7B4ChDhB4CjDhB4CkDhB4ClDhB4CmDhB4CnDhB4CvDhB4CxDhB4CzDhB4C0DhB4C1DhB4C2DpD4C3DpD4C5DpD4CzGlB4C2GlB4CpHhB4CzHhB4C2HhB4C6HhB4C8HhB5CsBlF5CtBhE5CuBlF5CvBpE5ChC1E5CiCH5CjC1B5CkCH5ClCH5CmCH5CnC1B5CqCpE5CuCH5CvC1B5CwCH5CxC1B5CyCP5CzChC5ChDxD5CjDhE5CkDhE5ClDhE5CmDlC5CnDxD5CtDpC5CuDpC5CvDhE5CwDpC5CxDxD5CyDpC5C0DlC5C1D1C5C2DnD5C3DnD5C4DzB5C5DnD5C6DzB5ChG1E5CpGH5CzG1B5C2G1B5CpHhE5CzHhE5C2HhE5C6H1C5C8H1CiDsBFiDuBFiD2DRiD3DRiD4DhBiD5DRjDmDPjD0DPjD2DxBjD3DxBjD4DhBjD5DxBlDiBTlDnBTlDmDFlD0DFlD2DhBlD3DhBlD5DhBlDhHNmDhDFmDnDFmDxDFnD2DFnD3DFnD5DFoDsBFoDuBFoD2DRoD3DRoD4DhBoD5DRpDqDRrDtBzBrDhDzBrDjDzBrDkDzBrDlDzBrDmDfrDnDzBrDvDzBrDxDzBrDzDzBrD0DfrDpHzBrDzHzBrD2HzBtDsBFtDuBFtD2DRtD3DRtD4DhBtD5DRuDsBFuDuBFuD2DRuD3DRuD4DhBuD5DRvDiBRvDnBRvD2DfvD3DfvD4DvBvD5DfwDsBFwDuBFwD2DRwD3DRwD4DhBwD5DRxD2DFxD3DFxD5DFyDtBPyDhDdyDjDPyDkDPyDlDPyDnDdyDvDPyDxDdyD2DGyD3DGyD5DGyDhHLyDpHPyDzHPyD2HPzDiBjBzDnBjBzDzDJzD2DzBzD3DzBzD4DhBzD5DzB2DsBzB2DtBnB2DuBzB2DvBlC2DhDzB2DjDnB2DkDnB2DlDnB2DnDzB2DvDnB2DxDzB2DzDlB2D2DG2D3DG2D5DG2DhHhB2DpHnB2DzHnB2D2HnB3DsBzB3DtBnB3DuBzB3DvBlC3DhDzB3DjDnB3DkDnB3DlDnB3DnDzB3DvDnB3DxDzB3DzDlB3D2DG3D3DG3D5DG3DhHhB3DpHnB3DzHnB3D2HnB4DtBxB4DjDxB4DkDxB4DlDxB4DvDxB4DpHxB4DzHxB4D2HxB5DsBzB5DtBnB5DuBzB5DvBlC5DhDzB5DjDnB5DkDnB5DlDnB5DnDzB5DvDnB5DxDzB5DzDlB5D2DG5D3DG5D5DG5DhHhB5DpHnB5DzHnB5D2HnB6DvBiBhGiBtDhGnBtDhGtBFhGvBShGhCOhGjCpBhGnCpBhGvCpBhGxCpBhGzCzBhG0C1DhG2ClFhG3ClFhG5C9DhGjDFhGkDFhGlDFhGmDPhGvDFhGzDJhG0DPhG1DhBhG2DlDhG3DlDhG4DIhG5DlDhGhGOhGzGpBhG2GpBhGpHFhGzHFhG2HFhG6HhBhG8HhBzGhCXzG4CfzG5CfzG2DRzG3DRzG5DRzGhGX2GhCX2G4Cf2G5Cf2G2DR2G3DR2G5DR2GhGX6GsBF6GuBF6GvBV6GhChB6GiCF6GkCF6GlCF6GmCF6GuCF6GwCF6GhGhB6GpGF8GsBF8GuBF8GvBV8GhChB8GiCF8GkCF8GlCF8GmCF8GuCF8GwCF8GhGhB8GpGFhHsBFhHuBFhH2DRhH3DRhH4DhBhH5DRpHiBTpHnBTpHmDFpH0DFpH2DhBpH3DhBpH5DhBpHhHNzHiBRzHnBRzH2DfzH3DfzH4DvBzH5Df2HiBR2HnBR2H2Df2H3Df2H4DvB2H5Df8MvKiM8LlJiJzLxL4IjKofvM8VlQ","b5":"9M1QEa0zBAHS3DoHCGPAzbASABFzDnHCRnBA3JASASMFKlXwqBISlBA5LAkBAJRpXvqBFFAPnBA7JAMuf-MMFJA1WAIAMGDCzL0WCEGADDvLzW1QFAAAtCwH-L1QFAAAzDuF-L1QFAAA5DmYAyQCrB0ZPiMmDyG6FB6DBmTA6F0O-GhMAgMAwO7GB1FBPAJWLPAvJHmBABUBeAoD-HgEvGAuGAiI_DBnDB7TAnDkI_DxGAwGAgIgEBoDBcAUpBAxJHoBABTBNA3DyG3F-LjD7HAyQFEAAqC6Y-LyQFEAAwCgH-LyQFEAA7Eya-LyQFEAA-EiV-LgREOgJABUBwqBAUpBAtZA0LA8NzGBvFBvTAvF6NzGzLArZAO4KmFRAtOCgGAkHiEFuDBoSAwDmHiEjGAnOAOABHB7gBgRFJAAiF8a6LxSDSAAjQCkBg7BymBnBAnkBAOABHBvNAHRA9XAoBABTB9DATnBA7XAOABHB1NAHRApkBAoBABTB9DATnBAvvBAmBABUBwqBAUpBAxvBAoBABTB9DjQFMAAwCmH-LjQFMAA-EoV-LjQFMAAzD4F-LrSCvBs0B4rBpBAxJAoBABTBjrBC5DuDtEqJnCjJCmBABUB8DAUpBA4FA0DyCF-CAIDCjeoeGEKABFFheATnBAvJAmBABUBwqBAUpBAhKAkBANNtd1dIDMABGB4PAIIKFCIABIB6MjQCgCg7BymBnBAnkBAOABHBvNAHRA9XAoBABTB9DATnBA7XAOABHB1NAHRApkBAoBABTB9DATnBAvTAKAHD6FzCBpCApB4CpBpCAYApBEJAgBAJPV_BBDANfF-CLrCA6DA2F4BfiCKYBWAgDtF0CMKTArSAmBABUBwqBAUpBAxvBAoBABTB9DxSEaw1B4rB8NxGBxFBvTAxF6NxG3LAnZAmBABUB-TAIPAvEAmBABUB2CAUpBAxEAQABIBkSAUpBApZAa1N3MAuDmHkEjGAnOAOABHBpNAHRAxKAoBABTB1CATnBAvKAOABHBjPAHRApOCgGAoHiEFuD3QCvBwVPuO-GB2FBwTA2FwO-G9LA8HAgMhD0GzFBxDB1BATnBAvJAmBABUB2BAkD6H-DzGAuGA-HhEBnDB3TAnDkIhE1GAwGA4H4DBmDB6FAIPAjNAmBABUB8DAUpBAtYAoBABTB3JAhGqO7GjMA3QFTAAtC0HiM3QFTAA7EyaiM3QFTAA-EiViMwRCkBoxB4rBpBAxJAoBABTBvqBATnBAvJAmBABUBwSAIPAnbAOABHBvSATnBAvJAmBABUBwqBAUpBAxJAoBABTBpSAHRApbAQABIBqSwRE8BgkC-jBBTB9CATnBA_EAOABHB7eATnBAvJAmBABUBwSAIPAnbAOABHBvSATnBAvJAmBABUB8eAIPA_EAmBABUB-CAUpBAhFAQABIB-GAUpBAxJAoBABTB9GAHRApbAQABIB-GAUpBAxJAoBABTB9GAHRAhFAMuRrLBIB2GAIPAnbAOABHB1GAHRApbAwRFXAA7EsbgMwHCMgJABUBwqBAUpBAxJAoBABTBvqBATnBAvJAwHFaAA-E8L-LwHFaAAzD1D-L8GFaTAmF8KAwHFaAApEgR-L7PCb8QPiO4GBwFB2EAUpBAxJAoBABTB3EAjD0H7DlGAoGA0H8DBkDBufAUpBAxJAoBABTBrfAzDuGxF2LhDzHA7PFfAA7EgiBgM9QCpBgJABUBwqBAUpBAxJAoBABTBrTADQBFE1c2TQMhBAtKAYAUPPHrYtRCFFFtatYEDBFAFSHPAzKAiBALOzVgUGMLJrIvFGDBFBhOATnBAvJAoPCSgJABUBwqBAUpBAxJAoBABTB1lBAHRAxjBAoBABTB9DATnBA3uBAoPFiBAAqCyP-LpPFiBAAjFkYA0QC0BwamFRAxjBAoBABTB9DATnBA3uBAmBABUBuNAEKEHDvJ1DGDPASALIrE0CKGBIAIRG9PkGIEBGByWAUpBAxJAoBABTB1RADMDJElWyIIERAUANHpExCMFBHAHPFrchLGDBFBvNrSCgBs0B4rBpBAxJAoBABTBvqBATnBA_JAiBALOjeqeGEKABFFheATnBAvJAmBABUBwqBAUpBAhKAkBANNhepeIDMABGBierSFmBAAqCoakMrSFmBAAwCwIkM-QES4ZRiMqD2GgGB-DBsSA8D4GgGkMqDhIAgIAoMpD4G_FB7DBrSA9D2G_FmMpD_HAO4GoFoIoEBwDB4SAwDmIsE3GAyGAmIrEBvDB3SAtDoIpE1GA-QFpBAAhF8d-L-QFpBAAzD2F-L1QEfoyBALQvO0SCGLArNAOABHBtSATnBAvJAmBABUBwqBAUpBAhcAwKA4M7GBxFAlE2H_F3GjBKBFHpP9SFHAPjBA3JANmeymBBHB_NAHRAlPA4FAkH-DBoDAqD-GgE7FAjPA1QFsBAAqCqY-L1QFsBAAwCyG-L7PC4BgYPiM-CyGoFBwDB2BAUpBApJAoBABTBrBAhDsI3DlHAsGAsHuDB6CA8B2D4CiHsC3G6ByHgCiJkD-F4EBsDAoF4NgGtLA8HAgM_C0GtFBxDBtBATnBArJAmBABUBqBAiD-H8D7GAiGA6GjDB7CA7BsDzCgHpC9G3B0ItC8IjD0FvEBlDArFiOrG_LA7PFvBAAqC0X-L7PFvBAAwC8F-L7PCxCk6BuGqLjG_JTWDVFsF1CB9CA7CiGtCzEAuCA_CMiBGFSVgCEIYKVBkBFhBA4BAwCgBRgBFSAoBqD0C3CmBCEPA-JW6LmGB2EB2BAUpBApJAoBABTBrBAhDsI3DlHAsGAsHuDB6CA8B2D4CiHsC3G6ByHgCiJkD-F4EBsDAoF4NgGtLA8HAgM_C0GtFBxDBtBATnBArJAmBABUBqBAiD-H8D7GAiGA6GjDB7CA7BsDzCgHpC9G3B0ItC8IjD0FvEBlD7PFvBAA7EuZ-L7PCYk7B4rBBTB_DATnBAjUAOABHBzlBATnBAvJAmBABUB0lBAIPAnTAmBABUBgEAUpBAt0BA7PCwBk7BwmBnBAjUAOABHBhMAHRA9KAoBABTBxCATnBA7KAOABHBnVATnBAvJAmBABUBoVAIPArLAmBABUByCAUpBAtLAQABIBiMAIPAnTAmBABUBgEAUpBAt0BAoBABTB_D7PF0BAAiF4Z6LvRCcgbPiMqDyGiGBgEBoeAUpBAxJAoBABTBzeAvDkIpExGA0GAkIqEBwDB0eAUpBAxJAoBABTBneA_DyGhGiMpD_HAvRF3BAA9EyagMvRF3BAAhFue-LvRF3BAAzDqG-LvRC1B0xB4rBpBAxJAoBABTBneAxFuMlHvKRKAHD-EpCBnCApB4CnBpCAYApBEJAgBAJPV_BBDANfF-CLrCA6DA2F4BfiCKYBYA6C9EwCMGTE2JaqLgHBqFBoeAUpBAxJAoBABTBzeAvDkIpExGA0GAkIqEBwDB0evRF3BAAgF8X-LvRF3BAApEgb-L6XCsBwXAHS7TwqBDIAOlBAhKAoBAFRtNneEFIAFGlMoeISlBAlJAoBAFRhNneEFIAFG5MoeISlBA1JAUAULDJjTvqBCRnBArJAiBAHS7M-eCGGADFrM9eCRnBA_IAlYF-BAA7EgiB-LiQCekaCBUB4RAIDC3VoYDIAQlBAlKAgBANPhP3REDQAFE9O4RMQhBApKAUAUNHJ7VnYCBBHB3RATnBArJAiQFgCAA7E-Z-LiQFgCAA_EuZ-L8OCgBsEABUBoEAONMtkBygBEECGHAnjBAmBABUB-DAUpBA1vBAoBABTBnEANLLvkBxgBCDEFJAtjBAoBABTB9DATnBAzvBA8OFjCAAqC6W-L8OFjCAAwCgF-L8OFjCAA-EiT-L3OEoB8nBqgBwM5FB1EBlVATnBAvJAmBABUB6BAEKCHDyF_C_JAiIAuLuEB-EAkFsNqFxLAxKAQABIB4BA2CyFkDnFAiEAqFhCT3BCRnBAnKKOAWKFIY8D0M6ExJAN4C1bkIkDB0CBgEAIPAzJAiGAqH3CBzCApCwFpCxEA2OFnCAAtC0FAqGDqCgNAACOiW6jBOONKtH4GMOlBAhIAYAQNLJ_I5GSLbArGA2OFnCAAzDwDA2OEjCh0BjIgBAJPV_BBDANfF-CLrCA6DA2F4BfiCKUBaAoD1G-CIEGGHAnBAmBABUB6BAEKCHDyF_C_JAiIAuLuEB-EAkFsNqFxLAxKAQABIB4BA2CyFkDnFAiEAqFhCT3BCRnBAnKKOAWMFKc6D0M4EtJAsKAwM5FB1EBpVANXLiDpB2D3CBpBApB4CnBpCAYApBENuT4MkIkDB0CBgEAIPAzJAiGAqH3CBzCApCwFpCxEAjJCWgM8iByI0DT6CAUpBA9EAoBAFTMvBsE7BlDAkDAwE8BNwBEUpBA5EAoBABRO7CuIzDrGA2OCwB4UPqMiFrBsEa6CBoEA2DdoDsBoEwMkFxJAoJA4M7EpB5DRvBARnBDrJLHAWAHODIHYS-BmG2C3EA2EAiG7CTrCSzCBpDA1DZrCUrCgG5C5EA8EAoG2CRgCFUEUpBBtJJoBABVLhBe_D2M_EvJA2OFuCAAqCmXA9JCYxDqrBAOlBAxHAcAVN9FvEEBQAFC5FwEUOdAxHAYAQNLJrJ1GOLfAzKAeAPMjJ2G2OFuCAAwCsFA2OFuCAA7E-YA2OFuCAA-EuTAsPEhB4pB4rBpBAxJAoBABTBvqBATnBAvJAmBABUBkCAEOEDDuErDzJA2HAuJwEnC2EuBoDB8DAgEpBkD4DsJ1QA8EAwGzBlCzBIDMABGBgORC3fByEA2E3BuCiBgCyEiC3DAqHA7C9D-B5CBtEAvE1BtC0CpE9HAoHAxCmEsPF0CAAjFsnBAsPE5B08BknBBTBxCATnBAjFAOABHBtiBATnBAvJAmBABUBkCAEOEDDuErDzJA2HAuJwEnC2EuBoDB8DAgEpBkD4DsJ1QA8EAwGzBlCzBIDMABGB-FAIPAjRAmBABUByCAUpBAlRAQABIB4DAUpBAxJAoBABTB3DAHRAlFAR2R3bByEA2E3BuCiBgCyEiC3DAqHA7C9D-B5CBtEAvE1BtC0CpE9HAoHAxCmEnGCMsGABUByeAUpBAxJAoBABTBxeATnBAvJA-OElBgjB2E8FiCxB6BMSlBDxIdoBFLRqC1D2LjEvIA2JA-L8EzBoES4BK-DBoDAmDV8BkBsEwMqFxJAsKA4M7FZ5EMjCB1FATnBAniBAOABHA3BNpBUpCwG7ChFAPqFuWiG7CTpCK1BB_BAHRAhXAQABIGwCHkBSqCmG-C3EA9OF4CAAiF-YD9OF4CAA-EoTA9OF4CAA8EuWAnPCvB91B-NFAB9NA3DmD1EqJxC7IAmBABUB4DAUpBAoFEoE-CB6CDICEBMBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUByeAUpBAxJAoBABTB9BADMDJE8EkDtJAkJAkKzFB9EBvH9OE-BgjB2E8FiCxB6BMSlBDxIdoBFLRiClD2JhE7GNKAHDyFvCBpCApB0CrBlCAkBAlBGJAgBAJPVhCBDANfF-CLrCAuEAuGwCB6CA-CtF2CMGTEqHUiJ0ErB0DS4BK-DBoDAmDV8BkBsEwMqFxJAsKA4M7FZ5EMjCB1FATnBAniBAOABHA3BNpBUpCwG7ChFAPqFuWiG7CTpCK1BB_BAHRAhXAQABIGwCHkBSqCmG-C3EAjPEpBwpB6fpBAxJAoBABTB9dA7N3dAyCArBCmBCBUJmEAKYKRB4LH4JkEB-EBmBAEKEHD6E_C3IAiIAiL6EnBqEWgCB6EAmFdiCkBmE0K-ElIAgJAlF9CIDMEBEB2BUA3RByCAwDLuCOoC-F-CzEAuEAiG9CTnCWtCBvDAnDVvCUpCoG7C1EA0EAgG8CRoCjPF-CAAtCqGAjPF-CAA7EoZAjPF-CAA-E4TAnPCiB0rBogBkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUBwqBAUpBAxJAoBABTB7NAFMBJG8EiDtJAnPC6B0rBogBkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUB2hBAIPA3FAmBABUByCAUpBA5FAQABIBwEAUpBAxJAoBABTBvEAHRAxQAoBABTBxCATnBAvQAOABHBhFAFMBJG8EiDtJAnPFiDAA7EwZgLpHEMkL6kBuEoCB4BA6BwEmCxDAwDAwEnCB3BA3ByEnCrDAMiG5kBBUByeAUpBAxJAoBABTBxeATnBAvJAnGF3CAA9EoPCnOFlDAArDoOAnGF3CAAzD9EA7HH3CkCA-E4MAmFsMAnGF3CAApE2PAjHEMsK6kBuEoCB4BA4BwEoCxDAwDAwEnCB3BA3BuEnCvDAT-S3xBBUB-DAU1BAgGAsFgDB-CBghBAUpBAxJAoBABTB9gBA9DiE5EmKtCrJAiHF6EAA7E6QAzOCnB0HABUBwqBAUpBAxJAoBABTB7XADQDFExTqMUMhBAxKAYAQNPJvOtJGHFDhRvUFHAPjBA_JAeALQvMsQGMLJzJ_FGHBBB_JATnBAvJA1GCMsHABUBwqBAUpBAxJAoBABTBvqBATnBAvJA1GFuDAAqC6O-L0LFuDAAjF2VA2HFuDgBA9DiBijB-KCuBopBkZBFALTFjN3DKBBHB1TATnBAvJAmBABUBiQAEKEHB_G_BGBLAWALK_C6CCEBGAMVGxLqDMEBGB2UAUpBAxJAoBABTB_QADMDJCtIuCICNAYANJpD7ClLCMgH6kBBUBgDAUpBAhcAoBABTB_CATnBA_bAnPCiB0rBogBkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUByeAUpBAxJAoBABTB9BAFMBJG8EiDtJAnPF0DAAqCwXAnPF0DAAwC4FAqPEU8UPuMiFnBsEekDB8DA-DhBgDoBqEwMkF5JA0JAwMjFpBnEgB1CBpEApEf1CmBrEqMhF3JAU0EmFsG8CZsCU6CBmDAoDT2CWsCqG8C3EAyEAqG7CXrCOlCB3DA5DRlCYrCsG7C5EAjPF3DAA9EkYCtECgBpR3KANfF-CLrCA6DA2F4BfiCKUBYAqDxG6CRIMGdApFAgBABJAHPF2FxCBrCANFFc9BhEAYApBEJAgBAJPV_BjPF3DAAhFicAjPF3DAAzD8DAuHD-E4L5kB1GD8DV2N1KCgB4lBkgB1CXcFHR7B3ECTrBI6BKnCAyBAXB6EFuGhEB5CBhSATnBAvJAmBABUByeAUpBAxJAoBABTB_DAFMBFEwEiFpJAxKF-DAAqCqUAxKF-DAAwCyCA1NC2B0RLqM4EB4DBUAUpBA9IAoBABTBLA1BwGvC5EA4EA8FsCB4BAsBqD4B6EiB3Ea6FeiIiC2F6DB-CAmE8L8E9JAgKAkM_EBhEBDATnBA3IAmBABUBIA6B-FsC7EAyEAyFnCB3BApBoD1B8EjB5EZoGhBkI_BgG3DB9CAlEmM7ErKA4NFhEAAqC8VA4NFhEAAwCkEA4NCwCwyBkFiJ1EjITWDVFwFxCBhDAXLXehC2F3B7DAqCA_CMiBGFSVgCEIYKVBoBDZAoCA4CqBBqBAqC3FyCCEPAyIOiK0EBsDBUAUpBA9IAoBABTBLA1BwGvC5EA4EA8FsCB4BAsBqD4B6EiB3Ea6FeiIiC2F6DB-CAmE8L8E9JAgKAkM_EBhEBDATnBA3IAmBABUBIA6B-FsC7EAyEAyFnCB3BApBoD1B8EjB5EZoGhBkI_BgG3DB9C4NFhEAA7E2XAiKCsB4jBmbnBAjLAOABHBjRAxCkEhCtEAtCAoBABTB9DATnBA7EB2IA6IqDBwEBmTAIPAjGAmBABUBsDAUpBAlGAQABIBmHAUpBAlJAoBABTBlHAHRAlLAoBABTBrDiKCkC4jBmbnBAjLAOABHB7EAHRA9KAoBABTBxCATnBA7KAOABHB9HAxCkEhCtEAtCAoBABTB9DATnBA7EB2IA6IqDBwEBgKAIPA3FAmBABUByCAUpBA5FAQABIB8EAIPAjGAmBABUBsDAUpBAlGAQABIBmHAUpBAlJAoBABTBlHAHRAlLAoBABTBrDiKFmEAAjFmXAAClByNulBmDU_BUSGqCW2BKfA2BA2CVnBbWRfMvDsBaMRO4B6BwF6BtDAkCAwDXlCVUFoCV8BLhBA0DAlC2BYShBLtDpBQHBHAHLJ6B1B6FzBjDAlPCiBgpB6fpBAxJAoBABTBxeATnBAvJAmBABUB-BAEKEHDqEjDrJAuIAiLgFB4EB8VAUpBAtJAoBABTBnUA9C0FnDpFAkFAkGuDB-CBiUnPFqEAA9EmYCnPFqEAAhFicAnPFqEAAzD-DA3QFTAAkFsXPjPGO4nBqrBQNLJrH1GKNjBA_HAWAOONKhJ4GUMdAtGApBwCvLpBAxJAoBABTB9dA7N3dAyCArBCmBCBUJmEAKYKRB4LH4JkEB-EBmBAEKEHD6E_C3IAiIAiL6EnBqEWgCB6EAmFdiCkBmE0K-ElIAgJAlF9CIDMEBEB2BUA3RByCAwDLuCOoC-F-CzEAuEAiG9CTnCWtCBvDAnDVvCUpCoG7C1EA0EAgG8CRoC9QFhBAAkFyYAzOFtDAAkFiWAoPFiBAAkF8VA1GFuDAAkFgLArSFmBAAkFmZAnPF0DAAkFsWA1QFsBAAkF4XAxKF-DAAkFgLA7PF0BAAlFoWAiKCmC4jBmbnBAjLAOABHBjRAxCkEhCtEAtCAoBABTB9DATnBArCASDNHsEnCB3CAVLXehC6F3B7DAmCA_CMiBGFSVgCEIYKVBoBDZAoCA4CoBBqBAoCnFuCACTE-ESiFuDBuDBmTAIPAjGAmBABUBsDAUpBAlGAQABIBmHAUpBAlJAoBABTBlHAHRAlLAoBABTBrDiHCTiF9MBUB-DAU1BAgGAsFgDB-CBghBAUpBAxJAoBABTB9gBA9DiE5EmKtCrJAACZ2jB-jBOONKlJ2GQMhBA1KAgBARLtJ1GIDBFANjBAvHAaATO3FwECEOADD7FvESNbAvHAACMqemmBBUB-CAUpBA9bAoBABTB9CATnBA7bAACWqY8jByI0DT4CAUpBA1EAoBAFTQvBwE7BlDAoDA0E8BNwBEUpBAxEAoBABRO5CuIzDrGAACMmM6kBuEoCB4BA4BwEoCxDAwDAwEnCB3BA3BuEnCvDAAF-EME-ErKEAEM6S6jBmIkEBgDAgDoIiEhGAgGAoIhEB_CA_CmIjE_FAMgDsDsEmCByBAyBqEmC_CAiDAmElCBxBAxBoElClDAAEO2nB6jBOOJK5G4GMOlBAlIAYAUNLJrH3GKNjBAzHAOwSASONKpH4GMOlBA1HAYAQNLJrH3GKNjBArHAADwC5TAADqCyBAADpCjNrvBACfqRlLFSVgCEIYKVBoBDZAoCA4CoBBoBAqC3F2COGBGAMlBAlFAUAVFAARHwG5CBnDAZLTehC2F3B7DAqCA_CMACiBL3KANfF-CLrCA6DA2F4BfiCKYBYAsDxG0CECIEBCQGdAlFAgBABJAHPFyFzCBpCANFFc9BhEAYApBEJAgBAJPV_BnPC9Bh1BjIgBAJPV_BBDANfF-CLrCA6DA2F4BfiCKYBWAqDxG8CIEGGHAvBAmBABUB-BAEKEHDqEjDrJAuIAiLgFB4EB8VAUpBAtJAoBABTBnUA9C0FnDpFAkFAkGuDB-CBiUAUpBAxJAoBABTB_eAHHBrBTyF1CBlCApB4CpBpCAYApBEnPFqEAAgFwVAnPFqEAApE0YAzUCsBgTAHSzPyeDIAOlBAxJAkBAJR9J1VEFIAFGhK2VISlBAxIAkBAJRpK3VEFIAFGlK4VISlBAtJBUAULHJzPveCRnBAzJAiBAHSjK6UCGGADF3J5UGRjBArJAzUFqFAA7EqeAwNClBoFtMBUB2DAUpBAFAwECkFkBoDiDtBiDECCKBArS-eDGAQpBAlKAoBAFR5LhXEDIBFG1LiXISlBAhKBUAULDJ7TnhByCpEmFlE6I3B_HAXAwNFsFAA7EqXG4MCgB0DABUBsEAQRKpcmUECGIHAvaAmBABUBoEAUpBAloBAoBABTBtEAPPJ3clUCBIHJAhcAoBABTBlEATnBAjpBA4MFuFAAqC6UA4MFuFAAwCgDA4MFuFAA-EiRA1QEa0zBAHS3DoHCGPAzbASABFzDnHCRnBA3JASASMFKlXwqBISlBA5LAkBAJRpXvqBFFAPnBA7JAMuf-MMFJA1WAIAMGDCzL0WCEGADDvLzW7ZExBgiDymBnBA7iBAOABHBvNAHRAxWAoBABTB9DATnBAvWAOABHB1NAHRA9iBAoBABTB9DATnBAnuBAmBABUBkHAIPAvZAGAHF_GrHKNfAnKASAOOJKpoByqBMOlBA5zBAoBABTB9DLymCnaIFJA9UAQABIF6WAGKAHDnV5W1QFyFAAwH2Y-L1QFyFAAvMua-L1QFyFAAxM-Z-L1QFyFAAqJmT-L1QFyFAAyMiX-L1QFyFAA-Lka-L8QGU49BoG-NnGvLA_ZAmBABUBwqBAUpBA1YAkMA4N9FB1FA1G_KzCSFVD4FvBkGnFB3DNyoByaBHBlNAHRAxNAwGAsHyDBkDAqDqH2DvGAvNAN4UphBsH-DBuDAuDuHiEvGAjOAOABHBrOAHRApOAyQCrB0ZPiMmDyG6FB6DBmTA6F0O-GhMAgMAwO7GB1FBPAJWLPAvJHmBABUBeAoD-HgEvGAuGAiI_DBnDB7TAnDkI_DxGAwGAgIgEBoDBcAUpBAxJHoBABTBNA3DyG3F-LjD7HAyQClCg8B8eWLPAvJHmBABUBeAoD-HgEvGAuGAiI_DBnDB7TAnDkI_DxGAwGAgIgEBoDBcAUpBAxJHoBABTBNApFyM1GzKPWDVFsF1CB9CAXLXehC6F3B7DAmCA_CMiBGFSViCEKcGRBoBDZAkEAZgCEIBOAmBuD2C_CoBACTEiJcyK2GB8EBmTA6F0O-GhMAgMAwO7GB1FBRgREOgJABUBwqBAUpBAtZA0LA8NzGBvFBvTAvF6NzGzLArZAO4KmFRAtOCgGAkHiEFuDBoSAwDmHiEjGAnOAOABHB7gBjQCkBg7BymBnBAnkBAOABHBvNAHRA9XAoBABTB9DATnBA7XAOABHB1NAHRApkBAoBABTB9DATnBAvvBAmBABUBwqBAUpBAxvBAoBABTB9DjQF-FAAwHgZ-LjQF-FAAvM4a-LjQF-FAAxMoa-LjQF-FAAqJwT-LxSEaw1B4rB8NxGBxFBvTAxF6NxG3LAnZAmBABUB-TAIPAvEAmBABUB2CAUpBAxEAQABIBkSAUpBApZAa1N3MAuDmHkEjGAnOAOABHBpNAHRAxKAoBABTB1CATnBAvKAOABHBjPAHRApOCgGAoHiEFuDzRC2CotB2EoGgDVyCIUlBDtJXoBDDRqBvE2MpFzJA2KAiN2GBwFB0EAIPA3HAmBABUBkCAUpBA5HAQABIBoDAIPA3HAmBABUBkCAUpBA5HAQABIB6EAwFkN0G5KA8JA4MrFlBzEBDANjBDvJTHAaAHSOyCmGgD_EAqFAuG1DB9CBjFAHRApYAsBALVnBlCKPjBAvWAOABHBnDAHRApUAsBALVrBlCKPjBArSAOABHB_EA9CwG1DtFAnPCe86BymBnBAjkBAOABHBvNAHRA5XAoBABTB9DATnBA3XAOABHBvSATnBAvJAmBABUBwqBAUpBAtvBAoBABTB9D3QCvBwVPuO-GB2FBwTA2FwO-G9LA8HAgMhD0GzFBxDB1BATnBAvJAmBABUB2BAkD6H-DzGAuGA-HhEBnDB3TAnDkIhE1GAwGA4H4DBmDB6FAIPAjNAmBABUB8DAUpBAtYAoBABTB3JAhGqO7GjMAwRCkBoxB4rBpBAxJAoBABTBvqBATnBAvJAmBABUBwSAIPAnbAOABHBvSATnBAvJAmBABUBwqBAUpBAxJAoBABTBpSAHRApbAQABIBqSwHCMgJABUBwqBAUpBAxJAoBABTBvqBATnBAvJAwHFoGAAwHyP-LwHFoGAAvMsR-LwHFoGAAxM8Q-LwHFoGAAqJkK-L7PCb8QPiO4GBwFB2EAUpBAxJAoBABTB3EAjD0H7DlGAoGA0H8DBkDBufAUpBAxJAoBABTBrfAzDuGxF2LhDzHA9QCpBgJABUBwqBAUpBAxJAoBABTBrTADQBFE1c2TQMhBAtKAYAUPPHrYtRCFFFtatYEDBFAFSHPAzKAiBALOzVgUGMLJrIvFGDBFBhOATnBAvJAoPCSgJABUBwqBAUpBAxJAoBABTB1lBAHRAxjBAoBABTB9DATnBA3uBAvTCqBs5B4rBdAxJAoBABTBvqBATnBAvJAmBABUBwfAGOCDF7OpMSNbA_BAaATO_OmMCGOBBFBrfATnBAvJAmBABUBwqBAUpBAxJAcAVNxRjOEBQAFCtRkOrSCgBs0B4rBpBAxJAoBABTBvqBATnBA_JAiBALOjeqeGEKABFFheATnBAvJAmBABUBwqBAUpBAhKAkBANNhepeIDMABGBierSFxGAA-L2bkM-QES4ZRiMqD2GgGB-DBsSA8D4GgGkMqDhIAgIAoMpD4G_FB7DBrSA9D2G_FmMpD_HAO4GoFoIoEBwDB4SAwDmIsE3GAyGAmIrEBvDB3SAtDoIpE1GAmZE4Bs_CymBnBAniBAOABHBvNAHRA9VAoBABTB9DATnBA7VAOABHB1NAHRApiBAoBABTB9DATnBAvtBAmBABUB6BAEKEHDyGjD7JAuGAyKoDmG8FB4DBiTA4DoG8F0KoDxGA8JA1GjDIDMEBEB8BAUpBAxtBAoBABTB9DO63BviB8HkEBqDBuTAqD6HmErGAqGA6HlEBpDBtTApD8HjEtGA-QFzGAAwH-Y-L-QFzGAAvM4a-L-QFzGAAxMoa-L-QFzGAAqJwT-LxSGrBg_BqrBPN_ExEGFNFoD9CB9DBrSA9D2G_FmMpD_HAqJAvGoCOEDH3DtDGHeDPEnG6BOEGQJItF8EIGLGmD8CBgEBsSA8D4GgGkMqD9HAoJA9GnCQDFI5DuDIIgBERFhGhCM_qB1dAFMAJE9Y2WIGHGiEiCzGAyGAiIrEBvDM5dtBAGKAHD7Y5WGHNBgE_BtGA4GAoIoEBwD-QFzGAA-Lsa-LqQETwwB6rB8M9GB1FAxF6M5GzKA3QAOABHB9RATnBAvJAmBABUByqBAUpBAhcANoElUsHiEBsDAuDqHkE_FA_OAOABHBvOAHRAhPAkQEbgoBosB4LpDwG_FB7DBxSA9EuK5G_IdOBBHB1FATnBAvJAmBABUB2FAIPC-IeuK6GB-EBySA8DwGgG8LqD1HAOhO3MAsD2HmEnGAmGA2HlEBrDBnTArD4HlEpGAoGA4HmEBsD1QEfoyBALQvO0SCGLArNAOABHBtSATnBAvJAmBABUBwqBAUpBAhcAwKA4M7GBxFAlE2H_F3GjBKBFHpP9SFHAPjBA3JANmeymBBHB_NAHRAlPA4FAkH-DBoDAqD-GgE7FAjPA7PC4BgYPiM-CyGoFBwDB2BAUpBApJAoBABTBrBAhDsI3DlHAsGAsHuDB6CA8B2D4CiHsC3G6ByHgCiJkD-F4EBsDAoF4NgGtLA8HAgM_C0GtFBxDBtBATnBArJAmBABUBqBAiD-H8D7GAiGA6GjDB7CA7BsDzCgHpC9G3B0ItC8IjD0FvEBlDArFiOrG_LA7PCYk7B4rBBTB_DATnBAjUAOABHBzlBATnBAvJAmBABUB0lBAIPAnTAmBABUBgEAUpBAt0BA_PEbwrBsiB4KlD8F1FB1DA1D-FzFyKhD7GAvPAOABHBxIATnBAvJAmBABUBwqBAUpBAxJAoBABTBvIAHRAtPANsEhUoHgEBsDAuDmHgE_FA3NAOABHBpOAHRA5NAvRCcgbPiMqDyGiGBgEBoeAUpBAxJAoBABTBzeAvDkIpExGA0GAkIqEBwDB0eAUpBAxJAoBABTBneA_DyGhGiMpD_HAvRFhHAAwHyZ-LvRFhHAAvMqb-LvRFhHAAxM6a-LvRFhHAAqJiU-LxQCY0aAHSrWwqBDGAQpBApKAoBAFRpQvhBEFIAFGpQwhBISlBA9JAUAULDJzWvqBGRjBArKA6XCsBwXAHS7TwqBDIAOlBAhKAoBAFRtNneEFIAFGlMoeISlBAlJAoBAFRhNneEFIAFG5MoeISlBA1JAUAULDJjTvqBCRnBArJAiBAHS7M-eCGGADFrM9eCRnBA_IAuQCsB0EAOOJK1V-UIGHGzV-UCEBGAOhBAlKAkBANN5P5PEDQAFExP6PMOlBAlKAUAQNHJzV_UCFFF1V7UEDBFANfA_JAiBALOzP6PCEOADD3P5PKNjBAjKAiQCekaCBUB4RAIDC3VoYDIAQlBAlKAgBANPhP3REDQAFE9O4RMQhBApKAUAUNHJ7VnYCBBHB3RATnBArJAiQFpHAAwHkY-L8OCgBsEABUBoEAONMtkBygBEECGHAnjBAmBABUB-DAUpBA1vBAoBABTBnEANLLvkBxgBCDEFJAtjBAoBABTB9DATnBAzvBA3OEoB8nBqgBwM5FB1EBlVATnBAvJAmBABUB6BAEKCHDyF_C_JAiIAuLuEB-EAkFsNqFxLAxKAQABIB4BA2CyFkDnFAiEAqFhCT3BCRnBAnKKOAWKFIY8D0M6ExJAN4C1bkIkDB0CBgEAIPAzJAiGAqH3CBzCApCwFpCxEA2OFsHAAwH4WA2OFsHAAvMyYAqGDwHgNAACOiW6jBOONKtH4GMOlBAhIAYAQNLJ_I5GSLbArGA2OFsHAAxMiYAtXGjCgQPuLiEB-EAiF0MgFxLAlLAQABIBoCA4C2FqDvFAmEA-FhCT1BGVjBEvJMmBEFSY4D4M2ElJAgGAkJvCtC_BMHNGwC-BsJ0C5FAgJAwMlFlBlEYhDB1FATnBAvhBAOABHA7BFhBIrCgH7CtFAoEA4FgCxB4BMSlBF9HpBkBFHR6BtD2LnEzIAuGA6J0CjC-BCEGEDDiChC2LzCrHAP8biTRAxWAQABIG2CDMOqCmG-CzEAyEAmG9CPpCCPHxCNmUvO8H-CB0CBsDAIPAzJAmGAmHrCBpCAjC4FrC1EA2OFsHAAqJqRArTG2BsnCUBHALfAzKAWAXMvFqDKGLFmKlE3MA2KAiNsFBkFAoE4IgG1H2CMELGyGsE-DmEBsCAwE4LyFxJA0JAsMzFBxEA5DuI1FrHzCKBJH5K1GhEvCMHNIkDkC1D8CIIgBCRDhH_BgBJPRyE9D3E5CCFFFsBZxCzBwGjERJO-qBgmBmF1CBnCArB4C5C9EnDMFNEsF-BwFyDBmCAkCqF0CnEAPkFjiB1HoDMGHG_GuE_C8BnG8DCGPDuFhC2F7DBtCAvC0G_C5FA2OFsHAAyMkVAwNCXkEgTNW9QyXMQlBAhIAkBANPlRxXFHANjBA3HAiBALQ7L0RCEOADD7LzRKPjBA3HAsPCiB0mB6N-EgBrDemDe6DarCAuFArDvCGHeDPEjF2BeMNOgCuCwIiDpFA8CAwEZhDZwDhBsEf9CAwCAwDoB5BmBYQhBJ5F7BgBLPNuCpC2H7C3EA7LClCkU0YBUB6GAEKEHB_LvDGBLAWALKrCiCCEBGAMVGpMwDICAIHCnMwDOEGQJItCkCYUhBLhMxDIBMEBEB8GAUpBA5EAoBABTB7GADMDJC9LyDVEUARLtCjCEDBFALTFnMvDCBAHFBpMvDQDIPHHrCjCWTfM7LyDGCKDBDB5GATnBA3EA3YE5CgiCunBoRxE0JnIBrFAhBPnCyB9F6LzG_IAiEAyGwB_BsBKGLFiCtBuGtB3DAiGAyHwDD-CC4BdsDY6ChBgCwBiDoIwD5FAgGAlD9BIDMEBEJcESlBA9FAUAYNDHnDpMCLBVAjCkEtC1DAgFA0GyEhBgEM0BBsBAwEuH0GuNwD7IA2JAmR1EmL1If3FGzBBVA1EwHhHoN3DxIA8FAsKwBlDkBMGRAQANJ9ChCIHBDAJPFqEzBqN9BrHAyKAuQ6EiJ4IB2FA8BJgBsB6G8NsKoVyF9LAZiGtesE-Bd0BEMc8BJmBFOFIBEJsBMiCBiBAwByD6B_CAiDA2E_BbxBaxBT3CWjDFhBAzB4D9BpDA2OFsHAA-LmYAsPEgBs3B6TB_DA7DvBnDiC1EuJvE7HAuJAvEqDCEODBDBhCATnBAvJAmBABUBwqBAUpBAxJAoBABTB9NAFMAJEkEmDtJAwQA5DrJR6KtLBuEA0E7B0C-C-DnHA2DAyEhCnB_ByBvCBzEAvExBxC0ClEpHA8HA1CqErMCOluBOANjBArJAiBALQ3ayqBDIAOlBAtJAkBANP5axqBpFCMwE_EBUBozBAUpBAxJAoBABTBnzBATnBAvJA5JCwB4LjIBqHBqNA2CmD2CvDImBCBUByDAUpBCwDIoD4CByCBgNAsH9NA1IAoBABTB_DATnBA3DAmDAuDnCBjCBrLA9CiDtDrDbGBADJBsDZkDxDB9CB1LAlCwDnCpDA5DAoBABTB9DATnBAzIA5JCxBhFjImBABUB-DAUpBA1DAoDAwDoCBmCB2LA8CoDyDpDcICAEHCqDciDuDB-CBsLAkCuDoCnDAzDAmBABUBgEAUpBA1IA4NABrHB_MAzCsD1CxDHoBBBTBxDATnBBuDHqD3CBzCBpNA1D2GzD_GAjLCY4DjIBUB83BAUpBAhYAoBABTB_DATnBA3MAOABHBluBAHRA9MAoBABTB9DATnBAjYAjLCY0oBjInBAjYAmBABUB-DAUpBA9MAQABIBmuBAIPA3MAmBABUBgEAUpBAhYAoBABTB73BpFEMwEwYBUB4VAUpBAxJAoBABTB3VATnBAvJAMmBvdBUByVAUpBAxJAoBABTBxVATnBAvJAxJCM8MsJ6IuEBkDAkD8IqEpGAoGA4IpEBjDAjD2ItEnGA2OCwB4UPqMiFrBsEa6CBoEA2DdoDsBoEwMkFxJAoJA4M7EpB5DRvBARnBDrJLHAWAHODIHYS-BmG2C3EA2EAiG7CTrCSzCBpDA1DZrCUrCgG5C5EA8EAoG2CRgCFUEUpBBtJJoBABVLhBe_D2M_EvJA2OCrChqBgKEUpBBtJJoBABVLhBevD-J3E7HRWDVFwF1CB_CAXLXe_B2F3B7DAqCA_CMiBGFSVgCEIYKVBkBFhBAkCA4CqBBqBAoBmD0C7CmBCEPAuHUuJ-EjB2Da6CBoEA2DdoDsBoEwMkFxJAoJA4M7EpB5DRvBARnBDrJLHAWAHODIHYS-BmG2C3EA2EAiG7CTrCSzCBpDA1DZrCUrCgG5C5EA8EAoG2CRgCtECfIlLFSVgCEIYKVBoBDZAoCA4CoBBqBAsC3FyCOGBGAMlBAlFAcANFAARHwG5CBnDAZLTehC2F3B7DAqCA_CM2OCmChqB0PEUpBBtJJoBABVLhBevD2J1EzHTOBBHJtEATnBA_HAmBABUJyEAIPCiHY-I4EjB0Da6CBoEA2DdoDkBwDgJ6EhHYQCBIHwEAUpBAhIAoBABTHrEAHRBwHTgKxEhBpDRvBARnBDrJLHAWAHODIHYS-BmG2C3EA2EAiG7CTrCSzCBpDA1DZrCUrCgG5C5EA8EAoG2CRgCjJFwMuNxPwMuNrkBjHCNwGrFWMFKpE8NESlBAtIAsBALVzG7NGRjBA3FAjaGQsnBP2U8F2LoKBqGAoG4LmK4U8F5MA4MA4U7F4LlKBnGApG2LnK2U7F3MAQ0K6DgR8E4JyIBmFAmF2JuI-Q8EzKAyKA-Q7E2JtIBlFAlF4JxIgR7E1KAoB2F2H-GqDB4CByJA2CgHqD9FA8FAkHlDB1CBDATnBArEBmBABUBKAoBqDwB3CA2CAmDvBBnBBjKAnBoDvB5CA4CAsDwBBoBBMAUpBAtEBoBABTBDA1CiHnD7FA4QEkC86BkP_DjDGFNFlIhEMFBFAHPH7FzCKFLAOAPI7H8DGEPD-F9B3HAqHA7F6BKELFrH1DaNbM_F0CaQZM1H6DMGHGqEmDB-DA6DlEkDIGLGjIgEKGBGAIRI9F0CMGNAQARH1H5DMFNEsGgCxHAgIAtGlCMDNGlIgEgBQZN9FzCgBNbN3IpEKFJF4DhDBxDPmpBhCkExDkHhClEAsGAgJwEFmDAiCmEyDiHkCjEAiEAiHjCiExDBhCsPEhB4pB4rBpBAxJAoBABTBvqBATnBAvJAmBABUBkCAEOEDDuErDzJA2HAuJwEnC2EuBoDB8DAgEpBkD4DsJ1QA8EAwGzBlCzBIDMABGBgORC3fByEA2E3BuCiBgCyEiC3DAqHA7C9D-B5CBtEAvE1BtC0CpE9HAoHAxCmExLEQwRkeqJ4CqF2EB6CA6CsF0EsJ2CxFA0FAsJ1CsFzEB5CA5CqF1EqJ3CzFAMkFiEgHyDB0CAyC-G0DjFA-EAiHzDBxCAzCgHxDlFA4KDxMkUA0OGMka0amEkCByBAuBsEkC9CAgDAsEjCBtBAxBqEjC_CAMiZhJBUB0DAUpBA9vBAoBABTBzDATnBA7vBAM8U7KmEkCBwBAuBsEmC9CAgDAsElCBtBAvBqEjC_CAvPCsC84BwG-KjGrJVOBBHFnEATnBArHAmBABUFqEAIPCyJW-KkGB0EB2BAUpBAhJAoBABTBrBAhDkI3D9GAsGAkHuDB6CA8ByD4C-GsCzG6BuHgC2IkD6F4EBsDA0EwK6FlJWQABID0EAUpBAtHAoBABTH1EAHRBsJX8KnGB3EBtBATnBAjJAmBABUBqBAiD2H8D3GA6FA6GjDB7CA7BsDzC4GnC5G5BsItC4IjDwFvEBlDnGCMsGABUByeAUpBAxJAoBABTBxeATnBAvJA-OElBgjB2E8FiCxB6BMSlBDxIdoBFLRqC1D2LjEvIA2JA-L8EzBoES4BK-DBoDAmDV8BkBsEwMqFxJAsKA4M7FZ5EMjCB1FATnBAniBAOABHA3BNpBUpCwG7ChFAPqFuWiG7CTpCK1BB_BAHRAhXAQABIGwCHkBSqCmG-C3EA9OFyIAAwHgXA9OFyIAAvM4YA9OFyIAAxMoYA9OFyIAAqJwRA-OGoB01BiQB1DA7D3C3C2C9C6KpDrHAqHA-KsD3CiD2C-CByDAuDtC4CwC-C1FsBUGTGqEqBrCkCiDyCBwDAuD9CyC8C0C4KgD5GAgHAwK9C5C1CgD1CBpDArDjD1CqCjCrEpBSFRD0FrBxC_CU2gBwPB3BAnC5BzBsBtBgFzBpDAsDAgF2BtBwB0ByBBoCA-BvBwBmByBiF6BzDAqDAmF7BnBxBR8V5ZB4CAwCrB4BmB6BqFgC7DA6HAzC1DqB1BB1CA5C5B3B4CvDtHAoHA5CuDvPGoBk3BiQB1DAzDzC5C2C_CmLtDvHAuHAqLsD7CmDuC6CByDA4DxC2CwC4ChFqBQGPG-DmBvCkCiD4CBsDA4DtD0CgDwC4K6C5GA4GAwK1ChDvCwD5CB3DAvDjDxCqC_BnEnBSFRDkFrBxC1CUuhBoPB9BAnChC5BsBpBoFxBpDAsDAsFyBxBuB8BgCB-BAgC3B4BuBwBmF2BzDAuDAqF1BrBxBSwW3ZByCAsCrBiCmB4ByF-B_DA6HA3C3DuB7BBvCAvC5BjCgDvDxHA0DAsF6BtB2B_WH7KAA7KyPA7KifA6TCMgEkPBUB-DAUpBA5kCAoBABTB9DATnBA3kCAhNCMgEkPBUB-DAUpBA1pBAoBABTB9DATnBAzpBA0OF-JA0G-JA7FoPEiC41BqTBjEA3DX5CmBjEqM_EvJAqJAmM-ErBmEWsCBmEAmEZqCcyD4J2ElHIoCEhBAsDA4FZhCZUFHM2BkD_DiDGILD3KtBPBWALQb4BDIAMhBGlImBUELG-DuCrEqCKGBGAMhBA1JAYAZLpCpBwE1CHGIHNElKuBRCYANPhB7BBFANbFzHhBODFD4IvGhBhIUuL7JBkDAkDLqCSqCmG6CvEAyEA-F5CTpCOlCBnDArDRlCUpCgG5C1EAwEAoG6CVqCnJEM0NwOBUjBgcAUpBAxJAoBABTjB_bATnBAnHAMCpOuEoCB4BA6BwEmCxDAwDAwEnCB3BA3BuEnCvDAnJEM4VosBwEnCB3BA3BuEnCvDAuDAuEoCB4BA4BwEoCxDAMyErOpBApHAoBABTlB9bATnBAvJAmBABUlB-bmKCtB8b4mBiExCBhDBhBAHRA9KAoBABTB1DATnBA7KAOABHB_ZATnBAvJAmBABUBgaAIPAvGAmBABUB2DAUpBAxGAQABIBsBA-DgEyE8IgC5HA9CAoBABTD9DATnBAjCA3OC-Bk2BuRB7DAnDjBnCiCjE6LtE7IA6IA6L0E_BmEW0BDcBEAQlBA1JAoBAFTIfJJgBpC4FtCpEAoEA8FwChBqCYuBBwCAuCb-BekC2FmCnEAiEA6F7BnB7BGPjBA3JAmBABUByYAUpBA1qBAoBABTB9DATnBArfAOABHDpNAJVGwCoBkHqBhEAsHAoKxDhCrDvPC_Bo4B0QBhDAjDjB_B2BlEqM3EnJAiJAiMyEjCmEWyBDeBEAIYIRA1JAoBAFTARRXgBnC8FtCxEAwEAkGwChBoCc0BBuCAuCb6BakCiGoCvEAqEAuGhCf3BKRfA3JAmBABUB2YAUpBA1rBAoBABTB9DATnBArgBAOABHDvNAJVG0CqBsHuBlEAkIAkLrE1B9D5PCvBs6BkRBTBlEATnBAzEAOABHB5KATnBAvJAmBABUB6KAIPAriBAmBABUBuDAOJKtV4aMQhBApKAUAQNHJjUxZCDIFJApVAQABIB8IAUpBAxJAoBABTB7IAHRA1EAzJCvB0jByKBTBtCATnBAjCAOABHB_FATnBAzFAmBABUBgGAIPA3TAmBABUBiCAOJKtMuPMQhBAhGAUAUNHJrLzOCDIFJAhLAQABIB4EAUpBA1FAoBABTB3EAHRAlCAvPCvBw5BkRBTBlEATnBAzEAOABHB5KATnBAnJAmBABUB6KAIPA_hBAmBABUBuDAOJKlV4aMQhBAhKAUAQNHJ7TxZCDIFJAlVAQABIB8IAUpBApJAoBABTB7IAHRA1EAjHCOyPAOONKx0ByqBUOdAlGAYAQNLJr0BxqBSNbAnGAjPEpBwpB6fpBAxJAoBABTB9dA7N3dAyCArBCmBCBUJmEAKYKRB4LH4JkEB-EBmBAEKEHD6E_C3IAiIAiL6EnBqEWgCB6EAmFdiCkBmE0K-ElIAgJAlF9CIDMEBEB2BUA3RByCAwDLuCOoC-F-CzEAuEAiG9CTnCWtCBvDAnDVvCUpCoG7C1EA0EAgG8CRoC2PC1B4HABUB2eAkGwM8GlLAgLAoNvGBtFAjD6EvEvElBSDVF8EnBwF1FB7DA7FyNxGrMAvEAmBABUB8DAUpBAlFCsGAkHkEB4DA2DuGiEzFE3EAmBABUBwDAUpBA1EAoFAgGuDBgDAoDqG4DzFAuFAuG3DBrDBrfATnBAvJAqGDqJqLAACPaqkBBDALjBArGAaATM_I6GHKAOlBA9HAgBARNxH3G0OCYoFkDLAaABQBwEAQhBG9kBoIYGXG7kBoIeGBQBwEAKcIVDhwBnLcHBNBnEANbH_vBnLyPEVhhBkHANjBA3IAeAPMvNiKGGAQJGxNiKQMhBA5IAYAQNLJvN9JCFFFxN9JVhUJANjBA3IAeAPMrNiKGGAQJGtNiKUMdA5IAYAQNLJvN9JCFFFxN9JyPFvJAAvJ8JAoKCVpfkHANjBA3IAeAPMvNiKGGAQJGxNiKQMhBA5IAYAQNLJvN9JCFFFxN9J_KCVkK2GOONKxN-JIGHGvN-JHKAOlBA5IAgBARLxNhKIFAPHFvNhKOLfA3IAnPCiB0rBogBkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUBwqBAUpBAxJAoBABTB7NAFMBJG8EiDtJAoLCMgEwQBUB-DAUpBAtiBAoBABTB9DATnBAriBApHEMkL6kBuEoCB4BA6BwEmCxDAwDAwEnCB3BA3ByEnCrDAMiG5kBBUByeAUpBAxJAoBABTBxeATnBAvJAnGFxIAAwHqOAnGFxIAAvMiQAnGFxIAAxMyPAnGFxIAAqJ6IAjHEMsK6kBuEoCB4BA4BwEoCxDAwDAwEnCB3BA3BuEnCvDAT-S3xBBUB-DAU1BAgGAsFgDB-CBghBAUpBAxJAoBABTB9gBA9DiE5EmKtCrJAzOCnB0HABUBwqBAUpBAxJAoBABTB7XADQDFExTqMUMhBAxKAYAQNPJvOtJGHFDhRvUFHAPjBA_JAeALQvMsQGMLJzJ_FGHBBB_JATnBAvJA1GCMsHABUBwqBAUpBAxJAoBABTBvqBATnBAvJA0OCYs2BqDaHTE_vBoLaIBOBoEAOdIhwBoLICNAcABPBvEAPfF7kBnIWFZF9kBnIgBFBPBvE0OCSgE8VpBA9vBAoBABTBxKATnBArHAmBABUBiGAIPA3mBAmBABUB0DmXC3BksCogB0JzFB_EB_UATnBArJAmBABUBkUA-CyFsD7EA6EA6FpDB7CBnUATnBArJAmBABUBkUA-C2FsD3EA6EA6FpDB7CBnUATnBArJAmBABUByeAUpBAtJAoBABTB7BADMDJEkFiDlJAwFAgInClClCMHNK4CoC8IkChFAlLCMgH6kBBUBgDAUpBAhcAoBABTB_CATnBA_bA0OCMgEgRBUB0DAUpBA9vBAoBABTBzDATnBA7vBAnOCMoT4rBLV7I3MKPjBAjHAqBANWtG2MISlBA5JA1MCsBkuBibAPLFjNxGKFNFhNvGMFAPLFjFxCKFeALG_MwGKGLFjNxGKFeALGjFyCKGAQNGlNyGMGLGnN0GKGAQNGlFyCMGgBANFpNzGMFNGlNyGMGgBANFlFxCnPCiB0rBogBkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUByeAUpBAxJAoBABTB9BAFMBJG8EiDtJAvOEpBwzBgiBBzDB5TAhF-M_FvKAiKAuMgGB8EBqBAUpBAxJAoBABTBbA1CgGrD1EAkFAsGuDB6CB-HAEKEHD6E7CjIAyHAmKgEnCwD-ByCB-DAwDtBkCgCiEwLsE9IAkIAoL9DpC1DTqRtPsFmClBgCoB-BB6CAyCb4BiBmCyFsCnEAiEA2FtCjBpCahCBjCA1CpBhC0CjEhIAvPEpBt2ByKA_EqNhGzKAmKA6MgGB8EBoBAUpBAxJAoBABTBXA1CoGtD9EAoFA0GuDB6CB0IAEKCHD-EnDnJA-HAyKsE_BiEmB2BB0DA4ChBqC8BoEkM4EtJAgJAoMvEhCnEkBhCBhDU2TlJ8FuChBmCcsBB6CAsCX8BemC6FyCzEAqEAmGvCfrCWjCB9BA1ChB1BgBjC8FrCxEAnPEkB4X8nByCVjBbWRfOnDqBaMRO0B6BoF6BlDAgCAsDXlCVUFkCV4BLhBAoDAlC0BIIgBERFlDnBcLPN2B5B2F3B_CA6BAiDU7BUSGiCW2BKfAiBoSzHkKzFB9EBhVATnBAvJAmBABUBmUA8C6FsD_EAiFAiGtDB7CBjUATnBAvJAmBABUByeAUpBAxJAoBABTB9BAFMBJG8EiDtJA6TE4CooCoanBA3IASABHvCzIAHNAlHAoBABTB9DATnBA3IASABH_C7JCRjBAvJCOAWMFK9C2JAILArQASABH_C7JCRjBAvJCOAWMFK9C2JAILArHAmBABUF-DAUpBA5IAUABIxC0IAILAnHAmBABUFgEAUpBA5IAUABIhD8JESlBAxJBQAYLDJ7C1JAHNAtQAUABIhD8JESlBA1JBQAYLDJ7C1JAHNAlHAoBABTB_DMmZ3JBIxC0IAILAnQASABHzCzIAHNAtQAqPEU8UPuMiFnBsEekDB8DA-DhBgDoBqEwMkF5JA0JAwMjFpBnEgB1CBpEApEf1CmBrEqMhF3JAU0EmFsG8CZsCU6CBmDAoDT2CWsCqG8C3EAyEAqG7CXrCOlCB3DA5DRlCYrCsG7C5EAjPFmKAAwHkXAjPFmKAAvM-YAjPFmKAAxMuYA-XGwBsnC0EkGmCxB6BMSlBFxHnBkBFLRiCvDqL_DvIAuLAzGyEKKLJ6GxEjLAqJAmMkFrBoEWwCByEA2EZqCoBoEsMkFtJAoLA5GzEMFNG0G0ElLAwJAwMlFlBlEYrDB9EATnBA7hBAOABHIxCJnBUtCwG7CpFAU6ZwHB6DA8DPiCOsCiG8CzEAuEAiG9CTpCOlCB3DA5DRlCUrCkG7CxEA0EAkG-CRqCO0UmR-F9CTpCGhBHtCAHRA1WAQABILwDSqCiG-C3EAjPFmKAAqJ2RA1JCXwS4rBdA9JAoBABTBvqBATnBAvJAmBABUB0kBAEKGHBjM9BPBWAHSPyDAQdIlNmDpFCWwIoahBAlGAoBABTB_YATnBAzFAmBABUB2VAIPBrELHAiBABSB6BAQhBGxEepFDtKAwRvPCXogB4rBhBAhKAoBABTBvqBATnBAvJAmBABUBwkBAEKGHBrVvDPBaABSBoEAQhBG1VqEgXHuKAAmJoNAhMubAsXHuKAAmJoNAkJobAzJGnB1ZojBQABIBuBA4B2DmCzDAyCA6DnBPhBKRjBCrFGqBEJSUsCoI-ClGAgHAoI3DBjDB5NATnBArFAmBABUBaAEKEHDmD7BrGAyFA6H6CBqDAsD8IkD9HAN8BtJkF-BB2BBuCAIPAnGAiEA6E1BBzBAvB4DvBlDAM6OzGpBAleAoBABTBvCATnBAjeAmBABUBwChKGU8N4W-HqDf8CWgCByCAuCVmCgB6CgIqDpGAkGA8HpDhB5CY9BBzCAxCXhCe7C6HpDjGAU4CuDgE8BRwBQ2BBoCAqCLyBSyB-D8B3CA6CA-D7BPxBOtBBtCAxBRrCMvBkE7B9CAM6QtKBUB0CAUpBAtfAoBABTBzCATnBArfApPGwBgyB6bFF4ChCZzCgB1CBpEApEf1CmBrEqMhF3JAuGA7EkBOEDFvD_CGHeDPGvGoCOGCMJIhEwDIGHGyC-BX2CekDB8DAqEd0CsBqEwMkF5JAkGAhFhBQDFG1DiDIIgBERFtGnCQFELHH_DvDPmgB9NJzCEFMDFGpR6OIKPCqCUnDAyEAqG7CXrCOlCB3DP0Y3DB4DA8BH4CCGKEDFrR9OGJRBwCVpDA0EAsG8CZsCjPFmKAA-LyYAxPEgBg4B8TB7DA_DnBjD2DrJvQAiJArEmDCGOBBFB9NATnBAvJAmBABUBwqBAUpBAxJAoBABTB_BADMDJE0EoDtJA8HAwJvElC1ETyK7LB0EAuEvBwCqBkC-EmCjEA6DA2ElCnBhCuBvCBvEAzE1BvCoB_B0EhC5DAoHAhD-D8QCfx5B4rBoBABTB_2BATnBA_GAmBABUB4yBAIPAzLAOABHB3yBATnBAnHAmBABUBqbAIPAiKQqM4HB4FAgEsGsG0L2DxHAwICZ0NnGTM-F4EmH4NB8HAgIsHgOlG4EQMhBAlJAUAQNHJ-E_EuGzNB1HAzHwGvNhF9EEDBFANfArJAwICZwU0vBRLgG5EsH1NB7HA_HuH9N_F5ESLbAnJASAOOJKkF-EwG2NB2HA0HuGwNjF-ECEBGAOhBAtJAoZKQwW6ZuIwC-EoEByCAwCgFoEwIuChFAgFAsIvC8ElEBvCAxC6EnEqIvC_EAOqE5ZSONKxuByqBMOlBAlGAUAUNLJvuBxqBKNjBAjGAMsIsdsGsDBsCAsCqGqDzEAyEAyGpDBrCAtCwGpD5EAQspB9duIwC6EoEBwCAwC8EoEwIwChFAgFAsIvCgFnEBvCAvC-EnEqIvC_EAM0EwDwGsDBsCAsCuGqDzEA2EAuGpDBrCArC0GrD1EAuHDwM4L5kB1GD7KV2N0OCkBs2B-VBTBzDATnBAvSAOABHBlJATnBAnHAmBABUBmJAIPAzSAmBABUB0DAUpBA1SAQABIBsJAUpBApHAoBABTBrJAHRAxSA0OF9KAqD-JApQxPEhB4pB6fpBAxJAoBABTBvqBATnBAvJAmBABUBgOAGKAHDiCzBuGzB7EAyQA3DsJmBkDBgEA8DxBoDoC2EwJwE5HA0JAxErDEDQEBEBkCRC_TB2EAyEzBuCqCoErHA6HAzCpEyBtCBvEAtEhC5C8C9DtHA4DA0EiClBgC2NEnBsTgNBUBkDA6CkF0DhFiC0E-B0EkDBuCA6CiGqDjFAmFAuGtDB5CBzBATnBAvJImBABUBsBAoFoNuG5KAwKAwMlGBlFA3CqD_DyEvC3DxB6DzB2DrCB1BB5CATnBAvJAMkB9MuEoCB4BA4BwEoCxDAwDAwEnCB3BA3BuEnCvDA2NEMghBmfwEnCB3BA3BuEnCvDAuDAuEoCB4BA4BwEoCxDAnB8F9MBTBjDA5CiFzD_EhCyE9ByEjDBtCA5CkGpDlFAoFAwGuDB6CB0BAUpBAxJHoBABTBrBAnFmNtG3KAuKAuMmGBmFA4CsDgE0EwC5DyB8D0B4DsCB2BB6CAUpBAxJA-IEMgEkeBUjBkMAUlBAlJAoBABTnBjMATnBAzGAMsRABUjBkMAUlBApJAkBABTnBjMATnBAzGAnJDlLA3jBmJENEweNW1IiMMQlBA5GAUAULDJrG_LGRjBAnJAN0QANW1IiMMQlBA1GAUAULDJnG_LCRnBAnJAmJEN0S4rBLVzIhMKPjBAzGASASMFKpGgMISlBApJANsTALVzIhMKPjBA3GASASMFKtGgMISlBApJA7ECOcweSOJK9IgMMQhBAlHAUAULDJvG_LGRjBAzJA7ECOwS4rBUNHJ7I_LKPfAjHASASMFKtGgMISlBA5JA4SDpIAAtECMgEseBUjBgMAUlBA5JAkBABTnB_LATnBAjHA1KCgB4lBkgB1CXcFHR7B3ECTrBI6BKnCAyBAXB6EFuGhEB5CBhSATnBAvJAmBABUByeAUpBAxJAoBABTB_DAFMBFEwEiFpJA7NIQ0iBwsBsLlDwGxFBrDAvDuG3FqLnD_GA6GAqLoDyG4FBwDAsD0GyFsLmD9GAQsF7V4IyCkFuEB4CAyCiFqE2IwCrFAmFA2IvCiFpEBxCA3CgFtE8IxCpFAfoI4JnDZKFFFlD7DEDBFANfArCAiBALQ7C-DCGLAvBAOABHB3DATnBA_BAmBABUBiKAUpBAhHAgDA4D9BBvBNuKwBBHBxCAHRA1CAoBA0BaBWAYuBarBAzCA1NC2B0RLqM4EB4DBUAUpBA9IAoBABTBLA1BwGvC5EA4EA8FsCB4BAsBqD4B6EiB3Ea6FeiIiC2F6DB-CAmE8L8E9JAgKAkM_EBhEBDATnBA3IAmBABUBIA6B-FsC7EAyEAyFnCB3BApBoD1B8EjB5EZoGhBkI_BgG3DB9CAlEmM7ErKAyKEMsV4rBLVvI3MKPjBA7GAqBANWpG2MISlBApJAMsTALVzI3MKPjBA3GAqBANWpG2MISlBApJA0NEpCwR7MmLwFD0EDsBAUpBAxJAoBABTBVExCkFhDlEAkEAoFgDBoCA8BiEyCyFwB_EgByFmByGsC_BgCqCkCBiDAqDpD2CkDsClFgBUETG-EsBiG4EBiDA6CsF0E8J2CpGAoJA4L3FFxEBfATnBAvJAmBABUBUAsCmFkD_DAiEAmFjDBpCAvC4GhD5GnBkFhBwG7BxCxBgE1CBxDAnD_CzC-C7CvFbSDVF8KhDB7FAvEiMxFzJARkG0W1CqC0B0BB-BAqCnCyB6C-B_EA2CAqEtBnBjBuBvBB7BAjC1BpB0CpC1FAkIEM0M-U6EwCB6BA4BoFyCtDAsDAoFxCB3BA5B-EvCzDAOqHjaWOFI9CwNESlBAxIAUAULDJrFvNCRnBA3FAvNCc8NANW5YylBEEKGHA_YAOABHB1CATnBArHAmBABUBwHAUpBAluBAoBABTBlEAHHPzY1lBKPjBAjKAvPCcsRANW1aylBEEGGHA7bAOABHB1CATnBArHAmBABUBwHAUpBAhxBAoBABTBlEAHHPva1lBKPjBAnKA4OEpBo2BoRB1DAlDrBtCiChEuLrE7IAiIAmL-DnC2DmCwCB4DD6TAgFgNiG1KAgKA0M_FB7EBpBATnBAvJAmBABUBcA0CiGuDzEA-EAqGtDB5CB7HADMDJE8E6ClIA0HAkK_DtCvDUiK7IBwCA-CnB6BiB-BuFmC_DAiEAqFlCjB_BiB3BB_CAxCd3BgBjC0FtCpEAoEA0FuClBqCvPEqBo4B8QBpDA1CfrC6BnEiM3ErJA-IAmMyE_BmEmBwCB0CB6TAgFsNiG1KAoKA8M_FB7EBnBATnBAvJAmBABUBaA2CqGsD3EAmFA2GtDB5CBzIADMBJEwC0BwH0BtEAkIAwKrEhChEU6KzHBuCA0Cf6BegC6FuCvEAuEA-FtCfjCa3BBvCAnCd_BclCgGxC1EAsEAoGwChBsCrMCM8CANW5ayqBMQlBAtJAsBALV3axqBKPjBArJAoGAuRChCkasFIFJAhmBAoBABTB9DATnBAzyBAmBABUBiEAQZIsFkCB8EBkGAIPAjIAmBABUB0DAUpBAlIAQABIByHAgGgN4GpLAwIAkL1EpCrEFHALfDjJVHAaAHQqBwCmFqCjEA2FAmG3DBzDB3HAHRA1UAoBABTBzDATnBAzUAOABHB_FApCqCzDjCjBiKCsB4jBmbnBAjLAOABHBjRAxCkEhCtEAtCAoBABTB9DATnBA7EB2IA6IqDBwEBmTAIPAjGAmBABUBsDAUpBAlGAQABIBmHAUpBAlJAoBABTBlHAHRAlLAoBABTBrDlPEhBw2BgVBjFAnFT1BepEyKjFnIAmJA3E0DCGOBBFB9OATnBAvJAmBABUBg3BAUpBAxJAoBABTBnOAFQBFGsEwDtJAsIAwK9ElBlESuLjLB8DA-DPiCSqCiG8CzEAuEA6F7CPnCDNB1LUnC8F9CxEA0EAkG8CVqC3OChCw0B8RBpEA7DrChDyCvD2KzD_HAiJAmM6EzBiEW8BH2CAUpBAxJAoBABTIhCRpBgBpC4FxCxEAkEAwFmCpBkCkBiCB-CAsDzBmCqB-BmFgC7DA6BAjCRODHAOAPI7E0CKGAQNGhT2LIEGGHA3dAmBABUB-DAUpBA9rBAoBABTBjEANPJzRhLGDIFJA0FHgIhDlCzCoJC7BohBsKBnCAnCnBvBqBpC-GvCnFAuFAyHiDjBwCOgBBsBAUpBAxFAoBABTIjBJLUpBoDxBtCAkEA5BgCgBsBB8BAmCfmB2BiCjEAmBAbHeJXM3CyBKGAQNG9KqGMKTA7QAmBABUBmCAUpBAhaAoBABTBrCANPJrJ1FKHRBkDH0ElClB1BoJD6LA2RvPCgCw2BsRB5DApDvBtC-B9D-LrE7IA-IAuM2E7BiEa8BH6CAUpBAxJAoBABTI7BVxBkBpCgGvCxEAoEA4FmCpBgCoBkCB-CA4DzBiC-C4D7HA6BAzCXODHAOAPI3E8CKGAQNGxT0LIEGGHAveAmBABUB-DAUpBA9sBAoBABTBpEANPJ_R_KGDIFNAkGD0IvD5B9C-ZH7LAAmJwSAkJygBAAClByNulBmDU_BUSGqCW2BKfA2BA2CVnBbWRfMvDsBaMRO4B6BwF6BtDAkCAwDXlCVUFoCV8BLhBA0DAlC2BYShBLtDpBQHBHAHLJ6B1B6FzBjDAxSEYkC2oBBUB6BAUpBAhbAoBABTB5BATnBA3JAOABHB_RATnBAvEAmBABUBgSAIPAnJAqB07BiDdAxEAoBABTB1UATnBAvEAmBABUBoPAGOCDFrGrFSNbADAaATOvGuFCGOBBFBpPATnBAvEAmBABUB2UAUpBA1EAcAVN9HvGEBQAFChIwGgPCrBoUmFVAlhBAoBABTB9DATnBAjvBAmBABUBgEAORKkQsKhJqG0J2GBgEA8CuGuDrFAmFAqGtDF5CBlCATnBAzJAmBABUB2CI-EsNgGpKAkHA4K9C8FnFBpDAxF_JhH2FhE_MnIzDpCkJCrBsDABUBuCAORKlCqBwIoFtEgD0F-DBmCA0ByD8B_CA6CAyD7BBxBBhBATnBA3FAmBABUBuBIgDoI0DtGA0GAgI5DBpDAnDrF9D-D7C_GvEzBhBKJVA5RAoBABTBnCATnBA_bAvPCqBgVmFVA1hBAoBABTB9DATnBAzvBAmBABUBgEAORKkOgJtL0H4J6GB-DA8CyGuDvFAqFAuGtDF5CBlCATnBAzJAmBABUB2CM-EsNgGtKAkHA8K9CgGnFBpDAxFnK_G2HtF7OnJlPCiBgpB6fpBAxJAoBABTBxeATnBAvJAmBABUB-BAEKEHDqEjDrJAuIAiLgFB4EB8VAUpBAtJAoBABTBnUA9C0FnDpFAkFAkGuDB-CBiUnPFjMAAwHmXAnPFjMAAvM-YAnPFjMAAxMuYAnPFjMAAqJ2RA9NCM4CABUBuDAUpBA1vBAoBABTBtDATnBAzvBAoGAoLDxJAAkJDhMAiboJD6LAibsPCpB4pB6fpBAtJAoBABTBxeATnBArJAmBABUBgCAEKEHDqElDrJA2DArDQSEBJB3LATnBAvJAmBABUBirBAUpBAxJAoBABTBnUA_CwFlDpFAoFAkGuDB-CBiUpFDtKAibACZ2jB-jBOONKlJ2GQMhBA1KAgBARLtJ1GIDBFANjBAvHAaATO3FwECEOADD7FvESNbAvHAACMmM6kBuEoCB4BA4BwEoCxDAwDAwEnCB3BA3BuEnCvDAAFwMMEwMrKEAEM6S6jBmIkEBgDAgDoIiEhGAgGAoIhEB_CA_CmIjE_FAMgDsDsEmCByBAyBqEmC_CAiDAmElCBxBAxBoElClDA9NCYwVALQ_R0eDGAQpBAxKAoBAFRxLtWEDIAFEtLuWISlBAxKBUAULDJ7RxeKPfA3KAzUCsBgTAHSzPyeDIAOlBAxJAkBAJR9J1VEFIAFGhK2VISlBAxIAkBAJRpK3VEFIAFGlK4VISlBAtJBUAULHJzPveCRnBAzJAiBAHSjK6UCGGADF3J5UGRjBArJAhOCsBkDAOONK5R-OIGHG3RgPGIBEAMlBApKAcAVN9LlKEBQAFC9LmKUOdA1KAYAQNLJ3R_OCFFF5R9OIHBDALjBAnKAaATO7LoKCEOADD7LnKSNbAzKAwNClBoFtMBUB2DAUpBAFAwECkFkBoDiDtBiDECCKBArS-eDGAQpBAlKAoBAFR5LhXEDIBFG1LiXISlBAhKBUAULDJ7TnhByCpEmFlE6I3B_HAXAwNF2MAAwHyVGwNF2MAAxM6WG_SCqCshC4rBUNHJrTxVCDIFJA9NAoBABTBnCATnBAnQAOABHB_DAHRApQAoBABTBnCATnBAnQAOABHB1IATnBAvJAmBABUB2IAIPArQAmBABUBoCAUpBAtQAQABIBgEAIPArQAmBABUBoCAUpBAhOAIAIGDErTyVDIAQlBAlKAgBANPhP3REDQAFEhP4RMQhBAlKA4MCgB0DABUBsEAQRKpcmUECGIHAvaAmBABUBoEAUpBAloBAoBABTBtEAPPJ3clUCBIHJAhcAoBABTBlEATnBAjpBA7PEOoUTyN4GB2FBkUA0F0N4GtLAsLA4N3GBzFBjUA1F2N3GrLAO8FmFoH6DBkDB2UAkDmH6D7FA6FAiH5DBjDB1UAjDkH5D9FAvPEO4TTuN4GB2FBkUA0FwN4GlLAkLAwN3GBzFBjUA1FuN3GjLAO4FmFgH6DBkDB2UAkD-G6D3FA2FA6G5DBjDB1UAjD8G5D5FAnKgB1LB-IBiLBlKBwIB6KB0HBpLB4KB5KB4HB9KBpIBxJB7KB0LB7MBsKBgMB5LBjJBhJByLBwLB3IBiKBoIBvLB6JB8IBrJBgLB5HByFB6FB7FB9FB-FBlGBmGBnGBoGBtGBuGBvGBwGBxGBzGB7GB8GB9GB-GB_GBhHBmHBnHBoHBpHBrHBgIB8HBhIB2HBoMBpJBsHB7HBkIBsIByIBgJBnJBwJByJB3JB4JB5JB8JBhKBmKB2KB_KBqLBsLB3LBjMBzMB0MB1MB2MB6MB-HB9HB_HB3HiBpMB_IBnIB2LBrIB5MBiIBuLBuIBqIByKBsJB7JBqMBrLB9JBtIB-KBrMBsMBvHBtMB3KB8KBmIBuMBzKBtJBxKBwKB9LBhLB3FB0FB1FB5FB2FB4FBzFB8FBiGB_FBgGBhGBsGBpGBqGBrGBjGByGB4GB1GB2GB6GB3GBgKB5GBlHBiHBjHBkHBqHBgHBoJBzHBtHBuHB6HBxHB1HByHBlIB2IBzIB0IB1IB2JBzJB0JB1JB9IBkKBrKBnKBoKB1KBpKBvIB0KBnMBkMBlMBmMB3MB4LB4MBCBrCBBBoCBDBsCBFBvCBHByCBIBzCBGBxCBKB1CBLB2CBPB7CDOB6CBRB9CBNB5CBVBgDBUB_CBWBhDBuEBvEBZBkDBYBjDBeBqDBcBoDCmDBdBpDBbBxICnDBgBBsDBwEBxECjBBvDByEBzEBkBBwDCxDBlBByDBnBB1DB0EB1EBoBB2DCQB8CBrBB7DC4DBqBB6DB0GBqKBtBB_DB2EB3EBuBBgEBwBBiEBzBBlEByBBkEBxBBjEB4EB5EB2BBoEB1BBnEB9BBpFB6BBtEB4BBrEB8BBoFB5BBsEB7BBnFB_BBrFBhCBtFBiCBkCBvFBmCBxFBlCBwF10H7IB6IEmLBnLBoLCkLBlLBjLEjIE5IM_JBtLGuJBvJyDkG2D_LwH-JnnBiBtBrCiB0BNiBhCrDiBqCvCiBhDViBjDrCiBkDrCiBlDrCiBmDGiBnDjBiBtDViBuDViBvDrCiBwDViBxDjBiByDViBzDtBiB0DGiBhGrDiBhHViBpHrCiBzHrCiB2HrCnBtBrCnB0BNnBhCrDnBqCvCnBhDVnBjDrCnBkDrCnBlDrCnBmDGnBnDjBnBtDVnBuDVnBvDrCnBwDVnBxDjBnByDVnBzDtBnB0DGnBhGrDnBhHVnBpHrCnBzHrCnB2HrCrByBHrB3BVsBtBVsBwBlCsB3BbsBrCLsBsCLsB0C9CsB2CxBsB3CxBsB4CKsB5CpDsBjDVsBkDVsBlDVsBmDLsBnDVsBvDVsBxDVsB0DLsB1DJsB2D1BsB3D1BsB5D1BsBpHVsBzHVsB2HVsB6HJsB8HJtBiBVtBnBVtBsBRtBuBRtB3BxBtB0CpBtBmDHtB0DHtB2DlBtB3DlBtB4DdtB5DlBuBtBVuBwBlCuB3BbuBrCLuBsCLuB0C9CuB2CxBuB3CxBuB4CKuB5CpDuBjDVuBkDVuBlDVuBmDLuBnDVuBvDVuBxDVuB0DLuB1DJuB2D1BuB3D1BuB5D1BuBpHVuBzHVuB2HVuB6HJuB8HJvBtB1DvBhC3EvBiCLvBjCpBvBkCLvBlCLvBmCLvBnCpBvBqCLvBrCPvBsCVvBuCLvBvCpBvBwCLvBxCpBvByCLvBzCLvB5CIvBhDjEvBjD1DvBkD1DvBlD1DvBmDNvBnDzCvBtDZvBuDZvBvD1DvBwDZvBxDzCvByDZvBzD1BvB0DNvB1DNvB2DvBvB3DvBvB5DvBvB6DNvBhG3EvBpGLvBzGpBvB2GpBvBhHjEvBpH1DvBzH1DvB2H1DvB6HNvB8HNwBxBVxBxBLyBxBlByBzBHzBxBlB0BiBV0BnBV0BxBtE0B3B9C1BxBlB2BxBjB3BsBnD3BuBnD3BvBxE4BxBxB5BxBvBhCiB1DhCnB1DhCtBPhCvBYhChCchCjCbhCnCbhCqCQhCvCbhCxCbhCzC7BhC0CjEhC1CHhC2CjDhC3CjDhC4CGhC5C3DhC6CQhCjDPhCkDPhClDPhCmDVhCnDVhCvDPhCxDVhC0DVhC1DHhC2D_BhC3D_BhC4DQhC5D_BhChGchCzGbhC2GbhCpHPhCzHPhC2HPhC6HHhC8HHiCsBViCuBViCvBFiChCxBiCiCFiCkCFiClCFiCmCFiCrCFiCuCFiCwCFiC0CLiC2CpBiC3CpBiC4CjBiC5CtBiCmDLiCnDPiCxDPiCzDbiC0DLiC1DLiC2DJiC3DJiC5DJiChGxBiCpGFiC6HLiC8HLjCsBLjCtBJjCuBLjChCLjCqCQjC0CHjC2CLjC3CLjC4CHjC5CXjChDFjCjDJjCkDJjClDJjCnDJjCvDJjCxDJjChGLjChHFjCpHJjCzHJjC2HJkCsBVkCuBVkCvBFkChCxBkCiCFkCkCFkClCFkCmCFkCrCFkCuCFkCwCFkC0CLkC2CpBkC3CpBkC4CjBkC5CtBkCmDLkCnDPkCxDPkCzDbkC0DLkC1DLkC2DJkC3DJkC5DJkChGxBkCpGFkC6HLkC8HLlCtBFlChCWlCqCQlC2CMlC3CMlCjDFlCkDFlClDFlCvDFlCzDFlChGWlCpHFlCzHFlC2HFmCsBrCmCtBrCmCuBrCmCvBrCmC6BHmC7BHmChC7CmCqC5BmChD3BmCjDrCmCkDrCmClDrCmCnD3BmCtDtBmCuDtBmCvDrCmCwDtBmCxD3BmCyDtBmCzD9BmC1DjBmC2D3BmC3D3BmC4DvBmC5D3BmC6DfmChG7CmChH3BmCpHrCmCzHrCmC2HrCmC6HjBmC8HjBnCsBLnCtBJnCuBLnChCLnCqCQnC0CHnC2CLnC3CLnC4CHnC5CXnChDFnCjDJnCkDJnClDJnCnDJnCvDJnCxDJnChGLnChHFnCpHJnCzHJnC2HJoChCGoCiCFoCkCFoClCFoCmCFoCuCFoCwCFoChGGoCpGFpCoCFqCsBVqCuBVqCvBlBqChCTqCiCLqCjCPqCkCLqClCLqCmCLqCnCPqCuCLqCvCPqCwCLqCxCPqChGTqCpGLqCzGPqC2GPrCsBMrCtBVrCuBMrCvBMrChCmBrCjCdrCnCdrCqCNrCvCdrCxCdrCzCZrC4CKrCjDVrCkDVrClDVrCnDRrCvDVrCxDRrCzDHrC2DdrC3DdrC5DdrChGmBrCzGdrC2GdrCpHVrCzHVrC2HVsCiB9BsCnB9BsCsBMsCuBMsCvBMsC_BHsChCkCsCjCHsCnCHsCvCHsCxCHsC0C9EsC2ChBsC3ChBsC5C9BsCmDZsC0DZsC2DRsC3DRsC5DRsC6DIsChGkCsCzGHsC2GHuCiCLuCkCLuClCLuCmCLuCuCLuCwCLuCpGLvCsBLvCtBJvCuBLvChCLvCqCQvC0CHvC2CLvC3CLvC4CHvC5CXvChDFvCjDJvCkDJvClDJvCnDJvCvDJvCxDJvChGLvChHFvCpHJvCzHJvC2HJwCsB7BwCtBVwCuB7BwCvBzBwChC_BwCqC1BwC2CTwC3CTwC4CjBwC5CjBwCjDVwCkDVwClDVwCnDLwCvDVwCxDLwCzDLwChG_BwCpHVwCzHVwC2HVxCsBFxCtBJxCuBFxC_BIxChCPxCqCQxC0CHxC2CXxC3CXxC4CdxC5CzBxChDFxCjDJxCkDJxClDJxCnDJxCvDJxCxDJxChGPxChHFxCpHJxCzHJxC2HJyCvBMyChCoByCzCGyC2CLyC3CLyC4CKyC5CjByChGoBzCsBPzCuBPzCiCFzCkCFzClCFzCmCFzCqCGzCuCFzCwCFzC0CbzC2CVzC3CVzC4CzBzC5ClBzCpGF0CsB5C0CtBjE0CuB5C0CvBP0C_BS0ChCjD0CjCjC0CnCjC0CqCf0CsCF0CvCjC0CxCjC0ChD1B0CjDjE0CkDjE0ClDjE0CmDN0CnDvD0CpDL0CtDvC0CuDvC0CvDjE0CwDvC0CxDvD0CyDvC0CzD7C0C0DN0C1D5B0C2DnC0C3DnC0C4DhC0C5DnC0C6DR0ChGjD0CzGjC0C2GjC0ChH1B0CpHjE0CzHjE0C2HjE0C6H5B0C8H5B1CsBV1CuBV1CvBlB1ChCT1CiCL1CjCP1CkCL1ClCL1CmCL1CnCP1CuCL1CvCP1CwCL1CxCP1ChGT1CpGL1CzGP1C2GP2CsB3C2CtB_C2CuB3C2CvBrC2C6BvB2C7BvB2ChC7E2CiCL2CjClB2CkCL2ClCL2CmCL2CnClB2CqC1B2CrCV2CuCL2CvClB2CwCL2CxClB2CyCF2CzCX2ChDnC2CjD_C2CkD_C2ClD_C2CmDJ2CnDvC2CtDZ2CuDZ2CvD_C2CwDZ2CxDvC2CyDZ2CzD_B2C0DJ2C1DR2C2DT2C3DT2C4DN2C5DT2C6DH2ChG7E2CpGL2CzGlB2C2GlB2ChHnC2CpH_C2CzH_C2C2H_C2C6HR2C8HR3CsB3C3CtB_C3CuB3C3CvBrC3C6BvB3C7BvB3ChC7E3CiCL3CjClB3CkCL3ClCL3CmCL3CnClB3CqC1B3CrCV3CuCL3CvClB3CwCL3CxClB3CyCF3CzCX3ChDnC3CjD_C3CkD_C3ClD_C3CmDJ3CnDvC3CtDZ3CuDZ3CvD_C3CwDZ3CxDvC3CyDZ3CzD_B3C0DJ3C1DR3C2DT3C3DT3C4DN3C5DT3C6DH3ChG7E3CpGL3CzGlB3C2GlB3ChHnC3CpH_C3CzH_C3C2H_C3C6HR3C8HR4CsBG4CtBhB4CuBG4ChCG4CiCF4CjCb4CkCF4ClCF4CmCF4CnCb4CqCN4CuCF4CvCb4CwCF4CxCb4CzCxB4ChDL4CjDhB4CkDhB4ClDhB4CmDH4CnDjB4CvDhB4CxDjB4CzDN4C0DH4C1DH4C2D1B4C3D1B4C5D1B4ChGG4CpGF4CzGb4C2Gb4ChHL4CpHhB4CzHhB4C2HhB4C6HH4C8HH5CsB1E5CtBzD5CuB1E5CvBrC5C6B3B5C7B3B5ChC5E5CiCb5CjCrB5CkCb5ClCb5CmCb5CnCrB5CqCtC5CsCF5CuCb5CvCrB5CwCb5CxCrB5CzChB5ChDzB5CjDzD5CkDzD5ClDzD5CmDzB5CnD9D5CtDtC5CuDtC5CvDzD5CwDtC5CxD9D5CyDtC5CzDnB5C0DzB5C1D3B5C2D9B5C3D9B5C4DtB5C5D9B5C6Df5ChG5E5CpGb5CzGrB5C2GrB5ChHzB5CpHzD5CzHzD5C2HzD5C6H3B5C8H3BhDiBpBhDnBpBhDsBFhDuBFhD0CVhD5CZhDmDFhD0DFhD2DRhD3DRhD5DRiDiBnBiDnBnBiDsBbiDtBFiDuBbiDjDFiDkDFiDlDFiDvDFiD2DRiD3DRiD4DHiD5DRiDpHFiDzHFiD2HFjDiBRjDnBRjDsBfjDuBfjD2DTjD3DTjD4DVjD5DTlDiBjBlDnBjBlDsBZlDuBZlD_BFlDhDJlDmDLlDzDJlD0DLlD2DZlD3DZlD4DRlD5DZlDhHJmDiBQmDnBQmDsBvBmDtBpBmDuBvBmDvBHmD_BQmDhDNmDjDpBmDkDpBmDlDpBmDnDtBmDvDpBmDxDtBmDzDPmDhHNmDpHpBmDzHpBmD2HpBnDiBLnDnBLnDzDFnD2DLnD3DLnD5DLoDiBnBoDnBnBoDsBboDtBFoDuBboDjDFoDkDFoDlDFoDvDFoD2DRoD3DRoD4DHoD5DRoDpHFoDzHFoD2HFpDqDLrDtBrBrDhDNrDjDrBrDkDrBrDlDrBrDmDHrDnDhBrDvDrBrDxDhBrDzDTrD0DHrDhHNrDpHrBrDzHrBrD2HrBtDiBnBtDnBnBtDsBbtDtBFtDuBbtDjDFtDkDFtDlDFtDvDFtD2DRtD3DRtD4DHtD5DRtDpHFtDzHFtD2HFuDiBnBuDnBnBuDsBbuDtBFuDuBbuDjDFuDkDFuDlDFuDvDFuD2DRuD3DRuD4DHuD5DRuDpHFuDzHFuD2HFvDiBVvDnBVvDsBRvDuBRvD3BxBvD0CpBvDmDHvD0DHvD2DlBvD3DlBvD4DdvD5DlBwDiBnBwDnBnBwDsBbwDtBFwDuBbwDjDFwDkDFwDlDFwDvDFwD2DRwD3DRwD4DHwD5DRwDpHFwDzHFwD2HFxDiBLxDnBLxDzDFxD2DLxD3DLxD5DLyDiBgByDnBgByDsBjByDtBNyDuBjByD_BQyDhDFyDjDNyDkDNyDlDNyDmDMyDnDXyDvDNyDxDXyD0DMyD2DgByD3DgByD5DgByDhHFyDpHNyDzHNyD2HNzDiBfzDnBfzD_BFzDzDfzD2DtBzD3DtBzD4DRzD5DtB0DiBG0DnBG0DtBL0DjDL0DkDL0DlDL0DvDL0DpHL0DzHL0D2HL2DsB1B2DtBf2DuB1B2DvBvB2D6BN2D7BN2DhDZ2DjDf2DkDf2DlDf2DnDrB2DvDf2DxDrB2DzDpB2D2DM2D3DM2D5DM2DhHZ2DpHf2DzHf2D2Hf3DsB1B3DtBf3DuB1B3DvBvB3D6BN3D7BN3DhDZ3DjDf3DkDf3DlDf3DnDrB3DvDf3DxDrB3DzDpB3D2DM3D3DM3D5DM3DhHZ3DpHf3DzHf3D2Hf4DtBnB4D6BN4D7BN4DjDnB4DkDnB4DlDnB4DnDR4DvDnB4DxDR4DzDF4DpHnB4DzHnB4D2HnB5DsB1B5DtBf5DuB1B5DvBvB5D6BN5D7BN5DhDZ5DjDf5DkDf5DlDf5DnDrB5DvDf5DxDrB5DzDpB5D2DM5D3DM5D5DM5DhHZ5DpHf5DzHf5D2Hf6DvBIhGiB1DhGnB1DhGtBPhGvBYhGhCchGjCbhGnCbhGqCQhGvCbhGxCbhGzC7BhG0CjEhG1CHhG2CjDhG3CjDhG4CGhG5C3DhG6CQhGjDPhGkDPhGlDPhGmDVhGnDVhGvDPhGxDVhG0DVhG1DHhG2D_BhG3D_BhG4DQhG5D_BhGhGchGzGbhG2GbhGpHPhGzHPhG2HPhG6HHhG8HHzGsBLzGtBJzGuBLzGhCLzGqCQzG0CHzG2CLzG3CLzG4CHzG5CXzGhDFzGjDJzGkDJzGlDJzGnDJzGvDJzGxDJzGhGLzGhHFzGpHJzGzHJzG2HJ2GsBL2GtBJ2GuBL2GhCL2GqCQ2G0CH2G2CL2G3CL2G4CH2G5CX2GhDF2GjDJ2GkDJ2GlDJ2GnDJ2GvDJ2GxDJ2GhGL2GhHF2GpHJ2GzHJ2G2HJ6GsBV6GuBV6GvBlB6GhCT6GiCL6GjCP6GkCL6GlCL6GmCL6GnCP6GuCL6GvCP6GwCL6GxCP6GhGT6GpGL6GzGP6G2GP8GsBV8GuBV8GvBlB8GhCT8GiCL8GjCP8GkCL8GlCL8GmCL8GnCP8GuCL8GvCP8GwCL8GxCP8GhGT8GpGL8GzGP8G2GPhHiBnBhHnBnBhHsBbhHtBFhHuBbhHjDFhHkDFhHlDFhHvDFhH2DRhH3DRhH4DHhH5DRhHpHFhHzHFhH2HFpHiBjBpHnBjBpHsBZpHuBZpH_BFpHhDJpHmDLpHzDJpH0DLpH2DZpH3DZpH4DRpH5DZpHhHJzHiBVzHnBVzHsBRzHuBRzH3BxBzH0CpBzHmDHzH0DHzH2DlBzH3DlBzH4DdzH5DlB2HiBV2HnBV2HsBR2HuBR2H3BxB2H0CpB2HmDH2H0DH2H2DlB2H3DlB2H4Dd2H5DlB8MvKiM8LlJiJzLxL4IjKofvM8V9P","b6":"9MoREZwzBALUnD2GCIPA3ZAOADHjD1GKTrBA7LAyBANa5WqqBMUtBApOAsBANT5WpqBFHARrBA_LAMiduNQFJA5TAIAQGDGnKwUCGOADF_JvUoRFAAAtC6H4LoRFAAAzDyG6LoRFAAA5D4YA1QCuBwZPuMqD6GgGB-DBsSA-D8G-FwMoDlIAkIAwMlD8G5FB7DBLAJaPTAzLHuBABYBYA-CiH0D3FA6FAiHzDB9CBlTA9CkHxD9FA4FAkHyDB-CBaAWxBA1LHUAcNBJBHA7D6G9FuMlDjIA1QFEAAqCqZ6L1QFEAAwC2G6L1QFEAA7Ekb6L1QFEAA-E0V6LhREQ8IAaOBKBoqBAKcOVA9ZAkMA0O3GBzFB_SAzFyO3GjMA7ZAOgNoGVAtMCsFAwG2DJmDBsRAmDyG4DvFArMASABJBzehRFJAAiFob2LvSDSAAhQCsBs7B-lBaNTA3iBASABJB3LAJVApWAUAcNBJB3EAJaNTAnWASABJB_LAJVA5iBAUAcNBJB3EAJaNTArwBASAaOBKBoqBAKcOVAtwBAUAcNBJB3EhQFMAAwC0G6LhQFMAA-EyV6LhQFMAAzDkG6LsSCzBkzBqrBcOVAxLAUAcNBJB_qBC_D2D1EqKpC7JA-BABYD2EAYhCAoFA0DqCF2CAIDEnbgcGGOBBHF1bAJaNTAvLASAaOBKBoqBAKcOVAhMAoBARRxanbIFQCBIB2LAYNAMABKBmOhQCrCs7B-lBaNTA3iBASABJB3LAJVApWAUAcNBJB3EAJaNTAnWASABJB_LAJVA5iBAUAcNBJB3EAJaNTA_SAKAPD2FxCBjCALFFQboCb1BAQApBEVCgBAFTVpCBHANfH6CN_CA-DA-F6BfiCKYBaA8ClFyCIEGILA7RASAaOBKBoqBAKcOVAtwBAUAcNBJB3EvSEek1B4rB0O3GBzFB_SAzFyO3GjMA7ZASAaOBKBsTAKTAvDASAaOBKBkDAKcOVAxDAUABKB0RAKcOVA9ZAcpMlNAmDuG4DzFArMASABJB5LAJVA9IAUAcNBJBjDAJaNTA7IASABJBxNAJVAxMCsFAwG2DFmD5QC2BsZPqMoD6G-FB8DB0SA8D8G-FsMoDlIAkIAwMlD8G3FB1DBtBAJaNTAvLASAaOBKBuBA6CiHyD7FA2FAiH1DB_CB7SA_CsH1D9FA4FA8GqDB8CB-EAKTArLASAaOBKByEAKcOVAhZAUAcNBJB3JAlG-OhHvMA5QFTAAtCsH-L5QFTAA7Eib-L5QFTAA-E0V-LtRCsBwvBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB4RAKTA3XASABJB3RAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBxRAJVA5XAUABKByRtREoC8jC2kBcNBJBvDAJaNTAzEASABJBzeAJaNTAvLASAaOBKB4RAKTA3XASABJB3RAJaNTAvLASAaOBKB0eAKTAzEASAaOBKBwDAKcOVA1EAUABKBgGAKcOVAxLAUAcNBJB_FAJVA5XAUABKBgGAKcOVAxLAUAcNBJB_FAJVA1EAM2TxLBKB-FAKTA3XASABJB9FAJVA5XAtRFXAA7E6b8LzHCQ8IAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAzHFaAA-EuM6LzHFaAAzD_C6LjHFaPAmFwLAzHFaAApEiS6LgQCfgRPuO8GB2FBsEAKcOVAxLAUAcNBJBtEA5C0GtDxFAwFAgHuDB6CBgfAKcOVAtLAUAcNBJB9eA3D2G1FmMjD7HAgQFfAA7E2iB8LlRCtB8IAaOBKBoqBAKcOVAxLAUAcNBJB_RAFQDJG1ZsSUQlBA1MAcAURPLzXxRCFFHtZ9XIHBDAPnBA3MAmBATS3T0SCGOAHD_G5EGHBDBpNAJaNTAvLAtPCX8IAaOBKBoqBAKcOVAxLAUAcNBJBtkBAJVAtiBAUAcNBJB3EAJaNTA_vBAtPFiBAAqCkQ6LuPFiBAAjFuZAkRC5BsdoGVAxiBAUAcNBJB3EAJaNTAjwBASAaOBKBoMAGOEHDvIrDOFPAOATKjFkDOMBEAIVKhQsGMEBIBkWAKcOVAxLAUAcNBJBhQAFQDJEtUmIUGNAQAVJpFjDMHBHAHTJ7blLKBBJBvMsSCmBkzBqrBcOVAxLAUAcNBJBnqBAJaNTAjMAiBATSnbgcGGOBBHF1bAJaNTAvLASAaOBKBoqBAKcOVAhMAoBARRtbjcIFQCBID6bsSFmBAAqC2a-LsSFmBAAwCiI-LgRES0ZRyMsD6GmGBiEB0RAgE8GmG0MsDpIAsIA0MrDgHlGB_DBzRAhE-GlGyMrDrIAOkGoGsH-DBkDBkSAmDqH-DjGA-FAmH9DBlDBjSAjDoH9DhGAgRFpBAAhFwe4LgRFpBAAzDsG4L5QEkBswBALUvN-RGILA3KASABJB3RAJaNTAvLASAaOBKBoqBAKcOVA9cAkHAgLlDgG5FB3DAhEuH_FvGnBSDJJ5OrSEDBHAPnBA_LANmbwlBBJBtMAJVAlNAoFAwGyDB-CAgDuGyDnFAjNA5QFsBAAqC2Y6L5QFsBAAwCiG6LhQC8BkYPuM-C6GuFByDB0BAKcOVApLAUAcNBJBnBA1CwHrDtGA8FAoGgDBuCA2BuDuCqGiCzG4ByHgCmJkDqG8EBwDAsFsOoG5LAkIAwMhD4GzFBzDBpBAJaNTAnLASAaOBKBmBA2CmHwDjGAqFAmG5CBvCA1BoDrC0GjC5G1BgJxCwI7C8FxEBpDAvF2OvGrMAhQFvBAAqCqY6LhQFvBAAwC2F6LhQC0Cw7B2GuLpG7JVaBVJkFzCB7CAZLXehC-F3B_DA-CA7COiBGFWVqCEY1BFoBDNAkCAwCmBBkBAoC3FuCOEHAiKW-LsGB4EB0BAKcOVApLAUAcNBJBnBA1CwHrDtGA8FAoGgDBuCA2BuDuCqGiCzG4ByHgCmJkDqG8EBwDAsFsOoG5LAkIAwMhD4GzFBzDBpBAJaNTAnLASAaOBKBmBA2CmHwDjGAqFAmG5CBvCA1BoDrC0GjC5G1BgJxCwI7C8FxEBpDhQFvBAA7Eka6LkQCe47B4rBcNBJB5EAJaNTArTASABJBrkBAJaNTAvLASAaOBKBskBAKTAzSASAaOBKB6EAKcOVA51BAkQC6B08B8lBaNTArTASABJBhLAJVA5JAUAcNBJB9CAJaNTA3JASABJBnUAJaNTAvLASAaOBKBoUAKTAjKASAaOBKB-CAKcOVAlKAUABKBiLAKTAzSASAaOBKB6EAKcOVA51BAUAcNBJB5EkQF0BAAiFya2LtRCgB0aPuMsD6GmGBiEB8dAKcOVAxLAUAcNBJBneAjDkH7D9FA8FAoH8DBkDBoeAKcOVAxLAUAcNBJB7dAhE6GlGuMrDnIAtRF3BAA9E4a8LtRF3BAAhF-e6LtRF3BAAzD6G6LtRC5B8vBqrBcOVAxLAUAcNBJB7dAxFuMnHzKVGAPD2ErCB7BAlBwClB9BAQApBEZCgBAFTVpCBFAPjBHyCNjDA-DA-F6BfiCKYBaA0C1EyCQIXE2JeuLmHBoFB8dAKcOVAxLAUAcNBJBneAjDkH7D9FA8FAoH8DBkDBoetRF3BAAgF-X6LtRF3BAApE8b6LjYCrBoXALU3TqqBBIAStBAhMAsBAJV1LpbEFQAFI5KobEWxBA9KAsBAJV1LpbEHQAFIhLqbIWtBAxLA4BALZzSnqBGVrBAnLAqBAHWvLmcCGOADF7KlcCVvBA7KAxYF-BAA7E6iB6LwQCe0aCaOBKB8QDMzV6YCEBIAQpBApMAsBANRxN7QMNNOtN8QMStBAtMAcAQPHL3V5YDLB7QAJaNTArLAwQFgCAA7E6a4LwQFgCAA_Eya4LgPCkB4EAaOBKBmFAQROljBoeMMbAzhBASAaOBKB4EAKcOVA1wBAUAcNBJBlFAPPNjjBneKLdA1hBAUAcNBJB3EAJaNTAzwBAgPFjCAAqCsX6LgPFjCAAwC4E6LgPFjCAA-E2T6L-OErB8kBugBgL1CkG3EBhDBlVAJaNTAvLASAaOBKByBAGOEHDmF_C7JAmIAuLuEBgFAoFsNkF5LA9JAUABKByBAqCiF2CvEAyDAyE1BTtBKVrBAjMMSAaOFIYgEsNgF9JANwChboH6CBqCBoDAKTArIAuFAqGrCBnCA_B8EhC9DA9OFnCAAtCyFA1GDqC2NAACO6X-jBOQNMlHuGUQpBAtJAcAURPL7IrGSPjBA3HA9OFnCAAzDqEA9OEiCp1BxHgBAFTVpCBFAPjBHyCNjDA2EAyGwCB8CAmDtG-CIECILA7BASAaOBKByBAGOEHDmF_C7JAmIAuLuEBgFAoFsNkF5LA9JAUABKByBAqCiF2CvEAyDAyE1BTtBKVrBAjMMSAaOFMc-DoN-E9JAkHAgL1CkG3EBhDBrVARbL2G1CBpCAlBwClBhCAMApBENmUgNoH6CBqCBoDAKTArIAuFAqGrCBnCA_B8EhC9DAsJCXkM4iB6I2DT-CBEAUtBA5FAoBAJVQrBkE3B9CA8CAkE4BRsBIWpBA5FAwBABVS9C6I3D3GA9OC0B0UP6MmFrBwEeyCBqEA-DhB8CsBsEgNmFhKA0JAoN9EtB_DEHIXBRBDARrBDrLRHAiBAHWAOHQS2BqFqCjEAiEAqFvCThCSrCBnDAxDZlCUhCoFtClEAoEAsFuCR4BFUEKgBOVBpLPwBDBVHhBiBnEmNjF_JA9OFuCAAqC6XArKCZwDgrBBIAQlBA9IAoBARPhFhEIFQAFGhFiEQQpBA9IAcAURPL7ItGSPjBAjNAiBATQvIuG9OFuCAAwCmFA9OFuCAA7EyZA9OFuCAA-EkUAyPEjB8oBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB0BAGOEHF2E_C7IAmPAnEwJqB8CBmEAkElB4C8DwJpQAgJApE7CIFQEBGBqNQCjfBkEAoErBmC-B4DvGAyGAvC1DyBrCBjEA5DtBtCoC_DhHA0GAlC-DyPF0CAAjF8oBAyPE_B88BynBcNBJB_CAJaNTAnEASABJB_hBAJaNTAvLASAaOBKB0BAGOEHF2E_C7IAmPAnEwJqB8CBmEAkElB4C8DwJpQAgJApE7CIFQEBGBiFAKTA3PASAaOBKBgDAKcOVA5PAUABKBkDAKcOVAxLAUAcNBJBjDAJVApEAQuT1bBkEAoErBmC-B4DvGAyGAvC1DyBrCBjEA5DtBtCoC_DhHA0GAlC-DtGCQwGAaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLAkPEmB43BoTB1CD1CAXvBAvhBASABJI3BJZUhC4FvCtEA4DCkF4BtByBUWpBFpKhBwBHPVuC7DiMlE3IAqKAuMgF7BuES2BK4DBkDAoDV2BoByEgNuFhKA8KAsNjGZ_EP-c8EqFtCThCKrBB3BAJVA9TAUABKGkCHeOiCuFwCjEAjPF4CAAiF0ZBjPF4CAA-E-TAjPF4CAA8E6WAsPCyBp3B8NFABvNAhEmD7EiK3C_JA6BABYBuEAYxBAgFEgEwCJuCDKDAB0UAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBzBAFQDJGgFgD5IAkJAoK3FBhFBtHjPE_B43BoTB1CD1CAXvBAvhBASABJI3BJZUhC4FvCtEA4DCkF4BtByBUWpBFpKhBwBHPVmCpDyJjE_GPGAPDqFvCBjCAjB0ClB9BAUAhBEZCgBAFTVpCBFAPjBF6CN_CA2EAuGwCB6CA-CpF0CQIXEyHWqJ4EvB4DS2BK4DBkDAoDV2BoByEgNuFhKA8KAsNjGZ_EP-c8EqFtCThCKrBB3BAJVA9TAUABKGkCHeOiCuFwCjEAqPEtB0oBwfcOVAxLAUAcNBJBvdAnH2PhH7OA2BA3DEuBCBYNgFAY1BBoBBxCAsJAgI8DBqEBSAGOEHF2E3CrIAiIAmL6ErBuEW8BB8EAmFhB-BoBoEwKgFpIA0IAhF5CIDQCBGBuBUAlSBiDAyDPiCOgCmFwC_DA-DAmFvCT_BWpCBpDAhDVrCU_BwFvChEAkEAkFwCRgCqPF-CAAtCqGAqPF-CAA7EgaAqPF-CAA-EwUArPCoB8sBugBoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBtNAFQDJGgFgD5IArPCkC8sBugBoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBshBAKTAjFASAaOBKBgDAKcOVAlFAUABKB4DAKcOVAxLAUAcNBJB3DAJVA9OAUAcNBJB_CAJaNTA7OASABJBxEAFQDJGgFgD5IArPFiDAA7EmagLrHEM4KqkB6EwCB-BA-B8EwC9DAgEA8EtCB_BA9B-EvC7DAQqGpkBaOBKBweAKcOVAxLAUAcNBJBveAJaNTAvLAtGF3CAA9E4PCrOFlDAArDoOAtGF3CAAzDlEA4HH3C4BA-EgNAmFyMAtGF3CAApE8QAnHEMsKqkB-EwCB-BA-BgFwC9DA8DAgFvCB9BA9BiFvC3DAVqUjxBBYB2EAYhCAgGAoF4CB6CDogBAKcOVAxLAUAcNBJBlgBApEmEhFmLvCzKCoHF6EAA7EwRA-OCuB0HAaOBKBoqBAKcOVAxLAUAcNBJBrWAFQBJE9QgLYOlBA1MAoBABNAFLJvO1JGFJH5Q_TEDBHAPnBA_LAqBALUrL-OCGKAHD_HhFGHBDBtJAJaNTAvLA7GCQsHAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLA7GFuDAAqCuP6LqMFuDAAjFoXA1HFuDaA9Da2iB5LCyB8sBiZBDAJXJ3N5DKDBHBrTAJaNTAvLASAaOBKBmPAGOGHDvG7BODLAWAPOvDsDGIBEAMZIhMsDMEBIBoUAKcOVAxLAUAcNBJB9PAFQDJChIoCQEJAYARL9DvDyKCQsGykBaOBKBwDAKcOVAlcAUAcNBJBvDAJaNTAjcArPCoB8sBugBoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBzBAFQDJGgFgD5IArPF0DAAqCkYArPF0DAAwCwFAqPEUwUP-MuFrB0EegDBuDAyDhBgDsByEoNqFhKA8JAgNpFtBvEgBjDBtDA3Db1CqB1E-MtFjKAUkEoG0F4CVoCQoDBgCAiCPoDSoCyF0CjEAmEAuFzCTnCOlCBjDAlDRhCUnCwF3CpEAoPF3DAA9E0YC2ECcpS1KAPjBHyCNjDA2EAyGwCB-CAoDtG6CYMlBAlGAoBABLAJTHqFrCBhCAlBwClB9BAQApBEZCgBAFTVpCoPF3DAAhF6cAoPF3DAAzD0EAyHD-EqMtkB8GD8DRyN2KCkB8lBqgB1CXgBHHVjC1FCXzBKyBKjCAaA3BDmEFyFvDBzCBzRAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJB1CAHMBJGwE-DlIA5KF-DAAqC6UA5KF-DAAwCmCA-NC5BwRL-M8EB-DBQAKcOVA9KAUAcNBJBFAvB4FlCpEAkEAkFgCBwBAwBiF0BrFenDSuIsBmKmEBkEAsEwMiFpKA0KA0MlFBpEBBAJaNTAvKASAaOBKBIAyBmFiCnEAiEA-E9BBvBAlBwDxBsEbxFd8FfkIjC4F3DB7CApE6M9E7KAgOFhEAAqCyWAgOFhEAAwC-DAgOCyCk0BoFqJ1EjIVWDRHoF1CB9CAXLXehC-F5B_DAiDAzCOmBIFWVqCEY5BFoBDRAgCAsCmBBkBAmCzFwCOEHA6IQmK4EBuDBQAKcOVA9KAUAcNBJBFAvB4FlCpEAkEAkFgCBwBAwBiF0BrFenDSuIsBmKmEBkEAsEwMiFpKA0KA0MlFBpEBBAJaNTAvKASAaOBKBIAyBmFiCnEAiEA-E9BBvBAlBwDxBsEbxFd8FfkIjC4F3DB7CgOFhEAA7EqYAoKCzBglB8aaNTAjKASABJB1PApC0D9B9DCpCAUAcNBJB3EAVvBDnFAmJAmJoDBwEBuSAKTA3FASAaOBKBgEAKcOVA5FAUABKBkHAKcOVAhLAUAcNBJBjHAJVAlKAUAcNBJB_DoKCvCglB8aaNTAjKASABJB_DAJVAhKAUAcNBJB9CAJaNTA_JASABJBzGApC0D9B9DCpCAUAcNBJB3EAVvBDnFAmJAmJoDBwEBsJAKTAvFASAaOBKB-CAKcOVAxFAUABKBgEAKTA3FASAaOBKBgEAKcOVA5FAUABKBkHAKcOVAhLAUAcNBJBjHAJVAlKAUAcNBJB_DoKFmEAAjF-YAACmByO2kBmDUjCUWGuCU2BIfAuDArCrBeTfQjE8BeQVS8B4BgG8B1DAsCAwDV1CXQDsCVgCJhBAsDAlCuBUOVAMARH9D7BQHBJAJHF2B1BmG5B3DApPCoBgoBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKB2BAGOCHFmE9CjJAuIAmLiFB8EB2VAKcOVAxLAUAcNBJB7TAzC8E9C1EA0EAoFiDB0CB4TrPFqEAA9EyYCrPFqEAAhF6cArPFqEAAzD0EA5QFTAAkF2XPqPGO0pBmrBQPLLjHtGSPnBAvJAaASSRMhJsGUQlBA5HAtBC1LcOVAxLAUAcNBJBvdAnH2PhH7OA2BA3DEuBCBYNgFAY1BBoBBxCAsJAgI8DBqEBSAGOEHF2E3CrIAiIAmL6ErBuEW8BB8EAmFhB-BoBoEwKgFpIA0IAhF5CIDQCBGBuBUAlSBiDAyDPiCOgCmFwC_DA-DAmFvCT_BWpCBpDAhDVrCU_BwFvChEAkEAkFwCRgClRFhBAAkF-YA-OFtDAAkFyWAtPFiBAAkFkWA7GFuDAAkF0LAsSFmBAAkFyZArPF0DAAkF2WA5QFsBAAkFgYA5KF-DAAkFyLAkQF0BAAlFkXAoKCsCglB8aaNTAjKASABJB1PApC0D9B9DCpCAUAcNBJB3EAVvBD3BAKACHJDgErCBvCAXLXehC-F5B_DA-CA7COiBGFWVqCEY1BFoBDNAgCA0CmBBmBAgCjFsCXG-ESmFwDBqDBuSAKTA3FASAaOBKBgEAKcOVA5FAUABKBkHAKcOVAhLAUAcNBJBjHAJVAlKAUAcNBJB_DoHCViG5MBYB2EAYhCAgGAoF4CB6CDogBAKcOVA1LAUAcNBJBlgBApEmEhFqLvCzKCACZylB8jBOSRMxIuGUQlBAlNAkBAVP9ItGIFBHAPnBA7IAmBAPQ_EiEGGOADF_EhEOPnBA7IAACQme2lBaOBKBwDAKcOVAlcAUAcNBJBvDAJaNTAjcAACXqZyjB6I2DT8CBEAUtBAtFAoBAJVUtBoE1BhDAgDAsE4BRsBIWpBAtFAwBABVS7C-I3DzGAACMuNqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAAF-EOG-E7KGAEMmTwjByIqEBkDAkD0IoEpGAoGAwInEBjDAjDuIpEnGAM8C-DgEiCBuBAwB-DgC7CA6CA-D_BBvBAtBgEhC9CAAEO6pB-jBSONOpGsGQSpBA1JAcAQPLL3GrGSRnBA7IAOgTAOQNM5GsGQStBAhJAcAQPLL3GrGSRnBA_IAADwC1UAADqCsBAADpC9NjvBACcqSlLFWVqCEY5BFgBDVAgCAwCmBBkBAmCrFqCWIBKAMpBApGAkBAZLsG3CBpDAZLXehC-F5B_DA-CA7COACeP1KAPjBHyCNjDA-DA-F6BfiCKYBYAqDtG6CYMlBAlGAoBABLAHTJqFrCBhCAlBwClB9BAQApBEZCgBAFTVpCrPCiCh2BxHgBAFTVpCBHANfH6CN_CA-DA-F6BfiCKYBYAmDtG-CIECILAjCASAaOBKB2BAGOCHFmE9CjJAuIAmLiFB8EB2VAKcOVAxLAUAcNBJB7TAzC8E9C1EA0EAoFiDB0CB4TAKcOVAxLAUAcNBJB_eAHHD3BXqFpCBlCAjBwClBhCAQApBErPFqEAAgF4VArPFqEAApE2ZAlVCrB4SALUvPyeBIAStBApLAsBAJV1IzTEHQAFI5I0TIWtBApKAoBANTlJ1TEHQAFI9I0TMWpBApLD4BALZzPteKTrBAvLAmBALU_I4SCIOADHrI1SGVrBArLAlVFqFAA7EqfA-NCkBwFtMOOBKBwEAYtBA0ECoFeoD2ChByCEEDIjS-eDIAUtBAtMAoBANThKrVEHQAFIhKqVMWpBAlMBYAUNDLrT7gB2CtEyFrE6J7BjJAXA-NFsFAA7EoYI8MCmBkEAaOBKBqFAOVQlagSIEKILAjYASAaOBKBiFAKcOVA5oBAUAcNBJBpFAPTN3a_RGDIHNAhaAUAcNBJBhFAJaNTA7pBA8MFuFAAqCsVA8MFuFAAwC4CA8MFuFAA-E2RAoREZwzBALUnD2GCIPA3ZAOADHjD1GKTrBA7LAyBANa5WqqBMUtBApOAsBANT5WpqBFHARrBA_LAMiduNQFJA5TAIAQGDGnKwUCGOADF_JvUpaE4BokD-lBaNTA3hBASABJB3LAJVApVAUAcNBJB3EAJaNTAnVASABJB_LAJVA5hBAUAcNBJB3EAJaNTArvBASAaOBKBwGAKTA7XAOAHHjG3GORnBArMAaASONO1nBqqBQSpBAl2BAUAcNBJB3EL-lC3YIHJAxSAUABKB0UAIOAHF3SzUoRFyFAAwH4Z6LoRFyFAAvMwb6LoRFyFAAxMob6LoRFyFAAqJsU6LoRFyFAAyM4X6LoRFyFAA-L2b6L-QGVw-BmGyOlG3LAzaASAaOBKBoqBAKcOVAlZA0MAkO9FB7FAtGjK1CSFRFsLhDBrHN-nBwZBJBzLAJVA1LA8FA0GmDB8CA-CyGoD7FAzLANoSlf0GwDBkDAkD2GyD3FArMASABJB1MAJVAxMA1QCuBwZPuMqD6GgGB-DBsSA-D8G-FwMoDlIAkIAwMlD8G5FB7DBLAJaPTAzLHuBABYBYA-CiH0D3FA6FAiHzDB9CBlTA9CkHxD9FA4FAkHyDB-CBaAWxBA1LHUAcNBJBHA7D6G9FuMlDjIA1QClCk9ByeaLTAzLHuBABYBYA-CiH0D3FA6FAiHzDB9CBlTA9CkHxD9FA4FAkHyDB-CBaAWxBA1LHUAcNBJBHApFyM9GvKTaBVJgF1CB5CAXLXehC-F5B_DAiDAzCOmBIFWVqCEY5BFoBDRAwDAZ4BEIBOAmCnG0CXGmJgB2K6GBgFBsSA-D8G-FwMoDlIAkIAwMlD8G5FB7DBRhREQ8IAaOBKBoqBAKcOVA9ZAkMA0O3GBzFB_SAzFyO3GjMA7ZAOgNoGVAtMCsFAwG2DJmDBsRAmDyG4DvFArMASABJBzehQCsBs7B-lBaNTA3iBASABJB3LAJVApWAUAcNBJB3EAJaNTAnWASABJB_LAJVA5iBAUAcNBJB3EAJaNTArwBASAaOBKBoqBAKcOVAtwBAUAcNBJB3EhQF-FAAwHoZ6LhQF-FAAvMib6LhQF-FAAxM6a6LhQF-FAAqJ8T6LvSEek1B4rB0O3GBzFB_SAzFyO3GjMA7ZASAaOBKBsTAKTAvDASAaOBKBkDAKcOVAxDAUABKB0RAKcOVA9ZAcpMlNAmDuG4DzFArMASABJB5LAJVA9IAUAcNBJBjDAJaNTA7IASABJBxNAJVAxMCsFAwG2DFmD1RC9CssB4F0FyCVmCEYxBDpLdYBUNDLqBxEiNnF_JAmLAyN8GB4FB8DAKTAjHASAaOBKBuCAKcOVAlHAUABKByCAKTAjHASAaOBKBuCAKcOVAlHAUABKBiEA2F0N6GpLAoKAkNrFtB1EBDARrBDvLVHAmBADUSkCuFyCjEAyEA2FnDB1CBrEAJVA5WAYAYPHLvBtCKTnBA7UASABJBxCAJVA5SAYAYNHNzBtCKTnBA3QASABJBrEAzC4FnD1EApPClBo7B-lBaNTAziBASABJB3LAJVApWAUAcNBJB3EAJaNTAnWASABJB5RAJaNTAvLASAaOBKBoqBAKcOVApwBAUAcNBJB3E5QC2BsZPqMoD6G-FB8DB0SA8D8G-FsMoDlIAkIAwMlD8G3FB1DBtBAJaNTAvLASAaOBKBuBA6CiHyD7FA2FAiH1DB_CB7SA_CsH1D9FA4FA8GqDB8CB-EAKTArLASAaOBKByEAKcOVAhZAUAcNBJB3JAlG-OhHvMAtRCsBwvBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB4RAKTA3XASABJB3RAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBxRAJVA5XAUABKByRzHCQ8IAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAzHFoGAAwHkQ6LzHFoGAAvM8R6LzHFoGAAxM0R6LzHFoGAAqJ4K6LgQCfgRPuO8GB2FBsEAKcOVAxLAUAcNBJBtEA5C0GtDxFAwFAgHuDB6CBgfAKcOVAtLAUAcNBJB9eA3D2G1FmMjD7HAlRCtB8IAaOBKBoqBAKcOVAxLAUAcNBJB_RAFQDJG1ZsSUQlBA1MAcAURPLzXxRCFFHtZ9XIHBDAPnBA3MAmBATS3T0SCGOAHD_G5EGHBDBpNAJaNTAvLAtPCX8IAaOBKBoqBAKcOVAxLAUAcNBJBtkBAJVAtiBAUAcNBJB3EAJaNTA_vBAzTCvBo4B4rBpBA1LAUAcNBJBnqBAJaNTAvLASAaOBKB0dAIOCHFnN9KOPnBArCAmBAPQnN8KGGOBBHBxdAJaNTAvLASAaOBKBoqBAKcOVAxLAoBARPtQhNMLNMlQiNsSCmBkzBqrBcOVAxLAUAcNBJBnqBAJaNTAjMAiBATSnbgcGGOBBHF1bAJaNTAvLASAaOBKBoqBAKcOVAhMAoBARRtbjcIFQCBID6bsSFxGAA-L0c-LgRES0ZRyMsD6GmGBiEB0RAgE8GmG0MsDpIAsIA0MrDgHlGB_DBzRAhE-GlGyMrDrIAOkGoGsH-DBkDBkSAmDqH-DjGA-FAmH9DBlDBjSAjDoH9DhGAoZEgCogD-lBaNTAnhBASABJB3LAJVA5UAUAcNBJB3EAJaNTA3UASABJB_LAJVAphBAUAcNBJB3EAJaNTA7uBASAaOBKBqBAGOEHDqG5CrJAuGA6KsDqGkGB8DBkSA8DsGiG8KsDxGAsJAtG5CIDQEBGBsBAKcOVA9uBAUAcNBJB3EOi5BxgBoH6DBgDB0SAgDmH8D3FAyFAiH7DB_CBzSA_CgH5D5FAgRFzGAAwHwZ4LgRFzGAAvMob4LgRFzGAAxMgb4LgRFzGAAqJkU4LhTGrBkgCqrBBJADHL_ExECFFFoDhDB5DBzRAhE-GlG2MrDnIAuIA7G8BCCOADD3DpDaVjBM3HmCmBOZStF-EEIDEiDkDB6DB0RAgEgHmG0MsDpIA4IA5G9BUDFI5DsDYWpBNtHvCM3qB9aAHQAJG5VuTIKLE2DyBnFA-FAqH9DBlDM9a3DAIOAHF3VvTCHJFwDxBtFAkGAsH-DBkDgRFzGAA-Lub4LuQEYktB6rBkLnDkG9FB5DA3DiG3FiLlDjHArPASABJBhRAJaNTAvLASAaOBKBqqBAKcOVA9cANsD7T0G2DBiDAkDyG4DvFAjNASABJB_MAJVAlNApQEdwoBosBoMtD4GlGBhEBzRA9EmK9G7IjBOBBHBrFAJaNTAzLASAaOBKBsFAIPC6IiBmK-GBgFB0RAiE4GmGkMuDhIAOxMjNAiD6G6DzFAuFA6G5DBhDBvSAhD8G5DxFA0FA8G6DBiD5QEkBswBALUvN-RGILA3KASABJB3RAJaNTAvLASAaOBKBoqBAKcOVA9cAkHAgLlDgG5FB3DAhEuH_FvGnBSDJJ5OrSEDBHAPnBA_LANmbwlBBJBtMAJVAlNAoFAwGyDB-CAgDuGyDnFAjNAhQC8BkYPuM-C6GuFByDB0BAKcOVApLAUAcNBJBnBA1CwHrDtGA8FAoGgDBuCA2BuDuCqGiCzG4ByHgCmJkDqG8EBwDAsFsOoG5LAkIAwMhD4GzFBzDBpBAJaNTAnLASAaOBKBmBA2CmHwDjGAqFAmG5CBvCA1BoDrC0GjC5G1BgJxCwI7C8FxEBpDAvF2OvGrMAkQCe47B4rBcNBJB5EAJaNTArTASABJBrkBAJaNTAvLASAaOBKBskBAKTAzSASAaOBKB6EAKcOVA51BAkQEfgsB2iBgLnDkG7FB5DA3DmG3FiLjD_GAjOASABJBhIAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJB_HAJVAlOANoD1T0GwDBkDAkDyG0DvFA7LASABJB3MAJVA9LAtRCgB0aPuMsD6GmGBiEB8dAKcOVAxLAUAcNBJBneAjDkH7D9FA8FAoH8DBkDBoeAKcOVAxLAUAcNBJB7dAhE6GlGuMrDnIAtRFhHAAwH-Z6LtRFhHAAvM2b6LtRFhHAAxMub6LtRFhHAAqJyU6L8QCXkaALUjWqqBBIAStBAtMAoBANT5OtfEHQAFItOsfMWpBAlMA0BALZjWpqBKTrBAvMAjYCrBoXALU3TqqBBIAStBAhMAsBAJV1LpbEFQAFI5KobEWxBA9KAsBAJV1LpbEHQAFIhLqbIWtBAxLA4BALZzSnqBGVrBAnLAqBAHWvLmcCGOADF7KlcCVvBA7KA6QCqBsEASONOhV6UEGDG_U6UGIBEAQtBAlMAoBARRpOxOMHNIlOyOUSlBAhMAcAUNLN_U5UCFFFhV5UIHBDAPrBA_LAiBATSjOwOKKLJnOvOORnBAjMAwQCe0aCaOBKB8QDMzV6YCEBIAQpBApMAsBANRxN7QMNNOtN8QMStBAtMAcAQPHL3V5YDLB7QAJaNTArLAwQFpHAAwHgZ4LgPCkB4EAaOBKBmFAQROljBoeMMbAzhBASAaOBKB4EAKcOVA1wBAUAcNBJBlFAPPNjjBneKLdA1hBAUAcNBJB3EAJaNTAzwBA-OErB8kBugBgL1CkG3EBhDBlVAJaNTAvLASAaOBKByBAGOEHDmF_C7JAmIAuLuEBgFAoFsNkF5LA9JAUABKByBAqCiF2CvEAyDAyE1BTtBKVrBAjMMSAaOFIYgEsNgF9JANwChboH6CBqCBoDAKTArIAuFAqGrCBnCA_B8EhC9DA9OFsHAAwHuXA9OFsHAAvMoZA1GDwH2NAACO6X-jBOQNMlHuGUQpBAtJAcAURPL7IrGSPjBA3HA9OFsHAAxMgZAzXGjC4PP6LmEBiFAiF4M-E5LAtKAUABKB8BAuC-E6C7EA2DAmF1BTtBKZrBEvLQuBEFWc8DsN8EtJA8FAsJpC1C7BMHNI0C6BsJsC1FAkJAoNnFpBpEYhDB5FAXvBA7gBASABJApBFdMjCsGvC1EA8DAoF4BtBuBYWpBH9IzBUBURHJ-BtD6LlE3IAyGAiKyC_B6BOMDFmC_B2LxCzHAP0doTVAtTAUABKAeH0BSiCqFwC_DAiEAqFvCPhCAFLrCN-V_NgH0CBqCB-CAKTAvIAqFAqGjCBhCA7BgFjClEA9OFsHAAqJiSA7TG0B0pCWBHANnBA3MAiBAXOzE4CKIPFqK5DvMAiLAyNwFBoFAmEsI8FpHwCMGHImGkE6DkEBsCA0EsM6FlKA4GA4K1CgG7EBlDA7DmIzFnHtCKFJHkEpCxGhElCrBQHRG8D0C1CoCcUlBLxItCoBNXRqE1D_ElDKFNF5K5GO6rB2kByErCB9BAlBwCvCpE3CMHRGwEyB8EkDB-BA8B2EqC3DAP4D9fhHyCUGPInG4D7BkBrG8DKIPFuEzB-EpDBhCAlC8FzClFA9OFsHAAyMuVA3NCZ8E6SWOJOtQuXMUpBA9JAoBANT1QtXEDBFARrBAnJAmBALUzKoQCIOADHvKnQKTnBAnJA1PCiBknBoN6EejDeiDciEcnCAqFAjDpCaTjBMnGgCiBMNUgC0CkJoDtFAgDA8EbxCXYFkElB0DT9BAsCAsDmBxBiBcUpBL9GlCsBNXRuCvCqIjD_EA8LCpCsU0YaOBKBkGAGOEHD3KlDODHAaAPOzCwCGIBEAMZIlLmDUGTGjLiDOGGSJK1CwCMKkBGVF5KlDIDQEBGBiGAKcOVAxFAUAcNBJDhGAFQDJE5KmDQEJAcARN5CvCIHBFAJXJjLhDOFRFlLlDoBNXR3CxCKJiBFTG3KoDGEODBFFjGAJaNTAvFA1YE1CgiCkoBwRxE4JtIBxFAvBL1ByBhGiM1GvJAmIAvE0COGLFmExCzHAqGAiIyDHgDGkBYwDFOYgDlB0B0BoDsIwD9FAoFApDxBUJFOFMEWtBA9GA0BAHZ_C3LCLBXA_B8DpCpDAwEAgGoEhB4DMwBBuBA2G2P0HnNAyJAyQzE6KxIjBxFGzBBXAzEsH5G8MzDhIA4FA4JuBhDkBMEVAcAJJtDtCMJBFALTFyEzBqN_BrHAyKAyQ6EqJ-IB6FAwBNyBwB4GgOuKoV2FlMAUqGnegE4BZuBIQZ6BV0CRoDAsBmD4B3CA2CAmE3BTrBe5BPrCazCJrBEtBoD3B5CA9OFsHAA-LsZAyPEkB04B4TB1DA5DrBnDmC3EuJ3E3HA6IA3EgDGGODBFBzBAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBpNAFQBJGsE6C5IAsQA9DvJQuN_KBiEAiEvBuCyC2DvGAuGA_B3DqBlCBnEAjEpBlCkC9D1GAgHApCgEhNCQkxBYBFARnBAvLAmBALU_boqBCEBGASpBAxLAoBANThcnqB0FCQ8E_EaOBKBgzBAKcOVAxLAUAcNBJB_yBAJaNTAvLAuKCyB4TzIuH6DB2DBmNA0CqD2CzDKqBEBUBqEAYxBC8GOBiFB8MA2DwH6DpHAxJAUAcNBJB3EAJaNTAnDA-CAuDlCB_BB5KA1F3G1BSFVF4G3BB3FBhLA_BwDlChDApDAUAcNBJB5EAJaNTAvJAuKCzBtFzISAaOBKB6EAKcOVAlDAgDAwDmCBgCBiLA4F5G4BUGTG2G2BB2FB6KAgCuDmC_CAjDASAaOBKB4EAKcOVAtJAoHAwH5DB1DB7MAxCsD1C1DHwBBBXBpEATrBDyDJuD1CBzCBlNA1DuH5DnHAuLCe4EzIaOBKBy4BAKcOVApZAUAcNBJB3EAJaNTAzLASABJB7sBAJVA5LAUAcNBJB5EAJaNTArZAuLCegqBlIaNTArZASAaOBKB6EAKcOVA5LAUABKB8sBAKTA3LASAaOBKB4EAKcOVAtZAUAcNBJBx4B0FEQ8EyYaOBKBuVAKcOVAxLAUAcNBJBtVAJaNTAvLAQSxdaOBKBqVAKcOVAxLAUAcNBJBpVAJaNTAvLA0JCOkPoJmHkCiEyDBkCAoDgJwE1GAsGAgJvEBnDAjCiExDiHjCjEA9OC0B0UP6MmFrBwEeyCBqEA-DhB8CsBsEgNmFhKA0JAoN9EtB_DEHIXBRBDARrBDrLRHAiBAHWAOHQS2BqFqCjEAiEAqFvCThCSrCBnDAxDZlCUhCoFtClEAoEAsFuCR4BFUEKgBOVBpLPwBDBVHhBiBnEmNjF_JA9OCuC9oByKEKgBOVBpLPwBDBVHhBezDiK7E7HVWDRHoFzCB9CAXLXehC-F3B_DA-CA7COiBGFWVqCEY1BFgBDVA0BAsCcRcEGBKAoC7F0CXGyHU2JgFjB4DeyCBqEA-DhB8CsBsEgNmFhKA0JAoN9EtB_DEHIXBRBDARrBDrLRHAiBAHWAOHQS2BqFqCjEAiEAqFvCThCSrCBnDAxDZlCUhCoFtClEAoEAsFuCR4B2ECcMlLFWVqCEY1BFoBDNAkCAwCmBBkBAkCrFsCWIBKAMpBApGAkBAZLsG5CBnDAZLXehC-F5B_DA-CA7CO9OCuC9oBmQEKgBOVBpLPwBDBVHhBaxD6J7EvHVSDBHJrEAJaNTAzJASAaOBKJwEAKPCiHa-I8EjB0DeyCBqEA-DhB8CkBwDgJ4EhHcQCBKHwEAKcOVA1JAUAcNBJHrEAHVDoHT4J1EpBpDEHIXBRBDARrBDrLRHAiBAHWAOHQS2BqFqCjEAiEAqFvCThCSrCBnDAxDZlCUhCoFtClEAoEAsFuCR4BwJFwMqOpPwMqO_jBoHCMkF1FFa5DgOEWxBAhKA4BALZ3GhOKTrBA7GA1ZGQwmBPyU8F2LoKBsGAoG4LmK0U6F5MA8MA0U5F4LlKBnGArG2LnKyU7F7MAQkKwEwQ2EsJoIBiFA-EqJkIuQ2EjKAiKAqQ1EqJhIB_EAhFsJnIsQ1ElKAnB6FiHmHsDB8CBkJA8CoHqDlGAgGAsHnDB5CAVvBA_EDuBABYBGAkB-CuBrCAuCA-CtBBjBB1JAjBkDtBtCAsCAgDuBBkBBGAKcOVAhFDwBABVA3CqHpD_FAnREsC08BmPzD9CCHJFhI_DQHBJAHPHjHhDOHTAOAPIzH4DGGTD6F5BvHAiHA3F2BOCLDnHzDOHPAKAXIjHiDOGBKAKRIxH4DMGHI-DmDB4DAyD5DiDIKLE_HgEOIBKAIRIlHiDQIVAQARHxH3DMDRC8F6BxHA4HAlG_BUBJEhI-DQIRAUARHhHhDQHBHAJPHvInEGDFJsD_CBrDM2oB7CsIlE5FA8FAoIkEB-CA8CqImE3FA2FAqIjEB9CyPEjB8oBqrBcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKB0BAGOEHF2E_C7IAmPAnEwJqB8CBmEAkElB4C8DwJpQAgJApE7CIFQEBGBqNQCjfBkEAoErBmC-B4DvGAyGAvC1DyBrCBjEA5DtBtCoC_DhHA0GAlC-DwLEQsR6dqJ4CuF4EB8CA8CwF2EsJ4C1FA0FAwJ3CwF1EB7CA7CuF3EuJ3CzFAM0E6EsGoDBqCAsCqGoDzEAyEAqGnDBrCApCsGnD1EApLDxMqVAxOGM4ZqayEqCB0BAyB0EqCpDAoDA0EpCBxBAzByEpCnDAQqYtJaOBKBqEAKcOVA5vBAUAcNBJBpEAJaNTA3vBAMwU_KyEqCB0BAyB0EqCpDAoDA0EpCBxBAzByEpCnDA1PC0Ck6B4G-KnGrJXSDBHF9DAJaNTA7IASAaOBKFgEAITEqJc2KmGByEB0BAKcOVA9KAUAcNBJBnBA1CsHrDpGA0FAoGgDBuCA2BqDuCqGiCvG4BuHgC-IkDiG8EBwDA0EwKgGhJYUEBIHsEAKcOVA9IAUAcNBJHtEAHVDoJZ8KvGB1EBpBAJaNTA7KASAaOBKBmBA2CiHwD_FAmFA-F5CBvCA1BkDrCwGjCxG1B4IvCoI9C4FxEBpDtGCQwGAaOBKBueAKcOVAxLAUAcNBJBteAJaNTAvLAkPEmB43BoTB1CD1CAXvBAvhBASABJI3BJZUhC4FvCtEA4DCkF4BtByBUWpBFpKhBwBHPVuC7DiMlE3IAqKAuMgF7BuES2BK4DBkDAoDV2BoByEgNuFhKA8KAsNjGZ_EP-c8EqFtCThCKrBB3BAJVA9TAUABKGkCHeOiCuFwCjEAjPFyIAAwH0XAjPFyIAAvMsZAjPFyIAAxMkZAjPFyIAAqJoSAkPGoBs3BuQB7DAtDvC1C6CnDyL1DjIA2HA-L0D_CqDqC8CBqDAwD1CiDoCsClEoBUGPIyDoBjCgC2CwCBuDAiE9D8CgDuC8K2C5GA8GA0KzClDtCgEjDB7DArD_CzCiC7BzDnBOHRFkEnBpCpCTugB0OB9BAlC5BxBoBnBsEpB9CAgGA5C2CwBwBBmCAiCvBsBiBoByEwBjDA6CAuEtBnBrBToT3YBuCA2CvB2B2CgDnGAiDAyEzBjBtBuB3BBxCAtCxB1BkBxB0E1BlDAkDA0E2BpByB7PGoBk5BkQBxDAxDzC3C6CjD6LzD_HA6HAiMwD_CqDuCyCB2DA2DxC2CsCwC1EsBYGXGiEsBjCiC6CwCBsDA4DxD4CkDyCoL-ClHAoHAgL5ClDzC4D7CB1DArD_CzCqC9B7DnBSHRF0EnBtCxCVqhB0OB3BA9B1BzBoBnB0EtBlDAkDA4EwBtBqBcgBYwBBgBA2BvB0BmBsB6EyBnDAiDA6EzBnBtBToUtYBqCA8BnBiCmB0B-E6BvDAuDA6E5BnBzBmB7BBhCApC1B5B0ClD1GAsDA4E2BpBwBzXH7KAA7KiQA7KigBA2TCQ0E0OaOBKB4EAKcOVAtkCAUAcNBJB3EAJaNTArkCAmNCQ0E0OaOBKB4EAKcOVAtqBAUAcNBJB3EAJaNTArqBAxOF-JAqG-JA7FtPEkCo3BmTBjEA1DbxCqBnE6MhF7JA6JA2MgFrBqEamCBiEAiEdmCYwD0J0EhHKsBE9CAkGA5DjBMDMEHGuBoC3DmDCEKEHBzKtBPBeALUjBiCDIAQpBG5HiBUELKyE-CjD2BOIBIAOpBAtLAkBAZN5BhB4DrCJFQHNEhKsBRCgBANThBlCFHAPjBF_GdWDNFkEpD4E5GVjEU-N5JBgDAgDPgCSiCmFuC_DA6DAqFvCT_BO_BB_CAtCVzCUhCoFtC9DAgEAoFwCVgCuJEQgO4OaOBKrBwbAKcOVAxLAUAcNBJvBvbAJaNTAzIAMEzO-EwCB-BA-BgFuC9DA8DAgFtCB9BA9B-EvC7DAuJEMwWosBgFvCB9BA9B-EtC7DA6DA-EuCB-BA-BgFwC9DAQuFhPcOVA1IAUAcNBJxBvbAJaNTAvLASAaOBKtBwbtKC1BglB-fcNBJBnEAJaNTAjKASABJBjZAJaNTArLASAaOBKBkZAKTA_FASAaOBKBoEAKcOVAhGAUABKBsBA-DsEuE0J-BlIB1CAUAcNBJBpEAJaNTA_BAyEB2DlCBzCBdAJVAlKA-OCjC03B6RBjEApDnBnCmCjEqMtEnJAmJAyM0E_BqEW0BDcBEAUxBA1LAoBAJVJXVbgB3B4E7BxDA4DAgFmCdgCcsBBoCAoCb2Ba8B-E8B3DAqDAiFxBnBvBKTnBA_LASAaOBKB0YAKcOVA5sBAUAcNBJB3EAJaNTAjfASABJBzLAFQBJEwCiB4GkB1DAsHAoKxDpCpD7PCiCg6B2QB_CAlDjB7ByBnEiN5E3JAuJA6M0EjCoESiBHwBBEAUtBA5LAoBAJVRlBkB_BoFhC5DAgEAsFkChB-BYwBBqCAmCbyBa8BmFgC7DA6DA2F3BfvBKTnBA7LASAaOBKB6YAKcOVA5tBAUAcNBJB3EAJaNTAjgBASABJD5LAHQAJE0CkBgHoB9DAoIAsLxE1BjEqQC1Bk8B-RcNBJB_EAJaNTAvEASABJBrKAJaNTAvLASAaOBKBsKAKTAniBASAaOBKBiEAMNStUgaMStBApMA8BATbnTxYCDMHJAxSAUABKBiIAKcOVAxLAUAcNBJBhIAJVAxEA9JC0BskBiLcNBJB5CAJaNTA7BASABJB1FAJaNTAvGASAaOBKB2FAKTA3TASAaOBKBoCAMNS5LgPMStBA9GA8BATb3K9NCLVAxJAUABKBmEAKcOVAxGAUAcNBJBlEAJVA9BA7PC0B46B-RcNBJB_EAJaNTArEASABJBrKAJaNTAnLASAaOBKBsKAKTA3hBASAaOBKBiEAMNShUgaMStBAhMA8BATb7SxYCLVApSAUABKBiIAKcOVApLAUAcNBJBhIAJVAtEAgHCO-PASOROpzBsqBQQpBAtHAcAUNPNjzBrqBOPnBAvHAqPEtB0oBwfcOVAxLAUAcNBJBvdAnH2PhH7OA2BA3DEuBCBYNgFAY1BBoBBxCAsJAgI8DBqEBSAGOEHF2E3CrIAiIAmL6ErBuEW8BB8EAmFhB-BoBoEwKgFpIA0IAhF5CIDQCBGBuBUAlSBiDAyDPiCOgCmFwC_DA-DAmFvCT_BWpCBpDAhDVrCU_BwFvChEAkEAkFwCRgC9PC6B4HCaOBKBgeAsGgNiH5LAwLA8NrGFtFAlG_IvCSFVF4ErBsFxFB5DA_FiOzG_MAvDASAaOBKB2EAKcOVApEA0FCwG4DBsDAqD-F4DjFE3DASAaOBKBmEAKcOVA1DA0EAsFiDB0CA6CuFqDjFA6EA6FrDB_CB9eAJaNTAvLC1GDqJqMAACQmBykBBDAPnBA3HAiBATQ_IsGGGBIAQpBAxJAoBAVPlHtGxOCYoF8CLAiBABWBsFAUlBItiBsHYGXGriBuHiBKBSBsFAOgBMZF9vBhLkBHBTBhFARjBJ7vBhLsPEX4gBmHBBANnBAjKAmBAPQrM8JGMBEAIJItM8JQQpBAlKAcAUNPNvM5JCFFFxM5JXwULBBANnBAjKAmBAPQrM8JGMBEAIJItM8JQQpBAlKAcAUNPNvM5JCFFFxM5JsPFvJAAvJkKAhKCXsfmHBBANnBAjKAmBAPQrM8JGMBEAIJItM8JQQpBAlKAcAUNPNvM5JCFFFxM5J0KCXkJ2GSOROxM6JIGHGvM6JGMBCAOpBApKAoBARPpM7JIDBLAJHFnM7JOPnBAnKArPCoB8sBugBoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBtNAFQDJGgFgD5IAsLCQ0E2PaOBKB4EAKcOVAljBAUAcNBJB3EAJaNTAjjBArHEM4KqkB6EwCB-BA-B8EwC9DAgEA8EtCB_BA9B-EvC7DAQqGpkBaOBKBweAKcOVAxLAUAcNBJBveAJaNTAvLAtGFxIAAwH-OAtGFxIAAvM4QAtGFxIAAxMuQAtGFxIAAqJyJAnHEMsKqkB-EwCB-BA-BgFwC9DA8DAgFvCB9BA9BiFvC3DAVqUjxBBYB2EAYhCAgGAoF4CB6CDogBAKcOVAxLAUAcNBJBlgBApEmEhFmLvCzKC-OCuB0HAaOBKBoqBAKcOVAxLAUAcNBJBrWAFQBJE9QgLYOlBA1MAoBABNAFLJvO1JGFJH5Q_TEDBHAPnBA_LAqBALUrL-OCGKAHD_HhFGHBDBtJAJaNTAvLA7GCQsHAaOBKBoqBAKcOVAxLAUAcNBJBnqBAJaNTAvLAxOCYw2BkDeLXG7vBiLiBKBSBiFAUlBI9vBiLICNAkBABVBrFARjBJriBtHWFZFtiBrHkBHBTBrFxOCa01BmWcNBJBzEBNDAB_FAJaNTA3IASAaOBKB2FAKTA3kBASAaOBKBqEAKcOVA5vBArXCgC0tCugB0J3FBjFB5UAJaNTArLASAaOBKB6TA0C-EgDjEAqEAiF_CBxCB7TAJaNTAvLASAaOBKB6TA0C-EgDjEAqEAiF_CBxCB7TAJaNTArLASAaOBKBueAKcOVAtLAUAcNBJBxBAFQBJEkF-C5IAwFAgIpCpCjCIDQAFI8CoC0IiC9EAyKCQsGykBaOBKBwDAKcOVAlcAUAcNBJBvDAJaNTAjcAxOCQ0EsQaOBKBqEAKcOVA5vBAUAcNBJBpEAJaNTA3vBAnPCNwU4rBYNHNjJ5MKTnBAvIA2BANalG8MMUtBAxLA9MC3BsvB6aBJAHPHnMjGGDAHJDpMjGQLBDAHTJnGjDOHPAGAXInMkGGEOAHDnMjGOHPASALInGkDOMBEAIRIpMkGQIPIrMmGOMBEAIRItGmDQIRAUANHtMlGIDQAJEpMkGQIRAUANHpGjDrPCoB8sBugBoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBzBAFQDJGgFgD5IAgPEsBp0BikBkCtCBpDB1TAhFuNhGjLAuKAmNiGB-EBuBAKcOVAxLAUAcNBJBZApCoF9ClEAsEA0F-CBuCB4GAGOEHDuEnCnHA2HA2KiEnCyDmC4CB4DAmDxBwCgCiEkMsEpJA0IA4L_DtC3DSiMjJB2CAiCfkCe6B6E-BvDAqHAjC7De3BBtCA3CtB7BwCpD1GAsDA0E4BhB0B7PErBs4ByF-NhGnLA6KAuNgGBgFBuBAKcOVAxLAUAcNBJBXArC0F_CpEA0EAgGiDBuCB0HAGOEHD-E7CzIAmIA-KyE7BmEmB0BBuDA6ClBkC4BsE4M6EhKAwJA8MxEhCpEoBpCBzCB3TUuVqLkFkChB8BcyBBsCAmCX4Ba-BqFmC_DA-DAqFjCbhCa7BB_BAxChBvBgB5BoFhC9DArPEmB8WgnBnCpBOLTAGAXI7D6BeQRQ8B6B8F8BxDAkCA0DVtCXQDoCV8BJhBAsDA9BuBUMRAQARH1D5BcNPR2B3B-F5BzDAiCA6CUnCUSGuCUyBIbAoB0SxGoK3FBhFB7UAJaNTAvLASAaOBKB8TAyCiFgDrEAuEAqFhDBxCB5TAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJBzBAFQDJGgFgD5IAiUE8CgqCoaaNTArIAWABJjCvHAJRAtGAUAcNBJB1EAJaNTAnIAWABJ3ChJCVvBAvLCuBAFa1C8IAKPA_NAWABJ3ChJCVvBAvLCuBAFa1C8IAKPAvGASAaOBKB2EAKcOVAtIAYABKpCwHAKPAvGASAaOBKB4EAKcOVAtIAYABK5CiJEWxBAxLBwBADZzC7IAJRAhOAYABK1CiJEWxBA1LBwBADZzC7IAJRAxGAUAcNBJD3EMqb7IBKpCwHAKPAjOAWABJjCvHAJRAhOAqPEUwUP-MuFrB0EegDBuDAyDhBgDsByEoNqFhKA8JAgNpFtBvEgBjDBtDA3Db1CqB1E-MtFjKAUkEoG0F4CVoCQoDBgCAiCPoDSoCyF0CjEAmEAuFzCTnCOlCBjDAlDRhCUnCwF3CpEAoPFmKAAwH6XAoPFmKAAvMyZAoPFmKAAxMqZAlYGwBwnC2FsF8BxBwBUWpBHhJxBsBJLTqCxD2L9D3IAyLA3GqEKIPH2GpEjLA2JA6MmFrBuEaqCByEA2EdmCsBsE8MmF5JAgLA9GrEQFNIgHqE5KA8JAkNpFpBpEc9DBxEAXvBAjhBASABJAzBNpBUjC8FvC5EAUyb2GB0DA0DPgCSiCmFwC_DA-DAmFvCThCOhCBxDA_CV1CQhCoFvChEAgEAoFwCViCP0W8PmFvCPhCKpBBvBAJVAxTAUABKG8BHeSiCqFwC_DAoPFmKAAqJsSA5JCasR4rBpBAhMAUAcNBJBnqBAJaNTAvLASAaOBKBujBAEOIHBrLxBPBmBABWLmEAUhBItM-CsFCZkIoahBAlHAUAcNBJB3YAJaNTAzGASAaOBKB-UAMTDvDHHAqBABWBiCAUlBI5DYsFDtKAwR7PCcogB4rBdAhMAUAcNBJBnqBAJaNTAvLASAaOBKBkjBAEOGHBzUpDGBLAOASMBKBkFAUlBIlVkElXHuKAAmJuNAhMubA2XHuKAAmJuNAkJqbAxJGpB5YqjBUABKBkBA2B2DiCrDAqCAuDjBPdSVfC3FGuBEFWUsCsIiDlGAgHA4I7DBhDB1NAJaNTAzFASAaOBKBOAGOCHDqD1B_FA2FAuHgDBkDAsD4IqDxHAMkCpJgFgCB0BBgCAKTA3FA6DAqExBBxBA5ClGAQ6O3GcOVApeAUAcNBJB1CAJaNTAneASAaOBKB2CkKGU4N0WqIuDf-CW8BByCA2CZ8BgB8CsIsDxGAoGAoIrDhB7CcpCBlCA1Cb5Ba_CqIrDrGAUwCiEwD0BRsBQyBBmCAoCPwBOsBuD0BvCAuCAuDzBPrBOvBBnCAnCRvBMrB0DzBxCAQqQpLaOBKB6CAKcOVA5fAUAcNBJB5CAJaNTA3fAxPGuBszBmbFFoC_BZrCgBjDBtDA3Db1CqB1E-MtFjKAyFA7EcOCHFvD5CWVnBO3H2CWKBIAINIhEoDIIHG6CmCX4CegDBuDAyDhBgDsByEoNqFhKAsGAxEfQBJG9DiDcUlBL5H3CkBPXRrE1DOngB9NEHQBJGtOiMMITE2BOrCAmEAuFzCTnCOlCBjDO4V_BBgCB8BCIOCHF3NvLKJVDsBJlCAkEA0F4CVoCoPFmKAA-L4ZA2PEkBk5B4TB7DAzDjBlD6DxJrQA2IArE6CGGOBBFBpNAJaNTAvLASAaOBKBoqBAKcOVAxLAUAcNBJBzBAFQDJG4EgD9IA4HA0J3ElC3EQmNhLBiEAiEnBmCmCiE_GA2GA_B_DmBlCBjEAlEtBlCgC5DxGAwGA1C2DpRCkBh8B4rBUAcNBJB32BAJaNTArIASAaOBKB0xBAKTArKASABJBzxBAJaNTAvIASAaOBKBkbAITEqKUyM0HB2FAgEwGuGkM0D9HAqJCZsO_FPQqG4EyHsNBgIAiI4H0NtG2EQQpBAlLAcAUPLLiFjF2GnNBzHAxH4GjNlFhFIHBDAPrBAnLAqJCZ8WwvBRPoG1E4HrNB_HAjI2HzNrG1EOPnBAnLAaASQNMoFiF4GoNB2HA0H2GkNnFgFGIBEAQtBAtLAiZKQ4VoZ2IyC-EsEB0CAyCgFsE4IyClFAkFA4IxCgFrEBxCAzC-ErE2IxCjFAO-EnZOQNMpuBsqBUQpBAtHAcAQPLLnuBrqBSPnBArHAMwIsdkGmDBoCAoCiGkDrEAqEAiGjDBnCApCkGjDtEAQ4pB9d2IyCiFsEB0CAyCkFsE4IyClFAkFA4IxCgFrEBxCAzC-ErE2IxCjFAMsEkEkGmDBoCAoCiGkDrEAqEAiGjDBnCApCkGjDtEAyHDwMqMtkB8GD7KRyNxOCsB01BoWcNBJBpEAJaNTAvRASABJB1IAJaNTAzIASAaOBKB2IAKTArRASAaOBKBqEAKcOVAtRAUABKB6IAKcOVA1IAUAcNBJB5IAJVAxRAxOF9KAoE-JA5P2PEjB8oBwfcOVAxLAUAcNBJBnqBAJaNTAvLASAaOBKBqNAGOEHFmE7C_IAmQA7DyJiB4CBiEAoEtB6CkEwJtPA8IA5E_CIFQEBGB0BQCtTBmEAkEnBmC-BgE3GA-GAnChEqBrCB7DAjE1BrCwC1D1GAwGAhC6DoOEsBkUsNaOBKByCAkCgDkDkEkCxDsBwE6BwE-CBmCAuCyF-CzEA6EA-FjDBtCBpBAVvBAvLISAaQBKBeAyDwGyF4LiDxHAkLAsNtGBpFA3CqD_D2EvC7DxB-DxB2DpCB1BBjCAJaNTAvLAM4BtN-EwCB-BA-BgFuC9DA8DAgFtCB9BA9B-EvC7DAoOEMwiBqfgFvCB9BA9B-EtC7DA6DA6EuCB-BA-BgFwC5DAsBoGtNcNBJBxCAjC-CjDiEjCvDrBuE5BuE9CBlCAtC0F9C1EA8EAgGkDBuCBqBAWxBAxLHUAcPBJBdAxDuGxF2LhDvHAiLAqNuGBqFA4CsDgE4EwC9DyBgEyB4DqCB2BBkCAKcOVAxLA7JEO4E6deOBKrBoMAYtBAhLAsBABXnBnMAJeNTA7HAOoUAeOBKnBoMAYtBAhLAsBABXrBnMAJeNTA7HAmKDlLA3jBiKENkBkeWOJO1IkMMUpBApIA4BALZ7FlMKTrBA_KAN8SAWOJOxIkMMUpBAlIA4BALZ3FlMKTnBA_KAiKENwT4rBYNHNvIjMKTnBAjIA2BANa9FmMMUpBA9KANsUAYNHNzIjMKTnBAjIA2BANa9FmMMUtBA9KAtFCMAkeVchJkMMUtBAxIA4BALZjGlMKTrBAvLAtFCM0V4rBTb_IjMKTrBAvIA2BANalGmMMUtBAxLA4SDpIAA5ECO0EgeeOBKnBmMAYtBA5LAsBABXrBlMAJeNTAzIA2KCkB8lBqgB1CXgBHHVjC1FCXzBKyBKjCAaA3BDmEFyFvDBzCBzRAJaNTAvLASAaOBKBueAKcOVAxLAUAcNBJB1CAHMBJGwE-DlIA5NIQ0iBusBwLnD0GxFBtDAxDyG3FuLpD_GA-GAuLqDyG4FByDAuD0GyFwLoDhHAQoF1VwIuC8EqEB2CAwC6EmEyIuCjFAmFAuItC6ElEBvCA1C8EpEwItCpFAiBwIyJjDfOBJJ5C1DEDBFARrBArCAmBALUzC0DGILAXASABJBtDAJaNTAjCASAaOBKB-JAKcOVAhHAkDAgEhCBvBNuKsBBJBlCAJVAhCAoBAwBaBSAUuBanBA_BA-NC5BwRL-M8EB-DBQAKcOVA9KAUAcNBJBFAvB4FlCpEAkEAkFgCBwBAwBiF0BrFenDSuIsBmKmEBkEAsEwMiFpKA0KA0MlFBpEBBAJaNTAvKASAaOBKBIAyBmFiCnEAiEA-E9BBvBAlBwDxBsEbxFd8FfkIjC4F3DB7CApE6M9E7KApLENkW4rBUNHNvI5MKTnBAjIA2BANa5F6MIWtBAlLANsUAUNHN3I5MKTnBAjIA2BANahG8MMUpBAlLAhOEwC4R7MiM0FD0EDwBAKcOVAxLAUAcNBJBVElCwEzC5DA0DA0E0CB8BA0B6DqC2FwB_EiB2FqB6GwC_B-BqCmCB-CAwDtDuCkDqCxEcMCAIHE-EuB6F0EBgDA8C4F4EwK4C5GAgKAwM7FF1EBdAJaNTAzLASAaOBKBOAkCyE2CzDAyDAyE1CB_BAnCsG1C1GrBwFlB4G7BxCvBkEvCB3DApD7CvCqD7C7EZKBAFND4KjDB3FAhD-F1EyKxCzGARoFuXxCgCsBoBB6BAgC7BsB2C2BnEAqCA6DlBjBfqBjBB5BA5BxBnBwC9B5EAqIEM0MqUyF6CBiCA-B8F6C9DA8DA8F5CB9BAhCyF5CjEANmI7ZaOFM5C2NIWpBAlKA0BALZ3F1NGVrBA3GA4NCgB8NASOJOlYokBIMXA_VASABJBvCAJaNTA7IASAaOBKFqIAKcOVAtvBAUAcNBJB_EARHLnYtkBKTnBArMA7PCgB0RAWOJOlaokBIMXA7YASABJBvCAJaNTA7IASAaOBKFqIAKcOVAtyBAUAcNBJB_EALLRjatkBKTnBArMA_OEsB43BqRBzDA9CzB3C-BhEiMrEnJAyIA2LgErC4DHM-BoCBwDD2TAiF0NiGhLAwKAoNhGB9EBtBAJaNTAvLASAaOBKBaAqCmF-C_DAqEAyF9CBtCB1GAFQDJE4EmC9GA4HA4KhEpCxDQmMvIBmCAyCvBiCqCqDzGA2GArCrDmB5BB7CAtChB3BkC3DpHAoHAlC8D7PErBg6BkRBtDAxCfrC6BrE2M5E7JAuJA6M0E_BoEmByCBsCD4TAiFgOiGpLA4KA0N_FB_EBtBAJaNTAvLASAaOBKBaAqCyFgDnEA2EA-FhDBtCB1HAFQBJEgF8C5IAkIA8KxEhCjEUmN9GBgCAsCjB2Ba6BmFiC7DA-DAmFjCb7BarBBxCApCZ1Bc7BsFlChEAgEAsFkCdiChNCOwDASOJOhcoqBMUpBAxLAYAUNHN_bnqBKTnBAvLAoGAxRCnC4bwGEHNA9kBAUAcNBJB3EAJaNTA3zBASAaOBKB-EAQdM8EgCBwEBiFAKTAvHASAaOBKBsEAKcOVAxHAUABKBwGAmGsN-GxLAgJA8L9ExCvEFHAPrBD7KZLAeALSqBoCyEiCvDA-EAqFpDBpDB3GAJVA9TAUAcNBJBrEAJaNTA7TASABJB_EAjEjErCoKCzBglB8aaNTAjKASABJB1PApC0D9B9DCpCAUAcNBJB3EAVvBDnFAmJAmJoDBwEBuSAKTA3FASAaOBKBgEAKcOVA5FAUABKBkHAKcOVAhLAUAcNBJBjHAJVAlKAUAcNBJB_DqPElBg4B8UB7EA_EX5BiBtEyKnFrIAyIA3EqDGGODBFBtOAJaNTAvLASAaOBKB42BAKcOVAxLAUAcNBJBxNAFQDJGsEkD5IAwIAwKhFlBnER6NnKBkDAkDT0CS-BmFwC_DA6DAiFtCT_BBvLQ_BkFvChEAgEAsFwCRgC-OCiCo2B4RB_DA_DzC_CyCvDiL3DvIAyJA-MiFzBoES6BHuCAYxBAxLAwBABXI3BRnBY_BoFpC9DA0DAgFgChB6BgBmCByCAkDnB-BuC0D7GA-BAnCTOFPASAPI3FoDOIBKAKNGtSsKUMfAjcASAaOBKB4EAKcOVAptBAUAcNBJB_EARTJvQ5JKJVBoFL0HlDhCxCrJCjCoiBsKBhCAhCjBvBqBtCqH1CvFA2FA-HkDjByCKYHwBAYxBAxGAwBABXIfJJUlB4CpBlCA0DAxB6BckBB-BAiCfiBqB6BzDAiBAbHODHAGBLAOAPIjD4BOMBGAIRIlKwFUMbAzPASAaOBKB0CAKcOVA1aAUAcNBJB7CAPXLvI7EKHVD8CJoElClB1BrJD6LA2R7PCiCw4BuRBzDAnDvBrC6BhE2MzErJAuJAiN8E7BmEegCHwCAYxBA1LAwBABXI_BVjBgB_BoFlChEA4DAkF-BlB4BoBiCB4CAsDvB-ByCuDjHA-BA3CdKDTASAPK3FuDKGBKAKRI1SsKUMbA3cASAaOBKB4EAKcOVAtuBAUAcNBJBnFAPXLjR3JOLdAgGFsIzD1B9CpaH7LAAmJ2SAkJygBAACmByO2kBmDUjCUWGuCU2BIfAuDArCrBeTfQjE8BeQVS8B4BgG8B1DAsCAwDV1CXQDsCVgCJhBAsDAlCuBUOVAMARH9D7BQHBJAJHF2B1BmG5B3DA3SEe4CooBaOBKBgCAKcOVAxbAUAcNBJB_BAJaNTAnJASABJBrRAJaNTAjFASAaOBKBsRAKTA7IAvBw7BwDpBApFAUAcNBJBtUAJaNTAjFASAaOBKBoOAIOCHFzFxEOPjBAmBAPQzFyEGGOBBHBnOAJaNTAnFASAaOBKBuUAKcOVAxFAoBARPlH5FIFQAFGpH6FoPCzBoXwGIHNAtfAUAcNBJB3EAJaNTAzwBASAaOBKB6EAOVQ0NoIxL0HsJuGByDAyC2FiD3EAyEA2F_CBvCBhCAJaNTAzLASAaOBKB2CQgFgOkG5KAwHAoLhDkGrFBrDA7C6E_F_EtDyEnD3KvGiCnB_DvCqJCwBgEAaOBKB8CAOVO5BiB8J6FpDmCwFyDBmCAuBiD2BzCAyCAmD1BBrBBdAJaNTAzGASAaOBKBsBIkD0I0D5GA8GAsI9DBrDApDjF1DiE9C_H5EGDIHNAxQAUAcNBJBzCAJaNTA3cA7PCyBkYwGIHNAhgBAUAcNBJB3EAJaNTAnxBASAaOBKB6EAOVOkOwItLsH0JwGByDAyC-FiD7EA2EA6F_CBvCBhCAJaNTAzLASAaOBKB2CQgFoOkG5KAwHAsLhDoGrFBrDA7C6E_F_ErDmE9C-LnH3FrDpPCoBgoBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKB2BAGOCHFmE9CjJAuIAmLiFB8EB2VAKcOVAxLAUAcNBJB7TAzC8E9C1EA0EAoFiDB0CB4TrPFjMAAwH4XArPFjMAAvMyZArPFjMAAxMoZArPFjMAAqJsSApOCQsDAaOBKBiEAKcOVApxBAUAcNBJBhEAJaNTAnxBAoGAsLDxJAAqJDhMAyarJD6LA0awPCyB0oBwfcOVAxLAUAcNBJBteAJaNTAvLASAaOBKB2BAGOCHFmE9CnJAmCAnCGGCKHBDBlLAJaNTAvLASAaOBKB-qBAKcOVAxLAUAcNBJB7TAzC8E9CxEA0EAsFkDByCB4TsFDtKAyaACZylB8jBOSRMxIuGUQlBAlNAkBAVP9ItGIFBHAPnBA7IAmBAPQ_EiEGGOADF_EhEOPnBA7IAACMuNqkB-EwCB-BA-BgFwC9DA8DA8EvCB9BA9B-EvC3DAAFwMOGwM7KGAEMmTwjByIqEBkDAkD0IoEpGAoGAwInEBjDAjDuIpEnGAM8C-DgEiCBuBAwB-DgC7CA6CA-D_BBvBAtBgEhC9CAsOCX8UALUvRyeDIAStBA1MAoBANT9J1UEHQAFI5J0UMWpBA5MD0BALZvRteKTrBA_MAlVCrB4SALUvPyeBIAStBApLAsBAJV1IzTEHQAFI5I0TIWtBApKAoBANTlJ1TEHQAFI9I0TMWpBApLD4BALZzPteKTrBAvLAmBALU_I4SCIOADHrI1SGVrBArLAyOCoBkDAWQRMxR-OIGHGvR8OHMAQtBApMAsBARPxKhJMLNMpKiJUQpBA9MAcAYPPLvR7OCFFFxR9OJLAPrBArMAmBATQrKmJKKLJrKlJSPnBA3MA-NCkBwFtMOOBKBwEAYtBA0ECoFeoD2ChByCEEDIjS-eDIAUtBAtMAoBANThKrVEHQAFIhKqVMWpBAlMBYAUNDLrT7gB2CtEyFrE6J7BjJAXA-NF2MAAwHuWI-NF2MAAxM-XI_SC0C4iC4rBUNLN3StVCDIHJA1MAUAcNBJBzCAJaNTAvPASABJBrDAJVAxPAUAcNBJBzCAJaNTAvPASABJB1HAJaNTArLASAaOBKB2HAKTAzPASAaOBKB0CAKcOVA1PAUABKBsDAKTAzPASAaOBKB0CAKcOVA5MAIAIIDEzSuVCEBIAQpBApMAsBANRxN7QMNNOtN8QMStBAtMA8MCmBkEAaOBKBqFAOVQlagSIEKILAjYASAaOBKBiFAKcOVA5oBAUAcNBJBpFAPTN3a_RGDIHNAhaAUAcNBJBhFAJaNTA7pBA9PEOgUViOiHB8FBoTA8FkOgH5LA8LAkO_GB7FBnTA7FiOhH7LAOoFqGoGsDB6CBgUA8CmGsDnFAiFAmGrDB7CB_TA5CoGrDlFA7PEO8TV-NiHB8FBoTA8FgOgH1LA4LAkO_GB7FBnTA7FiOhH3LAOoFqGoGsDB6CBgUA8CmGsDnFAiFA-FrDB7CB_TA5CkGrDhFAnKgB1LB-IBiLBlKBwIB6KB0HBpLB4KB5KB4HB9KBpIBxJB7KB0LB7MBsKBgMB5LBjJBhJByLBwLB3IBiKBoIBvLB6JB8IBrJBgLB5HByFB6FB7FB9FB-FBlGBmGBnGBoGBtGBuGBvGBwGBxGBzGB7GB8GB9GB-GB_GBhHBmHBnHBoHBpHBrHBgIB8HBhIB2HBoMBpJBsHB7HBkIBsIByIBgJBnJBwJByJB3JB4JB5JB8JBhKBmKB2KB_KBqLBsLB3LBjMBzMB0MB1MB2MB6MB-HB9HB_HB3HiBpMB_IBnIB2LBrIB5MBiIBuLBuIBqIByKBsJB7JBqMBrLB9JBtIB-KBrMBsMBvHBtMB3KB8KBmIBuMBzKBtJBxKBwKB9LBhLB3FB0FB1FB5FB2FB4FBzFB8FBiGB_FBgGBhGBsGBpGBqGBrGBjGByGB4GB1GB2GB6GB3GBgKB5GBlHBiHBjHBkHBqHBgHBoJBzHBtHBuHB6HBxHB1HByHBlIB2IBzIB0IB1IB2JBzJB0JB1JB9IBkKBrKBnKBoKB1KBpKBvIB0KBnMBkMBlMBmMB3MB4LB4MBCBrCBBBoCBDBsCBFBvCBHByCBIBzCBGBxCBKB1CBLB2CBPB7CDOB6CBRB9CBNB5CBVBgDBUB_CBWBhDBuEBvEBZBkDBYBjDBeBqDBcBoDCmDBdBpDBbBxICnDBgBBsDBwEBxECjBBvDByEBzEBkBBwDCxDBlBByDBnBB1DB0EB1EBoBB2DCQB8CBrBB7DC4DBqBB6DB0GBqKBtBB_DB2EB3EBuBBgEBwBBiEBzBBlEByBBkEBxBBjEB4EB5EB2BBoEB1BBnEB9BBpFB6BBtEB4BBrEB8BBoFB5BBsEB7BBnFB_BBrFBhCBtFBiCBkCBvFBmCBxFBlCBwF10H7IB6IEmLBnLBoLCkLBlLBjLEjIE5IM_JBtLGuJBvJyDkG2D_LwH-J4kBiBtBpCiB0BPiBhC5DiBqClDiBhDZiBjDpCiBkDpCiBlDpCiBnDhBiBtDRiBuDRiBvDpCiBwDRiBxDhBiByDRiBzDrBiBhG5DiBhHZiBpHpCiBzHpCiB2HpCnBtBpCnB0BPnBhC5DnBqClDnBhDZnBjDpCnBkDpCnBlDpCnBnDhBnBtDRnBuDRnBvDpCnBwDRnBxDhBnByDRnBzDrBnBhG5DnBhHZnBpHpCnBzHpCnB2HpCrByBLrB3BbsBtBRsBwBjCsB3BfsBrCHsBsCHsB0CrDsB2C7BsB3C7BsB4CKsB5C7DsBjDRsBkDRsBlDRsBmDHsBnDRsBvDRsBxDRsB0DHsB1DHsB2D3BsB3D3BsB5D3BsBpHRsBzHRsB2HRsB6HHsB8HHtBiBbtBnBbtBsBRtBuBRtBvBFtB3B9BtB0ChBtBmDLtB0DLtB2DnBtB3DnBtB4DlBtB5DnBuBtBRuBwBjCuB3BfuBrCHuBsCHuB0CrDuB2C7BuB3C7BuB4CKuB5C7DuBjDRuBkDRuBlDRuBmDHuBnDRuBvDRuBxDRuB0DHuB1DHuB2D3BuB3D3BuB5D3BuBpHRuBzHRuB2HRuB6HHuB8HHvBtB7DvBhC9EvBiCJvBjCtBvBkCJvBlCJvBmCJvBnCtBvBqCHvBrCNvBsCRvBuCJvBvCtBvBwCJvBxCtBvByCHvBzCHvB5CMvBhDvEvBjD7DvBkD7DvBlD7DvBmDPvBnD3CvBtDhBvBuDhBvBvD7DvBwDhBvBxD3CvByDhBvBzDjCvB0DPvB1DPvB2DzBvB3DzBvB5DzBvB6DPvBhG9EvBpGJvBzGtBvB2GtBvBhHvEvBpH7DvBzH7DvB2H7DvB6HPvB8HPwBxBRxBxBHyBxBdyBzBLzBxBd0BiBb0BnBb0BxBxE0B3BtD1BxBd2BxBb3BsBpD3BuBpD3BvBjF4BxBnB5BxBpBhCiBjEhCnBjEhCtBRhCvBUhChCWhCjChBhCnChBhCqCKhCvChBhCxChBhCzC_BhC0CpEhC1CLhC2ChDhC3ChDhC5ChEhC6COhCjDRhCkDRhClDRhCmDbhCnDVhCvDRhCxDVhC0DbhC1DLhC2DtChC3DtChC4DOhC5DtChChGWhCzGhBhC2GhBhCpHRhCzHRhC2HRhC6HLhC8HLiCsBRiCuBRiChC1BiC0CPiC2CtBiC3CtBiC4CrBiC5C7BiCmDHiCnDNiCxDNiCzDViC0DHiC1DHiC2DJiC3DJiC5DJiChG1BiC6HHiC8HHjCsBHjCtBHjCuBHjChCRjCqCOjC0CHjC2CNjC3CNjC4CJjC5CfjCjDHjCkDHjClDHjCnDJjCvDHjCxDJjC2DFjC3DFjC5DFjChGRjCpHHjCzHHjC2HHkCsBRkCuBRkChC1BkC0CPkC2CtBkC3CtBkC4CrBkC5C7BkCmDHkCnDNkCxDNkCzDVkC0DHkC1DHkC2DJkC3DJkC5DJkChG1BkC6HHkC8HHlChCSlCqCOlC2CIlC3CIlChGSmCsBzCmCtBzCmCuBzCmCvB7CmC6BLmC7BLmChCnDmCqC9BmChDhCmCjDzCmCkDzCmClDzCmCmDFmCnDhCmCtD1BmCuD1BmCvDzCmCwD1BmCxDhCmCyD1BmCzDlCmC0DFmC1DrBmC2DhCmC3DhCmC4D9BmC5DhCmC6DnBmChGnDmChHhCmCpHzCmCzHzCmC2HzCmC6HrBmC8HrBnCsBHnCtBHnCuBHnChCRnCqCOnC0CHnC2CNnC3CNnC4CJnC5CfnCjDHnCkDHnClDHnCnDJnCvDHnCxDJnC2DFnC3DFnC5DFnChGRnCpHHnCzHHnC2HHqCsBRqCuBRqCvBfqChCZqCiCHqCjCNqCkCHqClCHqCmCHqCnCNqCuCHqCvCNqCwCHqCxCNqChGZqCpGHqCzGNqC2GNrCsBIrCtBbrCuBIrCvBIrChCerCjCnBrCnCnBrCqCRrCvCnBrCxCnBrCzChBrC4CIrCjDbrCkDbrClDbrCnDVrCvDbrCxDVrCzDLrC2DnBrC3DnBrC5DnBrChGerCzGnBrC2GnBrCpHbrCzHbrC2HbsCiBvCsCnBvCsCsBIsCuBIsCvBIsC_BLsChC0BsCjCJsCnCJsCvCJsCxCJsC0C_EsC2ClBsC3ClBsC5CnCsCmDbsC0DbsC2DVsC3DVsC5DVsC6DKsChG0BsCzGJsC2GJuCiCHuCkCHuClCHuCmCHuCuCHuCwCHuCpGHvCsBHvCtBHvCuBHvChCRvCqCOvC0CHvC2CNvC3CNvC4CJvC5CfvCjDHvCkDHvClDHvCnDJvCvDHvCxDJvC2DFvC3DFvC5DFvChGRvCpHHvCzHHvC2HHwCsBvBwCtBZwCuBvBwCvB5BwChCrCwCqCjCwC2CZwC3CZwC4CrBwC5CrBwChDFwCjDZwCkDZwClDZwCnDPwCvDZwCxDPwCzDNwChGrCwChHFwCpHZwCzHZwC2HZxCtBHxC_BMxChCVxCqCOxC0CLxC2CdxC3CdxC4ClBxC5C5BxCjDHxCkDHxClDHxCnDJxCvDHxCxDJxC2DFxC3DFxC5DFxChGVxCpHHxCzHHxC2HHyCtBFyCvBIyChCeyC2CRyC3CRyC4CIyC5CrByCjDFyCkDFyClDFyCvDFyChGeyCpHFyCzHFyC2HFzCsBNzCuBNzC0CVzC2CbzC3CbzC4C5BzC5CtBzC2DFzC3DFzC5DF0CsBjD0CtBtE0CuBjD0CvBN0C_BW0ChCtD0CjC5B0CnC5B0CqCnB0CvC5B0CxC5B0ChDjC0CjDtE0CkDtE0ClDtE0CmDP0CnD3D0CpDH0CtDxC0CuDxC0CvDtE0CwDxC0CxD3D0CyDxC0CzDpD0C0DP0C1D9B0C2DtC0C3DtC0C4D_B0C5DtC0C6DV0ChGtD0CzG5B0C2G5B0ChHjC0CpHtE0CzHtE0C2HtE0C6H9B0C8H9B1CsBR1CuBR1CvBf1ChCZ1CiCH1CjCN1CkCH1ClCH1CmCH1CnCN1CuCH1CvCN1CwCH1CxCN1ChGZ1CpGH1CzGN1C2GN2CsB7C2CtBlD2CuB7C2CvB_C2C6BxB2C7BxB2ChCjF2CiCH2CjCpB2CkCH2ClCH2CmCH2CnCpB2CqCjC2CrCR2CuCH2CvCpB2CwCH2CxCpB2CzCd2ChDvC2CjDlD2CkDlD2ClDlD2CmDN2CnD1C2CtDd2CuDd2CvDlD2CwDd2CxD1C2CyDd2CzDrC2C0DN2C1DV2C2DZ2C3DZ2C4DP2C5DZ2C6DL2ChGjF2CpGH2CzGpB2C2GpB2ChHvC2CpHlD2CzHlD2C2HlD2C6HV2C8HV3CsB7C3CtBlD3CuB7C3CvB_C3C6BxB3C7BxB3ChCjF3CiCH3CjCpB3CkCH3ClCH3CmCH3CnCpB3CqCjC3CrCR3CuCH3CvCpB3CwCH3CxCpB3CzCd3ChDvC3CjDlD3CkDlD3ClDlD3CmDN3CnD1C3CtDd3CuDd3CvDlD3CwDd3CxD1C3CyDd3CzDrC3C0DN3C1DV3C2DZ3C3DZ3C4DP3C5DZ3C6DL3ChGjF3CpGH3CzGpB3C2GpB3ChHvC3CpHlD3CzHlD3C2HlD3C6HV3C8HV4CtBnB4C6BF4C7BF4CjCjB4CnCjB4CqCP4CvCjB4CxCjB4CzCzB4ChDP4CjDnB4CkDnB4ClDnB4CmDL4CnDrB4CvDnB4CxDrB4CzDP4C0DL4C1DL4C2DhC4C3DhC4C5DhC4CzGjB4C2GjB4ChHP4CpHnB4CzHnB4C2HnB4C6HL4C8HL5CsB_E5CtB9D5CuB_E5CvB_C5C6B_B5C7B_B5ChCrF5CiCV5CjCxB5CkCV5ClCV5CmCV5CnCxB5CqCjD5CuCV5CvCxB5CwCV5CxCxB5CyCF5CzCrB5ChD5B5CjD9D5CkD9D5ClD9D5CmD7B5CnDnE5CtDxC5CuDxC5CvD9D5CwDxC5CxDnE5CyDxC5CzDxB5C0D7B5C1D_B5C2DlC5C3DlC5C4D1B5C5DlC5C6DnB5ChGrF5CpGV5CzGxB5C2GxB5ChH5B5CpH9D5CzH9D5C2H9D5C6H_B5C8H_BhDiBlBhDnBlBhD0CbhD5ChBhDmDHhD0DHhD2DVhD3DVhD5DViDiBpBiDnBpBiDsBViDuBViDvBFiD2DXiD3DXiD4DLiD5DXjDiBVjDnBVjDsBbjDtBFjDuBbjDjDFjDkDFjDlDFjDmDFjDvDFjD0DFjD2DZjD3DZjD4DbjD5DZjD6DGjDpHFjDzHFjD2HFlDiBrBlDnBrBlDsBXlDuBXlDhDJlDmDNlDzDHlD0DNlD2DhBlD3DhBlD4DTlD5DhBlDhHJmDiBOmDnBOmDsBzBmDtBjBmDuBzBmDvBLmD_BOmDhDJmDjDjBmDkDjBmDlDjBmDnDjBmDvDjBmDxDjBmDzDNmDhHJmDpHjBmDzHjBmD2HjBnDiBHnDnBHnD2DHnD3DHnD5DHoDiBpBoDnBpBoDsBVoDuBVoDvBFoD2DXoD3DXoD4DLoD5DXpDqDPrDtB1BrDhDPrDjD1BrDkD1BrDlD1BrDmDJrDnDrBrDvD1BrDxDrBrDzDZrD0DJrDhHPrDpH1BrDzH1BrD2H1BtDiBpBtDnBpBtDsBVtDuBVtDvBFtD2DXtD3DXtD4DLtD5DXuDiBpBuDnBpBuDsBVuDuBVuDvBFuD2DXuD3DXuD4DLuD5DXvDiBbvDnBbvDsBRvDuBRvDvBFvD3B9BvD0ChBvDmDLvD0DLvD2DnBvD3DnBvD4DlBvD5DnBwDiBpBwDnBpBwDsBVwDuBVwDvBFwD2DXwD3DXwD4DLwD5DXxDiBHxDnBHxD2DHxD3DHxD5DHyDiBcyDnBcyDsBlByDtBPyDuBlByD_BOyDhDHyDjDPyDkDPyDlDPyDmDIyDnDbyDvDPyDxDbyDzDFyD0DIyD2DayD3DayD5DayD6DGyDhHHyDpHPyDzHPyD2HPzDiBdzDnBdzDzDXzD2DxBzD3DxBzD4DVzD5DxB0DtBJ0DjDJ0DkDJ0DlDJ0DvDJ0DpHJ0DzHJ0D2HJ2DsB3B2DtBnB2DuB3B2DvBzB2D6BP2D7BP2DhDf2DjDnB2DkDnB2DlDnB2DnDxB2DvDnB2DxDxB2DzDtB2D2DI2D3DI2D5DI2DhHf2DpHnB2DzHnB2D2HnB3DsB3B3DtBnB3DuB3B3DvBzB3D6BP3D7BP3DhDf3DjDnB3DkDnB3DlDnB3DnDxB3DvDnB3DxDxB3DzDtB3D2DI3D3DI3D5DI3DhHf3DpHnB3DzHnB3D2HnB4DtBvB4D6BP4D7BP4DjDvB4DkDvB4DlDvB4DnDV4DvDvB4DxDV4DzDF4DpHvB4DzHvB4D2HvB5DsB3B5DtBnB5DuB3B5DvBzB5D6BP5D7BP5DhDf5DjDnB5DkDnB5DlDnB5DnDxB5DvDnB5DxDxB5DzDtB5D2DI5D3DI5D5DI5DhHf5DpHnB5DzHnB5D2HnB6DvBMhGiBjEhGnBjEhGtBRhGvBUhGhCWhGjChBhGnChBhGqCKhGvChBhGxChBhGzC_BhG0CpEhG1CLhG2ChDhG3ChDhG5ChEhG6COhGjDRhGkDRhGlDRhGmDbhGnDVhGvDRhGxDVhG0DbhG1DLhG2DtChG3DtChG4DOhG5DtChGhGWhGzGhBhG2GhBhGpHRhGzHRhG2HRhG6HLhG8HLzGsBHzGtBHzGuBHzGhCRzGqCOzG0CHzG2CNzG3CNzG4CJzG5CfzGjDHzGkDHzGlDHzGnDJzGvDHzGxDJzG2DFzG3DFzG5DFzGhGRzGpHHzGzHHzG2HH2GsBH2GtBH2GuBH2GhCR2GqCO2G0CH2G2CN2G3CN2G4CJ2G5Cf2GjDH2GkDH2GlDH2GnDJ2GvDH2GxDJ2G2DF2G3DF2G5DF2GhGR2GpHH2GzHH2G2HH6GsBR6GuBR6GvBf6GhCZ6GiCH6GjCN6GkCH6GlCH6GmCH6GnCN6GuCH6GvCN6GwCH6GxCN6GhGZ6GpGH6GzGN6G2GN8GsBR8GuBR8GvBf8GhCZ8GiCH8GjCN8GkCH8GlCH8GmCH8GnCN8GuCH8GvCN8GwCH8GxCN8GhGZ8GpGH8GzGN8G2GNhHiBpBhHnBpBhHsBVhHuBVhHvBFhH2DXhH3DXhH4DLhH5DXpHiBrBpHnBrBpHsBXpHuBXpHhDJpHmDNpHzDHpH0DNpH2DhBpH3DhBpH4DTpH5DhBpHhHJzHiBbzHnBbzHsBRzHuBRzHvBFzH3B9BzH0ChBzHmDLzH0DLzH2DnBzH3DnBzH4DlBzH5DnB2HiBb2HnBb2HsBR2HuBR2HvBF2H3B9B2H0ChB2HmDL2H0DL2H2DnB2H3DnB2H4DlB2H5DnB8MvKiM8LlJiJzLxL4IjKofvM8V_P","ic":"bofAofQE9uBukBBlFrKABmFEpfABlFvKABmFEpfABlFrKABmFY9UoSoEAkGhDBjCBvkBAjCiGhDnEA_oCAmEAiGiDBkCBwkBAkCkGiDpEApFABmFtKABlF5pBABmFtKABlFEpF1pBB2c_oCAB1cE9UiNBnFrKABoFEpfABnFvKABoFEpfABnFrKABoFofIcx-BsoB_ZAzPvGnFAqEA-FhDBlCB5HpLA4BpCgI7ChFAgFAgI8C5BqChhBA4BpCgI7ChFAgFAgI8C5BqCpLAB0CAuB-C6B6EoBvCWE_xC0C5LmF5UA9UlFMvxB7DoDA0EpCBzBAzByEnCnDAmDAuEoCB0BA0BwEqCM5hCAoDA0EpCBzBAzByEnCnDAmDAuEoCB0BA0BwEqCofCLtzC8uB9L9FrZ3M7UuKzmBpTtH1Dpf0P9UtK5gBsQhM9FB0PofGUx-BuK0IAkPmDwL4FsGyHBqEAqEqGyHuL4FiPmDzIAyIAiPlDuL3FqGxHBpEApEsGxHwL3FkPlDV1I8uB4KA8ShEsOlHkItJBrFArFiItJqOlH6ShE3KA2KA6SiEqOmHiIuJBsFAsFkIuJsOmH8SiE5KAG1ChNBzNtX_G7DlDrbmIB0PofMQx-BmwBgFAoIvCgFjEBvCAvC-EjEmIvC_EA-EAmIwC-EkEBwCAwCgFkEoIwCRvfvGsEA1DjBS5CkDpFtDlC6B7BqHpCzEAmEAiHiCmEyDBmCAkCoEyDkHkCpEAQhpCAoEAkHjCoExDBjCAlCmExDiHhCnEAyEAqHqC7B8BsDmCkDqFT6C0DkBL_hC1aA2CkJuEsP0CtJAsJAsPzCkJtEB1CBxE3jCAKzcAB8DA6BgGkDwKmC1GOmCpByCxDB_BBxEK5qDAnSAByEAgCyCyDnCqB0GNwKlCgGjDB5BofE1Bh8CqhBaUiCgBfSyCkB2F-BrCoB-D8ByDkFQuFxCuCyDNuG7B3CjB2G1C2H3HmBzIpDjEEFINBHAd3BJ6BNzBYKELKqE4CqBsH9CmDuGzC2GpIRnEIfU9BVdUlBgCpClBfoEtD4NvE9HPsIP4Q6BxG8C4EmCoF4FMqGvC-CTWOS-ByBuBkBcvQrQiBPiDbvBFqEZiI0BvCqB0ESwFiDZ2BYyByB4CPwBOuBI0ClBqBYX0BtBdRgCpBgF9BgEnCV5BMPBTExByCnDrChBofIKhrC8uBldABharkBAjCoFjdABnSvKABosB9uBAcB_ZxKABmFtKABmFrKABoFvKABnFjFoFBmFvKABlFrKABmFrKABlFtKABnFrKABlFtKABmFtKABlFxKABmFlFlFEzPmFBoFxKABnFElFAxKABlFvKAofCHxkBq5BB1c1PABtXtkBof3UA5U8UofEhBxLqhBa1EsF9H9FvD8FvDwPnDtJAl0BAkEAlDyBkDyBBiCBiCAmBS6CP4BzqBA6DAqGwB3CsB2F8CB0DAqGxLqChZuF2GsCyP0C_IGuIOyPzCjH3C-G3CmH3GL5yB5EAxB1CpB0CpBlDA1oBAqCqEiHiHjF2Cjd9FmFXofIEp5BinBxKABmFvKAUpF5hByIAiPoDqL2FuGyHBqEAqEwGyHsL2FkPoD1IA0IAkPnDsL1FwGxHBpEApEuGxHqL1FiPnDVzI8uB2KA6ShEqOlHiItJBrFArFkItJsOlH8ShE5KA4KA8SiEsOmHkIuJBsFAsFiIuJqOmH6SiE3KAEnFhnBxKAB0PvKAofIpBx-B22B-EA-H7C3BpCjgBABnFlKArPlS2B9DoK7D5JA4JA0K8DjC-DrPmSpQA0CtD9GpBBhd7uBABnFpoDABoF7uBABkd8GoB1CuDpQArPlS6B9DsK7D5JA4JA0K8DjC-DrPmSlKABoFjgBA2BqC-H8CM_ElFkCAkDxBBhBAhBiDxBjCAiCAiDyBBiBAiBkDyBD3f1N9H3JzPADxrC4J5H3JzPAofEXloDq5BnzCABnFpepLmHlB2K3EqGrGmBjHtCzDsCxDwJrF0MlDsOTlHmBoHkB4K4EsGsGoBkHrC0D2CkEmMkGnIsBpeqLKnapoBrPuEnPtEhE0IvN8F5RYhHmIhHlI5RXvN7FofEWx-B2pBzpBAqEAiGhDBlCBrKAlCkGhDtEAlFABrKAjBkDvBlCAtKAoCAgDwBBkBBsK1PAharKB0pBHxX5UApD-G1F_FtBB8U8FvBkHzFofMKx-BisB5M7DrDqHxL8EjPU3F8G7F7G_OTtL7EvDpHKzc3L5M7DrDqHtL8E_OU3F8G7F7G_OTtL7EvDpHKpgD2L5M7DrDqHxL8E_OU7F8G7F7G7OTtL7EzDpHE_M3dnfAB6hBpfAEzpB5hBnfAB0PpfAEpzCzPnfABgapfAofEYp-CgyBKgB6CiB7BArVAhB5HvMAhB6H7VA6BA6CpBLXjOtkBKlBoD9BtCA5eAxBgN5RAxB_MpeAsCAoD-BLmBEn2BiPlBuKxNAhBtKofEoBx4CgNB5HrKAB6HAmCiGiDnEAzPAqHA2LuD-G-FB0DAsCgD-D5C4B-FSyJ2D2FsFBkDAsBsB2CZmBxMAiEjCBjDApDgJvE1GA1PABlFyGA-IvEBpDApDgJvE1GA1PA4FAsJ5C0F3EhB5EuXgGS0J2D4FsFBkDAsBqB2CXmBvMAkEjCBjDApD-IvEzGAnGAMRYnBBXApD-IvEzGABnFoHA4LtDgH9FBzDBtKtKABuKAoF2KyI_IqCoH8CofGMx-B6UqEA-GkCmEyDBkCAmCsE0DxDgBxyB0O3c9Y-B9BqHrCfzE8hBkHAgN5B5FzB7KjDiHsB7HAyIAiPnDuL3FqGxHBpEApEwGxH1F5CFAwBXAlCvBXyBXmEAzBYBA-GwDmIwJBsFAuFkIuJsOkH8SiE5KAUl0BhaArFmIvJ_GvDBAyBXmEAvBYuBYAmCxBYBA0F6CwGyHBqEA-D3C0DpGwFoD9C4DxGofCKx-BwRpgB1JzIqSxcqMvlB0BzOoRzOnRvlBzBtcpMrIpSofIK5jC0KkOchKiFkKgF5BiHzPA2B7DvF1CqF3C3HbNzPoX5UA1P5HpPA-B0H3LsF2LmF3PA2PA3LlF2LrF_BzHpPAK5UnXB6H2HcrF4CuF2C3B8DzPA4B9GlK_EkKhFQpT2tBsVAtP1HsP1HB1KA1KrP1HqP1HrVAqVArP2HqP2HB2KA2KtP2HsP2HofIVx-BuKuHAmN6C-JgF2F0GB4DA6D4FyGgKiFoN6CxHAwHAoN5CgKhF4FxGB5DA3D2FzG-J_EmN5CvHAa1kB6gBtH2D2BgByD6B_BcrH3D-FuC-O4CnIA2JA-QzD6MtGmHvIB7EA5EoHvI8MtGgR1D5JA4JAgR2D8MuGoHwIB6EAmEuFuHEzuBlOxKAB0PvKAE9UmSnfABlFpfAofGTpgBk4Bh-B9ehLwFtH1D7MtG1QnIwBZAjCvBX3D7BuBXmEAzBY3QoIzMrGrH0DhLyF_9B-eBsHFphC1T5YsMBqH3OA3YpMS_KrU3OwHvL3FjLwFnH1D9MtGzQpIuBXAjCxBX5D7BwBXoEAxBY9QoI1MrGtH0D_KyFofGcp5Bq5BBtFqJRuP_E-J3HjB1E7KABnF9KAkB1EgK3HwP_EtJRBtFxKABuFsJSwPgFgK4HlB2E9KABoF7KAiB2E-J4HuPgFrJSBuFcvKzKB_ExKAB-EwGP4KzDoHrFlBnD_JABnF9JAenDmHrF2KzDvGRBgFvKAB9EuGQ2K0DmHsFjBoDhKABoF7JAgBoDoHsF4K0DM5LnMiCAiDxBBhBAhBkDxBlCAkCAkDyBBiBAiBiDyBofE8BtmDslB7BwC5J6ByDkEqMwGjIgCjEzE3EkBlE2EqEauJgB_EAiEA-HX3DR1D5E_EdzD8EmI5B-MlG_DhEpJhCjCrCrJiC2BlC-B3EBvCAhCwB_DlB7B1J6B9BtC3J7B0DjEsMvGlI_BlE0E5EhBjE1EsEbwJfhFAkEAgIY5DSzD6EhFe1D7EoI6BgNmGhEiEnJiCpCuCtJjC0BmCgC4EBwCAiCuBgEjB8BQvlBrW-HzBqQmBmN8EnDgEmDgEsCmI4J0GhI0BgI0BsQlBoN7EpD_DoD_DmClI6JzGofUR59CuXsEAgHjCoEvDBlCAlCmEvD-GjCrEAiFA-H-CzBoCjGABoFlGA0BoCgI-CMlFlFiCAiDxBBhBAhBkDxBlCAkCAkDyBBiBAiBiDyBMjCuXkDAsEmCBwBAyBqEmCjDAiDAqElCBxBAvBsElCVlDkO4FAwJ5C0F3EB7CApCmEpFmGhFiGlEmEtCBAAAmEuCiGmEmGiFmEqFBqCA8C0F4EwJ6C5FAS3vBxlBlGABnFjGAyBnC-H9CjFAqEA-GkCmEwDBmCAyC8FgExEaBiDxKABhDgHnBMnMvDiCAiDxBBhBAhBkDxBlCAkCAkDyBBiBAiBiDyBSjCukBsEAgHjCoEvDBlCAxC6F_DvEZBhDvKABiDuEa6FgEByCAmCoEwDgHkCtEAMBlFiCAiDxBBhBAhBkDxBlCAkCAkDyBBiBAiBiDyBE9XvkBBoFxKABnFEnf0PvKABoFxKAofGsB59Cq5BqCA2ExBmDrCBpB3pBAAqBmDsC2EyBrCA7UABtXApBkDrC4ExB1CAtLAkBxCwFvEsK9ChILBtF6FNqGtC2C3CS_BBA5pBAAASgC2C4CqGuC7FOBuFgIMsK-CwFwElByCtLA0CA4EyBkDsCBqBBuXErzCtXrKABmStKAE9oClSrKABmStKAofCHluCuKnfAB6UnZA9oBuU9oBtUnZAagg4BZBHBCBBBNBLBUBVBDBGBWBTBJBPBOBSBIBQBRBXBFBYBMBaBEBKAAAAAAAAAAAofAof0P"};
const ART_ICON_CODES = {"trophy":57344,"flag":57345,"car":57346,"calendar":57347,"megaphone":57348,"judge":57349,"stopwatch":57350,"swords":57351,"chart":57352,"fire":57353,"target":57354,"steering":57355,"helmet":57356,"road":57357,"podium":57358,"star":57359,"flash":57360,"smoke":57361,"speed":57362,"tire":57363,"drivers":57364,"track":57365,"medal":57366,"up":57367,"clock":57368,"info":57369};
// @@ART-DATA-END
