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
 *   0.5.2: az üzenetek a gamingbot képes boardjainak módján: components v2, az üzenet maga a kép (embed-keret és
 *   szöveg nélkül), a képeket ez a script rajzolja (Inter, a bot témái, dobogó, avatarok – lent, „KÉPEK”), QuickChart
 *   nélkül; kép nélkül szöveges kártya. do=style (a képek kinézete, mint a bot „Képes boardok” beállítása) ·
 *   do=demo&notes=1 (minden üzenetfajta egyszer, kitalált adatokkal). A szerkesztőben futtatható: mintaDiscord().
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

// ---- Discord messages (0.5.2), the gamingbot's way: the message IS the picture (components v2: a media gallery, no
// embed frame, no text around it); a live board gets one short line under its picture (what happens now). Without a
// picture (DISCORD_IMAGE = 0, or the drawing failed) the text goes into a card with an accent colour, like the bot's
// text boards (## title, the text, -# footer). Mentions never ping; a board (re)posted is silent (@silent), news (a new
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
  const footer = res.drivers + ' pilóta · ' + res.runs + ' futás · saját gépen mért pont, nullás és bírói levonás nélkül';
  const png = dcDraw_('TOP', function () {
    return artLeaderboard_({
      title: 'TOP 5 · ' + where, icon: 'trophy', side: all ? '' : (layout || ''), sub: 'Minden idők legjobbjai · pilótánként a legjobb futás',
      entries: top.map(function (e) { return { name: e.name, value: dcNum_(e.final), unit: 'pont', extra: all ? dcTrack_(e.track) : (e.car || '') }; }),
      section: byCar.length ? { title: 'Autónként a legjobb', icon: 'car', rows: byCar.map(function (e) { return { left: e.car, mid: e.name, value: dcNum_(e.final) }; }) } : null,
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
  const chips = [];
  if (e.car) chips.push({ icon: 'car', text: e.car });
  if (prev) chips.push({ text: 'Előző: ' + prev.name + ' · ' + dcNum_(prev.final) });
  if (prev && Number(e.final) > Number(prev.final)) chips.push({ icon: 'chart', text: '+' + dcNum_(Number(e.final) - Number(prev.final)) + ' pont' });
  const png = dcDraw_('pályacsúcs', function () {
    return artCard_({ tone: 'gold', kicker: { icon: 'trophy', text: 'Új pályacsúcs!' }, title: e.name, subtitle: where || '',
      big: { value: dcNum_(e.final), unit: 'pont' }, avatar: e.name, crown: true, chips: chips }, 'palyacsucs.png');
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
    const data = { title: name, icon: 'trophy', side: day, sub: 'Végeredmény · ' + where, entries: top.concat(rest),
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
  const data = { title: name, side: 'Kvalifikáció', sub: where + ' · ' + day + ' · ' + ok.length + (order.length > ok.length ? ' / ' + order.length : '') + ' pilóta',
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
  return { title: String(ev.name || 'CHT verseny').slice(0, 120), side: 'Top ' + (ev.bracket && ev.bracket.size || '') + ((curRound || open) && !done ? ' · ' + (curRound || open) : ''),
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
    return { ok: true, style: artStyle_(), themes: Object.keys(ART_THEMES) };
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
  top: ['TOP 5 pályánként', 'TOP csatorna. Magától frissül, ha valaki bekerül a TOP 5-be: mindig ugyanez az egy üzenet szerkesztődik (nem jön új, nem értesít). Ha többféle autóval mentek, autónként a legjobb is.'],
  record: ['Új pályacsúcs', 'TOP csatorna. Külön üzenet, ha megdől az 1. hely – ez értesít (a TOP-üzenet szerkesztése nem).'],
  weekly: ['Heti összefoglaló', 'TOP csatorna. Hétfő reggel 8 után az első futás küldi: az előző hét számai, ami történt, és a hét legjobb három pilótája.'],
  announce: ['Verseny-bejelentő', 'Verseny csatorna. A versenyigazgató küldi a játékból (új versenynél a „Bejelentés Discordra” pipa, később a Verseny fülön ugyanilyen nevű gomb).'],
  quali: ['Verseny – kvalifikáció', 'Verseny csatorna. Egy üzenet, ami végig frissül a versenyen. A képe a kvali-táblázat; alatta egy sor: ki megy most és ki készül – ha csak ez változik, a kép marad.'],
  bracket: ['Verseny – tábla', 'Ugyanaz az üzenet a tábla alatt: a kép az ágrajz (a mostani csata kiemelve), alatta élőben: hányadik futás, ki vezet, fut / a bírók szavaznak / továbbjut.'],
  done: ['Verseny – végeredmény', 'Ugyanaz az üzenet a végén: dobogó és helyezések, a bírók egyetértése; alatta az ágrajz, és letölthető fájlként a négyzetes Facebook-kép (a játék „Facebook-kép” gombja is ezt nyitja meg).'],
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
  if (hTop && notes) dcSend_(hTop, 'post', null, { components: [dcCard_(0x5865F2, 'CHT Drift Judge – minta-üzenetek', 'Minden, amit a program Discordra küld, egy-egy példával, kitalált nevekkel és pontokkal. A képek a gamingbot képes boardjainak stílusában készülnek.', 'Minta')], silent: true });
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
  const chips = [];
  if (ev.start) chips.push({ icon: 'calendar', text: String(ev.start).slice(0, 60) });
  if (ev.season) chips.push({ icon: 'trophy', text: String(ev.season) + (ev.round ? ' · ' + ev.round : '') });
  const lines = ['Kvalifikáció: 2 futás, a jobb számít', 'Utána ' + size + ' tandem tábla', 'Versenyigazgató: ' + (ev.director && ev.director.name || '?')];
  if (ev.note) lines.push(String(ev.note).slice(0, 160));
  const png = dcDraw_('bejelentés', function () {
    return artCard_({ tone: 'sky', kicker: { icon: 'megaphone', text: 'Új verseny' }, title: String(ev.name || 'CHT verseny'), subtitle: where,
      emblem: 'flag', chips: chips, lines: lines, footer: 'Az állás ebben a csatornában frissül' }, 'bejelento.png');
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
    return artStats_({ title: 'A hét összefoglalója', icon: 'trophy', side: side, kpis: kpis, facts: facts,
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
    return artLeaderboard_({ title: s.name, icon: 'trophy', side: s.rounds.length + ' forduló', sub: 'Bajnoki állás · ' + s.rounds.join(', '),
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

// ==== KÉPEK (0.5.2): a pure-JS picture maker =====================================================================
// The Discord pictures are drawn here, in the style of the gamingbot's picture boards (its assets/boards/board.css):
// a see-through picture over every member's own Discord background, the Inter font, the bot's theme colours, the
// podium with the crown, avatars with initials, chips and number tiles. Apps Script has no browser (the bot draws its
// boards with Chromium), so shapes, text and the PNG file are made by this code; the same code runs in the tests.
// Everything is measured in CSS pixels (as in board.css) and drawn ART scale times bigger (2: sharp on a phone).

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
// returns { c: [premultiplied] } for a plain colour, or { f: function (x, y, out) } (x, y in device px)
function artPaint_(p, s) {
  if (Array.isArray(p)) return { c: [p[0] * p[3], p[1] * p[3], p[2] * p[3], p[3]] };
  const tmp = [0, 0, 0, 0];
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
// o: { alpha, rot (degrees, around the centre), shadow: { y, blur, c } (CSS drop-shadow) }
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
  if (o.gray) {   // a lost duel's avatar: grayscale(.7)
    for (let i = 0; i < bw * bh; i++) {
      const r = buf[i * 4], gg = buf[i * 4 + 1], b = buf[i * 4 + 2], l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      buf[i * 4] = r + (l - r) * o.gray; buf[i * 4 + 1] = gg + (l - gg) * o.gray; buf[i * 4 + 2] = b + (l - b) * o.gray;
    }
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

// ---- fonts (Inter, the bot's font): decoded once from ART_FONT_DATA (tools/build_art_data.py)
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
// a text's weight (CSS font-weight) and size → one of the four drawn Inter instances
function artFontKey_(weight, size) {
  if (size >= 24 && weight >= 800) return 'd8';
  if (weight >= 760) return 't8';
  if (weight >= 660) return 't7';
  return 't6';
}
function artBase_(ch) { try { return ch.normalize('NFD').charAt(0); } catch (err) { return ch; } }
// only what the font can draw (emoji and other scripts are left out, as the bot's casino pictures do)
function artClean_(text, font) {
  const f = artFont_(font || 't7');
  let out = '';
  for (const ch of String(text === undefined || text === null ? '' : text)) {
    const c = ch.codePointAt(0);
    if (c === 0x2192) { out += '→'; continue; }   // drawn by hand
    if (f.glyph[c] !== undefined) out += ch;
    else if (c === 9 || c === 10) out += ' ';
  }
  return out.replace(/\s+/g, ' ').trim();
}
// text style: { size, weight, color, ls (letter-spacing, em), tnum, align, max (width: …), shadow (bool) }
function artLayout_(text, st) {
  const key = artFontKey_(st.weight || 700, st.size);
  const f = artFont_(key);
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
  const f = artFont_(artFontKey_(st.weight || 700, st.size));
  const asc = f.m.asc / 1000 * st.size, desc = -f.m.desc / 1000 * st.size;
  return ((lh || 1.3) * st.size - (asc + desc)) / 2 + asc;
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
  const pad = 6 + (st.shadow ? 8 : 0) + (st.outline ? Math.ceil(st.outline * s) + 2 : 0);
  const asc = L.f.m.asc / 1000 * st.size, desc = -L.f.m.desc / 1000 * st.size;
  const mx = Math.floor(left * s) - pad, my = Math.floor((base - asc - 2) * s) - pad;
  const mw = Math.ceil(L.w * s + 2 * pad + 4 * s), mh = Math.ceil((asc + desc + 4) * s + 2 * pad);
  const R = new ArtRaster_(mw, mh);
  const ox = left * s - mx, oy = base * s - my;
  L.items.forEach(function (it) {
    const gx = ox + it.x * s;
    if (it.arrow) {   // a simple arrow at the x-height middle
      const sz = st.size * s, th = Math.max(1.2, sz * (st.weight >= 760 ? 0.095 : 0.08)), mid = oy - 0.36 * sz, x0 = gx + 0.08 * sz, x1 = gx + it.w * s - 0.08 * sz;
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
const ART_ICONS_ = {};
function artIcon_(name) {
  if (ART_ICONS_[name] !== undefined) return ART_ICONS_[name];
  let img = null;
  try { img = ART_ICON_DATA[name] ? artPngDecode_(artB64_(ART_ICON_DATA[name])) : null; } catch (err) { img = null; }
  ART_ICONS_[name] = img;
  return img;
}

// ---- the finished picture: straight RGBA bytes, the empty edge cut off, a see-through margin kept (6 CSS px, more
// where a phone's rounded corner would cut something), as the bot's board_render.trim_transparent does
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
const ART_TRIM_ALPHA = 3, ART_EDGE_PAD = 6, ART_PHONE_W = 290, ART_PHONE_R = 16, ART_CORNER_ALPHA = 40;
function artTrim_(rgba, w, h, pad) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (rgba[(y * w + x) * 4 + 3] > ART_TRIM_ALPHA) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return { d: rgba, w: w, h: h };
  const cw = x1 - x0 + 1, chh = y1 - y0 + 1;
  // phone-safe margin
  const A = function (x, y) { return rgba[((y0 + y) * w + x0 + x) * 4 + 3]; };
  const hit = function (pd, r) {
    const reach = Math.min(Math.floor(r) - pd + 1, cw, chh);
    if (reach <= 0) return false;
    const tw = cw + 2 * pd, th = chh + 2 * pd;
    const corners = [[r, r, false, false], [tw - r, r, true, false], [r, th - r, false, true], [tw - r, th - r, true, true]];
    for (let c = 0; c < 4; c++) {
      const k = corners[c];
      for (let dy = 0; dy < reach; dy++) {
        const y = k[3] ? chh - 1 - dy : dy, py = y + pd + 0.5;
        for (let dx = 0; dx < reach; dx++) {
          const x = k[2] ? cw - 1 - dx : dx, px = x + pd + 0.5;
          if ((px - k[0]) * (px - k[0]) + (py - k[1]) * (py - k[1]) > r * r && A(x, y) > ART_CORNER_ALPHA) {
            if ((px < r || px > tw - r) && (py < r || py > th - r)) return true;
          }
        }
      }
    }
    return false;
  };
  for (;;) {
    const r = ART_PHONE_R * Math.max(1, (cw + 2 * pad) / ART_PHONE_W);
    if (pad >= r || !hit(pad, r)) break;
    pad += Math.max(1, Math.round(r / 16));
  }
  const W = cw + 2 * pad, Hh = chh + 2 * pad, out = new Uint8Array(W * Hh * 4);
  for (let y = 0; y < chh; y++) out.set(rgba.subarray(((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + cw) * 4), ((y + pad) * W + pad) * 4);
  return { d: out, w: W, h: Hh };
}
// the canvas → PNG bytes; trim: cut the see-through edge (the clear boards), else the picture as it is
ArtCanvas_.prototype.png = function (trim) {
  let px = this.pixels(), w = this.pw, h = this.ph;
  if (trim) { const t = artTrim_(px, w, h, Math.round(ART_EDGE_PAD * this.s)); px = t.d; w = t.w; h = t.h; }
  return { bytes: artPng_(px, w, h), w: w, h: h };
};

// ---- the look: the gamingbot's "🖼️ Képes boardok" settings, here in the Script Properties (ART_STYLE, JSON; set with
// ?key=…&action=discord&do=style). Defaults = the bot's defaults: see-through background, light text, the "Alap" theme.
const ART_THEMES = {
  alap: { night: '#1A1220', panel: '#241A2C', text: '#F4EEF7', muted: '#A99BB5', gold: '#F5C451', mint: '#4FE3A1', pink: '#FF7EB6', sky: '#6EC8FF', accent: '#E91E8C' },
  midnight: { night: '#0F1626', panel: '#18233A', text: '#EEF3FF', muted: '#93A3C4', gold: '#FFD166', mint: '#5EEAD4', pink: '#F472B6', sky: '#7DD3FC', accent: '#60A5FA' },
  neon: { night: '#0D0B1A', panel: '#1A1530', text: '#F7F4FF', muted: '#A49BC9', gold: '#FFE14D', mint: '#39FF9F', pink: '#FF3DA5', sky: '#3DD9FF', accent: '#B14DFF' },
  forest: { night: '#111A14', panel: '#1B2820', text: '#EEF5EF', muted: '#9DB3A3', gold: '#E9C46A', mint: '#7BD389', pink: '#F4A6B7', sky: '#8ECAE6', accent: '#52B788' },
  sunset: { night: '#1F1218', panel: '#2E1A22', text: '#FFF1EC', muted: '#C7A3A8', gold: '#FFB347', mint: '#7EE0B5', pink: '#FF6F91', sky: '#9AD1F5', accent: '#FF7A45' },
  light: { night: '#F6F3FA', panel: '#FFFFFF', text: '#1E1528', muted: '#6E6280', gold: '#C98A0B', mint: '#11A36B', pink: '#E0457F', sky: '#2F86D6', accent: '#C2187A' }
};
const ART_STYLE_DEFAULT = { background: 'clear', ink: 'light', theme: 'alap', colors: {}, radius: 18, glow: 100, scale: 2 };
function artStyleClean_(o) {
  o = o || {};
  const n = function (v, lo, hi, d) { v = Number(v); return isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d; };
  const colors = {};
  Object.keys(o.colors || {}).forEach(function (k) { if (ART_THEMES.alap[k] && /^#[0-9a-fA-F]{6}$/.test(String(o.colors[k]))) colors[k] = String(o.colors[k]); });
  return {
    background: o.background === 'theme' ? 'theme' : 'clear',
    ink: ['light', 'outline', 'dark'].indexOf(o.ink) >= 0 ? o.ink : 'light',
    theme: ART_THEMES[o.theme] ? o.theme : 'alap',
    colors: colors,
    radius: n(o.radius, 0, 32, 18), glow: n(o.glow, 0, 200, 100), scale: [1, 2, 3].indexOf(Number(o.scale)) >= 0 ? Number(o.scale) : 2
  };
}
function artStyle_() {
  let o = {};
  try { o = JSON.parse(PropertiesService.getScriptProperties().getProperty('ART_STYLE') || '{}') || {}; } catch (err) { o = {}; }
  return artStyleClean_(o);
}
function artPalette_(st) {
  const t = Object.assign({}, ART_THEMES[st.theme], st.colors);
  const P = {};
  Object.keys(t).forEach(function (k) { P[k] = artHex_(t[k]); });
  if (st.background === 'clear') {
    // board.css .board.clear: the content only, over everybody's own Discord background
    P.text = artHex_(st.ink === 'dark' ? '#060607' : (st.ink === 'outline' ? '#FFFFFF' : '#F2F3F5'));
    P.muted = artHex_(st.ink === 'dark' ? '#4E5058' : (st.ink === 'outline' ? '#E3E5E8' : '#B5BAC1'));
    P.panel = artRgba_(128, 128, 128, 0.16); P.soft = artRgba_(128, 128, 128, 0.14);
    P.line = artRgba_(128, 128, 128, 0.30); P.track = artRgba_(128, 128, 128, 0.34);
    P.night = artHex_('#2B2D31');
  } else {
    P.soft = artMix_(P.text, 0.07, ART_CLEAR_); P.line = artMix_(P.text, 0.09, ART_CLEAR_); P.track = artMix_(P.text, 0.12, ART_CLEAR_);
  }
  return P;
}

// ---- a board: what is drawn is collected first (the height is known only at the end), then drawn and saved
function ArtBoard_(w, kind, opt) {
  opt = opt || {};
  this.st = opt.style || artStyle_();
  if (opt.opaque) this.st = Object.assign({}, this.st, { background: 'theme', ink: 'light' });
  this.clear = this.st.background === 'clear';
  this.P = artPalette_(this.st);
  this.W = w; this.kind = kind; this.tone = opt.tone || 'gold';
  this.pad = this.clear ? [6, 4, 4, 4] : (opt.wide ? [16, 18, 14, 18] : [20, 22, 18, 22]);
  if (opt.pad) this.pad = opt.pad;
  this.x = this.pad[3]; this.cw = w - this.pad[1] - this.pad[3]; this.y = this.pad[0];
  this.fixedH = opt.height || 0;
  this.ops = [];
}
ArtBoard_.prototype.op = function (f) { this.ops.push(f); };
// a text style: size, weight, colour (+ letter-spacing, tabular numbers, line-height …), with the ink's shadow / outline
ArtBoard_.prototype.T = function (size, weight, color, more) {
  const st = { size: size, weight: weight, color: color || this.P.text, lh: 1.3 };
  if (this.clear && this.st.ink === 'light') st.shadow = true;
  if (this.clear && this.st.ink === 'outline') st.outline = size >= 30 ? 3 : 2.2;
  return Object.assign(st, more || {});
};
ArtBoard_.prototype.num = function (size, color, more) { return this.T(size, 850, color, Object.assign({ ls: -0.035, tnum: true }, more || {})); };
ArtBoard_.prototype.w = function (text, st) { return artMeasure_(st.max ? artFit_(text, st, st.max) : text, st); };
ArtBoard_.prototype.text = function (text, x, y, st) {
  text = String(text === undefined || text === null ? '' : text);
  const w = this.w(text, st);
  this.op(function (C, ox, oy) { C.text(text, x + ox, y + oy, st); });
  return w;
};
ArtBoard_.prototype.rr = function (x, y, w, h, r, paint, o) {
  const shift = function (p, ox, oy) {
    if (Array.isArray(p)) return p;
    if (p.lin) return { lin: [p.lin[0] + ox, p.lin[1] + oy, p.lin[2] + ox, p.lin[3] + oy], stops: p.stops };
    return { rad: [p.rad[0] + ox, p.rad[1] + oy, p.rad[2], p.rad[3]], stops: p.stops };
  };
  this.op(function (C, ox, oy) { C.rrect(x + ox, y + oy, w, h, r, shift(paint, ox, oy), o); });
};
ArtBoard_.prototype.icon = function (name, x, y, size, o) {
  const img = artIcon_(name);
  if (!img) return;
  o = Object.assign({}, o || {});
  if (this.clear && !o.noShadow) o.shadow = o.shadow || { y: 1, blur: 2, c: [0, 0, 0, 0.35] };
  this.op(function (C, ox, oy) { C.image(img, x + ox, y + oy, size, size, o); });
};
// the line box height of a text style
function artLh_(st) { return st.size * (st.lh || 1.3); }
// initials and a colour of their own for a name (the bot's boards.initials / hue_for)
function artInitials_(name) {
  const words = String(name || '').replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(function (w) { return w; });
  if (!words.length) return '?';
  const first = function (w) { return Array.from(w)[0].toUpperCase(); };
  return words.length === 1 ? first(words[0]) : first(words[0]) + first(words[1]);
}
function artHue_(name) {
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(name || ''), Utilities.Charset.UTF_8);
  return (((d[0] & 255) << 8) | (d[1] & 255)) % 360;
}
// an avatar: initials on a gradient of the name's own colour; o: { ring: colour, ringW, glow: colour, gray }
ArtBoard_.prototype.avatar = function (name, x, y, size, o) {
  o = o || {};
  const hue = artHue_(name), ini = artInitials_(artClean_(name) || name);
  const P = this.P;
  if (o.glow) this.rr(x, y, size, size, size / 2, artAlpha_(o.glow, 0.55 * (this.st.glow / 100)), { blur: o.glowBlur || 26 });
  let inner = 0;
  if (o.ring) { this.rr(x, y, size, size, size / 2, o.ring); inner = o.ringW || 3; }
  const d = size - 2 * inner, ix = x + inner, iy = y + inner;
  let c1 = artHsl_(hue + 30, 85, 70), c2 = artHsl_(hue, 70, 45);
  if (o.gray) { const g = function (c) { const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; return [c[0] + (l - c[0]) * o.gray, c[1] + (l - c[1]) * o.gray, c[2] + (l - c[2]) * o.gray, 1]; }; c1 = g(c1); c2 = g(c2); }
  this.rr(ix, iy, d, d, d / 2, { rad: [ix + 0.3 * d, iy + 0.25 * d, 1.026 * d], stops: [[0, c1], [0.7, c2]] });
  const fs = o.font || Math.max(10, Math.round(size * 0.46));
  const st = this.T(fs, 800, [1, 1, 1, 1], { align: 'center', lh: 1.3 });
  if (this.clear && this.st.ink === 'dark') st.shadow = true;
  this.text(ini, x + size / 2, y + size / 2 - artLh_(st) / 2, st);
  void P;
};
// a chip (board.css .chip): soft background, thin edge, round ends; returns its width
ArtBoard_.prototype.chipW = function (text, iconName, o) {
  o = o || {};
  const st = this.T(o.size || 15, o.weight || 700, o.color);
  return 9 + (iconName ? 19 + 7 : 0) + this.w(text, st) + 12 + 2;
};
ArtBoard_.prototype.chip = function (x, y, text, iconName, o) {
  o = o || {};
  const st = this.T(o.size || 15, o.weight || 700, o.color, o.max ? { max: o.max } : null);
  const tw = this.w(text, st), w = 9 + (iconName ? 19 + 7 : 0) + tw + 12 + 2, h = artLh_(st) + 10 + 2;
  this.rr(x, y, w, h, h / 2, o.bg || this.P.soft);
  this.rr(x, y, w, h, h / 2, o.border || this.P.line, { stroke: 1 });
  let tx = x + 1 + 9;
  if (o.dot) { this.rr(tx + 2, y + h / 2 - 5, 10, 10, 5, o.dot); tx += 19; }
  else if (iconName) { this.icon(iconName, tx, y + (h - 19) / 2, 19); tx += 19 + 7; }
  this.text(text, tx, y + 6, st);
  return w;
};
// chips in rows (wrapping); returns the height used
ArtBoard_.prototype.chips = function (x, y, maxW, list, center) {
  const self = this, gap = 7, rows = [[]];
  let lineW = 0;
  list.forEach(function (c) {
    const w = Math.min(maxW, self.chipW(c.text, c.icon, c));
    if (lineW && lineW + gap + w > maxW) { rows.push([]); lineW = 0; }
    rows[rows.length - 1].push({ c: c, w: w });
    lineW += (lineW ? gap : 0) + w;
  });
  let yy = y;
  rows.forEach(function (row) {
    if (!row.length) return;
    const total = row.reduce(function (s, r) { return s + r.w; }, 0) + gap * (row.length - 1);
    let xx = center ? x + (maxW - total) / 2 : x;
    let h = 0;
    row.forEach(function (r) {
      const o = Object.assign({}, r.c, { max: maxW - 40 });
      self.chip(xx, yy, r.c.text, r.c.icon, o);
      h = artLh_(self.T(r.c.size || 15, 700)) + 12;
      xx += r.w + gap;
    });
    yy += h + 6;
  });
  return yy - y - 6;
};
// the header (board.css .head): icon, title, the side text on the right; returns the height used
ArtBoard_.prototype.header = function (title, iconName, side, wide) {
  const x = this.x, y = this.y, cw = this.cw;
  const hst = this.T(wide ? 20 : 21, 800, null, { ls: -0.02, lh: 1.15 });
  const sst = this.T(15, 600, this.P.muted);
  const rowH = Math.max(iconName ? 26 : 0, artLh_(hst));
  let tx = x;
  if (iconName) { this.icon(iconName, x, y + (rowH - 26) / 2, 26); tx += 36; }
  const sideW = side ? this.w(side, sst) : 0;
  hst.max = x + cw - tx - (side ? sideW + 12 : 0);
  this.text(title, tx, y + (rowH - artLh_(hst)) / 2, hst);
  if (side) this.text(side, x + cw, y + (rowH - artLh_(sst)) / 2, Object.assign({}, sst, { align: 'right' }));
  this.y += rowH;
  return rowH;
};
ArtBoard_.prototype.sub = function (text, mt) {
  const st = this.T(15.5, 600, this.P.muted, { max: this.cw });
  this.y += mt === undefined ? 5 : mt;
  this.text(text, this.x, this.y, st);
  this.y += artLh_(st);
};
ArtBoard_.prototype.sec = function (text, iconName, mt, x, w) {
  const st = this.T(15, 800, this.P.muted);
  this.y += mt === undefined ? 16 : mt;
  let tx = x === undefined ? this.x : x;
  const h = artLh_(st);
  if (iconName) { this.icon(iconName, tx, this.y + (h - 19) / 2, 19); tx += 26; }
  this.text(text, tx, this.y, Object.assign({}, st, { max: (w || this.cw) - (tx - (x === undefined ? this.x : x)) }));
  this.y += h + 8;
};
ArtBoard_.prototype.footer = function (text) {
  if (!text) return;
  const st = this.T(15, 600, this.P.muted);
  this.y += 14;
  this.y += this.para(text, this.x, this.y, st, this.cw, 2);
};
// a text over at most maxLines lines; returns the height used
ArtBoard_.prototype.para = function (text, x, y, st, maxW, maxLines) {
  const self = this, lines = artWrap_(text, st, maxW, maxLines || 2);
  lines.forEach(function (l, i) { self.text(l, x, y + i * artLh_(st), st); });
  return lines.length * artLh_(st);
};
// a ranked row (board.css .row): rank or medal, avatar, name, value (+ small extra); h 28
ArtBoard_.prototype.row = function (x, y, w, e, o) {
  o = o || {};
  const P = this.P;
  const fs = o.small ? 14.5 : 15.5, av = o.small ? 24 : 28, rkW = o.small ? 22 : 26, gap = o.small ? 7 : 9;
  const h = av, st = this.T(fs, 650, e.muted ? P.muted : null);
  const ty = y + (h - artLh_(st)) / 2;
  if (o.medal && e.rank >= 1 && e.rank <= 3) this.icon('medal_' + e.rank, x + rkW - 21, y + (h - 21) / 2, 21);
  else this.text(e.rankText || (e.rank ? e.rank + '.' : '–'), x + rkW, ty + 0.5, this.T(o.small ? 14 : 15, 800, P.muted, { align: 'right' }));
  let cx = x + rkW + gap;
  if (e.name && !o.noAvatar) { this.avatar(e.name, cx, y, av, { gray: e.muted ? 0.7 : 0 }); cx += av + gap; }
  // the value (and the extra in small letters) on the right
  const vst = this.T(fs, 800, e.valueColor || (e.muted ? P.muted : null), { tnum: true });
  const xst = this.T(13, 600, P.muted);
  const valW = e.value ? this.w(e.value, vst) : 0;
  const extW = e.extra && !o.noExtra ? this.w(e.extra, xst) + 3 : 0;
  let rx = x + w;
  if (extW) { this.text(e.extra, rx, ty + (artLh_(st) - artLh_(xst)) / 2 + 1.5, Object.assign({}, xst, { align: 'right' })); rx -= extW + 3; }
  if (valW) { this.text(e.value, rx, ty, Object.assign({}, vst, { align: 'right' })); rx -= valW; }
  const nst = Object.assign({}, st, { max: Math.max(20, rx - cx - 10) });
  if (e.strike) nst.color = P.muted;
  this.text(e.label || e.name, cx, ty, nst);
  return h;
};

// ---- the podium (board.css .pod / .p, the "side" and "stack" sizes of the wide layout). entries: the first three
// { name, value, unit, extra }; returns the height used. size: 'side' | 'stack' | 'big'
ArtBoard_.prototype.podium = function (x, y, w, entries, size) {
  const P = this.P;
  const S = {
    side: { pw: 88, gap: 8, av: [66, 54, 50], fs: [25, 21, 19], step: [50, 36, 26], sfs: 22, nm: 14.5, amt: 14 },
    stack: { pw: 120, gap: 10, av: [62, 52, 48], fs: [24, 20, 18], step: [46, 34, 24], sfs: 22, nm: 16, amt: 15 },
    big: { pw: 136, gap: 12, av: [82, 66, 60], fs: [30, 25, 23], step: [84, 60, 44], sfs: 30, nm: 16, amt: 15 }
  }[size || 'side'];
  const order = [1, 0, 2].filter(function (i) { return entries[i]; });
  const total = order.length * S.pw + (order.length - 1) * S.gap;
  let cx = x + (w - total) / 2;
  const nst = this.T(S.nm, 800), ast = this.T(S.amt, 700, P.muted), est = this.T(14, 600, P.muted);
  const colH = function (i, e) {
    return (i === 0 ? 27 : 0) + S.av[i] + 7 + artLh_(nst) + artLh_(ast) + (e.extra ? artLh_(est) : 0) + 8 + S.step[i];
  };
  let H = 0;
  order.forEach(function (i) { H = Math.max(H, colH(i, entries[i])); });
  const rings = [P.gold, artHex_('#D5DDE6'), artHex_('#E39B62')];
  const steps = [
    { lin: [0, 0, 0, 1], stops: [[0, P.gold], [1, artMix_(P.gold, 0.55, ART_BLACK_)]] },
    { lin: [0, 0, 0, 1], stops: [[0, artHex_('#DDE4EC')], [1, artHex_('#7D8794')]] },
    { lin: [0, 0, 0, 1], stops: [[0, artHex_('#E9A06A')], [1, artHex_('#8A4E26')]] }];
  const stepInk = [artMix_(P.gold, 0.3, ART_BLACK_), artHex_('#3B424B'), artHex_('#4A240C')];
  const self = this;
  order.forEach(function (i) {
    const e = entries[i];
    let yy = y + H - colH(i, e);
    const mid = cx + S.pw / 2;
    if (i === 0) { self.icon('crown', mid - 17, yy, 34, { rot: -6 }); yy += 27; }
    const a = S.av[i];
    self.avatar(e.name, mid - a / 2, yy, a, { ring: rings[i], ringW: 3, font: S.fs[i], glow: i === 0 ? P.gold : null });
    yy += a + 7;
    // a long name: smaller (down to 12 px, on the same line height) before it is cut
    const nmax = S.pw + (size === 'side' ? 10 : 0);
    let nfs = S.nm;
    while (nfs > 12 && self.w(e.name, Object.assign({}, nst, { size: nfs })) > nmax) nfs -= 0.5;
    self.text(e.name, mid, yy + (artLh_(nst) - nfs * 1.3) / 2, Object.assign({}, nst, { size: nfs, align: 'center', max: nmax }));
    yy += artLh_(nst);
    // value: bold in the text colour, the unit muted
    const vst = self.T(S.amt, 800, null, { tnum: true }), ust = ast;
    const vw = e.value ? self.w(e.value, vst) : 0, uw = e.unit ? self.w(' ' + e.unit, ust) : 0;
    const start = mid - (vw + uw) / 2;
    if (e.value) self.text(e.value, start, yy, vst);
    if (e.unit) self.text(' ' + e.unit, start + vw, yy, ust);
    yy += artLh_(ast);
    if (e.extra) { self.text(e.extra, mid, yy, Object.assign({}, est, { align: 'center', max: S.pw + 16 })); yy += artLh_(est); }
    yy += 8;
    const sh = S.step[i];
    // the step: its gradient runs from its own top to its bottom
    const g = steps[i];
    self.rr(cx, yy, S.pw, sh, [10, 10, 4, 4], { lin: [0, yy, 0, yy + sh], stops: g.stops });
    const sst = { size: S.sfs, weight: 900, color: stepInk[i], lh: 1, align: 'center' };
    self.text(String(i + 1), mid, yy + (sh - S.sfs) / 2, sst);
    cx += S.pw + S.gap;
  });
  return H;
};

// ---- render: the background (a theme board), the collected drawing, the empty edge cut off → PNG blob
ArtBoard_.prototype.png = function (name) {
  const W = this.W, H = this.fixedH || Math.ceil(this.y + this.pad[2]);
  const bleed = this.fixedH ? 0 : 40;
  const C = new ArtCanvas_(W + 2 * bleed, H + 2 * bleed, this.st.scale);
  if (!this.clear) {
    const P = this.P, R = this.fixedH ? 0 : this.st.radius, g = this.st.glow / 100;
    C.rrect(bleed, bleed, W, H, R, P.night);
    const tone = this.kind === 'cd' ? (P[this.tone] || P.gold) : null;
    let glow = null;
    if (this.kind === 'lb') glow = { rad: [bleed + W * 0.5, bleed, W * 0.7, H * 0.55], stops: [[0, artMix_(P.accent, 0.18 * g, ART_CLEAR_)], [0.7, ART_CLEAR_]] };
    else if (this.kind === 'cd') glow = { rad: [bleed + W * 0.18, bleed + H * 0.4, Math.hypot(W * 0.82, H * 0.6)], stops: [[0, artMix_(tone, 0.22 * g, ART_CLEAR_)], [0.55, ART_CLEAR_]] };
    else if (this.kind === 'st') glow = { rad: [bleed + W, bleed, W * 1.2, H * 1.4], stops: [[0, artMix_(P.sky, 0.16 * g, ART_CLEAR_)], [0.6, ART_CLEAR_]] };
    else if (this.kind === 'ev') glow = { rad: [bleed + W * 0.15, bleed, W * 0.8, H * 0.9], stops: [[0, artMix_(P.mint, 0.14 * g, ART_CLEAR_)], [0.65, ART_CLEAR_]] };
    if (glow) C.rrect(bleed, bleed, W, H, R, glow);
  }
  const ox = bleed, oy = bleed;
  this.ops.forEach(function (f) { f(C, ox, oy); });
  const out = C.png(!this.fixedH);
  return artBlob_(out.bytes, name || 'kep.png');
}
;
function artBlob_(bytes, name) {
  const arr = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) arr[i] = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
  return Utilities.newBlob(arr, 'image/png', name);
}

// ---- the CHT boards (each returns a PNG blob). The data comes from the Discord functions (dc…) above.
// the tests look at what was drawn: artTraceOn_() starts a list of { k: board, d: its data }
let ART_TRACE = null;
function artTraceOn_() { ART_TRACE = []; return ART_TRACE; }
function artTrace_(k, d) { if (ART_TRACE) ART_TRACE.push({ k: k, d: d }); }

// A ranking (board.css .lb, the wide layout: the podium on the left and the rest beside it; with many places the podium
// on top and the rest in columns). d: { title, icon, side, sub, entries: [{ name, value, unit, extra, rankText, muted }],
// section: { title, icon, rows: [{ left, mid, value }] }, chipsTitle, chips: [{ icon, text }], footer }
function artLeaderboard_(d, file) {
  artTrace_('leaderboard', d);
  // 600 wide: Discord shows a picture in at most 600 × 350 CSS px – the board is laid out to stay near that box
  const B = new ArtBoard_(600, 'lb', { wide: true });
  const P = B.P;
  B.header(d.title, d.icon || 'trophy', d.side, true);
  if (d.sub) B.sub(d.sub);
  const entries = d.entries || [];
  const secRows = d.section && d.section.rows && d.section.rows.length ? d.section.rows : [];
  let secDone = false;
  // the section's rows (a car · its best driver · the points) in one column from y; returns the height used
  const secList = function (x, y, w, rows, pitch) {
    const lst = B.T(14.5, 750), mst = B.T(14, 600, P.muted), vst = B.T(14.5, 800, null, { tnum: true, align: 'right' });
    rows.forEach(function (e, r) {
      const yy = y + r * pitch, vw = B.w(e.value, vst);
      B.text(e.value, x + w, yy, vst);
      const lw = B.text(e.left, x, yy, Object.assign({}, lst, { max: w * 0.45 }));
      B.text('· ' + e.mid, x + lw + 6, yy + 0.5, Object.assign({}, mst, { max: w - lw - vw - 16 }));
    });
    return rows.length ? (rows.length - 1) * pitch + artLh_(lst) : 0;
  };
  if (!entries.length) {
    const st = B.T(15.5, 600, P.muted, { align: 'center' });
    B.y += 16;
    B.rr(B.x, B.y, B.cw, 62, 14, P.soft);
    B.text(d.empty || 'Még nincs eredmény.', B.x + B.cw / 2, B.y + 21, st);
    B.y += 62;
  } else {
    const top = entries.slice(0, 3), rest = entries.slice(3);
    const side = rest.length <= 7;
    if (side) {
      B.y += 2;
      const podW = 280, gap = 18, rx = B.x + podW + gap, rw = B.cw - podW - gap;
      const podY = B.y + 8;
      const podH = B.podium(B.x, podY, podW, top, 'side');
      const pitch = rest.length >= 5 ? 32 : 36;
      const rowsH = rest.length ? rest.length * 28 + (rest.length - 1) * (pitch - 28) : 0;
      // the section beside the podium, under the rest, when it fits there
      const secTitleH = artLh_(B.T(15, 800)) + 8, secPitch = 22;
      const secH = secRows.length ? (rest.length ? 16 : 0) + secTitleH + (secRows.length - 1) * secPitch + 19 : 0;
      const secSide = secRows.length > 0 && rowsH + secH <= podH + 8;
      const colH = rowsH + (secSide ? secH : 0);
      const gridH = Math.max(podH + 8, colH);
      const ry = B.y + (gridH - colH) / 2;
      if (colH) B.rr(rx, ry, 1, colH, 0, P.line);
      rest.forEach(function (e, i) { B.row(rx + 16, ry + i * pitch, rw - 16, Object.assign({ rank: i + 4 }, e), { noExtra: true }); });
      if (secSide) {
        const keep = B.y;
        B.y = ry + rowsH + (rest.length ? 16 : 0) - 16;
        B.sec(d.section.title, d.section.icon, 16, rx + 16, rw - 16);
        secList(rx + 16, B.y, rw - 16, secRows, secPitch);
        B.y = keep;
        secDone = true;
      }
      B.y += gridH;
    } else {
      const podH = B.podium(B.x, B.y + 6, B.cw, top, 'stack');
      B.y += 6 + podH + 10;
      B.rr(B.x, B.y, B.cw, 1, 0, P.line);
      B.y += 10;
      const cols = rest.length > 8 ? 3 : 2, per = Math.ceil(rest.length / cols), gapX = 14, cw = (B.cw - gapX * (cols - 1)) / cols;
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < per; r++) {
          const e = rest[c * per + r];
          if (!e) continue;
          B.row(B.x + c * (cw + gapX), B.y + r * 29, cw, Object.assign({ rank: c * per + r + 4 }, e), { small: true, noExtra: cols > 2 });
        }
      }
      B.y += per * 29 - 5;
    }
  }
  if (secRows.length && !secDone) {
    B.sec(d.section.title, d.section.icon, 16);
    const cols = secRows.length > 3 ? 2 : 1, per = Math.ceil(secRows.length / cols), gapX = 22, cw = (B.cw - gapX * (cols - 1)) / cols;
    for (let c = 0; c < cols; c++) secList(B.x + c * (cw + gapX), B.y, cw, secRows.slice(c * per, (c + 1) * per), 24);
    B.y += (per - 1) * 24 + 19;
  }
  if (d.chips && d.chips.length) {
    B.y += 14;
    let cx = B.x;
    if (d.chipsTitle) {   // the title on the chips' line: icon, text, then the chips
      const tst = B.T(15, 800, P.muted), ch = artLh_(B.T(15, 700)) + 12, ty = B.y + (ch - artLh_(tst)) / 2;
      if (d.chipsIcon) { B.icon(d.chipsIcon, cx, B.y + (ch - 19) / 2, 19); cx += 26; }
      cx += B.text(d.chipsTitle, cx, ty, Object.assign({}, tst, { max: B.cw * 0.45 })) + 10;
    }
    B.y += B.chips(cx, B.y, B.x + B.cw - cx, d.chips);
  }
  B.footer(d.footer);
  return B.png(file || 'board.png');
}

// A card (board.css .cd): the avatar (with a crown) or an icon, a kicker, a big name, a big number, chips, lines.
// d: { tone, kicker: { icon, text }, title, subtitle, big: { value, unit }, avatar (name), crown, emblem (icon), chips, lines, footer }
function artCard_(d, file) {
  artTrace_('card', d);
  const B = new ArtBoard_(480, 'cd', { tone: d.tone || 'gold' });
  const P = B.P, tone = P[d.tone || 'gold'] || P.gold;
  if (d.crown && d.avatar) B.y += 28;   // room for the crown above the avatar
  const ex = B.x, ey = B.y, E = 112, tx = ex + E + 20, tw = B.cw - E - 20;
  // the text column first, to know its height
  const kst = B.T(15, 800, tone), nst = B.T(30, 850, null, { ls: -0.02, lh: 1.1 }), sst = B.T(15, 600, P.muted, { max: tw });
  const bst = B.num(40, tone, { lh: 1 }), ust = B.T(17, 750, P.muted);
  const nameLines = artWrap_(d.title, nst, tw, 2);
  let th = 0;
  if (d.kicker) th += artLh_(kst);
  th += 3 + artLh_(nst) * nameLines.length;
  if (d.subtitle) th += 3 + artLh_(sst);
  if (d.big) th += 8 + 40;
  const rowH = Math.max(E, th);
  // emblem
  const emY = ey + (rowH - E) / 2;
  if (d.avatar) {
    B.avatar(d.avatar, ex, emY, E, { ring: tone, ringW: 4, font: 42, glow: tone });
    if (d.crown) B.icon('crown', ex + E / 2 - 27, emY - 30, 54, { rot: -8, shadow: { y: 3, blur: 4, c: [0, 0, 0, 0.45] } });
  } else {
    B.rr(ex, emY, E, E, E * 0.3, artMix_(tone, 0.16, ART_CLEAR_));
    B.rr(ex, emY, E, E, E * 0.3, artMix_(tone, 0.5, ART_CLEAR_), { stroke: 2 });
    B.icon(d.emblem || 'trophy', ex + (E - 70) / 2, emY + (E - 70) / 2, 70);
  }
  let y = ey + (rowH - th) / 2;
  if (d.kicker) {
    let kx = tx;
    if (d.kicker.icon) { B.icon(d.kicker.icon, kx, y + (artLh_(kst) - 20) / 2, 20); kx += 27; }
    B.text(d.kicker.text, kx, y, Object.assign({}, kst, { max: tw - (kx - tx) }));
    y += artLh_(kst);
  }
  y += 3;
  nameLines.forEach(function (l) { B.text(l, tx, y, nst); y += artLh_(nst); });
  if (d.subtitle) { y += 3; B.text(d.subtitle, tx, y, sst); y += artLh_(sst); }
  if (d.big) {
    y += 8;
    const bw = B.text(d.big.value, tx, y, bst);
    if (d.big.unit) B.text(d.big.unit, tx + bw + 8, y + 40 * 0.73 - artBaseline_(ust, 1.3), ust);
    y += 40;
  }
  B.y = ey + rowH;
  if (d.chips && d.chips.length) { B.y += 14; B.y += B.chips(B.x, B.y, B.cw, d.chips); }
  if (d.lines && d.lines.length) {
    B.y += 12;
    const lst = B.T(15, 600, P.muted, { max: B.cw });
    d.lines.forEach(function (l, i) { if (i) B.y += 3; B.text(l, B.x, B.y, lst); B.y += artLh_(lst); });
  }
  B.footer(d.footer);
  return B.png(file || 'board.png');
}

// The statistics board (the bot's weekly summary, board.css .st.ds, wide: 650 px): number tiles, fact pills, top lists.
// d: { title, icon, side, kpis: [{ value, label }], facts: [{ icon, value, label, sub }], lists: [{ title, entries }], footer }
function artStats_(d, file) {
  artTrace_('stats', d);
  const B = new ArtBoard_(650, 'st', { wide: true });
  const P = B.P;
  B.header(d.title, d.icon || 'trophy', d.side, true);
  if (d.kpis && d.kpis.length) {
    B.y += 8;
    const n = d.kpis.length, gap = 8, w = (B.cw - gap * (n - 1)) / n;
    const nst = B.num(19, null, { lh: 1.05 }), lst = B.T(14.5, 600, P.muted, { lh: 1.2 });
    const h = 5 + artLh_(nst) + 3 + artLh_(lst) + 5 + 2;
    d.kpis.forEach(function (k, i) {
      const x = B.x + i * (w + gap);
      B.rr(x, B.y, w, h, B.st.radius * 0.6, P.panel);
      B.rr(x, B.y, w, h, B.st.radius * 0.6, P.line, { stroke: 1 });
      B.text(k.value, x + 11, B.y + 6, Object.assign({}, nst, { max: w - 20 }));
      B.text(k.label, x + 11, B.y + 6 + artLh_(nst) + 3, Object.assign({}, lst, { max: w - 20 }));
    });
    B.y += h;
  }
  if (d.facts && d.facts.length) {
    B.y += 8;
    const vst = B.T(16, 800), lst = B.T(14.5, 600, P.muted), sst = B.T(14, 600, P.muted);
    const h = artLh_(vst) + 6 + 2;
    let x = B.x, y = B.y;
    d.facts.forEach(function (f) {
      const parts = [{ t: f.value, st: vst }, { t: ' ' + f.label, st: lst }].concat(f.sub ? [{ t: '  · ' + f.sub, st: sst }] : []);
      let w = 8 + 22 + 7 + 12 + 2;
      parts.forEach(function (p) { w += B.w(p.t, p.st); });
      w = Math.min(w, B.cw);
      if (x > B.x && x + w > B.x + B.cw) { x = B.x; y += h + 4; }
      B.rr(x, y, w, h, h / 2, P.panel);
      B.rr(x, y, w, h, h / 2, P.line, { stroke: 1 });
      B.icon(f.icon, x + 9, y + (h - 22) / 2, 22);
      let tx = x + 9 + 22 + 7;
      const end = x + w - 12;
      parts.forEach(function (p, i) {
        const dy = (artLh_(vst) - artLh_(p.st)) / 2 + (i ? 1 : 0);
        tx += B.text(p.t, tx, y + 4 + dy, Object.assign({}, p.st, { max: Math.max(10, end - tx) }));
      });
      x += w + 6;
    });
    B.y = y + h + 2;
  }
  if (d.lists && d.lists.length) {
    const n = d.lists.length, gapX = 18, w = (B.cw - gapX * (n - 1)) / n;
    const y0 = B.y;
    let maxY = y0;
    d.lists.forEach(function (list, i) {
      B.y = y0;
      const x = B.x + i * (w + gapX);
      B.sec(list.title, list.icon, 16, x, w);
      if (!list.entries.length) {
        const st = B.T(14, 600, P.muted, { max: w });
        B.text(list.empty || '', x, B.y, st); B.y += artLh_(st);
      }
      list.entries.forEach(function (e, k) { B.row(x, B.y, w, Object.assign({ rank: k + 1 }, e), { medal: true }); B.y += 28 + 3; });
      maxY = Math.max(maxY, B.y);
    });
    B.y = maxY - 3;
  }
  B.footer(d.footer);
  return B.png(file || 'board.png');
}

// The qualifying, live (a table in the bot's row style): who drives now, who is next, best and second run.
// d: { title, side, sub, now, next, rows: [{ place, name, best, second, bestZero, secondZero, out, why }], footer }
function artQuali_(d, file) {
  artTrace_('quali', d);
  const many = d.rows.length > 8;
  const B = new ArtBoard_(many ? 640 : 560, 'ev', { wide: true });
  const P = B.P;
  B.header(d.title, 'flag', d.side, true);
  if (d.sub) B.sub(d.sub);
  if (d.now || d.next) {
    B.y += 10;
    const list = [];
    if (d.now) list.push({ text: 'Most: ' + d.now, dot: P.pink, bg: artMix_(P.pink, 0.14, ART_CLEAR_), border: artMix_(P.pink, 0.45, ART_CLEAR_) });
    if (d.next) list.push({ text: 'Készül: ' + d.next, icon: 'stopwatch' });
    B.y += B.chips(B.x, B.y, B.cw, list);
  }
  B.y += 12;
  const cols = many ? 2 : 1, gapX = 22, cw = (B.cw - gapX * (cols - 1)) / cols, per = Math.ceil(d.rows.length / cols);
  const hst = B.T(13.5, 800, P.muted);
  const colBest = 62, colSecond = 62;
  for (let c = 0; c < cols; c++) {
    const x = B.x + c * (cw + gapX);
    B.text('Legjobb', x + cw - colSecond - 10, B.y, Object.assign({}, hst, { align: 'right' }));
    B.text('Másik', x + cw, B.y, Object.assign({}, hst, { align: 'right' }));
  }
  B.y += artLh_(hst) + 4;
  const vst = B.T(15.5, 800, null, { tnum: true, align: 'right' }), mst = B.T(15, 650, P.muted, { tnum: true, align: 'right' });
  const zst = B.T(14, 700, P.pink, { align: 'right' });
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < per; r++) {
      const q = d.rows[c * per + r];
      if (!q) continue;
      const x = B.x + c * (cw + gapX), y = B.y + r * 34;
      if (r % 2 === 0) B.rr(x - 6, y - 3, cw + 12, 34, 10, artAlpha_(P.soft, 0.6));
      const e = { rank: q.place, rankText: q.out ? '–' : null, name: q.name, muted: !!q.out };
      B.row(x, y, cw - colBest - colSecond - 14, e, { medal: !q.out });
      const ty = y + (28 - artLh_(vst)) / 2;
      if (q.out) B.text(q.why || 'kiesett', x + cw, ty + 1, zst);
      else {
        B.text(q.bestZero ? 'nullás' : (q.best || '–'), x + cw - colSecond - 10, ty + (q.bestZero ? 1 : 0), q.bestZero ? zst : vst);
        B.text(q.secondZero ? 'nullás' : (q.second || '–'), x + cw, ty + (q.secondZero ? 1 : 0), q.secondZero ? zst : mst);
      }
    }
  }
  B.y += per * 34 - 6;
  B.footer(d.footer);
  return B.png(file || 'board.png');
}

// The tandem bracket (live, and at the end): one column a round, the winner of a battle bright with a mint edge, the
// battle now in the accent colour, the champion with the crown at the end. Top 32: the two halves face each other.
// d: { title, side, sub, now: [chips], rounds: [{ name, battles: [{ a, b, seedA, seedB, winner, omt, current, bye }] }], champion, footer }
function artBracket_(d, file) {
  artTrace_('bracket', d);
  const rounds = d.rounds || [];
  const first = rounds.length ? rounds[0].battles.length : 1;
  const mirror = first >= 16;
  const BW = 150, BH = 50, GX = 26, GY = 10, CHW = 136;
  const half = mirror ? rounds.length - 1 : rounds.length;   // columns on one side (the final in the middle when mirrored)
  const W0 = mirror ? 2 * half * (BW + GX) + BW + 2 * GX : rounds.length * (BW + GX) + CHW;
  const B = new ArtBoard_(Math.max(560, W0 + 8), 'ev', { wide: true });
  const P = B.P;
  B.header(d.title, 'swords', d.side, true);
  if (d.sub) B.sub(d.sub);
  if (d.now && d.now.length) { B.y += 10; B.y += B.chips(B.x, B.y, B.cw, d.now); }
  B.y += 14;
  const tst = B.T(13.5, 800, P.muted, { align: 'center' });
  const top = B.y + artLh_(tst) + 6;
  const rows0 = mirror ? first / 2 : first;
  const areaH = rows0 * BH + (rows0 - 1) * GY;
  const ox = B.x + (B.cw - W0) / 2;
  // box positions: round r, battle i → { x, y } (y = centre)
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
  // round names
  rounds.forEach(function (round, r) {
    const cols = mirror && r < rounds.length - 1 ? [r, 2 * half - r] : [mirror ? half : r];
    cols.forEach(function (col) { B.text(round.name || '', ox + col * (BW + GX) + BW / 2, B.y, tst); });
  });
  // connectors
  const lineC = P.line;
  rounds.forEach(function (round, r) {
    if (r + 1 >= rounds.length) return;
    round.battles.forEach(function (b, i) {
      const a = pos[r][i], t = pos[r + 1][Math.floor(i / 2)];
      if (!a || !t) return;
      const fromX = a.right ? a.x : a.x + BW, toX = t.right || (mirror && r + 1 === rounds.length - 1 && a.right) ? t.x + BW : t.x;
      const midX = (fromX + toX) / 2;
      const won = b.winner && b.a && b.b;
      const c = won ? artMix_(P.mint, 0.55, ART_CLEAR_) : lineC;
      B.rr(Math.min(fromX, midX), a.y - 1, Math.abs(midX - fromX), 2, 0, c);
      B.rr(midX - 1, Math.min(a.y, t.y), 2, Math.abs(t.y - a.y) + 1, 0, c);
      B.rr(Math.min(midX, toX), t.y - 1, Math.abs(toX - midX), 2, 0, c);
    });
  });
  // the boxes
  const nst = B.T(14, 650), wst = B.T(14, 800), lst = B.T(14, 600, P.muted), sdst = B.T(12, 700, P.muted, { align: 'right' });
  rounds.forEach(function (round, r) {
    round.battles.forEach(function (b, i) {
      const p = pos[r][i];
      if (!p) return;
      const x = p.x, y = p.y - BH / 2;
      if (b.current) B.rr(x, y, BW, BH, 10, artAlpha_(P.accent, 0.45 * B.st.glow / 100), { blur: 18 });
      B.rr(x, y, BW, BH, 10, P.panel);
      B.rr(x, y, BW, BH, 10, b.current ? P.accent : P.line, { stroke: b.current ? 2 : 1 });
      B.rr(x + 8, y + BH / 2, BW - 16, 1, 0, P.line);
      ['a', 'b'].forEach(function (side, k) {
        const ry = y + 1 + k * (BH / 2 - 1), rh = BH / 2 - 1;
        const name = b[side], seed = side === 'a' ? b.seedA : b.seedB;
        const won = b.winner === side, lost = b.winner && b.winner !== side;
        if (won) B.rr(x + 1, ry + 4, 3, rh - 8, 1.5, P.mint);
        let tx = x + 10;
        if (seed) { B.text(String(seed), tx + 16, ry + (rh - artLh_(sdst)) / 2, sdst); }
        tx += 22;
        const st = Object.assign({}, won ? wst : (lost || !name ? lst : nst), { max: BW - (tx - x) - 8 });
        B.text(name || (b.bye ? 'bye' : '…'), tx, ry + (rh - artLh_(st)) / 2, st);
      });
      if (b.omt) {
        const ost = B.T(11, 850, P.gold), ow = B.w('OMT', ost) + 12;
        B.rr(x + BW - ow - 6, y - 8, ow, 16, 8, artMix_(P.gold, 0.2, P.night));
        B.text('OMT', x + BW - ow / 2 - 6, y - 8 + (16 - artLh_(ost)) / 2, Object.assign({}, ost, { align: 'center' }));
      }
    });
  });
  // the champion
  if (!mirror) {
    const last = pos[rounds.length - 1] && pos[rounds.length - 1][0];
    if (last) {
      const cx = ox + rounds.length * (BW + GX), cy = last.y;
      const has = !!d.champion;
      if (has) B.icon('crown', cx + CHW / 2 - 17, cy - 52, 34, { rot: -6 });
      const kst = B.T(12, 800, has ? P.gold : P.muted, { align: 'center' }), cst = B.T(16, 850, has ? P.gold : P.muted, { align: 'center', max: CHW - 12 });
      B.rr(cx, cy - 26, CHW, 52, 12, has ? artMix_(P.gold, 0.12, ART_CLEAR_) : P.soft);
      B.rr(cx, cy - 26, CHW, 52, 12, has ? artMix_(P.gold, 0.5, ART_CLEAR_) : P.line, { stroke: 1 });
      B.text('GYŐZTES', cx + CHW / 2, cy - 22, kst);
      B.text(d.champion || '?', cx + CHW / 2, cy - 22 + artLh_(kst), cst);
      B.rr(ox + (rounds.length - 1) * (BW + GX) + BW, cy - 1, GX, 2, 0, has ? artMix_(P.mint, 0.55, ART_CLEAR_) : lineC);
    }
  } else if (d.champion) {
    const c = pos[rounds.length - 1][0];
    B.icon('crown', c.x + BW / 2 - 17, c.y - BH / 2 - 40, 34, { rot: -6 });
  }
  B.y = top + areaH;
  B.footer(d.footer);
  return B.png(file || 'agrajz.png');
}

// The square Facebook picture (1080 × 1080): the theme's own background, the podium, the 4th–8th place, the logo.
// d: { kicker, title, sub, entries (place order), rest: ['4. Name', …], footer, logo (picture) }
function artFacebook_(d, file) {
  artTrace_('facebook', d);
  const st = Object.assign({}, artStyle_());
  st.scale = 2;
  const B = new ArtBoard_(540, 'lb', { style: Object.assign(st, { background: 'theme', ink: 'light' }), height: 540, pad: [34, 34, 30, 34] });
  const P = B.P;
  const cx = 270;
  let y = 34;
  if (d.logo) { B.op(function (C) { const s = Math.min(64 / d.logo.w, 64 / d.logo.h); C.image(d.logo, 24, 22, d.logo.w * s, d.logo.h * s); }); }
  const kst = B.T(15, 800, P.gold, { align: 'center' });
  B.text(d.kicker || 'Végeredmény', cx, y, kst); y += artLh_(kst) + 2;
  const tst = B.T(28, 850, null, { align: 'center', ls: -0.02, lh: 1.1, max: 470 });
  B.text(d.title, cx, y, tst); y += artLh_(tst) + 3;
  const sst = B.T(15, 600, P.muted, { align: 'center', max: 470 });
  B.text(d.sub, cx, y, sst); y += artLh_(sst) + 18;
  const podH = B.podium(34, y, 472, d.entries.slice(0, 3), 'big');
  y += podH + 18;
  const rest = d.rest || [];
  if (rest.length) {
    B.rr(70, y - 8, 400, 1, 0, P.line);
    const rst = B.T(16, 700, null, { align: 'center', max: 460 });
    const cols = rest.length > 3 ? 2 : 1, per = Math.ceil(rest.length / cols);
    for (let c = 0; c < cols; c++) for (let r = 0; r < per; r++) {
      const t = rest[c * per + r];
      if (!t) continue;
      const x = cols === 1 ? cx : (c === 0 ? 160 : 380);
      B.text(t, x, y + 4 + r * 24, Object.assign({}, rst, { max: cols === 1 ? 460 : 210 }));
    }
  }
  const fst = B.T(13, 700, P.muted, { align: 'center' });
  B.text(d.footer || 'CHT Drift Judge', cx, 540 - 30, fst);
  return B.png(file || 'facebook.png');
}

// @@ART-DATA-BEGIN — written by tools/art/build_art_data.py (Inter: SIL OFL 1.1; icons: the gamingbot's own and Noto emoji)
const ART_FONT_DATA = {"t6":"uN4WEOhDA5fwtB5UAxgBvtB7RAnQ0XqC2DiFmJjD-FxDAiD_F6EnJnCxDzPzXEVoLByGhwBABxG4WFAAAoF6JsL4WFAAAnFyIsL4WFAAAhEwdAhXCmB9vBT6LA6SyF6KuKBqHAsHgLuK8SyF5LAwHAgNhCkKhE0G7FlB3DrQAaiC6DkDyFmCmHkBjEAqHAyL3DuGlHBlFAlF0GjHwL1DtHAgEAoHkB4FmCgEkDZgCtQAanDiG1F-JrEmNtChXFEAAuC4PsLhXFEAAtFiKsLhXFEAAmFiKsLhXFEAApFuPsLyWEW9nBA_WABiHpWAwJA4MwDwGgHBoFAmFuG-GuMwDrJAjXABiHlYA0NAsTtFsKlKBhHAjHqKnK2TtFEncwtBBvtBrQABwtByWFJAAtF4EsLvXFJ6BA6CdA9SCMlJABwtBl7BAB7G3qBABpM1nBAB3GznBAB1MhrBAB7G9SFMAAoFyGsL9SFMAAtFyFsL9SFMAApF-KsL9SFMAAnFqFsL3XEQl5B3MBsGoBDwCBlBAwEAsDsBBuBB0HpQAB_HAtEqKzEnKAuCAqEGcvxBgNBwtBxSAtfhZgCxBsE9D4E7EtC9C7BAKyCWsFG8EB2BB8XxQABvtBvSArcyWyCmC6EmEqFqF_D4DtCAMpDU_FM1EBtBBxW9SFMAAwF4TAtXCoBtwBTuMA-S2FyKuKBmHAqHgLwK4SyF9LAwHAgNlCoKhEwGxFhBpDzQAiB6B2D8CuFkC6GiBjEAqHAuL3DyGjHBlFAjF0GlH0L3D1HA8GAoK2CwF-EBsD5DJ3YABsG9kBABtFA5F-JxIqRxEtXFTAAoF-KsLtXFTAAmF-JsLtXFTAApFqPsLqXCMlJABwtBtQAB5SpqBAB6SpQABvtBnQAB6TnqBAB5T9YEEx-C8kBBhFr5CABiFMtH7kBBwtBpQAB5StqBAB6SpQABvtBnQAB6TrqBAB5TqXFXAAmFsJsL1ICExZwtBBvtBrQABwtB4aFaAAhBqRA1IFaAAoFlEsL1IFaAApFGsL1IFaAAnFtFsL1IFaAAwF3BA1IFaAA0EhHsLkSCSliBTqNA-PqHB4GByCpQABzCAxDoH1D9FAgGAgH2DByDBkgBpQABhgBA3G6PpHkSFhBAAmF4NsL_VGK9UmLB4HgDsC0FmEwGiE9DqC9X0NpUAvmB5VnBIHjjB9XBwtBtQABvNL_KN_DB_QE9nBA7csVpKkG9lBvb1RCGlJABwtBtQABzmBloBAB7G1RFkBAAuCOsL1RFkBAA2C0OA9RFkBCApFgOrQ6SFkBoCAwEgBd3XCclJABwtBxSAtfhZgCxBsE9D4E7EtC9C7BAKyCWsFG8EB2BB8XxQABvtBvSArcyWyCmC6EmEqFqF_D4DtCAMpDU_FM1EBtBBxW3XFpBAAuCyPsL3XFpBAAtF8JsLhYEQlwBT-LA6SyF-KuKBqHAsHgLuK8SyFhMA8LA8SxF8KtKBrHApH6KtK6SxFQ7LqHsHAsL2DwGmHBkFAoFuGmHqL2DrHAuHAuL3DuGlHBlFAjFwGjHwL3DhYFsBAAoFmLsLhYFsBAAtDsIsLhYFsBAAnF-JsLsUEYlJABwtBhiBAwKAoO1DsHxGBpEArEuHrGqOvDvKAnYAB4GlWAkGA8H4B4DsDBsCAuC2DuD6H6BnGAjPABzmBE5iBA_V0U5RAxWzUsUFwBAAuC-LsLsUFwBAAtFoGsLqUCzBlpBVyKAuPqD6IoGLwElQAMrCkFlDwIxBlFAsFAoI0B0EgDB-BA4BiEsCqHyB_EUnKsBuLuB2M-FB6EAgE4IiGgPqDxJA4JA0OpDoI9FF5D3PAS-CmJmDrHAiFAqHvB-D1CB3BA9B4EtCkHtB1DNxIjBkFTwJ_B0HhDwEtEB9CA_DiIhGqPrDqUFzBAAuCmMsLqUFzBAAtFuGsLqUFzBAAvFqKAqUFzBAAmFuGsL0UCIlF0mBB8GtoCAB7G_bABzmBrQAB0mB0UF4BAA5CkGP0UF4BAAtF4GsLgXCWhuBViLAyQmEiJuHB6EB4dtQABhdA5CgFvEoJvCpGAoGAoJwCkFwEB6CBidpQAB3dA5EmJtHuQlEgXF7BAAoFkKsLgXF7BAAtDqHsLgXF7BAAnF8IsLgXF7BAAiEsPAgXF7BAAsFqMAgXF7BAA0EqHsL8fCmB1bAzYwtB1RA5LnYoBzCkC3FgC7FhB5CzCAgB6CgC8FsC4FpB0CtMoYpRApMnYsBzCoC3FkC7FlB5C7CAgB6CgC8FoC4FpB0C5LoY1RAzYvtB3SAnNkZ2BwD2CoIzB0E9DAyBvEuChI_B5DnNjZ8fFiCAAmFgSsLpWCQ1kBAB0RzhB8blTApQrOwCnCgEnElCjDnEAkCkDgEqEtCmChQsO9SAnhB7bBzRpWFkCAAmFuIsLpWFkCAAqFmDsLsUCYtHABiFlmBwbkDoCwHyE9DoCtBzC-FJ6LB_FAreAB8GljCABjFvlB_aqDrC6H3E_DrCnB0CkGIoMEhGA9dAB7GsUFnCAAuCoMsLsUFnCAAtFyGsLsUFnCAApF-LsL9LCRlNABslBAuD0FwE4JqC5FAoEAwGVxBHnDlGeE-CM_BAuEA6DlCBhCB3kB-REoBxbVuGAqKqC-F0EBqDA-CsE4DsHoCoJmBhFI8FKwHQwDkBBkBBGA0B2CsCmFoB7DA-DA2FlB2D_BbjBzOwBgCgDsI-D0LgC9GA8EA4JjBoI1CgFxEBrDB5WnPAB2ETAuBtBmFtC6HvBSrB8FgFAkH-BgEoDB8BBgEWJ2DPyENuEJvBDuDH2FhBmD_BBxBAvBgD9BoFhB-RFsCAAoF6EAACEtKwmBtIqJtPAnMpJ-RFsCAAnFyDA-RFsCAAjEmRAnSCmBhmBV6JA2OuE-H8HBoFAqFgI-H4OuE9JA4FA4JvB0H3CoF_DlBvC7OxBSqBuCmC2DyB2Ea7CAuFAqH_CyD_EBlDAlD0DhFsH9CxFAgDA4Ea4D0BwCoCVsB9OxBiBxCiF_D2H7C6JvBnSFxCAAuC6KAnSFxCAAtFkFAnSFxCAAmFkFAnSFxCAApFwKAmICExKikBB2LhNAnD1L_ICLhKylBBkEAmCsC0D8D4ClCctIjC-BvB-C5DBpCB5D4OCEpImUBiFxqBABhFxOCEhD8TB4Fh0BAB3F3NCEhD8TB4F9wBAB3FwTEX1hBTiIA2MkEqH8HB0FA2F0H6H4MiE5HAkGA4HhC0E5ClBlBVABgR9PABvtBvPABsFfAmBlB2E5CyH_BQzByGoFAkH4C8DgFBqDAsD2D8EmH4CnFAqFAiH5C2D_EBlDAjD4DhFoH7CjXF7CAA2CwhBAwTF7CAA4CyNiRmICEtIABkiB9PABjiBvSCoB1mBVqKA6OqE-H8HBsFAoF8H-HwOwE5JAoGAoL_B4InEgFvGBvEBvC33BABuF9vBAvHzBA8CuDsE-GuCnFAmFAqHtC6DjEBxCB1DAnDwEtE8HpCpFAwDA0FgBoEgChBuB1OvB2B3C6HjE6LnCvSF_CAAoF4FAvSF_CAAtF4EAvSF_CAApFkKAvSF_CAAnFwEAkTEQhnB3MBsGsBD4CBlBAwEAsDsBBuBB4DhQABjEAtEuKzEnKAqCAqEGXrQghBB_T7PABkiBlPAFtInBA8CuEkLuEtIAgHAwK_C4F3FBjEB1V7PABwUAsD-G-DnGAmEAuG5B6DxDvSF_CAAkE8RAxTEmB9lBvNmIAiMiC2H0D3BoCxNsCkBd4D_BwGpB9EAsHAgJuDB2DBuGrBAiBnByExCyH5B7FA2HA2M2DyHuHBwFA0F0H4H4MiE9HAgGA8H_B0E7CpBlBdAB0FxPABliBAxEmI9FuO9CQ_IoUkFAoHwC4D2EBoDAoD2D8EiH2CnFAqFAmH5C2D7EBjDAjD4D1EoHzCxTFmDAAoFkGAxTFmDAAmFkFAxTFmDAApFuKAkTCXpYgUB_T7PABwtB1PAB5TzBA8CuEkLuEtIAgHA0K_C4F3FBjEB1V_PABwUAsD-G-DnGAmEAuG5B6DxDkTFqDAA4CnEiRkTFqDAAmF5FsL2QEE9VwmBvLA5GqJhPAE5KpJ3LApKqJ9PAmIF-CAAoF1EArQJ-CAApFJAlFsQApFgQAmIF-CAAnF9FAmIH-CAAwFrCApFJAmIF-CAA0ExHAmIFlFAAmF1FA5RGHhX4KB0JxCAxY4N1SAje5QnDAE7apRBwtB9PABvtBEhbArWyP5KyF1ejV2RGEpYkiBBjiB7PABkiBGx9BArf_T3SAB2FlKA5UqOEXjiBzUsOpLqE5c1SmICEpYwtBBvtB7PABwtBmIF2DAAuCAsL5LF2DAA2C-KAjNF2DAAnEgLsSuKDrCrCAmIF2DAAxFPAkTCXpYgUB_T7PABkiBlPAFtInBA8CuEkLuEtIAgHAwK_C4F3FBjEB1V7PABwUAsD-G-DnGAmEAuG5B6DxDkTF8DAAuC-KAkTF8DAAtFmFAhTEQhmBV6JA2OuE-H8HBoFAqFgI-H4OuE9JAgKA0OtEgI9HBpFAnF-H7HyOtEQ_JuG0FAsHgD0DiFBkDAkDyDiFqHgDzFAuFAmH_CyDhFBjDAjD0DhFoH_ChTF_DAAoFkGAqICU9TlN2GAqJsDBgDAkC8E4DlEuBpQPyEnBuF1CB1BAhBsClBpCAwBAwCMlBK5DvE-BR6GdhNCdtTlNyGA6IoDBgDAkC4EiD0HqCoJkCoJuC4HmD0EuEBgDhFAA9D6ErF2H3DyIxC2HhC6ElCBvBAhBoClBtCAsBAwCMlBK5DvE-BRqGdpICUlU_M2GA2IoDBiDAiC8E0DpEwBlPPuEnBuFvCB1BAhBoCnBtCAwBA0CQhBI5DvEiCRqGdiJCYtTlNyGA6IoDBgDAiBoBiCkCgCgDiC9BiB9TkHuBvCyEjEyErD-C5CBnBAhBoClBtCAsBAwCMlBK5DvEiCRmGdhTF_DAAtDqDAhTF_DAAnF8EA_JCM9TPiEAyF6CBiCAiC0F4ClEAkEA4F3CBhCAhC2F5CtMCUtIABkiBtPAB1FZA8B-CkJmD9FAsBAoDDlBBBpHaGuEGjCAqEA-G7B-DpDBlCBhUtMFoEAAuCuFAtMFoEAAtFHAlRCsBpiBV6HAiMoC2HqEjBkD9OsBsBxCkHtC5FA8FA8GsCB2BAwBuE-BzEQ3LoByJgBuJ6EB4DAmDgH0EsMyClIA4HAoLlC8G9DtB1CnOrBiB4BiGwCvFAiFA2GnCB1BAvBwE_BpFPxLnB4JhBsJxEBxDAnDqH9EmN3ClRFrEAAuCmJAlRFrEAAtFwDAlRFrEAAvFqHAlRFrEAAmFwDAtMCEB0OBqH1xBqOBpHhLEEhoBkiBBnG3mBABoGQ1JkI9PABzgBA7BoD3B1DAgBA0DKlBExClGyCLuFJvCA6JAuK8EBwEhLGEhoBuWBtF3mBABuFE5mB2LBnG3mBABoGQ1JkI9PABzgBA7BoD3B1DAgBA0DKlBExClGyCLuFJvCA6JAuK8EBwEjNFxEAA2C6LmCACY5nBunByCAuEc2DmBiDcrBA2BA6BzBDjBnJAEuDoGgEtFA4CAsEb0DjBgDb1BA8BA4BsBJsBlJACvDuG_DkTCX5fN-GAuKgD6F4FBkEB2V9PABvUArDkH9DpGAoEA0G6B0DyDBuCBgUhQABjiBjPADuIpBA6CvEmLrEkTF1EAAoFoGAkTF1EAAtDuDAkTF1EAAnFgFAtXFTAAuFiPAxTFmDAA3CgLA_VFjBAAuFqNA5RF0DAAuF0JA1RFkBAAuFiKAmIF2DAAuFPA3XFpBAAuFkPAkTF8DAAuFuKAsUFwBAAuFoMAtMFoEAAuFNAhLFxEAAvF4DA0UF4BAAvFyKAmICNtIkiB9PABjkBA1DuF3EyKpCvHAnDABwGtCA0EAgEoCBkCACJhT8mBjOABGxQ4I5MA1Q3IBFnOA3ImFACE1tB-tBBpF7iBABqFACQ5ZwmByFA-IuCqFoEByC9JAA_B4FxCtEAsEA4FyCBgC5JAAxCmFlE-IvCACMhR-mB6DAqFyCB4BA8BsFwC9DA8DAsFvCB5BA5BqFxCAEM1zBknByDA-EuCB4BA2BgFuC1DAsDAgFtCB1BA3B-EtCM_dAyDA6EuCB4BA2B8EuC1DAwDAgFtCB1BA3B-EtCAEQtVukBuEAuHiCuEwDBmCAmCwEwDwHkCxEA0EAwHjCwEvDBlCAlCuEvDuHhCMzEgEkDAsEoCBwBAyBqEmCjDAiDAmElCBxBAvBoEnCAEQtVkvB2EAuHgCmEuDBkCAiCoEsDwHiC5EA4EAwHhCsErDBhCAjCqEtDuH_BM3E-DoDAkEiCByBAwBiEiCnDAiDAmEhCBvBAxBoEhCACJhT6vB5InF5IoFpOABHzQ1I3MAvQ2IBIACExE3OpFkLlPA_IjLACU5M3MBwD1HAgDA0CcBgBAiByCc_CArFAhC6G1GABrBDzC4FAgGtCBtCA5C2GtCzHAACUlUlN2GA2IoDBgDAmC8E8DpEwBlPTuEnBuFzCB3BAhBoClBtCAwBAwCMlBK5DvEiCRqGd0ICEBkSBqGxiB-JBnGkTF1EAAwFyTAkTF1EAArFuIAkTF1EAA0EuDAnaCkBhXArUkiB5QA5GrNwBpD0D7H5B5E_BA0B2E4D-H5BsD9GsNlPA5GrN0BpD4D9H1B3E_BA0B4EwD8H1BsD5GsN9QArUjiBjQA_H-NiBiCqC6EiCiFjBqC9CAiBpCmChFmC7EnB_B_H9NnaF1FAAmFqMAsSCb5HlM5DmG9BH0DN0FM4DiCZ-BhBmC3ZoiBhRAtMxSoCpD4CvG5BtDjEA0BuDoDyGpCoD9MyS5QAndvmBiC3CiG7DiJ_BjGAqDAyFQsSF3FAAmFyEA2RCMxHABiFljBmWBIjiBAB0G11BABvFvhB3VBH1iBABzG2RF5FAAuCqJA2RF5FAAtF0DA2RF5FAApFgJA4WEOhDA5fwtB5UAxgBvtB7RAnQ0XqC2DiFmJjD-FxDAiD_F6EnJnCxDzPzXEVoLByGhwBABxG1fEQhDA9oBwtBprCAB7G3qBABrM5nBAB3G3nBABzMlrBAB7G36BABqoB_EA3iBpoBEpDuLBiG9sBABhG4WF9FAA9HwOsL4WF9FAA9M6IsL4WF9FAAgNyDsL4WF9FAA7J-IsL4WF9FAAiNgMA4WF9FAAuM-GsLzUGUlJABwtB9iBA4JAkNjDsGpFBrDA5CmE9DiHtCvEPBP8EB8I1C4F9EBtDAvD6GzF2NnDrKAKrU6G5RAgJAgIwDB2CAiC-DoDqH8B_EArSAKB8FtQAsEA4G0BgE-CBgCA0CuHuDnHA3QAhXCmB9vBT6LA6SyF6KuKBqHAsHgLuK8SyF5LAwHAgNhCkKhE0G7FlB3DrQAaiC6DkDyFmCmHkBjEAqHAyL3DuGlHBlFAlF0GjHwL1DtHAgEAoHkB4FmCgEkDZgCtQAanDiG1F-JrEmNtChXFmGAAjN4NDyWEW9nBA_WABiHpWAwJA4MwDwGgHBoFAmFuG-GuMwDrJAjXABiHlYA0NAsTtFsKlKBhHAjHqKnK2TtFEncwtBBvtBrQABwtB9SCMlJABwtBl7BAB7G3qBABpM1nBAB3GznBAB1MhrBAB7G9SFpGAA9HoLsL9SFpGAA9MyFsL9SFpGAAgNKsL9SFpGAA7J0FsLvXFoG6BA6IdAnVGE1iC0dnE1E_6BAxD2EExzBjJvE5EvyBAxD6EgB9mCoVjGxG-BcuF0ByGiB_DAyGAiKxD2FhHBtFAtF4FhHkKvD1GAgEAwGiBsFyB9BYpGvG2EhCqMjC7GAqLAuRyF6JuKBqHAqH8JuKwR0FtLAgHAsMlCsSCKlJABwtBp6BAB7G7pBAB1N5lBAB3G3lBABlStXCoBtwBTuMA-S2FyKuKBmHAqHgLwK4SyF9LAwHAgNlCoKhEwGxFhBpDzQAiB6B2D8CuFkC6GiBjEAqHAuL3DyGjHBlFAjF0GlH0L3D1HA8GAoK2CwF-EBsD5DJ3YABsG9kBABtFA5F-JxIqRxEqXCMlJABwtBtQAB5SpqBAB6SpQABvtBnQAB6TnqBAB5T1ICExZwtBBvtBrQABwtB1IFzGAA9HQsL1IFzGAA9MlFsL1IFzGAAgNtKsL1IFzGAA7JjFsLkSCSliBTqNA-PqHB4GByCpQABzCAxDoH1D9FAgGAgH2DByDBkgBpQABhgBA3G6PpH_VGK9UmLB4HgDsC0FmEwGiE9DqC9X0NpUAvmB5VnBIHjjB9XBwtBtQABvNL_KN_DB_QE9nBA7csVpKkG9lBvb1RCGlJABwtBtQABzmBloBAB7G6cCuBlJABwtB1YApRvXcpBoCjEsC3EkCxEZ3BnDAY4BkCwEsC4EoCmEdqBhRwX1YABvtBnQAB-WAwBEkEI4EI8EBmClBAiBtC6C_E6C3EuC9DbpB3Q9W7NA_Q-WeqBuC8D6C2E6CiFrBwCtBAAhCI3EI7EElEBxBB9W3XCclJABwtBxSAtfhZgCxBsE9D4E7EtC9C7BAKyCWsFG8EB2BB8XxQABvtBvSArcyWyCmC6EmEqFqF_D4DtCAMpDU_FM1EBtBBxW3XF8GAAuMgIsLhYEQlwBT-LA6SyF-KuKBqHAsHgLuK8SyFhMA8LA8SxF8KtKBrHApH6KtK6SxFQ7LqHsHAsL2DwGmHBkFAoFuGmHqL2DrHAuHAuL3DuGlHBlFAjFwGjHwL3D2fEW5wBAyMAiT0F2KmKB8GAgH4KmKkT0F5MAxTABhH_SAmIAiMxDuG_GBlFAhFwG_GgMxDlIAlTABhHMjIABwtBl7BAB7G3qBABpM1nBAB3GznBAB1MhrBAB7GhYF-GAA9H8PsLhYF-GAA9MmKsLhYF-GAAgN-EsLhYF-GAA7JoKsLhYF-GAA3HmFAhYF-GAAuMqIsLlUCYlJABwtBhiBAwKAoO9DsH5GBpEArEuH3GqO9DvKAvWAB4GtUAkGA8HkC4D4DBuCAsC2D4D6HiCnGAjPABzmBlYGIhrBmP1OAhJ7F9FvDlP3JzPAnKwGnEgDQrJlG-LA6SyF-KuKBqHAsHgLuK8SyFhMA8LA8SxF8KtKBrHApH6KtK6SxFQ7LqHsHAsL2DwGmHBkFAoFuGmHqL2DrHAuHAuL3DuGlHBlFAjFwGjHwL3DsUEYlJABwtBhiBAwKAoO1DsHxGBpEArEuHrGqOvDvKAnYAB4GlWAkGA8H4B4DsDBsCAuC2DuD6H6BnGAjPABzmBE5iBA_V0U5RAxWzUqUCzBlpBVyKAuPqD6IoGLwElQAMrCkFlDwIxBlFAsFAoI0B0EgDB-BA4BiEsCqHyB_EUnKsBuLuB2M-FB6EAgE4IiGgPqDxJA4JA0OpDoI9FF5D3PAS-CmJmDrHAiFAqHvB-D1CB3BA9B4EtCkHtB1DNxIjBkFTwJ_B0HhDwEtEB9CA_DiIhGqPrD0UCIlF0mBB8GtoCAB7G_bABzmBrQAB0mByUEE5IwtBtQABvtBrQAW1H4kBxXAwKA0OzDwHjGB5DA7DuHlGyOxDvKAvXABwGxXA8FAwH6B4DkDBiCAgC2DqDuH6B7FAvXAgXCWhuBViLAyQmEiJuHB6EB4dtQABhdA5CgFvEoJvCpGAoGAoJwCkFwEB6CBidpQAB3dA5EmJtHuQlEgXFsHAA9H6OsLgXFsHAA9MkJsLgXFsHAAgN8DsLgXFsHAA7JoJsL4WCOxjBAvgBwtB9RAlQzXoCxDoFnJlD5FrDAgD8FgFmJpCyD1P0X9RA7fvtB8fCmB1bAzYwtB1RA5LnYoBzCkC3FgC7FhB5CzCAgB6CgC8FsC4FpB0CtMoYpRApMnYsBzCoC3FkC7FlB5C7CAgB6CgC8FoC4FpB0C5LoY1RAzYvtB3SAnNkZ2BwD2CoIzB0E9DAyBvEuChI_B5DnNjZwWCgBpDA9kBoaBjGniBsZ9SAhLpI8CjC0DpDgDjD9B3B_DA8B4BkDiD4DsD9CkClLqIxSA7hB9YB8FpkBtajTA7NmKuC-BmD2CyCwC3B0B5CA2BxByCvCmD3C3C9B_NlKpWCQ1kBAB0RzhB8blTApQrOwCnCgEnElCjDnEAkCkDgEqEtCmChQsO9SAnhB7bBzRpWF0HAA9HkOsLsUCYtHABiFlmBwbkDoCwHyE9DoCtBzC-FJ6LB_FAreAB8GljCABjFvlB_aqDrC6H3E_DrCnB0CkGIoMEhGA9dAB7G7SCE5J3BzIgDtgC-tB5I9CgTCExLrBvG4C17BkiBtG5C-REoBxbVuGAqKqC-F0EBqDA-CsE4DsHoCoJmBhFI8FKwHQwDkBBkBBGA0B2CsCmFoB7DA-DA2FlB2D_BbjBzOwBgCgDsI-D0LgC9GA8EA4JjBoI1CgFxEBrDB5WnPAB2ETAuBtBmFtC6HvBSrB8FgFAkH-BgEoDB8BBgEWJ2DPyENuEJvBDuDH2FhBmD_BBxBAvBgD9BoFhB-RF5HAA9HwJA-RF5HAA9M6DA_KD9HAAACEtKwmBtIqJtPAnMpJ-RF5HAAgNtBAxcC1ClcV2GA2KqC-F0EBqDA-CkFiEwIwC0KmB5FAp_BAzE3BQ8CqDuEmHwCnFAmFAqHtC6DjEBxCB1DApDsErE8HpClFA0DA0FgBkEgClBwB9ObqB9C6HtEqMtC7HA-GAmLiC6H6D7ByCpBuTwCoCwHqD8J6BhGAoGAoL_B4InE8EvGBvEBvCrpCAuEAiHlB6DnCBzBAnCwGpChFAgFAkH-B8DoDB8BB-KA0B2CsCmFoB7DA-DA2FlB2D_BbjBzOwBgCgDsI-D0LgC9GAkGA8J5B8G7DpBlDrBzT7DAmBvBiFvCiH5BqId-RF5HAA7J8DA3UChCtjBTmJAuNqDmH4FBwDA6CwEoEkIyDlF6BlQwF4BUsD0BkC-BBoBA4B6EuCrEA-CAqElBuChCBtBAxBkD_CoFnDtDhC5qB9YrRArjBoU-DuCqHwEyE6EB8CAmDgGgF4K-ClHAkHAsK7CwF1EB7CAhC-C1DqFjDzDpBvS3GmEzBiE9CB9BA7B0D5CwGxBpEAkFA0JmC4HkE0E2FBwD5NAApE2DrGiGpEnDnB3DvB6ElC-MhC-RF5HAAhN-GAxbCc9hDyU7qBrVzqBsVhJwE5N5GoDzBgHpEsGjElCvB7CSOoBiBkDaqDBsBBmdlNABldArBWpDiBjDTnB3CR0BkBwE-CkFqDkFgDtCmB1N6GxbCctM8Y5qBuV5qBtV_IvE3N8GmD0B-GoEqGmEjCuB5CRUlBkBjDYpDBtBBjdjNABkdAuBcqDkBkDRmB9CSyBhBuE_CiFnDmF_CnClB3N7GhPEExc-oBlDABtCjDAI_X1N1SuThOA1StT_MAjN0OdA_MzOhVCc9J2MGiE4EsF0I0CxFAoEAwH5B9EjC8CnB4DlBpCAsDAoEyCD2C9MAEhE6EpFyIzCrFAuEAyH8BzEiC-CqBuDiBnCAmDAqEtCF5C8QCStc8ThBgJjP9ErF2ElQgEjQiEtF4ElP_EfiJ1KAbhJlPgFtF3EjQhElQ_DrF1EjP-Ed_InfEqCxgC3M6NA2V6D6OqH2H2KB4GAyG0H0K4O0HoViE9NAgNAoU9DoO_GsHpJBpFAzDqCxGqFjFmJ9C7GAyDAmHgBiFoCT6BLAyBjCiJ9CjHAmIAuL-D-F8GBuEAsE4G4G4L6D1HAgGAsIjC5BvBVAB-C1LABtUAzBkD_BlDAkEA0E0C8BwFBqEAoEiFmHmKuFuPgDnKA2KAuQjDmL5F6FtIBrFArF8FrIwL3FgR9ClLAgFAoJawHiBpCQlE1F-CVmJpBiLbQjJwTsFA4GmCsDoEBkDAmDuD4D2G0B_EA2EA2GlCuD7DBvCAzCkDrEwGxC-RF5HAAuM-BAwTEXtsBT2FA2HgC2E6CjBmBjBABrFvPABwtB9PAB_QZAkBmB0E6C4HiChGA8HA4MhEwH5HB1FAzFqH7H2MjEQrMyGsFAkH8C4DiFBkDAmDyDgFmH6CrFAmFAiH3C2D7EBrDApD4D_EoH3C7LCEtf5Gndu2B9NApdt2BnLCE5dk8BB3qC3OAB4qCnOGU1IwTBgEwHAgGkDBuDB-FA2D4D6EoH2CwKiBxGABlG2HCyFnDBvDBrHA1BiChD6FrCiLrBUxgB_buGAuKiBmH0C2D6EB4DB6FAwD-FkDvHABiEgJAkLtB8FrCkChDB1BBpHAvD0FpD5HAEvpB0SBsHxOABrHnOGUpwBwT-IAiLsB-FsCiCiDB2BBsHAwDuFmD7HABmG0GAsKhBsH1C0D5EB1DB9FAtDgGjD1HAUzpB_fBiG8HAwFqDBwDBqHA2BkCiDgGsCkLuBhJABhEyHA-FjDBvDB5FA3DyD5EqHzCqKhBEhjB2YvOABsHxOB1LCIhMvIB44BhcABlG3MABrsB5MABlG1LCI1GvIBmG5MABssB3MABmGhcAB34B8JEE1MyMpOABjVnOAEpOi2BB_UnOABgV3PCQxfsIqFA6I0CmFuEB2CA2CoFuE8I0CtFAsFA8IzCoFtEB1CA1CmFtE6IzCnSCmBhmBV6JA2OuE-H8HBoFAqFgI-H4OuE9JA4FA4JvB0H3CoF_DlBvC7OxBSqBuCmC2DyB2Ea7CAuFAqH_CyD_EBlDAlD0DhFsH9CxFAgDA4Ea4D0BwCoCVsB9OxBiBxCiF_D2H7C6JvBnSFzIAAjN8IAsKDjNAAnSEEhiBABwtBpHABvtBmBnDkF6JA2OsE-H-HBoFAqFgI-H4OuE9JA4FA4JvB0H3CoF_DlBvC7OxBSqBuCmC2DwB2Ea7CAuFAqH9CyD_EBnDAjD0DhFsH9CxFAgDA4Ea4D0BwCoCVsB9OxBiBxCiFhE2H5C6JvB_JFrLAArLAqX_JD4LnB3mBycGgBhgB2WAyD8G6F0LuDhHAoGAsK1C8GxEZ9CnMAW-B6GuCrEA2DAmG7B6DjDB9BA9B8DjDoG7B5DAsEAoGuCZ8BpMAW7CuGzEiK1CnGA-GAyLuD6G6FUlZ7T2JA6Q0D-MuGmHwIB8EA6EoHwIgNwG8Q0D5JA4JA8QzDgNvGoHvIB5EA7EmHvI-MtG6QzDU3JyGgHAkM0CsJ0EoFkGBwDAuDmFkGqJ2EiMyC_GA-GAiMxCqJ1EiFjGBtDAvDkFjGsJzEkMzC3NCEhD8TB4F9wBAB3FtXMU5uBT2HAqN-CiKoF2F-GBiEAiE4F-GkKmFsN-C5HA0HAsN9CoKlF4F9GBhEAhE2F_GmKlFqN9CQzHwFoHA4L2DgHmGB6DA6D-GoG2L0DnHAqHA6LzD-GnGB5DA5DgHlG8L1DEhiBmX_HkEtMqGpIlEEnI9iBrMoGhIiE1MlGEjmCjE_HkExMmGpIhEEnIuWvMoGhImE5MpGwTEX1hBTiIA2MkEqH8HB0FA2F0H6H4MiE5HAkGA4HhC0E5ClBlBVABgR9PABvtBvPABsFfAmBlB2E5CyH_BQzByGoFAkH4C8DgFBqDAsD2D8EmH4CnFAqFAiH5C2D_EBlDAjD4DhFoH7CqOEQ1cwY2FA2J8C2F6EB-CA-C4F8E4J8C5FA8FA4J7C0F7EB9CA9CyF5E2J7CQ7F0F4CA0EqB4CqCBsBAsB2CoCyEsB3CAyCAyErB2CnCBrBArB4CpC0EpBkTDgNAAhVGEpoCsVB1Gn8BAB2GMhenU-DCyF6CBgCAgC0F6ChEAgEA4F5CB_BA_B2F5CM_DiY-DAyF8CBgCAgC0F6ChEAkEA0F5CB_BA_ByF7CqUEEtlBpGBi6BpHABh6BzBvD0FyKAuPqD6IoGLwElQAMrCkFlDwIxBlFAsFAoI0B0EgDB-BA4BiEsCqHyB_EUnKsBuLuB2M-FB6EAgE4IiGgPqDxJA4JA0OpDoI9FF5D3PAS-CmJmDrHAiFAqHvB-D1CB3BA9B4EtCkHtB1DNxIjBkFTwJ_B0HhDwEtEB9CA_DiIhGqPrDmICEtIABkiB9PABjiBgQFvLAAvL-PAvSCoB1mBVqKA6OqE-H8HBsFAoF8H-HwOwE5JAoGAoL_B4InEgFvGBvEBvC33BABuF9vBAvHzBA8CuDsE-GuCnFAmFAqHtC6DjEBxCB1DAnDwEtE8HpCpFAwDA0FgBoEgChBuB1OvB2B3C6HjE6LnCvSFjJAA9HuKAvSFjJAA9M4EAvSFjJAAgNPAvSFjJAA7J6EAgUGgBhoBT6JAmPqDyI6FB2DA6CgF6E0IoDtFOBK-GayI0FB0DAyD8HwF4NkD5IA4IA4NjD8HvFBxDAzD2IzF7GZBJoFN0InDkF5EB5CA1DyI5FqPpDQ3JqGkFAwH4BoEmDBkCAmCqEqDyHgC7EA6EA2H9BqErDBlCAjCkEjD4H5BQlF2UoEAsG4B8DgDBgCAgC2D8CuG2BnEAqEAuG1ByD7CB_BA_B0D_C0G3BnUDoJGA8dHrLAArL-TArL6nBAofCEh9DmWBxG_8DAByG0PCEx-BmWBxGv-BAByGhVEE1M4VB4G96BAB3GE76BlOB6G96BAB5GySGEx6B-qB7nB9J3B-D5nB-Jb3TzvBqJAmOmE6HsHB6EA0EoHoHsMmEhIAwEAgHrBkFjC1BjBhBAuCgD2JiG6NsF7IgC9CyEkJtBwRxF8N7HkI_JB_FAvF2HhImOrEQvJsGsFAsH0C8DyEB-CA4CuD6EqHgD3FAuFAqH3CuD1EB9CA5CwD1EoH5ChKEExMuOjBifpRAjBhfMrH9OqEAyF2CBiCAkC0F4CtEAoEA0F3CBjCAhCyF1ChKEExLjLlBgfhPAlB_eMzIskBqEAyF2CBkCAkC0F2CtEAoEA0F1CBjCAjCyF1ClMEEpsBkiBBnG_qBABoGRxMjiBBslBAuD0FwE4JqC5FAoEAwGVxBHnDlGeE-CM_BAuEA6DlCBhCB3kBkTCnB5lBT-IA6NqDmI8FH4D9PAI7BoE5C8GzBlEA8EAwHoCsE-DByCAyCuEiE2HoC_EAiEA6HvBrCpB3OoB5EuX10BAB7GjnBAzChMRA0CwBoJ8BxFAkGAwKlC4HhEoEvFBnDAvEmI_G2OhEnUDyJeA6UEKxGuIBwG1mBye5KABpJvGAjazUBL91BAB3GGrbtIBuKN-CBkgBpPABvtBsMEKhFyDBwE5TiRhIAB3G7EAnL5JBJxcAB1EG_QxDB-ENgCBmS1KABjZnUD0JVAtGCErYAx-BwtB9LAv-BvtBxTEmB9lBvNmIAiMiC2H0D3BoCxNsCkBd4D_BwGpB9EAsHAgJuDB2DBuGrBAiBnByExCyH5B7FA2HA2M2DyHuHBwFA0F0H4H4MiE9HAgGA8H_B0E7CpBlBdAB0FxPABliBAxEmI9FuO9CQ_IoUkFAoHwC4D2EBoDAoD2D8EiH2CnFAqFAmH5C2D7EBjDAjD4D1EoHzCkUCsBlJAByhBA-DsHyFoNgD9IAsIA4N5CoIrFB7DAzDmHjFrGfBNgJLwKlGB3EA5DiHzF2MhDrIAnLAB2GtJAsGA0HyDB6CAgDuI2DjHArHAByGhFA0DAsF6BgD-CB4BA4CmH2DrGAiGA6HzDB9CB1gB_KD7JAAACE9VwmBnMqJtPAxIpJhVCK5pC8Oz8BhOB6HprBqJPNBgBRLnrBoJB8H18BhO6TF_JAA_J2NA6TFgKAAgK2NAgNCGlesEvYuOxYsOlRA_XrOhYtOgNCG1EsEhYuO_XsOlRAxYrOvYtOkTCXpYgUB_T7PABwtB1PAB5TzBA8CuEkLuEtIAgHA0K_C4F3FBjEB1V_PABwUAsD-G-DnGAmEAuG5B6DxDxOCExxBmWBxG7oBAByGmIFhJAA_MJAmIFhJAA9HAAmIFhJAA9M1FAmIFhJAAgN9KAmIFhJAA7JxFAmIF8MAA_MJA5RGHhX4KB0JxCAxY4N1SAje5QnDAE7apRBwtB9PABvtBEhbArWyP5KyF1ejVmICEpYwtBBvtB7PABwtBhVCKtK8OBqG18BiOB7HnrBnJVMBfTOprBpJB5HhVCGt1BgJB-HjoBAByG91BABvOkcCqBtIABkiBhPARlIjBAwBgDkG8DoI8BxEAsHAkJ1E9BvE7BAsBiD4GiEsJiCtFAkGA4J1C4FlFB5DB_W7PAB6VAkD-G-C7EA2DAyFzB-C7CB9BBtVvPABkWA0CuGkD_EAuDA2FxBuDjDBpCB7UkOD-MAAhVCEpoCwVB9Gn8BAB-GhVEEp_ByC_zB-Z9JiFh0BhaE_zB9E7J-Eh0Bia9JhFkTCXpYgUB_T7PABkiBlPAFtInBA8CuEkLuEtIAgHAwK_C4F3FBjEB1V7PABwUAsD-G-DnGAmEAuG5B6DxDgUEjBlmBTuIAmNqDmI8Ff4DlQAoBzC0HnDhGAsGA4I2D0E-GB8ETAmC9B6G5CyIxB_EA6HA6M8DuH2GBoEAwEsIkH4OkE5JBwGAoMnC8JhF8FvIBnGA5F6ElJqJrGiNpDRrHyW0DAsGsB0EuC0CmDB6BAqCqEgEyHsC_EA6EAyHpCuE_DBvCAtCsE9DwHpCnUDyKGAkTFxKAAuMsDAkUIExqBAhPwtBtMA_OvtBEn1B4LhCmGhmCAjClGE78B3L9OwtBtMA7OvtBEjQwblCoG5lCA_BnGhTEQhmBV6JA2OuE-H8HBoFAqFgI-H4OuE9JAgKA0OtEgI9HBpFAnF-H7HyOtEQ_JuG0FAsHgD0DiFBkDAkDyDiFqHgDzFAuFAmH_CyDhFBjDAjD0DhFoH_ChTF2KAA9H6KAhTF2KAA9MkFAhTF2KAAgNDAgfF2KAAjJgZAhTF2KAA7JmFAnNCI5rBwtBBvtBjQABmmBTAnVzHB4HhUmHtICItckZBjZzLABqUTAnLrEBqFhK8DkKCIthBs0BBhZjNAB0TPAnN7DBwF5M6DnUEE5LAB0G57BABzGIrTwtBBvtBnQABmmBTAnVzHB4HhUmHmbH9KAsU3JuSAxMofA_ZH9KAsU3JuSA1JmbAsOEkB9V8TiFAqI4B2EuDBwCA8CgGmDwJwBpFI8EI8FM4CaBcBCA4B6E-BvEAyEAyF5BfpB_LiB0BqC0GiDwJyBxFA8DAgIdwGhCgEpDBtCBlRrMAByDTA2B3B6HpCP7C2E4DA4FsBkDoCBsBB8CaJqEP6EJ3BBuEJqF1BBxBAxBkFxBnPEQxe8T-HA6LsDqG8FB-DAgEsG-F8LqDhIAgIA4LpDsG9FB_DA9DqG9F2LpDQ_HmFsEA0FkC8C0DBoCAqC2C0D2FkCrEAqEAyFjC6CzDBpCAnC8CzD0FjChTF2KAA4HAAhTF2KAAuMqDAwTEXtI3MB8uBxPABzFlBAkBmB0E6C4HiChGA8HA4MhEwH5HB1FAzFqH7H2MjEjIA2FA2HgC2E6CjBmBXABjSQ9P2SsFAkH8C4DiFBkDAmDyDgFmH6CrFAmFAiH3C2D7EBrDApD4D_EoH3C4SENlhCinB7XABlWnFA6JAyN2DiHwGBkEAiEkHuG0N6D9JAldAE_MvtBBwtB5NABvtB1LCRtLwSAiFgE-KkHiK1E2D5OAqE3EuGpKuDjKBxEA_DgDjIsGnJhFzF3OA2HwG-H4N1LCR5EvIkF4FsGoJ8CiIB-DAyEuDkKqGqKvE4E5OA0E1DkHhKgE_KB_EA5G-H5N3HrGsfKStfqYiGAyI2CqEuEB0CBsCA0CwEuE0I2ChGAsGAwI1CoEtEBzCBrCA1CqEtEuIzCOnGiFsEAoD8CB6BBsCA4BiDgDvEAiEAqD_CB3BBrCA5BoD7CShjCleiGAyI0CqEwEB0CBsCA2CwEsEwI2ClGAsGAwI1CoErEB1CBrCAzCqEvEuIzCOnGiFsEAkD8CB6BBsCA4B-CgDvEAiEAuD_CB3BBrCA5BsD7CEzgCnEx-BwtB9LAv-BvtB_JCM9TPiEAyF6CBiCAiC0F4ClEAkEA4F3CBhCAhC2F5C_JDrLAmRhVEEljB2CB2e9NAB1eEzlBkMBwGt9BABvGhVGE5L8BB0G18BABzGEz8BoSBwG18BABvGEjlBlIB8W5NAB7WhICE9GqcpDmRpPAvHlRwTEX1lC3M7PABkSTAmBlB2E5CyH_B7FAiIA2MkEqH8HB0FA2F0H6H4MiE5HAkGA4HhC0E5ClBlBhBAB0FxPAQ3flcoFAkH4C8DgFBqDAsD2D8EmH4CnFAqFAiH5C2D_EBlDAjD4DhFoH7C_QEiB1X8NBSAgE8CwE0F2C9DmBkEoBwFqDBuCA4BqDyCuFuBvDAiDA2FrByD3CHhCzPAIoE4H0F4M6C5HAsIAgN9CkHvFB3DA5D-GlFjG5B2DjByElCiC7CBtCBRMjHrOqEA2F2CBiCAkC4F4CtEAoEA0F3CBjCAhCyF1C_QEiBpsBoUBTA_D6CtEuFzC_DnB-DnByFrDBrCA1BsDzC0FtBtDAoDA0FsB4D4CJiCxPAClE2H1F6M5CzHAuIA6M-CmHwFB2DA6DgHoFpG6B0DkB0EkCkC-CBsCBUMpHsOsEA0F1CBhCAjCyF3CrEAmEA2F4CBkCAiC4F2CrQF6LAA6LqMAgPF4LpB3mB4L0L3mB7PF3LAA3LqNA1PF4LAA4LgNAmJCEhKib1KuSlLArFtSmJCEhKibtFuStQAzKtSwID4LpB3mBmKCElOibzBuS5PA3BtStMCUtIABkiBtPAB1FZA8B-CkJmD9FAsBAoDDlBBBpHaGuEGjCAqEA-G7B-DpDBlCBhU4UIUxpByKqHA6M4C2J-EuFuGB0DA2DwFuG4J8E8M4CtHAsHA8M3C4J7EwFtGB1DAzDuFtG2J9E6M3CQrHyEoHAgMyDkHgGB0DA2DiH-F-L0DnHAqHA-LzDiH9FB1DAzDkH_FgMxDEhOkFnH0HxIA5HzHWrcABqQpQA4CAgFlBkDrCB3BA3BmDtCmFpB3CArLAB6CtJA4BA8CqBBsBAqB-CkBzBA7FABtNlRCsBpiBV6HAiMoC2HqEjBkD9OsBsBxCkHtC5FA8FA8GsCB2BAwBuE-BzEQ3LoByJgBuJ6EB4DAmDgH0EsMyClIA4HAoLlC8G9DtB1CnOrBiB4BiGwCvFAiFA2GnCB1BAvBwE_BpFPxLnB4JhBsJxEBxDAnDqH9EmN3C4RE_B5iBlJqHA6KuCyGwEnBkD1NsBkBrC4F1C5FAkFA8FkCBgCAsByC-BmEsBrCQrQ8DmEemG-CuD0DB-BAgC4DmDwG-BtECFCiF2BiFkEB8CA6EsNyFpLA8KAkMnFlC3EnNrBuBwC6EyCnFA-EAuFnCB9BAtB0C_BsErB1CRtQ7DoEdkG7CoDtDB9BA_B2DnDuG7BnEFDD4DhBwE3CgCjDBzBAlDuGzEuLxCSLmV4BLwESwDgCFyBEkBuB-ByD4B3CSzP4DyBOqETqD_BDzBCjB4BhC0D1B5CTpKF4LnB3mBrLWqXgSCIpLA5mBqmBBK7sBAB8G99BABhH3mBtmBnUDgMmCAgUEjBhpBTuGAqMoC-JiF6FwIBoGA8FgFkJsJqGkNqDlIAwIAoNpDoI5FhB1D_PAqB0CyHmD_FAmGA6I3DyE9GB5EZAkCgC8G6C4IwB9EAgIA4M5DsH1GBrEAtEiIhH2OjER7J0G8EA0HsCwEgEBwCAuCqE-DuHqC7EAyDAmGrB2EtCuCjDB5BArCsE_D4HtCnUDiMGA7LCEptB0vBndt2B7NApdu2B8HA1TGclGuFBuBkFAoF0CHyCzBiTOwEoH4G0N4D9IAwHAgM9C8HpFpB1D_OlBegD2GoDzFA-EAqG9B6CvDFrCpBtSAlC-D7CuGzBiHV-FFMzBtFB8GlwBAkCA4BeBiBB4B9OABzBAtEmJxEnJAErwBgUBuFlyBABtFhLEEhoBkiBBnG3mBABoGQ1JkI9PABzgBA7BoD3B1DAgBA0DKlBExClGyCLuFJvCA6JAuK8EBwEwTEXtsBT2FA2HgC2E6CjBmBXABjS7PABo6B9PAB_QZAkBmB0E6C4HiChGA8HA4MhEwH5HB1FAzFqH7H2MjEQrMyGsFAkH8C4DiFBkDAmDyDgFmH6CrFAmFAiH3C2D7EBrDApD4D_EoH3C8TC1B5nBTyJA2OqDyI6FH6DxQAI7BsE1CwHvB1EA8EAwH2BsEiDBgCAkCqEkDmI6B3FAjIABqGlIA4EAkH2BkEgDB-BA-BuD8CqG0BrEAiEAiHvBqE3CD9B3PAE6DwI4FoOoD5IAkJAsNrDwH3FBtDA5DiJlFrHbBJsGN4I9C0EvEB5CA5DyI_FiPtDhMCtBlYH-EAuIwBqF8CDgC5LAITsEd5CAoDAkE0BBoBAsBiE6B_DAnFABqEpFAgDAgE4BBsBAmBmDwB3CAyCAyElBDfjLAIiCkFgDsI4B9EAsFA0H9BkEpDB7BAhC-E3CjELBJ4FJwF_CBrCAlDiLjEvOCuB5cgb-FAqK8BmGwDDoCpNAEhBwFrBhEAoEAkF0BBoBAqBuF0BzEA7FABgE9FAgEAkF0BBqBAmByEwB3DA6DAmFrBDjBrMAAoC4FsDgK-BhGAoGAsJ9BoFpDBjCAhCuG1CnFHBFgHLgH9CBpCAlC6FtDyK7BnUDpMGArcHqMAsU3JmXA1J-fAACY5nBunByCAuEc2DmBiDcrBA2BA6BzBDjBnJAEuDoGgEtFA4CAsEb0DjBgDb1BA8BA4BsBJsBlJACvDuG_D2TKHx1BkdzNsQ5GA5InL9IoL5GAvNrQEzTABsQpHABrQE1UABsQpHABrQEj6BAB8OtHAB7OEnRoNBkDlbABjDvTCgBlIAB8F1fwPwEqCgGyDkDqDB-BAkC-DkD2G2BrEAuEA6G5ByDtDBpCvPAAqE8HsG4NwDlJAgJA8NrD0H_FB5DAvC2D5E2JhG7IpE7PhIBJ1nBAB5GyLCb1FABgExR0IkDyBkDsCBoBAwBmEyB3CA6CAyDvBBtB_KAAwDkK-DxHAsIA4JjEBhDAjB-BzCiG9DnG_CzEvCBJ1TAB1EmOCdhHqbByExV-H0CgBwDyB4BsBBYAyBiF2B7DA6DA6EzBBtBrMAA2D4LqEtJAgKA4LlEBrDAfiBlCyDtC-G7C7F1BrGpCBFtZABjFnUDwMYAkTCX5fN-GAuKgD6F4FBkEB2V9PABvUArDkH9DpGAoEA0G6B0DyDBuCBgUhQABjiBjPADuIpBA6CvEmLrEkTF0MAA9H-KAkTF0MAA9MoFAkTF0MAAgNAAkTF0MAA7JsFA1OCE16BABrGz6BABsG8HAmTCmBtI3MB8uB9PABpUAzC4DtDsG1BhEAgEAsG2BwDuDB0CBqU9PABjZArB0CnBhDAtCABrG7FA2IAyIqEBiEBiD9CAArDmDtEmFvC6FjBzCA2CA-FkBmFwCqDuEBsD9CABlYmICNtIkiB9PABjkBA1DuF3EyKpCvHAnDABwGtCA0EAgEoCBkCACJhT8mBjOABGxQ4I5MA1Q3IBFnOA3ImFACE1tB-tBBpF7iBABqFACMhR-mB6DAqFyCB4BA8BsFwC9DA8DAsFvCB5BA5BqFxCAEM1zBknByDA-EuCB4BA2BgFuC1DAsDAgFtCB1BA3B-EtCM_dAyDA6EuCB4BA2B8EuC1DAwDAgFtCB1BA3B-EtCAEQtVukBuEAuHiCuEwDBmCAmCwEwDwHkCxEA0EAwHjCwEvDBlCAlCuEvDuHhCMzEgEkDAsEoCBwBAyBqEmCjDAiDAmElCBxBAvBoEnCAEQtVkvB2EAuHgCmEuDBkCAiCoEsDwHiC5EA4EAwHhCsErDBhCAjCqEtDuH_BM3E-DoDAkEiCByBAwBiEiCnDAiDAmEhCBvBAxBoEhCACU5M3MBwD1HAgDA0CcBgBAiByCc_CArFAhC6G1GABrBDzC4FAgGtCBtCA5C2GtCzHArSCO5bArZkiBhRAtMxSoCnDkDzG5BrD_DA0BsDkD0GlCoDxMyS5QAvZjiBnaCkBhXArUkiB5QA5GrNwBpD0D7H5B5E_BA0B2E4D-H5BsD9GsNlPA5GrN0BpD4D9H1B3E_BA0B4EwD8H1BsD5GsN9QArUjiBjQA_H-NiBiCqC6EiCiFjBqC9CAiBpCmChFmC7EnB_B_H9N5RCchDA1a0UDlGjZ2TxRA9G5FkDxC4E9EtCrCvGAwCqC0EgFlDyClH6FlRAvZ5TBgGxapUnRAvI6G-C0C6E8ErCoC1GAuCnCuE7E_CzCrI5GsSCb5HlM5DmG9BH0DN0FM4DiCZ-BhBmC3ZoiBhRAtMxSoCpD4CvG5BtDjEA0BuDoDyGpCoD9MyS5QAndvmBiC3CiG7DiJ_BjGAqDAyFQsSFnNAA9HqKAsSFnNAAgNVAzRKE9SwtBpU5XnL5D_Z0bExd1XpU2XlRAjazbERgGB7XjQAB8XE9iBVB_Er2BABgFEt2B5IB_Er2BABgF2RCMxHABiFljBmWBIjiBAB0G11BABvFvhB3VBH1iBABzG0UEQppBT-KAyPyFqIsKBsHAsHsIuK0PyFhLAgLA0PxFoItKBrHArHmIrKyPxFQ_K8G8FAoI8DsEqHBoFAqFqEsHmI8D7FA-FAmI7DmErHBpFAnFoEpHoI7DnUEQxoBTiLA-OyF2HsKBsHAsH4HuKgPyFlLAgLAgPxF4HtKBrHArHyHrKiPxFQ_K8G8FA8H2DgEsHBsFAwF-DqH6H4D7FA6FA-H3D-DpHBvFArFgErHgI1DwKgBlMBvJBzLB1KBgJBqLBhIB6LBoLBpLBnIBtLB4IBiKBrLBkMBsNB8KBwMBpMB0JByJBiMBgMBoJByKB3IB_LBrKBtJB8JBxLBoIB9FBlGBmGBoGBpGBwGBxGByGBzGB4GB5GB6GB7GB8GB-GBmHBnHBoHBpHBqHBsHBxHByHBzHB0HB2HBvIBrIBwIBlIB5MB6JB5HBqIBzIB8IBjJBxJB4JBhKBjKBoKBpKBqKBtKBxKB2KBmLBwLB7LB9LBnMB0MBkNBlNBmNBnNBrNBtIBsIBuIBmIiB6MBwJB2IBmMB7IBqNBxIB-LB-IB5IBiLB9JBsKC8LBuKB9IBuLByMBrMB8HB7MBnLBsLB1IB-KBjLB-JBhLBgLBtMByLBiGB_FBgGBkGBhGBjGB-FBnGBtGBqGBrGBsGB3GB0GB1GB2GBuGB9GBjHBgHBhHBlHBiHBwKBkHBwHBtHBuHBvHB1HBrHB5JBgIB6HB7HBpIB-HBiIB_HB0IBnJBkJBlJBmJBnKBkKBlKBmKBuJB0KB7KB3KB4KBlLB5KB_IBkLB4MB1MB2MB3MBoNBoMBpNBCBvCBBBtCBDBwCBFByCBHB0CBIB1CBGBzCBKB8CBLB9CBQBjDBNBgDBPBiDBSBlDBOBhDBVBoDBUBnDBWBpDB5EB6EBZBsDBYBrDBgBByDBeBwDBcBuDBfBxDBdBhJBbBvDBiBBzDB7EB8EB1DBlBB3DB9EB-EBmBB4DBnBB5DBoBB7DBqBB9DB_EBgFBrBB-DCRBkDBvBBmEBtBBgEBuBBlEB_GB6KBxBBpEBhFBiFByBBqEB0BBsEB3BBvEB2BBuEB1BBtEBkFBjFB6BBzEB5BByEBhCB0FB-BB4EB8BB2EBgCBzFB9BB3EB_BByFBjCB2FBlCB4FBmCBoCB6FBqCB8FBpCB7FB6D00HsJBrJE3LB4LB5LC1LB2LB0LEyIEqJMvLBiJG_JBgKyDvG2DvMvDkICjI_DvKhyBiBmBjCiBsBtFiBuBtFiB0B7DiBhC9EiBqCpKiBjDjBiBkDjBiBlDjBiBnDjBiBvDjBiBxDjBiBzDJiBhG9EiBpHjBiBzHjBiB2HjBkBhCTkB0CNkB4CXkBhGTmBiBjCmBnBjCmB0CxDmB2C7DmB3CvCmB5CzEmB8C7DmB2DjCmB3DjCmB5DjCnBmBjCnBsBtFnBuBtFnB0B7DnBhC9EnBqCpKnBjDjBnBkDjBnBlDjBnBnDjBnBvDjBnBxDjBnBzDJnBhG9EnBpHjBnBzHjBnB2HjBoBiCYoBkCYoBlCYoBmCYoBoCYoBpCYoBrCYoBsCYoBtCYoBuCYoBwCYoByCYoBiDYoBjDNoBkDNoBlDNoBnDNoBoDYoBqDkBoBrDYoBsDYoBtDYoBuDYoBvDNoBwDYoBxDNoByDYoB8DYoBpGYoBtGYoBpHNoBzHNoB2HNqBmBjCqBsBvIqBuBvIqB0B5CqBgCdqBhCxFqBjCdqBnCdqBqC_FqBvCdqBxCdqB_CnEqBhGxFqBzGdqB2GdrByBxBrBzBNrB3BzBrBhCjCrBqC5CrB0C3ErB2C9CrB3ChCrB4CrCrB5CpErB8C9CrB4DrBrBhGjCsBhBPsBiB5FsBnB5FsBwB3BsBxBxFsBzBvBsB1BRsB2B3BsB3BpBsB4BzBsB5BVsB_BvFsBgC3CsBjC3CsBnC3CsBvC3CsBxC3CsB0CjCsB5CrDsBzG3CsB2G3CtByBxBtBzBNtB3BzBtBhCjCtBqC5CtB0C3EtB2C9CtB3ChCtB4CrCtB5CpEtB8C9CtB4DrBtBhGjCuBhBPuBiB5FuBnB5FuBwB3BuBxBxFuBzBvBuB1BRuB2B3BuB3BpBuB4BzBuB5BVuB_BvFuBgC3CuBjC3CuBnC3CuBvC3CuBxC3CuB0CjCuB5CrDuBzG3CuB2G3CvBsBvCvBuBvCvBhCvBvBqC7DvB2CKvB3CKvB8CKvBhGvBwBsB3BwBuB3BwB3BnBwB2CpBwB4CnCwB5CjCwB8CpBwB_C5CwB0DiBxBpBYxB9CYxB_CYxB0DexB2DQxB5DQxB9DYyB0BfzBqBRzBsBpBzBuBpBzB4CpBzB-CR0BqB7B0BsBjC0BuBjC0BxB_B0B-C7B1BqBF1BsBvB1BuBvB1B-CF2BsB9B2BuB9B2B_C5C3BjBxD3BmB5C3BsB5H3BuB5H3BwBf3BzBhB3B0BzD3B1BT3B2Bf3B3BoB3B4Bb3B5BT3B6BjC3B7BjC3B8B1F3BhC3G3BqC_F3B_C9J3BhD5C3BjDlD3BkDlD3BlDlD3BnDlD3BtDlD3BuDlD3BvDlD3BwDlD3BxDlD3ByDlD3BzDvC3BhG3G3BhH5C3BpHlD3BzHlD3B2HlD4BqBR4BsBpB4BuBpB4B4CpB4B-CR5BsB3B5BuB3B5B3BnB5B2CpB5B4CnC5B5CjC5B8CpB5B_C5C5B0DiB6B0CjC6B2C7D6B8C7D7B0CjC7B2C7D7B8C7D9BhClD9B0C5C9B2CnE9B3C7D9B4ClD9B5C_F9B8CnE9B2DvC9B4DjC9B5DvC9BhGlD-B3BzE-BhCxB-B0C9E-B2CzE-B3CzE-B4CxD-B5C1F-B6C7D-B8CzE-BhGxB_BhC7D_BhG7DgCsB3CgCuB3CgCvBvCgChCvCgC0C9BgC2CrCgC3CfgC4C7CgC5CvCgC8CrCgC_CvCgChGvChCiB9EhCkBThCnB9EhCqBxFhCrBjChCtBjChCvBchCxB3ChC8BxBhC9BlDhC_B7DhCgCvChChCehCjCvChCnCvChCvCvChCxCvChCzCThC0CtFhC1CnBhC2C1EhC3ClEhC5C5EhC8C1EhC-CxFhCjDdhCkDdhClDdhCmDLhCnDdhCpDGhCvDdhCxDdhCzDNhC0DvBhC2DnEhC3DnEhC5DnEhC-DjChChGehCzGvChC2GvChC6GnBhC8GnBhCpHdhCtHGhCzHdhC2HdiC0CxDjChCxBjC4CXjC_CvCjC2DIjC5DIjChGxBkCsB3CkCuB3CkCvBvCkChCvCkC0C9BkC2CrCkC3CfkC4C7CkC5CvCkC8CrCkC_CvCkChGvCmCsBvCmCuBjCmChC1FmCqCnEmC_CjCmChDlBmCjD_BmCkD_BmClD_BmCnD_BmCtDtBmCuDtBmCvD_BmCwDtBmCxD_BmCyDtBmC1DjCmC2DjCmC5DjCmC6DjCmChG1FmChHlBmCpH_BmCzH_BmC2H_BmC6HjCmC8HjCnChC3BnC0C7BnC2CrBnC4CXnC5CzBnC8CrBnChG3BoCpBYoC9CYoC_CYoC0DeoC2DQoC5DQoC9DYpCpBYpC9CYpC_CYpC0DepC2DQpC5DQpC9DYqCsBjCqCuBjCqCvBxDqChCnBqC_ClDqChGnBrCkBTrCrBtFrCtBtFrC8BnErC9BjCrCgCrCrCjCrCrCnCrCrCvCrCrCxCrCrCzCTrCjDvCrCkDvCrClDvCrCnDvCrCpDUrCvDvCrCxDvCrC1DjCrC2DvCrC3D7DrC5DvCrC-DtFrCzGrCrC2GrCrCpHvCrCtHUrCzHvCrC2HvCrC6HjCrC8HjCsCiB1FsCnB1FsCqBvCsCrBxEsCtBlDsCxB5CsCgC3BsCjC3BsCnC3BsCvC3BsCxC3BsC0C5FsC2CzEsC3CvBsC5CpEsC8CzEsC-CjIsC0DrBsC2DnEsC5DnEsC-DvCsCzG3BsC2G3BtCpBYtC9CYtC_CYtC0DetC2DQtC5DQtC9DYuCpBYuC9CYuC_CYuC0DeuC2DQuC5DQuC9DYvCsB3CvCuB3CvCvBvCvChCvCvC0C9BvC2CrCvC3CfvC4C7CvC5CvCvC8CrCvC_CvCvChGvCwCmBjCwCrB5BwCsBvCwCtB5BwCuBjCwChC_EwCqC_FwChDRwCjDNwCkDNwClDNwCnDNwCvDNwCxDNwC-D5BwChG_EwChHRwCpHNwCzHNwC2HNxCsB3CxCuB3CxCvBvCxChCvCxC0C9BxC2CrCxC3CfxC4C7CxC5CvCxC8CrCxC_CvCxChGvCyC2ClByC5C1ByC8ClByChDJyCjDZyCkDZyClDZyCnDZyCvDZyCxDZyChHJyCpHZyCzHZyC2HZzChCTzC0CNzC4CXzChGT0CkBF0CmBjC0CrB1D0CsBjC0CtB1D0CuBjC0CvBlD0CwBjC0C0BnE0C2BjC0C3B9E0C6BjC0C7BjC0C8B9E0C9BjC0CgC9B0ChCtF0CjC9B0CnC9B0CqC1F0CvC9B0CxC9B0CzCF0C5Ca0C_CxD0ChDxE0CjD7E0CkD7E0ClD7E0CnD7E0CtDxD0CuDxD0CvD7E0CwDxD0CxD7E0CyDxD0CzDzE0C0DrG0C1DzE0C2D7D0C3D7D0C4DzC0C5D7D0C6D5C0C-D1D0ChGtF0CzG9B0C2G9B0ChHxE0CpH7E0CzH7E0C2HlD0C6HzE0C8HlD1CsBjC1CuBjC1CvBxD1ChCnB1C_ClD1ChGnB2CmBlD2CrBtD2CsB_F2CtBtD2CuB_F2CvBhD2CwBpB2C0BjC2C2BpB2C6B7D2C7B7D2C8BzE2C9B7D2CgCjC2ChC1E2CjCrC2CnCrC2CqC_F2CvCrC2CxCrC2C2Ce2C8Ce2C_C9E2ChDxD2CjDzD2CkDzD2ClDzD2CnDzD2CtDJ2CuDJ2CvDzD2CwDJ2CxDzD2CyDJ2CzD5C2C-DtD2ChG1E2CzGrC2C2GrC2ChHxD2CpHzD2CzHzD2C2HzD3CkBH3CmBlD3CrB3C3CsB_F3CtB3C3CuB_F3CvBpB3C0BjC3C6BlD3C7BlD3C8BzE3C9B7D3CgCf3ChClE3CjCf3CnCf3CqC7D3CvCf3CxCf3CzCH3C2CK3C3CsB3C8CK3ChDtD3CjDjD3CkDjD3ClDjD3CnDjD3CtDjC3CuDjC3CvDjD3CwDjC3CxDjD3CyDjC3CzDjC3C-D3C3ChGlE3CzGf3C2Gf3ChHtD3CpHjD3CzHjD3C2HjD4CkBX4CrBrC4CtBrC4CwBnC4CzBpB4C0BvC4C2BnC4C4BpB4C8BxD4C9BlD4CgC7C4CjC7C4CnC7C4CvC7C4CxC7C4CzCX4C0CvC4ChDxD4CjD3B4CkD3B4ClD3B4CnD3B4CvD3B4CxD3B4C-DjC4CzG7C4C2G7C4ChHxD4CpH3B4CzH3B4C2H3B5CmB7D5CrBpE5CsBrD5CtBpE5CuBrD5C0BnE5C6B7D5C7B7D5C8BrG5C9B_F5CgCvC5ChC5E5CjCvC5CnCvC5CqCjC5CvCvC5CxCvC5C0Ca5ChD1F5CjDlG5CkDlG5ClDlG5CnDlG5CpDtB5CtDtC5CuDtC5CvDlG5CwDtC5CxDlG5CyDtC5CzDnE5C1DvC5C-DpE5ChG5E5CzGvC5C2GvC5ChH1F5CpHlG5CtHhC5CzHlG5C2HlG5C6HvC5C8HvC6CrBrC6CtBrC6C8B7D6CgCjC6CjCjC6CnCjC6CvCjC6CxCjC6C-DrC6CzGjC6C2GjC7CiCY7CkCY7ClCY7CmCY7CoCY7CpCY7CrCY7CsCY7CtCY7CuCY7CwCY7CyCY7CiDY7CjDN7CkDN7ClDN7CnDN7CoDY7CqDkB7CrDY7CsDY7CtDY7CuDY7CvDN7CwDY7CxDN7CyDY7C8DY7CpGY7CtGY7CpHN7CzHN7C2HN8CiB9E8CkBT8CnB9E8CqBxF8CrBjC8CtBjC8CvBc8CxB3C8C8BxB8C9BlD8C_B7D8CgCvC8ChCe8CjCvC8CnCvC8CvCvC8CxCvC8CzCT8C0CvC8C1CnB8C2ChD8C3CxD8C5C5E8C8ChD8C-CxF8CjDd8CkDd8ClDd8CmDL8CnDd8CpDG8CvDd8CxDd8CzDN8C0DvB8C2DlD8C3DnE8C5DlD8C-DjC8ChGe8CzGvC8C2GvC8C6GnB8C8GnB8CpHd8CtHG8CzHd8C2Hd-CmBjC-CsBvI-CuBvI-C0B5C-CgCd-ChCxF-CjCd-CnCd-CqC_F-CvCd-CxCd-C_CnE-ChGxF-CzGd-C2Gd_CqBnE_CwB5C_CxB3G_CzB5C_C0BxD_C1B5C_C2B5C_C4B5C_C5B5C_CgCvC_CiCkC_CjCvC_CkCkC_ClCkC_CmCkC_CnCvC_CoCkC_CpCkC_CrCkC_CsCkC_CtCkC_CuCkC_CvCvC_CwCkC_CxCvC_CyCkC_C0CxD_C1CvC_C2C9E_C8C9E_C-CnE_CiDkC_CoDkC_CpDqB_CqDgG_CrDkC_CsDkC_CtDkC_CuDkC_CwDkC_CyDkC_C2D9E_C5D9E_C8DkC_CpGkC_CtGkC_CzGvC_C2GvC_C6GvC_C8GvC_CtHqBhDiBbhDnBbhDxBvChD0CrEhD2ClDhD3ClDhD5CxFhD8ClDhD2DhBhD5DhBiDiBjBiDnBjBiDpBXiDxBjCiDhCjCiD0C7EiD2CzDiD3CjDiD4C3BiD5CvGiD8CzDiD9CXiDhDUiD2DlBiD3DdiD4DpBiD5DlBiD6DjBiD9DXiDhGjCiDhHUjDiBjBjDnBjBjDpBXjDxBjCjDhCjCjD0C7EjD2CzDjD3CjDjD4C3BjD5CvGjD8CzDjD9CXjDhDUjD2DlBjD3DdjD4DpBjD5DlBjD6DjBjD9DXjDhGjCjDhHUkDpBYkD9CYkD_CYkD0DekD2DQkD5DQkD9DYlDiBjBlDnBjBlDpBXlDxBjClDhCjClD0C7ElD2CzDlD3CjDlD4C3BlD5CvGlD8CzDlD9CXlDhDUlD2DlBlD3DdlD4DpBlD5DlBlD6DjBlD9DXlDhGjClDhHUmDrBtBmDsBxDmDtBtBmDuBxDmDvBjBmD0B7DmDhCjCmDqC7DmD5CMmD_CbmDhDjBmDjDvBmDkDvBmDlDvBmDmDxCmDnDvBmDpDMmDqDGmDvDvBmDxDvBmDzDnBmD0DrCmD3DkBmD-DtBmDhGjCmDhHjBmDpHvBmDtHMmDzHvBmD2HvBnD0ClDnDqDMoDiBboDnBboDxBvCoD0CrEoD2ClDoD3ClDoD5CxFoD8ClDoD2DhBoD5DhBrDrBrDrDtBrDrD0B5CrD8BpFrD0CxDrDjDrBrDkDrBrDlDrBrDnDrBrDvDrBrDxDrBrD2DKrD5DKrD-DrDrDpHrBrDzHrBrD2HrBsDpBYsD9CYsD_CYsD0DesD2DQsD5DQsD9DYtDiBbtDnBbtDxBvCtD0CrEtD2ClDtD3ClDtD5CxFtD8ClDtD2DhBtD5DhBuDiBbuDnBbuDxBvCuD0CrEuD2ClDuD3ClDuD5CxFuD8ClDuD2DhBuD5DhBvDiBjBvDnBjBvDpBXvDxBjCvDhCjCvD0C7EvD2CzDvD3CjDvD4C3BvD5CvGvD8CzDvD9CXvDhDUvD2DlBvD3DdvD4DpBvD5DlBvD6DjBvD9DXvDhGjCvDhHUwDiBjBwDnBjBwDpBXwDxBjCwDhCjCwD0C7EwD2CzDwD3CjDwD4C3BwD5CvGwD8CzDwD9CXwDhDUwD2DlBwD3DdwD4DpBwD5DlBwD6DjBwD9DXwDhGjCwDhHUxD0ClDxDqDMyDrBrCyDsB7DyDtBrCyDuB7DyDvB_ByD8BvCyDhCvCyDiCgByDkCgByDlCgByDmCgByDoCgByDpCgByDqCxDyDrCgByDsCgByDtCgByDuCgByDwCgByDyCgByD0CxDyD6CjCyDhDRyDiDgByDjDrByDkDrByDlDrByDmDkByDnDrByDoDgByDpDMyDqDeyDrDgByDsDgByDtDUyDuDUyDvDrByDwDUyDxDrByDyDUyD0DkByD2DgByD3DQyD4DgByD5DgByD8DgByD-DrCyDhGvCyDpGgByDtGgByDhHRyDpHrByDtHMyDzHrByD2HrBzDiBJzDnBJzD0CzEzD2C5CzD3CjCzD5CzEzD8C5C0DrBjB0DtBjB0D0BR0D8B3B0D0CjC0D2CL0D3CL0D5CT0D8CL0DhDK0DjDT0DkDT0DlDT0DmD7B0DnDT0DqDQ0DvDT0DxDT0DzDP0D0DN0D2DqB0D3DkB0D5DqB0D-DjB0DhHK0DpHT0DzHT0D2HT1DrBrC1DtBrC1DvBjC1D8BvC1D0ClD1D5CxD1D_CjC1D-DrC2DrBvC2DsBxC2DtBvC2DuBxC2DvBxD2D8BjC2D9BvC2DhCnE2DiCG2DkCG2DlCG2DmCG2DoCG2DpCG2DqC7D2DrCG2DsCG2DtCG2DuCG2DwCG2DyCG2D0CjC2D5CjC2D_C9E2DhDP2DiDG2DjDlB2DkDlB2DlDlB2DmDe2DnDlB2DoDG2DrDG2DsDG2DvDlB2DxDlB2D0DiB2D8DG2D-DvC2DhGnE2DpGG2DtGG2DhHP2DpHlB2DzHlB2D2HlB3DmBjC3DsBzE3DuBzE3DhCnE3DqCxD3D0ClD3D6CjC3DjDd3DkDd3DlDd3DnDd3DvDd3DxDd3DhGnE3DpHd3DzHd3D2Hd4DrBrB4DtBrB4D9BjC4D0CzC4DjDpB4DkDpB4DlDpB4DmDgB4DnDpB4DvDpB4DxDpB4D0DgB4D-DrB4DpHpB4DzHpB4D2HpB5DrBvC5DsBxC5DtBvC5DuBxC5DvBxD5D8BjC5D9BvC5DhCnE5DiCG5DkCG5DlCG5DmCG5DoCG5DpCG5DqC7D5DrCG5DsCG5DtCG5DuCG5DwCG5DyCG5D0CjC5D5CjC5D_C9E5DhDP5DiDG5DjDlB5DkDlB5DlDlB5DmDe5DnDlB5DoDG5DrDG5DsDG5DvDlB5DxDlB5D0DiB5D8DG5D-DvC5DhGnE5DpGG5DtGG5DhHP5DpHlB5DzHlB5D2HlB6D0CjC6DjDjB6DkDjB6DlDjB6DnDjB6DvDjB6DxDjB6DpHjB6DzHjB6D2HjB7DiCY7DkCY7DlCY7DmCY7DoCY7DpCY7DrCY7DsCY7DtCY7DuCY7DwCY7DyCY7DiDY7DjDN7DkDN7DlDN7DnDN7DoDY7DqDkB7DrDY7DsDY7DtDY7DuDY7DvDN7DwDY7DxDN7DyDY7D8DY7DpGY7DtGY7DpHN7DzHN7D2HN8DpBY8D9CY8D_CY8D0De8D2DQ8D5DQ8D9DY-DyBxB-DzBN-D3BzB-DhCjC-DqC5C-D0C3E-D2C9C-D3ChC-D4CrC-D5CpE-D8C9C-D4DrB-DhGjChGiB9EhGkBThGnB9EhGqBxFhGrBjChGtBjChGvBchGxB3ChG8BxBhG9BlDhG_B7DhGgCvChGhCehGjCvChGnCvChGvCvChGxCvChGzCThG0CtFhG1CnBhG2C1EhG3ClEhG5C5EhG8C1EhG-CxFhGjDdhGkDdhGlDdhGmDLhGnDdhGpDGhGvDdhGxDdhGzDNhG0DvBhG2DnEhG3DnEhG5DnEhG-DjChGhGehGzGvChG2GvChG6GnBhG8GnBhGpHdhGtHGhGzHdhG2HdtGpBYtG9CYtG_CYtG0DetG2DQtG5DQtG9DYzGsB3CzGuB3CzGvBvCzGhCvCzG0C9BzG2CrCzG3CfzG4C7CzG5CvCzG8CrCzG_CvCzGhGvC2GsB3C2GuB3C2GvBvC2GhCvC2G0C9B2G2CrC2G3Cf2G4C7C2G5CvC2G8CrC2G_CvC2GhGvC6GsBjC6GuBjC6GvBxD6GhCnB6G_ClD6GhGnB8GsBjC8GuBjC8GvBxD8GhCnB8G_ClD8GhGnBhHiBbhHnBbhHxBvChH0CrEhH2ClDhH3ClDhH5CxFhH8ClDhH2DhBhH5DhBpHiBjBpHnBjBpHpBXpHxBjCpHhCjCpH0C7EpH2CzDpH3CjDpH4C3BpH5CvGpH8CzDpH9CXpHhDUpH2DlBpH3DdpH4DpBpH5DlBpH6DjBpH9DXpHhGjCpHhHUzHiBjBzHnBjBzHpBXzHxBjCzHhCjCzH0C7EzH2CzDzH3CjDzH4C3BzH5CvGzH8CzDzH9CXzHhDUzH2DlBzH3DdzH4DpBzH5DlBzH6DjBzH9DXzHhGjCzHhHU2HiBjB2HnBjB2HpBX2HxBjC2HhCjC2H0ClD2H2CzD2H3CjD2H4C3B2H5CvG2H8CzD2H9CX2HhDU2H2DlB2H3Dd2H4DpB2H5DlB2H6DjB2H9DX2HhGjC2HhHU6HrBrC6HtBrC6HvBjC6H8BvC6H0ClD6H5CxD6H_CjC6H-DrC8HrBrC8HtBrC8HvBjC8H8BvC8H0ClD8H5CxD8H_CjC8H-DrCtN_KzMsM2JzJjMhMpJzKpehP4WiR","t7":"uNrXEOhDAhfwtBxYA9fvtB3UAzO-VyCoEqFkK_C-FhEA6C_F-ElKvCjEjO9VEjByKBqHxwBABpHrXFAAAoF8JsLrXFAAAnFyJsLrXFAAAhEmeAkXCmBhwBTiMAiTwF-KuKBsHAuHkLuKkTwFhMA4HAsNjCsKlEwG_FlB5D7SAS8BuD8CiFiC2GiB7DAiHA2KxD6F3GB5EA7EgG3G0KrDhHA8DA4GiBoFgCwD-CV8B9SAWlD-F5F-JxE2NzCkXFEAAuCwPsLkXFEAAtF0JsLkXFEAAmF0JsLkXFEAApFgPsLyWEWloBAvXABgI1WA8IA8LkDgGyGBiFAiFiGwG2LkD3IAjXABiIpYA4NA0TvF0KjKBjHAjHyKlK6TtFEjbwtBBvtBzSABwtByWFJAAtFiEsL4XFJsCA6CdA_SCMpIABwtB98BAB3HnqBAB_KhnBABxH_mBABtLtqBAB3H_SFMAAoFiGsL_SFMAAtFiFsL_SFMAApFuKsL_SFMAAnF2FsL6XEQ53B3MBkHwBB0CDtBAoEAoDoBBwBB-G1SABvHA3EmL7E_KAyCA6EIcrxBgNBwtB5UA5chXkC3B0EjE0EhFtClD7BAOwCS4FOoFB6BB8VhTABvtB3UAja8U6CsC6EsEqFsFzD2DtCAMnDYhGM9EBxBB7U_SFMAAwF0TAuXCoBxwBT2MAmT2F2KuKBmHAsHoLuKkTyFhMA0HAoNlCsKjEwGxFhBrD_SAa0BuD0C-E6BqGe3DA-GA2KvD-F3GB5EA5EgG3G4KvDpHA0GAsJsCkFsEBgD9DJ3XABkH9lBAB1FA_FiKxI2RzEuXFTAAoFwKsLuXFTAAmFwJsLuXFTAApF8OsLrXCMpIABwtB1SABrS1nBABsS1SABvtBzSABsTznBABrTnZEEpgDulBBpFz7CABqFMtHtlBBwtB5SABrSxnBABsS5SABvtB3SABsTvnBABrTrXFXAAmF-IsL5ICE9awtBBvtBzSABwtBhbFaAAhByRA5IFaAAoFxEsL5IFaAApFDsL5IFaAAnF9EsL5IFaAAwFvBA5IFaAA0E7GsLoSCS1iBTiOAqQuHB8GB0C1SAB5CAnDsGrDxFAsFAsGsDBqDB-fxSAB5fA7GiQtHoSFhBAAmFsNsLvWGKhWqKBuI4CyCsFoEwGqElEyCpWiN9WAvmBnWvBIHzlBvXBwtB1SABtMLzLNvEB9QE9lBA_awU5L-GplBtb1RCGpIABwtB1SAB3lBpnBAB3H1RFkBAAuCGsL1RFkBAA2CwPAiSFkBEApF-N7P9SFkBwCAwEWhB6XCcpIABwtB5UA5chXkC3B0EjE0EhFtClD7BAOwCS4FOoFB6BB8VhTABvtB3UAja8U6CsC6EsEqFsFzD2DtCAMnDYhGM9EBxBB7U6XFpBAAuCsPsL6XFpBAAtFuJsLjYEQlwBT-LAmTwFiLuKBsHAuHkLuKoTwFhMAkMAkTvFoLtKBtHArHmLtKiTvFQjMqIkHAwKuD8F4GB6EA-E6F4GuKuDjHA-GAyKvD6F3GB7EA5E8F3G0KtDjYFsBAAoF2KsLjYFsBAAtDgIsLjYFsBAAnFsKsLxUEYpIABwtBxjBAsKAwO1D0H1GBtEAvE2HvG2OtDvKA_XABwHhVA4FAsHyB0DkDBoCAqCyDkDqH0B3FArNAB3lBEhgBAnW2UpUA1W1UxUFwBAAuC4LsLxUFwBAAtF8FsLvUCzB1pBV-KAiQsDiJyGD8ElSAIpC8EhD8HxBhFAgFAsHuBkE0CB4BAyByDkC-GwB_ES_JoBuLuBiNgGB-EAkE8ImGsPsD9JAkKAgPtDwIjGF_DjSAK4CqIgD_GA2EAyGrByDrCBvBA1BkEnC0GrB9DNpIf4FT8JlCwHnDgErEB7CAjEmIjG2PrDvUFzBAAuCgMsLvUFzBAAtFkGsLvUFzBAAvFuJAvUFzBAAmFkGsL7UCI1E4lBB4HpqCAB3H3bAB3lB3SAB4lB7UF4BAA5CiGhB7UF4BAAtFwGsL8WCW5tBTmLA6QmEqJuHB-EByd1SAB3cA1C0EjEwIpC5FA4FAsIqC4EkEB2CB4c5SABxdA9EuJtH6QlE8WF7BAAoFwJsL8WF7BAAtD6GsL8WF7BAAnFkJsL8WF7BAAiEgPA8WF7BAAsFwLA8WF7BAA0EmHsLugBCmBtbArYwtBtUAxKrWoB5CkCrGkCtGhB_CrDAkBgDoCuGoCsGxB6ChLsWtTAlLrWsB5CoCrGoCtGlB_CrDAgBgDgCuGoCsGpB6C1KsWtUAvYvtBnVAjMoX6B8D2CiJ3B4E1EA6BzEqC9IjCjE_LnXugBFiCAAmFiSsL7WCQ1kBABiRzhBuc5VAtPlOsCjC4DnE9B7C_DA8B-CwDmEpCkC9OmO5VAjhBtcBhR7WFkCAAmFuIsL7WFkCAAqFsDsL4UCYhHAByF9kBiasDsCoI6ElEqCtB_CiGJmMBjGAzdAB4HllCABzFnkBxZuDxCuI9ErEvCrBiDsGI4MEtGA1cAB3H4UFnCAAuCsMsL4UFnCAAtFwGsL4UFnCAApF8LsLlMCR1MAB4kBA0D4F6EgKuCpGAsEAkHX5BFrD9GiBGiDK3BAmEAqD_BB5BBtkBlSEoB9aVuGAmKqC-FyEBsDA6CoE8DoHqCoJmBhFIgGKoHQsDmBBiBBGAuBuCgC2EiBvDAuDAmFhBqD3BXjB3QuB4B-CkImEoMmCxHA0FAsKpBkI3C8EtEBhDB_WrRAB4EPA2BzBuFrC2HtBSFuGsEAwG4B4D-CB4BB2DaHmDP-DL-DJvBDqDFiFjB2C5BBrBApB0C5B0EdlSFsCAAoF0EAACEtKumBtIwJhRAzMvJlSFsCAAnFoEAlSFsCAAjEuRAsSCmBtmBVqKA-OuE-H-HBoFAoFgI-HgPuEtKAgGAoKzB8H9CoFlEdzC_QxBOqBqCkCmDwBqEazCA6EAyGzCqD3EBhDAhDsD1E0G1C9EA0CAsEcwDyBoCmCRsBhRxBe3CiFnE6H_CqKzBsSFxCAAuC2KAsSFxCAAtF6EAsSFxCAAmF6EAsSFxCAApFmKAiICE5JikBB2LhOAnD1LnJCLhKylBBmEAsCoC2D8D6CtCclJjCyBrBmDhEBvCB7DhPCElIgUBwFhsBABvF6OCEhD0TBoGp1BABnG-NCEhD0TBoG1xBABnG2TEX5gBR6HAyMiEmH6HB2FA6FwH6H0M-DxHA8FA0H_B4E5CpBrBRABkRtSABvtB_RABuFbAmBrB6E3CyH7BQBqH0EA0GyCsD0EBiDAkDqDyEuGyC3EA2EAyGzCmDzEB_CA9CsD1EwGzCyXF7CAA2CwiBA2TF7CAA4CqNiRvICE5HABkiBtSABjiB0SCoB1mBVqKAmPqE-H8HBsFAoFgI-H4OwEhKA0GA0LjC8IpE8EvGBrEBxCn5BAB4FpwBAvIxBA2CmD-DqGkC3EA2EAyGlCqD3DBrCBhEA_C8D_DkH_B9EAkDAoFc4D6BhBqB1QxByB5CmInEmMpC0SF_CAAoFqFA0SF_CAAtFqEA0SF_CAApF4JA0SF_CAAnFgFAvTEQxmB3MBkHsBBgDDpBAsEAoDoBBwBBiDpSABzDA3EiL7E_KA2CA2EIXnO4gBB3TrSABkiBtRAJvIjBA4CoE8K2E5IAgHAwKjD8F3FB_DB1VnSABkUAmDyGyD3FA6DA-F1BqDjD0SF_CAAkEoSA4TEmBlmBvNuIA2MmC6H4DvBuC5PmCYd0D5BgGjBtEAgHAgImDBsDBqGrBAmBrByExCuHzBvFA2HAuMyDuHuHB0FA4F0H4H0M-DxHA4FA8H9B4E7CpBrBZAB4FhSAB7hBAxEuIjG6OhDQnJ-U0EAwGqCwDsEBiDAgDuDyEuGwCzEA6EAuGzCqDvEB9CA_CsDrE0GrC4TFmDAAoF8FA4TFmDAAmF8EA4TFmDAApFoKAvTCXla4TB3TrSABwtBhSAB7TvBA4CoE8K2E5IAgHA0KjD4F3FB_DB1VnSABkUAmDyGyD3FA6DA-F1BqDjDvTFqDAA4CpEiRvTFqDAAmFhGsLpREEpXumB7MAxGwJtQAEtLvJjNApKwJ1RAvIF-CAAoF9EA-QJ-CAApFPAlF-QApFuQAvIF-CAAnFnFAvIH-CAAwF7BApFPAvIF-CAA0EnHAvIFlFAAmF7FAkSGHtYgKBgL5CAtWkNlVArdjRrEAEjd_QBwtBtSABvtBEpYAvU-OpMwG9dtVqSGElakiBBjiBrSABkiBGlhCA_etUvUAByGtKA9S8NEXjiBzSgOhOuE5atSvICElawtBBvtBrSABwtBvIF2DAAuCAsLrMF2DAA2CkMAhOF2DAAnE6LiS5KDrCrCAvIF2DAAxFRAvTCXla4TB3TrSABkiBtRAJvIjBA4CoE8K2E5IAgHAwKjD8F3FB_DB1VnSABkUAmDyGyD3FA6DA-F1BqDjDvTF8DAAuC-KAvTF8DAAtFiFAlTEQtmBVmKAiPuE-H-HBoFAoFgI-HkPuEpKAoKAgPtEkI9HBnFAnFiI9H-OtEQnKmH8EAwG4CsD4EB-CAgDqD4EuG2C7EA6EAyG1CmD3EB_CA9CoD3E0G3ClTF_DAAoF4FAoICU1TjNiHA6JwDBiDAiC0E2D1DqBhTP6ElB-EvCBxBAhBkCnBpCAsBAoCOhBKhE5EmCTqHbqNCdhUjNiHA-IsDBiDAmC4EmD8HqCwJkCsJsC8HiD4EsEBgDpFAA9D2ErFyH1DyIxCyHhC2EjCBtBAhBkCnBpCAsBAoCOhBKhE5EmCT6GboICUlU_MiHA-IsDBiDAkC0EyD9DsBtRP6EjBiFtCBzBAfoClBlCAwBAsCOdIhE3EmCT6GdkJCYhTjN-GA-IsDBiDAiBkBgCkC8B8C-B1BiBxVuHqBrCuEjEuEtD-C5CBlBAhBoCnBpCAoBAoCOlBK9D5EmCT2GblTF_DAAtDiDAlTF_DAAnFuFAuKCM9URuEA-FgDBoCAmCgGgDxEAwEAgG_CBlCAnC-F_C3MCU5HABkiB5RAB9FZA8BkD8IoD5FAsBAoDDpBFBlImBIyEI_BAmEAyG5B2DlDBjCBtT3MFoEAAuCuFA3MFoEAAtFNAwRCsB9iBVmIAyMsCiIwEjBkDhRwBsBrC4GrC1FAkFAkG-BByBAqBqE4BrEO7LoB6JgB2J6EB6DAqDoH4E4MyC5IAgIA8LnCsHhElB5CnQtBe4B6FoC_EAuEAiG9BBvBApB8D5B9EPpMlB8Jf0JxEB1DApD2HhF2N5CwRFrEAAuCkJAwRFrEAAtFoDAwRFrEAAvF0GAwRFrEAAmFoDA-MCEB4NBiI5zB-OBhIuLEE1pBkiBB_GroBABgHQtJkIpSABngBAzB8CxBtDAkBA4DIhBE1C7GiDN-FL3CAmKA6KgFB2EuLGE1pBkWB3FroBAB4FEtoBgMB_GroBABgHQtJkIpSABngBAzB8CxBtDAkBA4DIhBE1C7GiDN-FL3CAmKA6KgFB2E5NFxEAA2CsNmCACY9nBknB6CAyEeyDoB-CevBA6BA-BzBDpB_JAE8D8GmE1FAgDAwEdwDnBkDd1BAgCA8BwBJuB9JAC5DiHnEvTCXpfN-GAyKiD6F6FBgEB2VtSABjUAlD0GxD5FA8DAgG2BsDmDBoCB4TpSABjiBnRAHwIhBAyCpEiLzEvTF1EAAoFkGAvTF1EAAtDsDAvTF1EAAnF4FAuXFTAAuFkPA4TFmDAA3CgLAvWFjBAAuF0NAkSF0DAAuF8JA1RFkBAAuF-JAvIF2DAAuFFA6XFpBAAuFmPAvTF8DAAuF6KAxUFwBAAuFsMA3MFoEAAuFBAuLFxEAAvFiDA7UF4BAAvF6JAvICN5HkiBtSAB7jBA7DiG7EqLnC_HAzDABmHtCA0EA4DgCB-BACJhU2mB7PABI1RgJhOA1R_IBH_PAzImFACEltBmuBB5FrjBAB6FACQ5aqmB-FAuJyCyFqEB0C5KAA9B8FxCxEAsEA8FyCB-B5KAAzCuFpEuJxCACMhSymBmEA6F4CB-BAgC8F4CpEAkEA8F3CB_BA9B6F3CAEMt0B6mB2DAqF0CB6BA8BsFyC5DA8DAsFxCB7BA5BqFzCM7eA2DAqF0CB6BA8BsFyC5DA4DAsFxCB7BA5BqFzCAEQ9WukByEA2HkCuEyDBmCAmCwEwD4HkC1EA0EAwHjCwEvDBlCAlCuExDuHjCMzEmEgDAoEmCBwBAwBmEkCjDA-CAmEjCBvBAvBoElCAEQ9WkvB-EAuHgCqEsDBkCAkCsEsDwH-BhFA8EAwH9BoErDBjCAjCmErDuH_BM7EiEkDAgE-BBwBAwB-D-BjDAmDA-D9BBvBAvBgE9BACJhU-vB5IlF1ImFhQABFzRhJ_NAzRiJBGACEtDxOtF-KlRA3J9KACUtO3MB0D5HAgDAsCcBgBAgBqCc_CAzFApC2GlHABpBL1C4FEoGvCBtCA5C6GtCzHAACUlUjNiHA-IsDBiDAkC0E8D9DsBtRV6EjBiFxCBxBAhBoCnBlCAwBAoCOhBKhE5EmCT6GbgJCEBgRBgHhkBuKB_GvTF1EAAwFiUAvTF1EAArFiIAvTF1EAA0E6DAyaCkBhWAjUkiBpTA9FzM0BrDwD9HxB7EjCA0B4E4DgI1BuDpG0M9QAhGzM0BtD4D9H1B5E_BAsB4EsDgI1BuD9F0MxTAnUjiBzSAzHkNegCmC6EiC-EfmCpDAiBlCiC9EiC5EjB_BzHjNyaF1FAAmFkMA6SCbtHhMlE8GpCH4DP4FOsD8BN2BR8BzZmiBxTAxL1RgCrD0C1G5B1DnEA0B2DoD2GpCsDhM2RlTA_cjmB-B3CuGhEyJlC7GAyDAqGQ6SF3FAAmFwEA9RCMtHAByF1hB-UBIzgBABsH52BABhG3ftUBH9gBABrH9RF5FAAuCqJA9RF5FAAtFsDA9RF5FAApF6IArXEOhDAhfwtBxYA9fvtB3UAzO-VyCoEqFkK_C-FhEA6C_F-ElKvCjEjO9VEjByKBqHxwBABpH-fEQhDApnBwtB5uCAB3HnqBABhLhnBABzH_mBABpLtqBAB3Hn8BABynBzEA3gBxnBEd6KB2GpuBAB1GrXF9FAA9H4OsLrXF9FAA9M8IsLrXF9FAAgN6DsLrXF9FAA7J-IsLrXF9FAAiN8LArXF9FAAuMyHsL2UGUpIABwtBhkBAkKAsNhD0GnFBrDA1CmE_DuHxCzERBNkFDkJ1C0F7EBrDAxDiH1F2NnDrKAK3T2HlQAkIA0HkDByCAgC2D-C6G2BzEAzQAKBsG5OA8DAsGuB0D0CB8BAuC-GkDzGA_OAkXCmBhwBTiMAiTwF-KuKBsHAuHkLuKkTwFhMA4HAsNjCsKlEwG_FlB5D7SAS8BuD8CiFiC2GiB7DAiHA2KxD6F3GB5EA7EgG3G0KrDhHA8DA4GiBoFgCwD-CV8B9SAWlD-F5F-JxE2NzCkXFmGAAjN4MByWEWloBAvXABgI1WA8IA8LkDgGyGBiFAiFiGwG2LkD3IAjXABiIpYA4NA0TvF0KjKBjHAjHyKlK6TtFEjbwtBBvtBzSABwtB_SCMpIABwtB98BAB3HnqBAB_KhnBABxH_mBABtLtqBAB3H_SFpGAA9H-KsL_SFpGAA9MiFsL_SFpGAAgNBsL_SFpGAA7JiFsL4XFoGsCA6IdAtVGEpjC4drE5Er7BA1D6EE1zBnJzE9EzyBA1D-EgB1nCuV_GtH2BWiFwBuGiB7DAmGAqJlDiF1GBlFAnFkFzGsJjDpGA8DAwGiB8EuB1BUhHrH2E_BmMhC7GAyLA2RyFiKuKBqHAqHkKwK4RyF1LAgHAoMhCrSCKpIABwtB57BAB3HjpBAB1MllBABzHjlBABtRuXCoBxwBT2MAmT2F2KuKBmHAsHoLuKkTyFhMA0HAoNlCsKjEwGxFhBrD_SAa0BuD0C-E6BqGe3DA-GA2KvD-F3GB5EA5EgG3G4KvDpHA0GAsJsCkFsEBgD9DJ3XABkH9lBAB1FA_FiKxI2RzErXCMpIABwtB1SABrS1nBABsS1SABvtBzSABsTznBABrT5ICE9awtBBvtBzSABwtB5IFzGAA9HKsL5IFzGAA9MxFsL5IFzGAAgNzKsL5IFzGAA7JxFsLoSCS1iBTiOAqQuHB8GB0C1SAB5CAnDsGrDxFAsFAsGsDBqDB-fxSAB5fA7GiQtHvWGKhWqKBuI4CyCsFoEwGqElEyCpWiN9WAvmBnWvBIHzlBvXBwtB1SABtMLzLNvEB9QE9lBA_awU5L-GplBtb1RCGpIABwtB1SAB3lBpnBAB3HkdCuBpIABwtBxcA9O7UcvBsCzEsCrFoChFV7BzDAY6BkCiFsCsFsC2EhBwBxO8U1cABvtB3SABuVAwBIuEImFImFFqClBAiBvC6CtF6ChFuCnEfrB_OtV3PAnPuVesBuCmE6CiF6CuFrByCxBAAlCIlFInFItEBxBBtV6XCcpIABwtB5UA5chXkC3B0EjE0EhFtClD7BAOwCS4FOoFB6BB8VhTABvtB3UAja8U6CsC6EsEqFsFzD2DtCAMnDYhGM9EBxBB7U6XF8GAAuMkIsLjYEQlwBT-LAmTwFiLuKBsHAuHkLuKoTwFhMAkMAkTvFoLtKBtHArHmLtKiTvFQjMqIkHAwKuD8F4GB6EA-E6F4GuKuDjHA-GAyKvD6F3GB7EA5E8F3G0KtD6fEW9wBA6MAuTyF2KmKB-GAgH4KoK0TyFhNAxUABhI7TA6HAqLlDmGvGBhFA_EoGvGoLlD5HA9TAB_HM7JABwtB98BAB3HnqBAB_KlnBABxHjnBABtLtqBAB3HjYF-GAA9H0PsLjYF-GAA9M2JsLjYF-GAAgN0EsLjYF-GAA7J4JsLjYF-GAA3H8EAjYF-GAAuMsIsLoUCYpIABwtBxjBAsKAwO9D0H9GBvEAvE2H7G2O7DvKA3WABwH5TA4FAsHgC0DuDBqCAqCyDuDqH8B3FArNAB3lBpYGItqB0PhQAtIrFxHtEpPzJrRArKwGjF0DQvI9G-LAmTwFiLuKBsHAuHkLuKoTwFhMAkMAkTvFoLtKBtHArHmLtKiTvFQjMqIkHAwKuD8F4GB6EA-E6F4GuKuDjHA-GAyKvD6F3GB7EA5E8F3G0KtDxUEYpIABwtBxjBAsKAwO1D0H1GBtEAvE2HvG2OtDvKA_XABwHhVA4FAsHyB0DkDBoCAqCyDkDqH0B3FArNAB3lBEhgBAnW2UpUA1W1UvUCzB1pBV-KAiQsDiJyGD8ElSAIpC8EhD8HxBhFAgFAsHuBkE0CB4BAyByDkC-GwB_ES_JoBuLuBiNgGB-EAkE8ImGsPsD9JAkKAgPtDwIjGF_DjSAK4CqIgD_GA2EAyGrByDrCBvBA1BkEnC0GrB9DNpIf4FT8JlCwHnDgErEB7CAjEmIjG2PrD7UCI1E4lBB4HpqCAB3H3bAB3lB3SAB4lB9UEE9HwtB9SABvtB7SAW9IilBxXA8KAgPzD4HnGB9DA_D2HnG-OzD7KAvXABoHxXAwFAgH4BsD-CB6BA6BqDgD-G8BvFAvXA8WCW5tBTmLA6QmEqJuHB-EByd1SAB3cA1C0EjEwIpC5FA4FAsIqC4EkEB2CB4c5SABxdA9EuJtH6QlE8WFsHAA9HsOsL8WFsHAA9MwIsL8WFsHAAgNuDsL8WFsHAA7JwIsLrXCO9iBA7fwtB1UA1O_V0CjEsF_JhD7FjEAgD-FkF-JxCkEhOgW1UAjfvtBugBCmBtbArYwtBtUAxKrWoB5CkCrGkCtGhB_CrDAkBgDoCuGoCsGxB6ChLsWtTAlLrWsB5CoCrGoCtGlB_CrDAgBgDgCuGoCsGpB6C1KsWtUAvYvtBnVAjMoX6B8D2CiJ3B4E1EA6BzEqC9IjCjE_LnXiXCgBlDAxlB2aBhHziB8Z1VAhK1H4CjC0DtDgDnD9B1B_EA8B2BgDmD0DwD9CkClK2HlVA_hBrZB4G1kB7a_VAzMwJuC-BiD2CuCuC3BwBhDAyBvBuCrCmD3CvC9BjNvJ7WCQ1kBABiRzhBuc5VAtPlOsCjC4DnE9B7C_DA8B-CwDmEpCkC9OmO5VAjhBtcBhR7WF0HAA9HsOsL4UCYhHAByF9kBiasDsCoI6ElEqCtB_CiGJmMBjGAzdAB4HllCABzFnkBxZuDxCuI9ErEvCrBiDsGI4MEtGA1cAB3HoTCExK9B_IkDhhCmuBhJjDlTCEtLrBrG4Cp8BkiBtG5ClSEoB9aVuGAmKqC-FyEBsDA6CoE8DoHqCoJmBhFIgGKoHQsDmBBiBBGAuBuCgC2EiBvDAuDAmFhBqD3BXjB3QuB4B-CkImEoMmCxHA0FAsKpBkI3C8EtEBhDB_WrRAB4EPA2BzBuFrC2HtBSFuGsEAwG4B4D-CB4BB2DaHmDP-DL-DJvBDqDFiFjB2C5BBrBApB0C5B0EdlSF5HAA9HwJAlSF5HAA9M0DAtLD9HAAACEtKumBtIwJhRAzMvJlSF5HAAgNtBAucC1C9bV-GAyKqCiGyEBsDA8CgFmE0IyC8KoBhGAl9BArEzBM0CiDgEyGmC3EAyEA2GlCuD3DBrCBhEAhDgE_DkH9B1EAoDAoFc8D6BhBqBhRTuBjD-HzE2MxCnIA2GAiL-B6HsDnCsCdyU0CmC4HkD8J2BhGA4GA0LjC0IpEgFvGBrEBxCjpCAyEAmGnBqDjCBrBAjC4FhCxEAsEAwG4B0D-CB4BBiLAuBuCgC2EiBvDAuDAmFhBqD3BXjB3QuB4B-CkImEoMmCxHAkHAoKjCoGlEdnDb_SnFAqBxBmFvC-G1BqIdlSF5HAA7J0DAgVChCtjBVqJA2NuDmH4FBwDA4CoEkE4HwDlF4BpR4FgCUgDyB4B6BBgBAyBqEmCjEAyCA-DfmC9BBnBAvBgD_CoFlDtD_BhrB3YnTA3jBiU2DkCiHuEuE-EB-CAoDgGoFkLgDtHAoHAwK7C4F7EB9CAjC-C1DqFlDzDrBzS1G2DrB2D1CB5BA3BoDxC8FrB9DAgFAwJoC4HiEwE0FBuDtPAAnEyDzGqG5E_DvB3ExB-E_B2M_BlSF5HAAhNyGApcCc9kDoVrsBjWjsBkWhKiFlOjHoDzBkHtEsGlEhCtBnDMOoBmBuDe0DBwBB6b1OAB5bAvBezDmBtDPnBnDLwBiBwEgDoFsDoFkDpCkBlOkHpcCctMmYpsBkWpsBjW_J_EnOiHmD2BiHuEqGmE_BsBpDLQlBoBtDgBzDBxBB3bzOAB4bAyBgB0DoBuDRmBpDMuBfuEhDiFpDmFjDrClBjOhHnPEE5c0oBpDABtCnDAIvYrN5SyT9OA5SxTjOAvMoOdAzMnOnVCc1JsMGmE0E2F8I-C5FAoEA0H3B9EjC0CjBwDlBtCAoDAgEwCD0CpOAIlE6E1F2I9C3FAqEA2H8BzEgC6CoBmDiBnCAiDAmErCF3CvRCShd8TpB2IzO7E7FkF5P6D3P6D9FoF1O7EnB2I5LAjB1I1O8E5FnFzP5D1P5D3FjFzO8ElB1I4fEqC9gChNiOA6V8DmPsH6H2KB8GAyG0H6KgP6H4VmEpOAoNAgV9D8OhH4HxJBzFA5D2CxGiG9EuJ5C7GA-DA-GiB2EqCT4BPAyBpCyJ5CnHAqIAyL6DmG8GByEAwE4G6GgM8D9HAgGA0IjC5B1BZABkDxMABxUAvB4C1B5CA8DAwEuCgCkFB-DAwEiFoHmKoFuP8CnKA2KAuQhDmL1F2FpIBlFApF8FlIsLzF4Q7ClLAgFAkJY0HkBxCQ5ErG-CVuJtByLbQ3IsUkFAwGgCoD-DB-CA-CqDyDuG2B7EAyEAuGjCqDzDBtCAxCkD_DsGpClSF5HAAuMqCA2TEXhuBRuFA2H8B2E4CrBsBXABtFjSABwtBtSABjRRAsBsB0E6C4HgC5FA0HAwM9DwH5HB5FA1FmH5HyMhEQvNqH4EA0G0CoD2EB-CAgDmD0EuG0C7EAyEAyGxCqDxEBjDAhDsDzE0GxCkMCEhf5Gndu2B9PApdt2B0LCE9fk8BB3qCrRAB4qC1OGUxIuTByE0HAgGiDBuDBqFAiEsE-EgIwCoLe1GAB9G6HAqFhDBpDBzGA1BqClDqGxC-LtBUhiB9byGAmLc-HyCqE-EBgEBqFAuD-FkDzHAByE8JAgMvBsGvCsCnDBzBBzGApDsFjD9HAE7rBqRBqIpQABpI1OGUhyBuT2JA-LuBuGyCmCmDB2BB0GAqDqFiD7HAB-G4GAgLdkIvCsE9EBhEBpFAtDgGhDxHAU3rBvgBB8G8HAsFkDBqDB0GA0BoCoDwGwCgMwB5JABxEyHB6FhDBtDBpFA_DqE9EiIxC-KbEhlBoYjQBBqIlQA5LCIlLvIB44B5dAB9GjMAB7qBlMAB9G5LCIpGvIB-GlMAB8qBjMAB-G9dAB34BzKEEhN0MtQABlVrQAEtQi2BBjVrQABkV6OCQ1dsIqFA6I0CmFuEB2CA2CoFuE8I0CtFAsFA8IzCoFtEB1CA1CmFtE6IzCsSCmBtmBVqKA-OuE-H-HBoFAoFgI-HgPuEtKAgGAoKzB8H9CoFlEdzC_QxBOqBqCkCmDwBqEazCA6EAyGzCqD3EBhDAhDsD1E0G1C9EA0CAsEcwDyBoCmCRsBhRxBe3CiFnE6H_CqKzBsSFzIAAjNgIAsLDjNAAsSEExiBABwtBpHABvtBmBrDkFqKA-OuE-H8HBoFAqFgI-HgPuEtKAgGAoKzB8H9CoFlEdzC_QzBOsBqCkCmDwBqEYzCA6EAyGzCqD1EBhDAhDsD1E0G1C9EA0CAsEawDyBoCoCRqBhRvBe3CiFnE6HhDqKxBuKFrLAArLA0WuKD4LrBzmBycGgBtgB2WAwD4G2FwLuD9GAkGAsK1C0GxEZ7C_MAS4BmGmC_DAqDA6F3BuD7CB3BA3BwD7C8F3BtDAgEA4FmCZ2B9MAS7CuGxEiKzCjGA6GAuLsD2G2FU5Y9T2JA6Q0D-MuGmHwIB8EA6EoHwIgNwG8Q0D5JA4JA8QzDgNvGoHvIB5EA7EmHvI-MtG6QzDU3JmH4GA0LyCgJuEgF8FBsDAqD-E8F-IwEyLwC3GA2GAyLvC-IvE-E7FBpDArDgF7FgJtE0LxC-NCEhD0TBoG1xBABnG6XMUxvBT2HAuN-CmKmF2FgHBiEAiE4F-GoKmFwN-C5HA0HA0N9CoKlF8F9GBhEAhE6F_GmKlFyN9CQzH4FoHA4LyDgHkGB4DA6D-GiG2LyDnHAmHA2LxD-GhGB5DA3DgHjG4LxDEpiB6WrIqExMqG1IpEEzI_iBvMqGtIoE5MlGEzmCrErIsE1MmGxInEEvIsWzMqGtIqE5MpG2TEX5gBR6HAyMiEmH6HB2FA6FwH6H0M-DxHA8FA0H_B4E5CpBrBRABkRtSABvtB_RABuFbAmBrB6E3CyH7BQBqH0EA0GyCsD0EBiDAkDqDyEuGyC3EA2EAyGzCmDzEB_CA9CsD1EwGzCrOEQ5ciY-FA6J-C6F-EB-CAgD8FgF8J8ChGAgGA4J7C8F_EB_CA9C6F9E2J9CQ_FkG0CCoEoBwCkCBoBAqBuCkCqEoBvCAyCAmEnBuCjCBnBApBwCjCoEnBvTDgNAAnVGEtpC8VBtH79BABuHM9enVqEAiGiDBoCAiCkGiDtEAsEAkGhDBhCAnCiGhDMrE0YmEBmGkDBmCAkCoGiDpEAsEAkGhDBjCAlCiGjDvUEE9lBjGB45BpHAB35BzBvDuF-KAiQsDiJyGD8ElSAIpC8EhD8HxBhFAgFAsHuBkE0CB4BAyByDkC-GwB_ES_JoBuLuBiNgGB-EAkE8ImGsPsD9JAkKAgPtDwIjGF_DjSAK4CqIgD_GA2EAyGrByDrCBvBA1BkEnC0GrB9DNpIf4FT8JlCwHnDgErEB7CAjEmIjG2PrDvICE5HABkiBtSABjiBjRFvLAAvLiRA0SCoB1mBVqKAmPqE-H8HBsFAoFgI-H4OwEhKA0GA0LjC8IpE8EvGBrEBxCn5BAB4FpwBAvIxBA2CmD-DqGkC3EA2EAyGlCqD3DBrCBhEA_C8D_DkH_B9EAkDAoFc4D6BhBqB1QxByB5CmInEmMpC0SFjJAA9HoKA0SFjJAA9MqEA0SFjJAAgNXA0SFjJAA7JsEArUGgB1oBTiKA2PsD-I6FB0DA8CkF4E8IoD1FOBImHaiJyFB4DAwDoIyFoOkDlJAkJAsOjDoIxFBvDA3DmJxF_GZBHsFN8InDoF3EB7CAzD-I5F2PrDQnK-G4EA8G0BgEiDB-BAgCiEkD-G4BvEAuEA-G3B-DhDBhCA9B4D_CkH1BQ1EsU8DAkGyBwD6CB6BA6BuD4C-FyB_DA-DA-FxBqD3CB5BA5BsD5CkGxBmUDoJDAqfHrLAArL8UArL4pBAofCEh9DqWBnH_8DABoH0PCEx-BqWBnHv-BABoHnVEEhM0VB2H98BAB1HE78BzOB2H98BAB1H3SGEp6B8qBnpBvKrBmEppBwKb3T5vByJCuOkE-HqHB8EAyEgHmHwMoElIAoEA4GlBkF9B1BjBhBA2CmDyK8F-N8EjI2BlCgF8JpB0SpF4O5H4IjKB_FAxF-HjI2OtEQzJiH8EA4GuC0DqEB8CA0CmDuE2G2CnFAiFAyGvCqDpEB5CA3CsDtE4GxCyKEE1MsOrBkf5TArBjfMvI9O2EA-F8CBoCAqCgG8C5EA8EA8F7CBpCAnC6F7CyKEEpLlLtBifhRAtBhfM7J2jB2EA-F8CBqCAqCgG8C5EA8EA8F7CBpCApC6F7CuMEE5tBkiBB_GvsBABgHRhMjiBB4kBA0D4F6EgKuCtGAsEAkHX1BFnD9GiBGiDK7BAiEAuD_BB5BBtkBuTCnBtmBTqJAyOuDuIiGH8DpSAE3BgE3CwGvB9DAwEAgHiCkE2DBsCAuCiE4DiHiC3EAiEAuHzB_BrB3QwBtE8Xh3BAB3HznBAnCvLRAsC2B0JkC9FAkGAsKlC4H_DoEvFBnDAzEuIhHiPhEmUDyJUAkVEKlGiIBsHlmBie1MABpKvHArYnTBJ91BABxHGndhIBqKNqDB8f1RABvtBvMEK1EuDB6E5TgR9IABhHrFAzKtJBL1cAB9EG3RtDB8ERmCBmSpLABnZmUD0JhBAyGCErYAx-BwtB1MAv-BvtB4TEmBlmBvNuIA2MmC6H4DvBuC5PmCYd0D5BgGjBtEAgHAgImDBsDBqGrBAmBrByExCuHzBvFA2HAuMyDuHuHB0FA4F0H4H0M-DxHA4FA8H9B4E7CpBrBZAB4FhSAB7hBAxEuIjG6OhDQnJ-U0EAwGqCwDsEBiDAgDuDyEuGwCzEA6EAuGzCqDvEB9CA_CsDrE0GrCxUCsBpIABwhBA-D0H0FgOgDpJA8IAwO3C4IvFB_DAvD-GhFnGbBPgJJsKpGB3EA9DqHzFiN9CvIA7LABwHhJAkGAkHoDB0CA2C-HsD7GAjHABmH9EAoDA8E0B0C0CB0BAwCyGsD_FA6FAqHrDB5CBlgBtLD7JAAACEtWumBvMwJ9QAxIvJnVCK5qCsOn-B5NB4I9qB4IPNBiBRN7qB2IB6Ip-B5N0UF_JAA_JqOA0UFgKAAgKqOAvNCG9dsEvYuOxYsOxTA_XrOhYtOvNCG1EsEhYuO_XsOtTAxYrOvYtOvTCXla4TB3TrSABwtBhSAB7TvBA4CoE8K2E5IAgHA0KjD4F3FB_DB1VnSABkUAmDyGyD3FA6DA-F1BqDjD0OCE9xBqWBnHrpBABoHvIFhJAA_MPAvIFhJAA9HAAvIFhJAA9M7FAvIFhJAAgN_KAvIFhJAA7J7FAvIF8MAA_MPAkSGHtYgKBgL5CAtWkNlVArdjRrEAEjd_QBwtBtSABvtBEpYAvU-OpMwG9dtVvICElawtBBvtBrSABwtBnVCKlKsOByHp-B6NB5I7qB1IROBhBPO9qB3IB3InVCG90B2IB8H3nBABqHp3BABlPxcCqB5HABkiBhRAhBvIrBA0BkDkGgEoI8B1EAsHAgJ1ElC7EjCAwBqDgHmEsJiCpFAoGA8J3C0FjFB3DB_WnSABoVA-CqG6CvEAuDA-EvB2C1CB5BB_U3RABwVAwC6FgD3EAmDAiFvB-C5CBhCBzU3ND-MAAnVCEtpCiWB5H79BAB6HnVEEp_BkC70BsatL2F90BtaE70BzFrL0F90BuatL1FvTCXla4TB3TrSABkiBtRAJvIjBA4CoE8K2E5IAgHAwKjD8F3FB_DB1VnSABkUAmDyGyD3FA6DA-F1BqDjDpUEjB9mBV-IA6NwDqIkGf4DxSAgBtCoH7CxFA8FAoIyDoEyGBwETA-B_B-G7C2IvB_EAiIA2M4DmH2GBoEA0EwIkHoPkElKB8GA8MpCkKlFgGxIBnGA1FmFjJuJrGyNpDRzHkXsDA4FoBoEqCwC8CB4BAmCiE0D-GoCzEAuEAiHlCiE1DBnCApCkEzDgHlCmUDyKBAvTFxKAAuM4DApUIElqBAhPwtB5NA7OvtBEz2BsLtC8G5mCArC7GE79BrL9OwtB9NA_OvtBErRmbpC8G9mCArC7GlTEQtmBVmKAiPuE-H-HBoFAoFgI-HkPuEpKAoKAgPtEkI9HBnFAnFiI9H-OtEQnKmH8EAwG4CsD4EB-CAgDqD4EuG2C7EA6EAyG1CmD3EB_CA9CoD3E0G3ClTF2KAA9H2KAlTF2KAA9M6EAlTF2KAAgNJA8eF2KAAjJwYAlTF2KAA7J6EAvNCI5tBwtBBvtBzSABolBTA7UpHBwIlUiHwICIhdoZBnZrMABkUPAnLnEByFpK6DtKCI5iBw0BBnZnOABqTTAjN7DBgG5M6DmUEE5KAByHx9BABxHI7SwtBBvtBzSABolBTA7UpHBwIlUiHxbH9KAmU3J2SAxM8fAuaH9KAmU3J2SA1J-bAwOEkB1V-TmFAmI2B2EuDBwCA6C8FqDsJyBtFG8EI4FO0CaBaBEAwBuE4BjEAqEAmF1BXlBnNgBsBmC0GmD0J2BhGAoEAoIf0GjC8DnDBnCBnRzNAByDPA6B5B6HnCPjC-EwDAoFoBgDkCBqBB2CaH-DNuEJ3BDiEJ-ExBBtBAtB8EvBqPEQ1e-TiIA-LqDuG-FB-DA-DwG-FgMqDlIAoIA8LpDwG9FB9DA9DuG9F6LpDQnI0FgEAoF-B4CuDBmCAmCyCuDqFgC_DA-DAqF9ByCtDBnCAlC0CtDsF9BlTF2KAA4HAAlTF2KAAuMuDA2TEX5H3MB8uBlSAB3FZAsBsB0E6C4HgC5FA0HAwM9DwH5HB5FA1FmH5HyMhE7HAuFA2H8B2E4CrBsBPABlSQpOwT4EA0G0CoD2EB-CAgDmD0EuG0C7EAyEAyGxCqDxEBjDAhDsDzE0GxC3SEN5hCqmB7YABtVnFA-JA2N2D-GwGBkEAiEgHuG4N6DhKAleAE7NvtBBwtB5OABvtB5LCRtKwSAiFgE-KkHiKxE2DlRAqE3EqGnKqDjKBzEA_D8ChIoGlJhF3FjRA2HuG6H4N5LCRlEvIgF6FoGmJ4CiIB-DA0EqDkKmGoKrE4E9QA4E1DgHhKgE9KBhFA7G-H3N3HrG4fKSpf4XuGA6I4CuE0EB2CBsCA4C0EwE8I4CtGAsGA8I3CwEvEB3CBrCA3CyExE2I3COrG0FgEAgD4CB2BBsCA0B6C6CjEAiEAiD7CBxBBrCA1BkD3CS1kCleqGA6I4CyEyEB2CBuCA2C4EyE8I4CpGAwGA8I3CwExEB1CBtCA1CyExE6I3COrG0FkEAgD4CB0BBuCA0B6C6CnEA-DAiD7CBxBBtCAzBkD3CEjiC5Ex-BwtB1MAv-BvtBuKCM9URuEA-FgDBoCAmCgGgDxEAwEAgG_CBlCAnC-F_CuKDrLA-QnVEE1iBwCBqfxPABpfE_mBgMBqH1-BABpHnVGEpL4BBsHp-BABrHEn-BuSBkHp-BABjHE7mB5HB4WxPAB3WyICElH-bpDyR5QAvHxR2TEXhnC3MrSABmSPAmBrB6E3CyH7BzFA6HAyMiEmH6HB2FA6FwH6H0M-DxHA8FA0H_B4E5CpBrBdAB4FhSAQzgBrb0EA0GyCsD0EBiDAkDqDyEuGyC3EA2EAyGzCmDzEB_CA9CsD1EwGzCwREiB5XgOBWA8D4CwEoF0C5DkBkEsB0FiDBoCA0B-CqC-EoBjDA6CAmFnBqDvCH7BvRAEuEgI2FoN8C9HA8IAsN9C0HtFB7DA7DmHlFrG7BuDhByEjCiC3CBnCBVMjIxO2EAiG8CBoCAqCkG8C5EA8EAgG7CBpCAnC-F7CwREiBluBkUBVA7D2CvEmFzC3DjBiErBuFjDBlCAxBgDrCgFnBlDAgDAkFoBsDwCF8B1RACrE-H5FmN5C_HA2IAuN8CyHwFB8DA8DsHmFpG8B0DiBwEiCkC8CBmCBWMlIyO4EAkG7CBnCApCiG7C3EA2EAiG8CBqCAoCkG8CnRF6LAA6LqNA-PF4LrBzmB4LuMzmB8QF3LAA3LqOA0QF4LAA4L6NA3JCElKyalL-SxMArF9S3JCElKyatF-SpSAnL9ShJD4LrBxmBzKCEpOya7B-S1RA7B9S3MCU5HABkiB5RAB9FZA8BkD8IoD5FAsBAoDDpBFBlImBIyEI_BAmEAyG5B2DlDBjCBtT2UIUtpByKqHA6M4C2J-EuFuGB0DA2DwFuG4J8E8M4CtHAsHA8M3C4J7EwFtGB1DAzDuFtG2J9E6M3CQrH2EoHA8LwDkH-FB0DA0DiH-F6LyDnHAmHA6LxD-G9FBzDAxDgH_F8LvDExNgF_GyH9IAxHxHWrcABsQhQAgDAkFnBkDrCB3BA3BmDtCmFnBjDA_KAB4ClJA8BA4CqBBqBAoB2CkB3BAvFABpNwRCsB9iBVmIAyMsCiIwEjBkDhRwBsBrC4GrC1FAkFAkG-BByBAqBqE4BrEO7LoB6JgB2J6EB6DAqDoH4E4MyC5IAgIA8LnCsHhElB5CnQtBe4B6FoC_EAuEAiG9BBvBApB8D5B9EPpMlB8Jf0JxEB1DApD2HhF2N5C4RE_BhjBlJyHAqLyC6G0EnBoDxPsBclCwFtCtFA0EAsF-BB8BAmBqC4B-DqBzCO_PqDuEcqG4CuD0DBiCAkC4DiD4G2BtEAFCyF2ByFuEBiDAiF8N6F5LAoLA4MrFhC7EnPrBiBoCyEqC7EAuEA-EhCB7BAnBwC7BsEpB5CPhQnDsEboG1CoDvDB9BAjC2DhD2G5BnEDDDoEf4E9CkCrDB3BAnD2G7E6L1CSb8VwBLgESkD2BJsBIgBuB8BqD2B_CQvOkDuBK-DP-C1BLtBGjB0B9B4DzB5CR3KF4LrBzmBrLS0WmSCI5KA9lBwlBBI_rBAB4Hx_BAB5H_lB1lBmUDgMgCApUEjB5pBT6GA-MqCiKmF-FyIBoGA2FkFiJ0JsGwNoDtIAgJA4NvDwI9Fd3DnSAmBsCmH6CrFA6FAmIxDmEvGBvEVAkCgC8G8C8IwBhFAgIA0M3DsHzGBpEAzEuIjHiPhERnKsHwEAkHmCkE2DBqCAqC-D0DiHmCvEAqDA2FnBmEpCqC7CB1BAnCgE1DkHnCmUDiMBAkMCE9uB0vBndt2B7PApdu2BtHA_TGc5FqGBuBgFAwFuCHqC3BkSS6E0H-GgO4DhJA8HAwM9CkIvFlB3DjRrBa6CiGgDjFAuEA6F3ByCnDFnCpBnREpCuE9CiHxB6HTqGDMvBpGB4HtwBA4BA0BaBcB2BhRAB1BAzE-J5E3JAE_wB4TB-FtyBAB9FuLEE1pBkiBB_GroBABgHQtJkIpSABngBAzB8CxBtDAkBA4DIhBE1C7GiDN-FL3CAmKA6KgFB2E2TEXhuBRuFA2H8B2E4CrBsBPABlSrSABo6BtSABjRRAsBsB0E6C4HgC5FA0HAwM9DwH5HB5FA1FmH5HyMhEQvNqH4EA0G0CoD2EB-CAgDmD0EuG0C7EAyEAyGxCqDxEBjDAhDsDzE0GxCmUC1BpoBT6JAqPsD6IiGD-D5SAI1BgExCgHrBpEAwEA8GyB8D6CB6BA-B-D8CyHyBnFAvIAB-GxIAsEA4GyB8D4CB6BA4BqD0C6FwB_DA6DAyGtB-DxCD3B_RAE8D0IgG4OqDpJAsJAgOrD4H5FBxDA5DqJjFzHXBJ0GNgJ7C4EtEB5CA7D-IhGyPtDjMCtBlYH-EA6IyBuF-CDkC1MAIRkEb1CAgDA8DwBBoBAoBiE2BzDArFABuEtFA8CA8D4BBoBAkBiDsBzCA2CAiEjBDf7LAEkCoFmDwI6BlFAsFAgI_BsErDB9BAhCqF3CnEJBHgGL0F9CBrCApDmLjE4OCuBpd-aiGAyKgCyG0DBqCxOAEfgFpB5DA8DA8EuBBmBAoB-EyBjEAvGABiExGA0DAwEwBBmBAmBiEqBzDAyDA6EnBBf3NAAqCgGwDoKgClGAwGA0J_BwFrDBlCA_B2G1CrFFBHsHLgH9CBnCAnCmGvD2K7BmUDpMDA4cHqMAmU3JqXA1JygBAACY9nBknB6CAyEeyDoB-CevBA6BA-BzBDpB_JAE8D8GmE1FAgDAwEdwDnBkDd1BAgCA8BwBJuB9JAC5DiHnEgUKHp2BkdjNsQlHApI9KlI-KlHA_MrQEjUABsQhIABrQE1TABsQhIABrQEr7BAB8OlIAB7OE_RgNBsD9bABrD1TCgB1HAB2GlgBkPoEgC0FqDgDkDB6BAiCyD-CqGyBjEAmEAmG1BuDlDBnC3RAAuEkIyGsOyDtJA0JAsOtDgIhGB9DAvC6D9EmKjGrJpEzN3GBJtmBAB1H0LCbpFABqE9RuIoDyB0CmCBmBAwB6DyB3CA2CAuDtBBpB3LAAwDkKiEhIA4IAgKlEBjDAlBiC3CqG9D3GlDvD7BBJtTAB_EsOCdhHobBgF1V6H0CeoDsB0BoBBYAuB6E0BzDA2DAqEtBBrBzNAA6DkMsE1JAwKAgMpEBtDAhBiBnCyDtCqH7CrG1B7E1BBH1YABxFmUDwMSAvTCXpfN-GAyKiD6F6FBgEB2VtSABjUAlD0GxD5FA8DAgG2BsDmDBoCB4TpSABjiBnRAHwIhBAyCpEiLzEvTF0MAA9HgLAvTF0MAA9MkFAvTF0MAAgNAAvTF0MAA7JkFA8OCEx7BABhHv7BABiHtHA0TCmB5H3MB8uBpSABlUApCsDlDgGvB1DA4DA4FyBsDkDBqCBmUlSABvYAnBwClB5CA1CABlHzHA-IA2IwEBoEBiDlDAArDiDvE2ExCyFhBzCA2CAyFiB-EyC-CwEBsD9CABxYvICN5HkiBtSAB7jBA7DiG7EqLnC_HAzDABmHtCA0EA4DgCB-BACJhU2mB7PABI1RgJhOA1R_IBH_PAzImFACEltBmuBB5FrjBAB6FACMhSymBmEA6F4CB-BAgC8F4CpEAkEA8F3CB_BA9B6F3CAEMt0B6mB2DAqF0CB6BA8BsFyC5DA8DAsFxCB7BA5BqFzCM7eA2DAqF0CB6BA8BsFyC5DA4DAsFxCB7BA5BqFzCAEQ9WukByEA2HkCuEyDBmCAmCwEwD4HkC1EA0EAwHjCwEvDBlCAlCuExDuHjCMzEmEgDAoEmCBwBAwBmEkCjDA-CAmEjCBvBAvBoElCAEQ9WkvB-EAuHgCqEsDBkCAkCsEsDwH-BhFA8EAwH9BoErDBjCAjCmErDuH_BM7EiEkDAgE-BBwBAwB-D-BjDAmDA-D9BBvBAvBgE9BACUtO3MB0D5HAgDAsCcBgBAgBqCc_CAzFApC2GlHABpBL1C4FEoGvCBtCA5C6GtCzHA4SCOhbAjZkiBxTAxL1RgCrDkD3G1BzD7DA0B0DgD4GlCsDtL2RlTAjZjiByaCkBhWAjUkiBpTA9FzM0BrDwD9HxB7EjCA0B4E4DgI1BuDpG0M9QAhGzM0BtD4D9H1B5E_BAsB4EsDgI1BuD9F0MxTAnUjiBzSAzHkNegCmC6EiC-EfmCpDAiBlCiC9EiC5EjB_BzHjNkSCc1CAtaiVDjH_YmU5TApGtF8CzC4EjFtCtC7GAwCsC0EmFhD0CtGuFxTAvZnUBgHxa7U3TAvHuG-C0C6EmFvCsChHAqCrCuElF_CzCvHtG6SCbtHhMlE8GpCH4DP4FOsD8BN2BR8BzZmiBxTAxL1RgCrD0C1G5B1DnEA0B2DoD2GpCsDhM2RlTA_cjmB-B3CuGhEyJlC7GAyDAqGQ6SFnNAA9HuKA6SFnNAAgNRA6RKEhVwtBhTjXzM1EvZ6bExd9W9S-WtTA3Z5bEZoGB9XrSAB-XExkBPBtF_3BABuFEh4B5IBtF_3BABuF9RCMtHAByF1hB-UBIzgBABsH52BABhG3ftUBH9gBABrHiVEQlqBTuLAmQyFyIsKBsHAsH0IuKoQyFxLAwLAoQxF0ItKBrHArHuIrKqQxFQvL4H0FA4H0DkEgHB-EAgFiEiH2H0DzFAyFA2H1D-D_GB_EA9EgE_G4HzDmUEQtoBTuLAuPyF2HuKBqHAsH8HuKsPyFxLAwLAwPxF4HtKBrHApH2HtKqPxFQzL4HwFAoHuD0D-GBmFAqFyD-GmHuDvFAuFAmHtDyD9GBpFAlF0D9GoHtDwKgBlMBvJBzLB1KBgJBqLBhIB6LBoLBpLBnIBtLB4IBiKBrLBkMBsNB8KBwMBpMB0JByJBiMBgMBoJByKB3IB_LBrKBtJB8JBxLBoIB9FBlGBmGBoGBpGBwGBxGByGBzGB4GB5GB6GB7GB8GB-GBmHBnHBoHBpHBqHBsHBxHByHBzHB0HB2HBvIBrIBwIBlIB5MB6JB5HBqIBzIB8IBjJBxJB4JBhKBjKBoKBpKBqKBtKBxKB2KBmLBwLB7LB9LBnMB0MBkNBlNBmNBnNBrNBtIBsIBuIBmIiB6MBwJB2IBmMB7IBqNBxIB-LB-IB5IBiLB9JBsKC8LBuKB9IBuLByMBrMB8HB7MBnLBsLB1IB-KBjLB-JBhLBgLBtMByLBiGB_FBgGBkGBhGBjGB-FBnGBtGBqGBrGBsGB3GB0GB1GB2GBuGB9GBjHBgHBhHBlHBiHBwKBkHBwHBtHBuHBvHB1HBrHB5JBgIB6HB7HBpIB-HBiIB_HB0IBnJBkJBlJBmJBnKBkKBlKBmKBuJB0KB7KB3KB4KBlLB5KB_IBkLB4MB1MB2MB3MBoNBoMBpNBCBvCBBBtCBDBwCBFByCBHB0CBIB1CBGBzCBKB8CBLB9CBQBjDBNBgDBPBiDBSBlDBOBhDBVBoDBUBnDBWBpDB5EB6EBZBsDBYBrDBgBByDBeBwDBcBuDBfBxDBdBhJBbBvDBiBBzDB7EB8EB1DBlBB3DB9EB-EBmBB4DBnBB5DBoBB7DBqBB9DB_EBgFBrBB-DCRBkDBvBBmEBtBBgEBuBBlEB_GB6KBxBBpEBhFBiFByBBqEB0BBsEB3BBvEB2BBuEB1BBtEBkFBjFB6BBzEB5BByEBhCB0FB-BB4EB8BB2EBgCBzFB9BB3EB_BByFBjCB2FBlCB4FBmCBoCB6FBqCB8FBpCB7FB6D00HsJBrJE3LB4LB5LC1LB2LB0LEyIEqJMvLBiJG_JBgKyDvG2DvMvDkICjI_DvK1wBiBmBjCiBsBzFiBuBzFiB0B7DiBhC9EiBqCpKiBjDnBiBkDnBiBlDnBiBnDnBiBvDnBiBxDnBiBzDPiBhG9EiBpHnBiBzHnBiB2HnBkBhCdkB0CNkB4CXkBhGdmBiBjCmBnBjCmB0CxDmB2C7DmB3CvCmB5CzEmB8C7DmB2DjCmB3DjCmB5DjCnBmBjCnBsBzFnBuBzFnB0B7DnBhC9EnBqCpKnBjDnBnBkDnBnBlDnBnBnDnBnBvDnBnBxDnBnBzDPnBhG9EnBpHnBnBzHnBnB2HnBoBiCkBoBkCkBoBlCkBoBmCkBoBoCkBoBpCkBoBrCkBoBsCkBoBtCkBoBuCkBoBwCkBoByCkBoBiDkBoBjDJoBkDJoBlDJoBnDJoBoDkBoBqDaoBrDkBoBsDkBoBtDkBoBuDkBoBvDJoBwDkBoBxDJoByDkBoB8DkBoBpGkBoBtGkBoBpHJoBzHJoB2HJqBmBjCqBsBvIqBuBvIqB0B5CqBgChBqBhC9FqBjChBqBnChBqBqC_FqBvChBqBxChBqB_CnEqBhG9FqBzGhBqB2GhBrByBpBrBzBJrB3B3BrBhCjCrBqC5CrB0C5ErB2C5CrB3CtBrB4CvCrB5C_DrB8C5CrB4DrBrBhGjCsBhBXsBiBlGsBnBlGsBwB5BsBxBzFsBzBtBsB1BLsB2B5BsB3BxBsB4B3BsB5BZsB_BvFsBgC3CsBjC3CsBnC3CsBvC3CsBxC3CsB0CjCsB5C_DsBzG3CsB2G3CtByBpBtBzBJtB3B3BtBhCjCtBqC5CtB0C5EtB2C5CtB3CtBtB4CvCtB5C_DtB8C5CtB4DrBtBhGjCuBhBXuBiBlGuBnBlGuBwB5BuBxBzFuBzBtBuB1BLuB2B5BuB3BxBuB4B3BuB5BZuB_BvFuBgC3CuBjC3CuBnC3CuBvC3CuBxC3CuB0CjCuB5C_DuBzG3CuB2G3CvBsBvCvBuBvCvBhCvBvBqC7DvB2CQvB3CQvB8CQvBhGvBwBsB5BwBuB5BwB3BnBwB2CxBwB4CpCwB5CjCwB8CxBwB_C5CwB0DiBxBpBkBxB9CkBxB_CkBxB0DexB2DUxB5DUxB9DkByB0BfzBqBNzBsBpBzBuBpBzB4CrBzB-CN0BqBlC0BsBjC0BuBjC0BxBrC0B-ClC1BqBJ1BsBtB1BuBtB1B-CJ2BsB7B2BuB7B2B_C5C3BjBxD3BmB5C3BsB5H3BuB5H3BwBf3BzBhB3B0BzD3B1BT3B2Bf3B3BoB3B4Bb3B5BT3B6BjC3B7BjC3B8B1F3BhC3G3BqC_F3B_C9J3BhD5C3BjDlD3BkDlD3BlDlD3BnDlD3BtDlD3BuDlD3BvDlD3BwDlD3BxDlD3ByDlD3BzDvC3BhG3G3BhH5C3BpHlD3BzHlD3B2HlD4BqBN4BsBpB4BuBpB4B4CrB4B-CN5BsB5B5BuB5B5B3BnB5B2CxB5B4CpC5B5CjC5B8CxB5B_C5C5B0DiB6B0CjC6B2C7D6B8C7D7B0CjC7B2C7D7B8C7D9BhClD9B0C5C9B2CnE9B3C7D9B4ClD9B5C_F9B8CnE9B2DvC9B4DjC9B5DvC9BhGlD-B3BzE-BhCrC-B0C9E-B2CzE-B3CzE-B4CxD-B5C1F-B6C7D-B8CzE-BhGrC_BhC7D_BhG7DgCsB3CgCuB3CgCvBvCgChCzCgC0C_BgC2CvCgC3CvBgC4CpDgC5C1CgC8CvCgC_CvCgChGzChCiB9EhCkBdhCnB9EhCqB9FhCrBjChCtBjChCvBYhCxBjDhC8BrChC9BlDhC_B7DhCgCzChChCehCjCzChCnCzChCvCzChCxCzChCzCdhC0CxFhC1CnBhC2C9EhC3CvEhC5C9EhC8C9EhC-C9FhCjDtBhCkDtBhClDtBhCmDRhCnDtBhCvDtBhCxDtBhCzDVhC0D1BhC2DnEhC3DnEhC5DnEhC-DjChChGehCzGzChC2GzChC6GnBhC8GnBhCpHtBhCzHtBhC2HtBiC0CxDjChC1BjC4CdjC_CvCjC2DMjC5DMjChG1BkCsB3CkCuB3CkCvBvCkChCzCkC0C_BkC2CvCkC3CvBkC4CpDkC5C1CkC8CvCkC_CvCkChGzCmCsBvCmCuBjCmChC1FmCqCnEmC_CjCmChDhBmCjD5BmCkD5BmClD5BmCnD5BmCtDnBmCuDnBmCvD5BmCwDnBmCxD5BmCyDnBmC1DjCmC2DjCmC5DjCmC6DjCmChG1FmChHhBmCpH5BmCzH5BmC2H5BmC6HjCmC8HjCnChC9BnC0C9BnC2CrBnC4CdnC5C3BnC8CrBnChG9BoCpBkBoC9CkBoC_CkBoC0DeoC2DUoC5DUoC9DkBpCpBkBpC9CkBpC_CkBpC0DepC2DUpC5DUpC9DkBqCsBjCqCuBjCqCvBxDqChCnBqC_ClDqChGnBrCkBTrCrB5ErCtB5ErC8BnErC9BjCrCgCvCrCjCvCrCnCvCrCvCvCrCxCvCrCzCTrCjDvCrCkDvCrClDvCrCnDvCrCpDOrCvDvCrCxDvCrC1DjCrC2DvCrC3D7DrC5DvCrC-D5ErCzGvCrC2GvCrCpHvCrCtHOrCzHvCrC2HvCrC6HjCrC8HjCsCiB1FsCnB1FsCqBvCsCrBjEsCtBlDsCxB5CsCgC3BsCjC3BsCnC3BsCvC3BsCxC3BsC0C1FsC2C5EsC3CpCsC5CtFsC8C5EsC-CjIsC0DrBsC2DnEsC5DnEsC-DvCsCzG3BsC2G3BtCpBkBtC9CkBtC_CkBtC0DetC2DUtC5DUtC9DkBuCpBkBuC9CkBuC_CkBuC0DeuC2DUuC5DUuC9DkBvCsB3CvCuB3CvCvBvCvChCzCvC0C_BvC2CvCvC3CvBvC4CpDvC5C1CvC8CvCvC_CvCvChGzCwCmBjCwCrBpBwCsBvCwCtBpBwCuBjCwChClFwCqC_FwChDZwCjDPwCkDPwClDPwCnDPwCvDPwCxDPwC-DpBwChGlFwChHZwCpHPwCzHPwC2HPxCsB3CxCuB3CxCvBvCxChCzCxC0C_BxC2CvCxC3CvBxC4CpDxC5C1CxC8CvCxC_CvCxChGzCyC2CnByC5C5ByC8CnByChDJyCjDXyCkDXyClDXyCnDXyCvDXyCxDXyChHJyCpHXyCzHXyC2HXzChCdzC0CNzC4CXzChGd0CkBJ0CmBjC0CrBnD0CsBjC0CtBnD0CuBjC0CvBlD0CwBjC0C0BnE0C2BjC0C3B9E0C6BjC0C7BjC0C8B9E0C9BjC0CgC_B0ChCxF0CjC_B0CnC_B0CqC1F0CvC_B0CxC_B0CzCJ0C5CS0C_CxD0ChDxE0CjD7E0CkD7E0ClD7E0CnD7E0CtDxD0CuDxD0CvD7E0CwDxD0CxD7E0CyDxD0CzDzE0C0DrG0C1DzE0C2D7D0C3D7D0C4D_B0C5D7D0C6D5C0C-DnD0ChGxF0CzG_B0C2G_B0ChHxE0CpH7E0CzH7E0C2HlD0C6HzE0C8HlD1CsBjC1CuBjC1CvBxD1ChCnB1C_ClD1ChGnB2CmBlD2CrBxD2CsB_F2CtBxD2CuB_F2CvBhD2CwBxB2C0BjC2C2BxB2C6B7D2C7B7D2C8BzE2C9B7D2CgCjC2ChC9E2CjCvC2CnCvC2CqC_F2CvCvC2CxCvC2C2Ce2C8Ce2C_C9E2ChD1D2CjD5D2CkD5D2ClD5D2CnD5D2CtDP2CuDP2CvD5D2CwDP2CxD5D2CyDP2CzD5C2C-DxD2ChG9E2CzGvC2C2GvC2ChH1D2CpH5D2CzH5D2C2H5D3CkBL3CmBlD3CrBzC3CsB_F3CtBzC3CuB_F3CvB9B3C0BjC3C6BlD3C7BlD3C8BzE3C9B7D3CgCvB3ChCvE3CjCvB3CnCvB3CqC7D3CvCvB3CxCvB3CzCL3C2CQ3C3CsB3C8CQ3ChDzD3CjDjD3CkDjD3ClDjD3CnDjD3CtDjC3CuDjC3CvDjD3CwDjC3CxDjD3CyDjC3CzDjC3C-DzC3ChGvE3CzGvB3C2GvB3ChHzD3CpHjD3CzHjD3C2HjD4CkBX4CrBvC4CtBvC4CwBpC4CzBrB4C0BvC4C2BpC4C4BrB4C8BxD4C9BlD4CgCpD4CjCpD4CnCpD4CvCpD4CxCpD4CzCX4C0CvC4ChDxD4CjD3B4CkD3B4ClD3B4CnD3B4CvD3B4CxD3B4C-DjC4CzGpD4C2GpD4ChHxD4CpH3B4CzH3B4C2H3B5CmB7D5CrB_D5CsB_D5CtB_D5CuB_D5C0BnE5C6B7D5C7B7D5C8BrG5C9B_F5CgC1C5ChC9E5CjC1C5CnC1C5CqCjC5CvC1C5CxC1C5C0CS5ChDrG5CjD5G5CkD5G5ClD5G5CnD5G5CpDpB5CtDtC5CuDtC5CvD5G5CwDtC5CxD5G5CyDtC5CzDnE5C1DvC5C-D_D5ChG9E5CzG1C5C2G1C5ChHrG5CpH5G5CtHnC5CzH5G5C2H5G5C6HvC5C8HvC6CrBpC6CtBpC6C8B7D6CgCjC6CjCjC6CnCjC6CvCjC6CxCjC6C-DpC6CzGjC6C2GjC7CiCkB7CkCkB7ClCkB7CmCkB7CoCkB7CpCkB7CrCkB7CsCkB7CtCkB7CuCkB7CwCkB7CyCkB7CiDkB7CjDJ7CkDJ7ClDJ7CnDJ7CoDkB7CqDa7CrDkB7CsDkB7CtDkB7CuDkB7CvDJ7CwDkB7CxDJ7CyDkB7C8DkB7CpGkB7CtGkB7CpHJ7CzHJ7C2HJ8CiB9E8CkBd8CnB9E8CqB9F8CrBjC8CtBjC8CvBY8CxBjD8C8BrC8C9BlD8C_B7D8CgCzC8ChCe8CjCzC8CnCzC8CvCzC8CxCzC8CzCd8C0CvC8C1CnB8C2ChD8C3CzD8C5C9E8C8ChD8C-C9F8CjDtB8CkDtB8ClDtB8CmDR8CnDtB8CvDtB8CxDtB8CzDV8C0D1B8C2DlD8C3DnE8C5DlD8C-DjC8ChGe8CzGzC8C2GzC8C6GnB8C8GnB8CpHtB8CzHtB8C2HtB-CmBjC-CsBvI-CuBvI-C0B5C-CgChB-ChC9F-CjChB-CnChB-CqC_F-CvChB-CxChB-C_CnE-ChG9F-CzGhB-C2GhB_CqBnE_CwB5C_CxB3G_CzB5C_C0BxD_C1B5C_C2B5C_C4B5C_C5B5C_CgCvC_CiCkC_CjCvC_CkCkC_ClCkC_CmCkC_CnCvC_CoCkC_CpCkC_CrCkC_CsCkC_CtCkC_CuCkC_CvCvC_CwCkC_CxCvC_CyCkC_C0CxD_C1CvC_C2C9E_C8C9E_C-CnE_CiDkC_CoDkC_CpDgB_CqDgG_CrDkC_CsDkC_CtDkC_CuDkC_CwDkC_CyDkC_C2D9E_C5D9E_C8DkC_CpGkC_CtGkC_CzGvC_C2GvC_C6GvC_C8GvC_CtHgBhDiBpBhDnBpBhDxBvChD0CtEhD2ClDhD3ClDhD5ChGhD8ClDhD2DhBhD5DhBiDiBnBiDnBnBiDpBZiDxBjCiDhCjCiD0C7EiD2C5DiD3CjDiD4C3BiD5ChHiD8C5DiD9CZiDhDUiD2DjBiD3DbiD4DnBiD5DjBiD6DnBiD9DZiDhGjCiDhHUjDiBnBjDnBnBjDpBZjDxBjCjDhCjCjD0C7EjD2C5DjD3CjDjD4C3BjD5ChHjD8C5DjD9CZjDhDUjD2DjBjD3DbjD4DnBjD5DjBjD6DnBjD9DZjDhGjCjDhHUkDpBkBkD9CkBkD_CkBkD0DekD2DUkD5DUkD9DkBlDiBnBlDnBnBlDpBZlDxBjClDhCjClD0C7ElD2C5DlD3CjDlD4C3BlD5ChHlD8C5DlD9CZlDhDUlD2DjBlD3DblD4DnBlD5DjBlD6DnBlD9DZlDhGjClDhHUmDrBpBmDsBxDmDtBpBmDuBxDmDvBZmD0B7DmDhCjCmDqC7DmD5CImD_CbmDhDnBmDjDpBmDkDpBmDlDpBmDmDzCmDnDpBmDpDQmDqDKmDvDpBmDxDpBmDzDjBmD0DvCmD3DoBmD-DpBmDhGjCmDhHnBmDpHpBmDtHQmDzHpBmD2HpBnD0ClDnDqDSoDiBpBoDnBpBoDxBvCoD0CtEoD2ClDoD3ClDoD5ChGoD8ClDoD2DhBoD5DhBrDrBzDrDtBzDrD0B5CrD8BpFrD0CxDrDjDrBrDkDrBrDlDrBrDnDrBrDvDrBrDxDrBrD2DQrD5DQrD-DzDrDpHrBrDzHrBrD2HrBsDpBkBsD9CkBsD_CkBsD0DesD2DUsD5DUsD9DkBtDiBpBtDnBpBtDxBvCtD0CtEtD2ClDtD3ClDtD5ChGtD8ClDtD2DhBtD5DhBuDiBpBuDnBpBuDxBvCuD0CtEuD2ClDuD3ClDuD5ChGuD8ClDuD2DhBuD5DhBvDiBnBvDnBnBvDpBZvDxBjCvDhCjCvD0C7EvD2C5DvD3CjDvD4C3BvD5ChHvD8C5DvD9CZvDhDUvD2DjBvD3DbvD4DnBvD5DjBvD6DnBvD9DZvDhGjCvDhHUwDiBnBwDnBnBwDpBZwDxBjCwDhCjCwD0C7EwD2C5DwD3CjDwD4C3BwD5ChHwD8C5DwD9CZwDhDUwD2DjBwD3DbwD4DnBwD5DjBwD6DnBwD9DZwDhGjCwDhHUxD0ClDxDqDSyDrBpCyDsB7DyDtBpCyDuB7DyDvB9ByD8BvCyDhCvCyDiCgByDkCgByDlCgByDmCgByDoCgByDpCgByDqCxDyDrCgByDsCgByDtCgByDuCgByDwCgByDyCgByD0CxDyD6CjCyDhDbyDiDgByDjDvByDkDvByDlDvByDmDoByDnDvByDoDgByDpDIyDqDeyDrDgByDsDgByDtDOyDuDOyDvDvByDwDOyDxDvByDyDOyD0DoByD2DgByD3DQyD4DgByD5DgByD8DgByD-DpCyDhGvCyDpGgByDtGgByDhHbyDpHvByDtHIyDzHvByD2HvBzDiBPzDnBPzD0CzEzD2C5CzD3CjCzD5CzEzD8C5C0DrBhB0DtBhB0D0BL0D8B3B0D0CjC0D2CH0D3CH0D5CN0D8CH0DhDK0DjDT0DkDT0DlDT0DmD_B0DnDT0DqDO0DvDT0DxDT0DzDN0D0DV0D2DsB0D3DoB0D5DsB0D-DhB0DhHK0DpHT0DzHT0D2HT1DrBpC1DtBpC1DvBjC1D8BvC1D0ClD1D5CxD1D_CjC1D-DpC2DrBvC2DsBtC2DtBvC2DuBtC2DvBxD2D8BjC2D9BvC2DhCnE2DqC7D2D0CjC2D5CjC2D_C9E2DhDT2DjDjB2DkDjB2DlDjB2DmDe2DnDjB2DvDjB2DxDjB2D0DiB2D-DvC2DhGnE2DhHT2DpHjB2DzHjB2D2HjB3DmBjC3DsBzE3DuBzE3DhCnE3DqCxD3D0ClD3D6CjC3DjDb3DkDb3DlDb3DnDb3DvDb3DxDb3DhGnE3DpHb3DzHb3D2Hb4DrBrB4DtBrB4D9BjC4D0C_B4DjDnB4DkDnB4DlDnB4DmDc4DnDnB4DvDnB4DxDnB4D0Dc4D-DrB4DpHnB4DzHnB4D2HnB5DrBvC5DsBtC5DtBvC5DuBtC5DvBxD5D8BjC5D9BvC5DhCnE5DqC7D5D0CjC5D5CjC5D_C9E5DhDT5DjDjB5DkDjB5DlDjB5DmDe5DnDjB5DvDjB5DxDjB5D0DiB5D-DvC5DhGnE5DhHT5DpHjB5DzHjB5D2HjB6D0CjC6DjDnB6DkDnB6DlDnB6DnDnB6DvDnB6DxDnB6DpHnB6DzHnB6D2HnB7DiCkB7DkCkB7DlCkB7DmCkB7DoCkB7DpCkB7DrCkB7DsCkB7DtCkB7DuCkB7DwCkB7DyCkB7DiDkB7DjDJ7DkDJ7DlDJ7DnDJ7DoDkB7DqDa7DrDkB7DsDkB7DtDkB7DuDkB7DvDJ7DwDkB7DxDJ7DyDkB7D8DkB7DpGkB7DtGkB7DpHJ7DzHJ7D2HJ8DpBkB8D9CkB8D_CkB8D0De8D2DU8D5DU8D9DkB-DyBpB-DzBJ-D3B3B-DhCjC-DqC5C-D0C5E-D2C5C-D3CtB-D4CvC-D5C_D-D8C5C-D4DrB-DhGjChGiB9EhGkBdhGnB9EhGqB9FhGrBjChGtBjChGvBYhGxBjDhG8BrChG9BlDhG_B7DhGgCzChGhCehGjCzChGnCzChGvCzChGxCzChGzCdhG0CxFhG1CnBhG2C9EhG3CvEhG5C9EhG8C9EhG-C9FhGjDtBhGkDtBhGlDtBhGmDRhGnDtBhGvDtBhGxDtBhGzDVhG0D1BhG2DnEhG3DnEhG5DnEhG-DjChGhGehGzGzChG2GzChG6GnBhG8GnBhGpHtBhGzHtBhG2HtBtGpBkBtG9CkBtG_CkBtG0DetG2DUtG5DUtG9DkBzGsB3CzGuB3CzGvBvCzGhCzCzG0C_BzG2CvCzG3CvBzG4CpDzG5C1CzG8CvCzG_CvCzGhGzC2GsB3C2GuB3C2GvBvC2GhCzC2G0C_B2G2CvC2G3CvB2G4CpD2G5C1C2G8CvC2G_CvC2GhGzC6GsBjC6GuBjC6GvBxD6GhCnB6G_ClD6GhGnB8GsBjC8GuBjC8GvBxD8GhCnB8G_ClD8GhGnBhHiBpBhHnBpBhHxBvChH0CtEhH2ClDhH3ClDhH5ChGhH8ClDhH2DhBhH5DhBpHiBnBpHnBnBpHpBZpHxBjCpHhCjCpH0C7EpH2C5DpH3CjDpH4C3BpH5ChHpH8C5DpH9CZpHhDUpH2DjBpH3DbpH4DnBpH5DjBpH6DnBpH9DZpHhGjCpHhHUzHiBnBzHnBnBzHpBZzHxBjCzHhCjCzH0C7EzH2C5DzH3CjDzH4C3BzH5ChHzH8C5DzH9CZzHhDUzH2DjBzH3DbzH4DnBzH5DjBzH6DnBzH9DZzHhGjCzHhHU2HiBnB2HnBnB2HpBZ2HxBjC2HhCjC2H0ClD2H2C5D2H3CjD2H4C3B2H5ChH2H8C5D2H9CZ2HhDU2H2DjB2H3Db2H4DnB2H5DjB2H6DnB2H9DZ2HhGjC2HhHU6HrBpC6HtBpC6HvBjC6H8BvC6H0ClD6H5CxD6H_CjC6H-DpC8HrBpC8HtBpC8HvBjC8H8BvC8H0ClD8H5CxD8H_CjC8H-DpCtN_KzMsM2JzJjMhMpJzKpehP4WiR","t8":"uNiYEO9CAtewtB9cApfvtBnYAzM8T-C-E2FoL7CgG9EA2ChGiFlL7C9EnM7TEnD2JBoIpxBABnIiYFAAAoFgKsLiYFAAAnF4KsLiYFAAAhEkfAoXCmBhwBTmMAuTuFmLuKBuHAwHsLuK0TuFhMAkIA8NlC0KpE0GlGhB9D7VAO2B-C0CuE8BiGgBzDA2GAyJpDmFlGBtEAvEsFnGwJhD1GA0DAkGe0E-BgD0CV2B5VAShD2F7FiK7EuO7CoXFEAAuCkPsLoXFEAAtFiJsLoXFEAAmFiJsLoXFEAApFuOsLzWEWxoBAjYABmJpXA4HA8K0CwFgGB-EA8EyFgG6K0C_HArXABoJ1YA8NAgUvF8KlKBhHAjH2KlKiUtFE3ZwtBBvtBvVABwtBzWFJAAtFqDsLiYFJgDA6CdAiTCMlHABwtBl_BAB5IzpBABrJpmBABzInmBAB7JxpBAB5IiTFMAAoFsFsLiTFMAAtFsEsLiTFMAApF6JsLiTFMAAnFkGsL-XEQl2B3MBiI0BDkDDxBA8DAgDmBBuBBmGxVAB5GAlF-LnF7LA-CAuFMcnxBgNBwtB1XAtZxUwChC0ErE0EpFtCtD_BAKwCWkGS4FBgCBsTlWABvtB3XAnX6SiD0C-E0EiFuFrD0DxCAMnDYlGQjFB3BB5SiTFMAAwFwTAwXCoB1wBT6MA2T2F-KuKBkHAuH0LwK0TwFlMA8HAwNnC0KjEwG1FdrD7VAWuB-CmCqEyByFarDAyGA2JnDqFlGBrEAtEoFnG4JnD9GAkGAwIgCsE4DBwClEHrWAB8HhnBAB9FAhGmK3IiSzEwXFTAAoF-JsLwXFTAAmF-IsLwXFTAApFsOsLtXCMlHABwtBxVAB7RtkBAB8RtVABvtBrVAB6SrkBAB5SzZEEtiDgmBBvFr-CABwFMxH_lBBwtB1VAB7RpkBAB8RxVABvtBvVAB6SnkBAB5StXFXAAmFsIsL-ICE1cwtBBvtBvVABwtBrbFaAAhB8RA-IFaAAoF_EsL-IFaAApFRsL-IFaAAnFnEsL-IFaAAwFnBA-IFaAA0E1GsLuSCSljBT-OA6QyHBgHB4C1VAB9CA9CwF9C5EA8EAsF-CBgDB2fpVABvfAhHyQxHuSFhBAAmFgNsLiXGKpXmJBsJ0C2CkFwEsGwExE6CpUuM9ZAnmB5W7BMH3oBhXBwtBxVABlLLpMNnFB3QEtjBAzYuT1N-HpkBrb1RCGlHABwtBxVAB1kBhmBAB5I1RFkBAAuCAsL1RFkBAA2CwQAoSFkBGApF6NpPhTFkB4CAwEMlB-XCclHABwtB1XAtZxUwChC0ErE0EpFtCtD_BAKwCWkGS4FBgCBsTlWABvtB3XAnX6SiD0C-E0EiFuFrD0DxCAMnDYlGQjFB3BB5S-XFpBAAuCiPsL-XFpBAAtFgJsLlYEQtwBTmMAyTuFuLuKBuHAwHwLuK0TuFpMAkMA0TtFsLtKBvHAtHqLtKyTtFQjMwJwGA0JkDkFoGBuEAyEiFmGyJmDvGA2GAuJlDiFlGBxEAtEkFlGwJlDlYFsBAAoFmKsLlYFsBAAtD0HsLlYFsBAAnF-KsL2UEYlHABwtBllBAsKA8O3DgI3GBzEA1EmIzGiPtDrKA3XAByI5TAkFA4GqBwD4CBkCAkCuD6C6GuB_EAjLAB3kBEtcAjW6UhXA5W5U2UFwBAAuCyLsL2UFwBAAtFuFsL0UCzBlqBTmLA6QuDqJ-GHoF5UAIlCoE_CsHvB9EAwEAwGoBwDmCBuBAqBmD8BuGsB_ESzJkB2LsBuNiGBkFAoEkJqGgQwDpKA0KAwPxDwIrGFlEzUAOuCiH4CvGAmEA6FjB-C_BBnBAtBsD7BkGpBhEN9Hd0GVoKtCkHpD4DtEB1CApEyIlG-PpD0UFzBAAuC6LsL0UFzBAAtF2FsL0UFzBAAvFsIA0UFzBAAmF2FsLlVCIhE2kBB6I1sCAB5IzbAB1kBvVAB2kBlVF4BAA5CgG1BlVF4BAAtFmGsL3WCWttBRuLAmRkEuJwHBiFBsdxVABvcArCoE1DwHjChFAgFA0HkCoE2DBsCBwcxVABrdAhFyJvHmRjE3WF7BAAoF4IsL3WF7BAAtDkGsL3WF7BAAnFuJsL3WF7BAAiEyOA3WF7BAAsFuKA3WF7BAA0EiHsLjhBCmBlbAnYwtB9XAhJjUoBhDkCjHkCjHhBjD_DAoBkDkCkHwCkHxBiD1JkU9VA1JjUwBhDsCjHoCjHlBjD_DAkBkDgCkHoCkHpBiDhJkU9XArYvtBrYAzKgViCqE2CgK7BgFxFA-B9EqC9JnCtEzK_UjhBFiCAAmFkSsLwXCQ1kBABwQ3hBgdpZApO_NkC_BoDhE5B3C7DA0B4CkDkEhC-B1NgOlZA_gB_cBvQwXFkCAAmFyIsLwXFkCAAqF2DsLnVCY1GABmGtjBqY0DyCgJgF1EwCtBtDmGJyMDrGA3cAB6IxnCABnGziB7X6DzCmJnF3EzCvBwD4GKsNE5GApbAB5InVFnCAAuCuMsLnVFnCAAtFsGsLnVFnCAApF4LsLvMCRhMAB-jBA-D8FmFwKyC5GAwEAgIX9BHrD3HmBEqDIzBA2DA-C1BBvBBhkBsSEoBlaTuGAmKoC2FwEBqDA8CgE8DkHuCkJqBlFG8FIgHSsDmBBiBBEAmBmC0BiEc7CA-CAuEb-CxBTjBnTqBsB8C8HuE4MwCxIAsGAgLvBsI9C0ElEB3CBlX_TAB6ETA2B5B2FrCuHnBS5BiH0DA4FuBsDyCB2BBqDaH2CNmDLqDHvBDiDFqEhBqCzBBlBAjBsCxB8DZsSFsCAAoFsEAACEtKsmBtI4JhTA_M3JsSFsCAAnFmFAsSFsCAAjE2RAzSCmB5mBT2KAqPuEmI8HBoFAoFoI-HsPuE5KAwGA8K3BkIjDkFvEZ3CzTzBOqB-BiC6CwB6DWnCAiEA2FlC-CnEB9CA9CgDnE4FpClEAsCA4DYgDwBgCmCNsB5TxBa7C-ExEmInD6K1BzSFxCAAuCuKAzSFxCAAtFsEAzSFxCAAmFsEAzSFxCAApF4JA-HCE5IikBB6LpPAnD5LzJCL9JylBBqEAuCkC8DgE6C1CclKjCuBlBqDpEB3CB9DuPCEhI2TBiG5tBABhGlPCEhDqTB8G12BAB7GmOCEhDqTB8G5yBAB7G-TEX5fPyHAqM-DqH6HB4FAgG0H6HsM4DlHAwFA0H7BgF7CpBxBRABoRpVABvtB_UABwFXAqBvB-E3CuH3BQhCqIgEA8FqCgDkEB4CA8C-CkE6FmC_DAiEAyFnC-CjEB5CA1CgDlE0FpCkYF7CAA2C2jBA-TF7CAA4CiNiR7ICEhHABkiBtVABjiB5SCoB9mBT2KAuPoEmI8HBuFAoFoI-HkPuEpKAoHAgMnC8ItE4EvGBnEB1C76BABoG5wBA7JvBAsC6CuDyF6BjEAmEAyF7B-CpDBlCBvEAzCsDvDoG3BlEA8CA4EasDyBdkBhTvB2B9CqIrE2MrC5SF_CAAoF8EA5SF_CAAtF8DA5SF_CAApFoJA5SF_CAAnF0FA7TEQ5lB3MBiI0BDoDDxBA8DAkDmBBuBBqCpVAB9CAlF-LnF7LAiDAqFMXzLwgBBvTrVABkiBhUARzIfAwCiE4KgFhJAkHA0KlD8F5FB5DB3VnVAB0TA8C6FqDnFAuDAmFvB6C5C5SF_CAAkE4SA_TEmBxmBvN-IAmNoCmIiEnB0CxS-BUdoDxBsFd9DAwGAgH-CBiDBgGzBAmBvB2EvCuHvB_EAuHAqMwDuHsHB4FAgG4H4HsM4DlHAwFA4H7BgF7CtBxBVAB8FhVABrhBA1E2IrGuPlDQzJ4VkEA4FkCgD-DB4CA6C-CkE2FmCjEAiEAyFnC-CjEB3CA3CgD9D0FjC_TFmDAAoFyFA_TFmDAAmFyEA_TFmDAApFgKA7TCXtcwTBvTrVABwtB9UAB_TrBAwCiE4KgFhJAkHA0KlD8F5FB5DB3VnVAB0TA8C6FqDnFAuDAmFvB6C5C7TFqDAA4CvEiR7TFqDAAmFpGsLgSEE5YsmBrOApG4JhSAElM3J3OApK4J5TA7IF-CAAoFlFA2RJ-CAApFXAlF2RApF-QA7IF-CAAnFrEA7IH-CAAwFrBApFXA7IF-CAA0E5GA7IFlFAAmFjGAxSGHpaiJB4MhDA1TqMlYAzcvRvFAE7fzQBwtBtVABvtBElVAnSoOhOyH5c5VjTGEtckiBBjiBrVABkiBGtlCAnehVzWAB4HxKA1QqNEbjiB7PwNlR4ExYnS7ICEtcwtBBvtBrVABwtB7IF2DAAuCAsLiNF2DAA2CwNAlPF2DAAnE6M2RlLDrCtCA7IF2DAAxFTA7TCXtcwTBvTrVABkiBhUARzIfAwCiE4KgFhJAkHA0KlD8F5FB5DB3VnVAB0TA8C6FqDnFAuDAmFvB6C5C7TF8DAAuCgLA7TF8DAAtF8EArTEQ5mBT2KAqPuEmI8HBoFAoFoI-HsPuE5KA0KAsPtEkI9HBnFAnFiI7HqPtEQzKkIgEA0FsC8CqEB6CA6C6CoEyFqC_DAiEAyFpC6CnEB5CA5C8CpE0FrCrTF_DAAoFqFAmICUtThNyHAqK2DBkDAgCkEwDpDoBtWPmFfyErCBvBAfkClBhCAkBAkCMhBIlEjFuCTiIb1NCd5UhNyHAmJwDBkDAsC8EoDkIsC0JkC0JoCkIgD8EmEBgDxFAA7D2ErFuH1DqIvCuHhC2EhCBtBAfkClBlCAkBAkCMhBIlEjFuCTqHblICUlU_MyHAmJwDBkDAkCsEwDtDoBlUPmFf2EpCBvBAfkClBlCAkBAoCMdIlEhFuCVqHbnJCY1ShNyHAiJwDBkDAiBgB-BgC4B4C6B1BepXgImBrCmEhEqEvD6C7CBjBAfkClBhCAoBAgCMlBIhEjFqCTuHbrTF_DAAtD4CArTF_DAAnFkGAhLCMhWT6EAyGoDBuCAuC0GoD9EA8EA4GnDBtCAtC2GnDkNCUhHABkiB5UABnGZA4BsDwIqD1FAwBAoDFpBFBpJuBK6EI_BA6DAmG3BuD_CBhCBzSkNFoEAAuCuFAkNFoEAAtFVA9RCsB5jBT2IAqNuCqI2EnBoD5TyBoBlCkGpCtFAwEAkFyBBqBAmBiEuBnEO7LkBiKgBiK8EB-DAuDsH6EwN0CpJAwIA0MpC4HnElB9C3SvBa4B2F-BnEA6DAqFxBBpBAhBsDxBtENhNlBkKfgKvEB3DAvDmIlFqO5C9RFrEAAuCiJA9RFrEAAtF-CA9RFrEAAvF6FA9RFrEAAmF-CAzNCEB4MB-It2B2PB9I-LEE9rBkiBB9HzqBAB-HQhJkIpVAB5fApB0CpB9CAkBA8DGdE5C3HyDPyGL_CA6KAmLkFB8E-LGE9rB6VBlGzqBABmGE1qBqMB9HzqBAB-HQhJkIpVAB5fApB0CpB9CAkBA8DGdE5C3HyDPyGL_CA6KAmLkFB8E0OFxEAA2CoPmCACYloB4mBmDAyEgByDsB-CgBzBA-BAiC1BDtBjLAIoE4HwEhGAkDA0Ef0DrBgDf1BAsCAgC0BFyB9KACnE-HxE7TCX5eNmHAyKmD6F6FB6DB4VtVAB1TA5C8FpDlFA0DAkFwBgD8CB-BBwTpVABjiB_TAL0IdAuCjE2K9E7TF1EAAoF8FA7TF1EAAtDqDA7TF1EAAnF0GAwXFTAAuFoPA_TFmDAA3CgLAiXFjBAAuFgOAxSF0DAAuFoKA1RFkBAAuF8JA7IF2DAAuFIA-XFpBAAuFsPA7TF8DAAuFoLA2UFwBAAuFyMAkNFoEAAuFKA-LFxEAAvFqCAlVF4BAAvF8IA7ICNhHkiBtVABxjBAlE6G9EqMlCrIArEABiI1CAwEAwD2BB2BACJpVwmB_RABIhTsJtPAhTrJBH_RAzIkFACEtsBuuBBrG7jBABsGACQhcimBqGAiK0C-FwEB4C5LAA7BoGvCxEAwEAgGwCB8B9LAA3C6FvEiKzCACMlTkmBuEAuGgDBkCAkCwGgDxEAwEAwG9CBlCAjCuG_CAEMx1BumB-DA6F6CBgCAgC8F6ChEAkEA4F5CB_BA_B2F5CMzfAmEA2F6CBgCAgC4F6CpEAgEA8F5CB_BA_B6F5CAEQxYwkByEA6HmCuEyDBmCAmCwEyD8HmC1EA4EA4HlC0EvDBnCAlCyExD2HlCM3EsEgDAkEiCBwBAwBiEkC_CA-CAiEjCBvBAvBkEhCAEQxYmvBiFAyHgCmEqDBkCAiCoEqD0HgClFAkFA0H_BsEpDBhCAjCqEpDyH_BMjFkEoDA4D6BBwBAuB2D6BnDAiDA6D5BBtBAvB8D5BACJpVkwB5IjF1IkFhSABF_StJrPA_SuJBGACEhCrO1F4KtTArK3KACUtQ3MB6DhIA4CAsCcBeAeqCc3CA7FAtC0G1HABpBP1C4FGwGxCBrCA7C-GtC3HAACUlUhNyHAmJwDBkDAmCsE4DtDoBlUXmFf2ErCBvBAfkClBlCAkBAkCMhBIlEjFuCTqHbvJCEB2PB6H9lB-KB5H7TF1EAAwF2UA7TF1EAArF0HA7TF1EAA0EmEA_aCkB9UA_TkiBtWAhF1LsBvDsDjItB3EnCA0B4E4DiIxByDxF2L9SApF1L0BxD4DhIxB3EjCAsB4EkDiIxByD9E2L1WA_TjiB3VAjHoMa6BiC4E-B8EbgCxDAa_BiC7E-B5Ef3BjHnM_aF1FAAmF-LAqTCb9G9L5E4H1CL8DP4FOkD4BDsBDuBrZmiBtWApK1QkCtDsC7G1B_DrEA0BgEoD-GlCsDhL2QlWAzc3lB-B3C2GlEqKtC3HA6DAmHSqTF3FAAmFuEAlSCMlHABkG9fuTBI7eABqIp4BAB3Gvd5SBH1eABpIlSF5FAAuCoJAlSF5FAAtFkDAlSF5FAApFyIAiYEO9CAtewtB9cApfvtBnYAzM8T-C-E2FoL7CgG9EA2ChGiFlL7C9EnM7TEnD2JBoIpxBABnIrgBEQ9CAxlBwtB9yCAB5IzpBABtJtmBABzIrmBAB5J1pBAB5In-BAB2mBjEAne1mBEjCiKBsHlwBABrHiYF9FAA9HkPsLiYF9FAA9MgJsLiYF9FAAgNiEsLiYF9FAA7J-IsLiYF9FAAiN4LAiYF9FAAuMqIsL5UGUlHABwtB1lBAkKA8N9C8GlFBtDAzCqE_DyH1C7EPBPsFDsJ1C0F5EBpDAzDqH3F-NpDjKAK_S2I9NAoHAgH6CBuCA4BqD0CiGuBnEArOAKBgHxMA0DA0FmBoDqCB0BAqCyG2CvFA7MAoXCmBhwBTmMAuTuFmLuKBuHAwHsLuK0TuFhMAkIA8NlC0KpE0GlGhB9D7VAO2B-C0CuE8BiGgBzDA2GAyJpDmFlGBtEAvEsFnGwJhD1GA0DAkGe0E-BgD0CV2B5VAShD2F7FiK7EuO7CoXFmGAAjNwLCzWEWxoBAjYABmJpXA4HA8K0CwFgGB-EA8EyFgG6K0C_HArXABoJ1YA8NAgUvF8KlKBhHAjH2KlKiUtFE3ZwtBBvtBvVABwtBiTCMlHABwtBl_BAB5IzpBABrJpmBABzInmBAB7JxpBAB5IiTFpGAA9HwKsLiTFpGAA9MsEsLiTFpGAAgNPsLiTFpGAA7JqEsLiYFoGgDA6IdA0VGEhkC-drE_E77BA5DgFE5zBtJ7EjFzyBA5DkFgBtoC0V7HtIuBOyEqBmGiBjEA2FAmI3CuEjGB_EA9EwEhGoI3C5FAgEAoGiBwEsBtBOhItI6E_BmM9B_GA2LAiSwFqKsKBsHAuHsKwKkSwF5LAoHAkM_BpSCKlHABwtB59BAB5InoBABxLtkBABxIrkBABxQwXCoB1wBT6MA2T2F-KuKBkHAuH0LwK0TwFlMA8HAwNnC0KjEwG1FdrD7VAWuB-CmCqEyByFarDAyGA2JnDqFlGBrEAtEoFnG4JnD9GAkGAwIgCsE4DBwClEHrWAB8HhnBAB9FAhGmK3IiSzEtXCMlHABwtBxVAB7RtkBAB8RtVABvtBrVAB6SrkBAB5S-ICE1cwtBBvtBvVABwtB-IFzGAA9HEsL-IFzGAA9M_FsL-IFzGAAgN7KsL-IFzGAA7JhGsLuSCSljBT-OA6QyHBgHB4C1VAB9CA9CwF9C5EA8EAsF-CBgDB2fpVABvfAhHyQxHiXGKpXmJBsJ0C2CkFwEsGwExE6CpUuM9ZAnmB5W7BMH3oBhXBwtBxVABlLLpMNnFB3QEtjBAzYuT1N-HpkBrb1RCGlHABwtBxVAB1kBhmBAB5IvdCuBlHABwtBxhBA1L3RgBzBwCpFwCjGkCzFZhCjEAUgCoC2FwCkGwCqFd0BxL4R1hBABvtB3VAByTAyBI6EMyFI4FBuCpBAe1C6C5F6CvFyCxEfxB7MxT_RAjNyTawB2C0E6CwF-C4FnB4C1BAErCI1FI1FI5EBxBBxT-XCclHABwtB1XAtZxUwChC0ErE0EpFtCtD_BAKwCWkGS4FBgCBsTlWABvtB3XAnX6SiD0C-E0EiFuFrD0DxCAMnDYlGQjFB3BB5S-XF8GAAuMoIsLlYEQtwBTmMAyTuFuLuKBuHAwHwLuK0TuFpMAkMA0TtFsLtKBvHAtHqLtKyTtFQjMwJwGA0JkDkFoGBuEAyEiFmGyJmDvGA2GAuJlDiFlGBxEAtEkFlGwJlD_fEWlxBAmNA-TwF6KmKBgHAiHgLmKgUyFxNA1VABnJzUAyHAyK1C2F9FB9EA7E4F9FsK1CpHA9UABlJM_LABwtBl_BAB5IzpBABrJpmBABzInmBAB7JxpBAB5IlYF-GAA9HqPsLlYF-GAA9MmJsLlYF-GAAgNqEsLlYF-GAA7JkJsLlYF-GAA3HuEAlYF-GAAuMwIsLsUCYlHABwtBllBAsKA8O_DgIhHB1EA1EmI9GiP9DrKAjXABwIlTAkFA8G6BsDkDBkCAkCqDmD-G2B_EAjLAB3kBuYGI5pBmQxRA5H7ExJtFlPtJrTA3KsG_FsEQjH5HmMAyTuFuLuKBuHAwHwLuK0TuFpMAkMA0TtFsLtKBvHAtHqLtKyTtFQjMwJwGA0JkDkFoGBuEAyEiFmGyJmDvGA2GAuJlDiFlGBxEAtEkFlGwJlD2UEYlHABwtBllBAsKA8O3DgI3GBzEA1EmIzGiPtDrKA3XAByI5TAkFA4GqBwD4CBkCAkCuD6C6GuB_EAjLAB3kBEtcAjW6UhXA5W5U0UCzBlqBTmLA6QuDqJ-GHoF5UAIlCoE_CsHvB9EAwEAwGoBwDmCBuBAqBmD8BuGsB_ESzJkB2LsBuNiGBkFAoEkJqGgQwDpKA0KAwPxDwIrGFlEzUAOuCiH4CvGAmEA6FjB-C_BBnBAtBsD7BkGpBhEN9Hd0GVoKtCkHpD4DtEB1CApEyIlG-PpDlVCIhE2kBB6I1sCAB5IzbAB1kBvVAB2kBrVEEhHwtB1VABvtBzVAWlKulB1XAoLA4P1DgIrGBhEAjE-HrG2PzDnLAzXABiI1XAoFCoG2BgD2CBwBAyB-C4CmG4BnFAzXA3WCWttBRuLAmRkEuJwHBiFBsdxVABvcArCoE1DwHjChFAgFA0HkCoE2DBsCBwcxVABrdAhFyJvHmRjE3WFsHAA9H8NsL3WFsHAA9M4HsL3WFsHAAgN6CsL3WFsHAA7J2HsLiYCOliBAnfwtBpYA1M7TgD9EwF7K9C_F3EA4CgGoF8K9C-ElM8ThYAvevtBjhBCmBlbAnYwtB9XAhJjUoBhDkCjHkCjHhBjD_DAoBkDkCkHwCkHxBiD1JkU9VA1JjUwBhDsCjHoCjHlBjD_DAkBkDgCkHoCkHpBiDhJkU9XArYvtBrYAzKgViCqE2CgK7BgFxFA-B9EqC9JnCtEzK_U5XCgBhDApmBobBlI_iBuahZA1I5G4ClCwD1DgDrD5BzBjGA8B0B8CsD0D2D5CmC9I6GpYAjiB7ZB4HplBrbvZArL2IuC-B-C2CmCqCvBqBlDAuBpBqCpC-C1CvC9B3L1IwXCQ1kBABwQ3hBgdpZApO_NkC_BoDhE5B3C7DA0B4CkDkEhC-B1NgOlZA_gB_cBvQwXF0HAA9H0OsLnVCY1GABmGtjBqY0DyCgJgF1EwCtBtDmGJyMDrGA3cAB6IxnCABnGziB7X6DzCmJnF3EzCvBwD4GKsNE5GApbAB5I4TCEtLjCrJmD1hCwuBtJnDrTCEtLtBrG8Ch9BkiBxG7CsSEoBlaTuGAmKoC2FwEBqDA8CgE8DkHuCkJqBlFG8FIgHSsDmBBiBBEAmBmC0BiEc7CA-CAuEb-CxBTjBnTqBsB8C8HuE4MwCxIAsGAgLvBsI9C0ElEB3CBlX_TAB6ETA2B5B2FrCuHnBS5BiH0DA4FuBsDyCB2BBqDaH2CNmDLqDHvBDiDFqEhBqCzBBlBAjBsCxB8DZsSF5HAA9HwJAsSF5HAA9MsDA-LD9HAAACEtKsmBtI4JhTA_M3JsSF5HAAgNvBArcC1CtbTiHA2KoC6FwEBqDA-C8EoE0I4CkLqBtGA16BAnExBIsC6CuDyF8BjEAmEA2F7B-CpDBlCBvEA1CwDvDoG1BlEA8CA0EawDyBZmB1TJqBrDmI7EmN1C7IAuGA2K0B-HgDzCkCN-V8CgC8H-CgKyBhGAoHAgMnC4ItE8EvGBnEB1C3oCAqEAyFlB2C9BBjBA9BgF5B9DA0DA0FuBwDyCB2BBmLAmBmC0BmEc7CA-CAuEb-CxBTjBnTqBsB8C8HuE4MwCxIAoIA4KxC0FzENjDPpS7GAqBzBqFvC-GzBmIZsSF5HAA7JqDArVChCpjBVuJA6NuDuH4FBwDA2CgEiEwHuDhF0B9SiG8BU4CuBsB0BBYAsB6D-BzDAqCAyDd6BzBBjBArB8C9CoFlDtD9B1rBvY7VAnkB6TmD6B6GqEyEkFBgDAsDoGuF0LmD1HAwHA4K_C8FhFB_CAjC6C5DuFnD3DrB3S1G6ChByDrCB1BAvBgDlCkFlBxDA4EAoJmC0HiE0EwFBqDpRAAhEuD_G2GrF_E5BzFxBmF9ByM3BsSF5HAAhNkGAmdCctoDkW_tBhX_tBiXlL0F5OrHsD1BoHxEoGpEhCpB7DGOmBuB4DiBkEB0BBkaxQABjaAzBiBjEuB3DPlB3DFsBewEiDoFwDoFoDtCkB5OsHmdCctMsXhuBgXhuB_WjL1F3OsHmD2BqHyEmGsE7BqB5DFQlBwB3DkBjEBzBBjavQABkaA0BkBkEwB4DRmB5DGqBfuEhDmFvDmFnDnCjB7OrHtPEEpdooBlDABvCjDAIrZ9M9S4TlQA9S3TrPA7L6NZA_L5NuVCctJ-LKsEwEmGkJoDtGAkEA0HzB5ElCwChBsDlBpCAgDAgEuCH0ChQAMpE2ElG-IpDnGAuEA2H6BvEgCyCmBiDiBnCA-CA6DrCF1CnSCS9d8TtBqI3N3EzG0FlPyDjP0D1G0F5N1ErBqI9MAjBpI5N2EtGzF7OzD9OxDrGzF3N4ElBpIsgBEqCphCtNiOAqW8DyPuHiI6KB-GA0G4HgLoPgIsWsE5OAwNA8V7D0PjHsI7JBhGA_DqDzG2G3EiKxC3GAmEA-GkBqEqCT2BPAyBtCiK5CrHAuIA-L6DqG8GB0EA2E4GgHoM-DlIAgGAgJlC5B7BZABsD5NAB5UApBkCpBtCA0DAsEoCgC0EBwDA4EiFsHmKiFqP0C_JA-KAyQ9C-KzFyF_HBjFAlF4F9HoLtFwQ3ChLAgFAkJU0HiB5CU5FlHiDX2JvBiMdQvIqV4EAoG8BoD0DB0CA0CmDuDqGyBvEAuEAmG5BmDtDBpCAtCgD1DsGhCsSF5HAAuM2CA-TEXhwBPmFAyH4B-E4CrBwBTABvFjVABwtBtVABnRNAsByB8E8C0H8BxFAkHAwM3D0H5HB_FA3FqH5HuM9DQ3OqIgEA4FqC8CmEB2CA6C6CkEyFoCjEAiEA2FlC-CjEB7CA3CgDjE4FpCwMCExe5Gndu2BlSAtdt2BkMCEtiBk8BB3qCrUAB4qCmPGUxIqTBoF0HAgGiDBsDB0EAuEkFiFkJuCgMW5GAB7H-HAmF7CBhDB5FA1BuCpD6G3CmNxBU9jB5b2GA-LWiJuCiFiFBsEB2EAqD-FkDzHABoF4KAoNzB8G1CwCpDB1BB5FA_CoF9ChIAEzuB6PBsJtSABrJmPGUp0BqTyKAmNyB-G4CuCqDB2BB6FAiDmF8C_HAB8H8GA8LVkJtCkFhFBtEBzEArDgGhD1HAUzuBhhBB8HgIAoF-CBgDB6FA2BwCqDgH2CoN0B1KABnFyHA-FjDBpDB1EArEiFhFiJtC6LVE5nB2XrSABsJtSA-LCIhKvIB44BhgBAB7HrLAB_oBtLAB7H-LCI1FvIB8HxLABgpBvLAB8HlgBAB34BvLEExN6M9SABrV7SAE9Si2BBnV7SABoV2NCQtbsIqFA-I0CmFuEB2CA2CoFuEgJ0CtFAsFA8IzCoFtEB1CA1CmFtE6IzCzSCmB5mBT2KAqPuEmI8HBoFAoFoI-HsPuE5KAwGA8K3BkIjDkFvEZ3CzTzBOqB-BiC6CwB6DWnCAiEA2FlC-CnEB9CA9CgDnE4FpClEAsCA4DYgDwBgCmCNsB5TxBa7C-ExEmInD6K1BzSFzIAAjNgHAzMDjNAAzSEEhjBABwtBtHABvtBmBzDmF2KAqPsEmI-HBoFAoFoI-HsPuE5KAwGA8K3BkIjDkFvEZ3CzT1BOsB-BiC6CuB6DYnCAiEA2FnC-ClEB9CA9CgDnE4FpClEAsCA4DYgDwBgCmCNsB5TzBa7C-EvEmInD6K1BhLFrLAArLA6VhLD4LxBrmBycGgB9gB2WAuDwGyFsLsD5GAgGAkKzC0GxEV7C7NASwBqF-BvDAiDAiFvBmDzCBxBAxBoDzCkFxBlDAwDAkF-BZwB5NAS7CuGxE-JxC_FA2GAqLqDuGyFUpY_T2JA6Q0D-MuGmHwIB8EA6EoHwIgNwG8Q0D5JA4JA8QzDgNvGoHvIB5EA7EmHvI-MtG6QzDU3JgIsGAoLsCwIoE4EyFBoDAmD2EyFuIoEmLuCrGAqGAmLtCqInE6ExFBlDAnD8ExFsInEoLrCmOCEhDqTB8G5yBAB7GoYMU1wBT6HAyN-CqKmF6FgHBiEAiE8F-GsKmF0N-C9HA0HA0N9CwKlF8F9GBhEAhE6F_GuKlFyN9CQzHiGkHA4LwDgH-FB2DA4D-G-F2LuDjHAmHA6LtD6G9FB3DA1D8G9F8LvDE1iBsW7IyE1MqGlJxEEjJ_iBzMqG9IuE9MjGErnCzE7I0E1MkGlJtEEjJsWzMqG9IyE9MpG-TEX5fPyHAqM-DqH6HB4FAgG0H6HsM4DlHAwFA0H7BgF7CpBxBRABoRpVABvtB_UABwFXAqBvB-E3CuH3BQhCqIgEA8FqCgDkEB4CA8C-CkE6FmC_DAiEAyFnC-CjEB5CA1CgDlE0FpCtOEQ9cyXiGAiKgD-FgFBiDAkDgGgFkKgDlGAkGAgK_CgG_EBjDAhD-F_E-J_CQjG6GsCA8DkBoCgCBkBAmBmC-B6DkBrCAqCA6DjBmC9BBlBAjBoC9B8DlB7TDgNAAuVGE5qCuWBnI3_BABoIM9ftW2EA2GsDBsCAqC4GsD5EA0EA4GrDBpCArC2GrDMzEmZ2EA2GsDBsCAsC4GqD5EA4EA0GpDBrCArCyGrD0UEExmB9FBq5BpHABp5BzBzDqFmLA6QuDqJ-GHoF5UAIlCoE_CsHvB9EAwEAwGoBwDmCBuBAqBmD8BuGsB_ESzJkB2LsBuNiGBkFAoEkJqGgQwDpKA0KAwPxDwIrGFlEzUAOuCiH4CvGAmEA6FjB-C_BBnBAtBsD7BkGpBhEN9Hd0GVoKtCkHpD4DtEB1CApEyIlG-PpD7ICEhHABkiBtVABjiBuSFvLAAvLuSA5SCoB9mBT2KAuPoEmI8HBuFAoFoI-HkPuEpKAoHAgMnC8ItE4EvGBnEB1C76BABoG5wBA7JvBAsC6CuDyF6BjEAmEAyF7B-CpDBlCBvEAzCsDvDoG3BlEA8CA4EasDyBdkBhTvB2B9CqIrE2MrC5SFjJAA9HgKA5SFjJAA9M8DA5SFjJAAgNfA5SFjJAA7J6DA4UGgBxpBTyKAqQsDuJ8FB0DA8CsF2EoJmD5FOBIuHayJyFB4DAyD0IwFgPmD1JAwJAgPlD4IxFBvDA3DyJxFvHZBH4FNoJlDsF1EB7CAzDuJ7FqQrDQzK2HkEAoGyBwD4CB6BA6ByD4CmG0B_DA-DAmGzByD3CB5BA5BwD3CoGxBQlE-TwDAsFuBoDyCByBA2BiDuCuFuBvDAuDAuFtBiDtCB1BAxBkDxCwFtBmUDoJRAihBHrLAArLiWArLisBAofCEh9DwWBlI_8DABmI0PCEx-BwWBlIv-BABmIuVEEpLyVB2Ip_BAB1IEn_BlPB4Ip_BAB3I-SGE95B2qBjrBjLT0EhrBiLbzT_vB6JC6OiEqIsHB8EAuE8GmHwMmEtIAgEAoGdkFzB9BfdAiDqDuL0FmOqEjHqBlBuF4KhBoUhF4P3HoJlKBjGAxFmInIiPxEQ7J-HoEAgGmCsDiEB4CAyC-CgEiGoCvEAuEA-FlC-C9DBzCA1CkDjEgGnCmLEE1MqOzBmf5WAzBlfM3J9OmFAyGiDBwCAyC0GiDpFAsFAwGhDBxCAvCuGhDmLEElLnL1BkftTA1BjfMrL8iBmFAyGiDByCAyC0GiDpFAsFAwGhDBxCAxCuGhD6MEExvBkiBB9HnuBAB-HRxLjiBB-jBA-D4FmFwKyC9GAwEAgIX9BHrD3HmBEqDIzBA2DA-C1BBvBBhkB6TCnBlnBT6JAqPyD6IoGDiEhVAAzB0DvCkGrBxDAoEAsG6B0DqDBmCAoC2DsDqG6BnEA-DAiH3B7BvB_S6B9DuYh6BAB3InoBA_B5KRAoC8BgKsCtGAkGAsKlC4H9DkEtFBnDA1E2IlH2PjEmUDyJIAwVEK1F0HBsItlBwd9OABvLzIAjWvRBLh2BABvIGzfzHBmKR2DB0fpUABvtByMEKpEoDBoF5TgR5JAB1H3FA_J5IBL9cABrFG3SnDB6ERqCBsSpMABvZmUD0JvBA6GCErYAx-BwtB1NAv-BvtB_TEmBxmBvN-IAmNoCmIiEnB0CxS-BUdoDxBsFd9DAwGAgH-CBiDBgGzBAmBvB2EvCuHvB_EAuHAqMwDuHsHB4FAgG4H4HsM4DlHAwFA4H7BgF7CtBxBVAB8FhVABrhBA1E2IrGuPlDQzJ4VkEA4FkCgD-DB4CA6C-CkE2FmCjEAiEAyFnC-CjEB3CA3CgD9D0FjCiVCsBlHABshBA-DgI2F4OiD9JAsJAsP3CsJxFBjEAtDyG9EjGXBRgJHoKrGB5EAhEyHzFyN5C3IAzMABwI1IA4FA0G6CBsCAuCuH8CrGA3GABgIxEA8CAkEsBwCoCBuBAqCiG-CvFAuFAyGjDBzCBxf-LD7JAAACEhXsmB7M4J9SAtI3JuVCK5rC6N__BxNB-JxqBgITPBmBVPvqBgIBgKhgCxNzVF_JAA_JiPAzVFgKAAgKiPAiOCG1dsErYuOtYsOpWA_XrOhYtOiOCGtEsElYuOjYsOpWAxYrOvYtO7TCXtcwTBvTrVABwtB9UAB_TrBAwCiE4KgFhJAkHA0KlD8F5FB5DB3VnVAB0TA8C6FqDnFAuDAmFvB6C5C3OCEtyBwWBlI7pBABmI7IFhJAA_MXA7IFhJAA9HAA7IFhJAA9MjGA7IFhJAAgN_KA7IFhJAA7JnGA7IF8MAA_MVAxSGHpaiJB4MhDA1TqMlYAzcvRvFAE7fzQBwtBtVABvtBElVAnSoOhOyH5c5V7ICEtcwtBBvtBrVABwtBuVCKhK6NBgJhgCyNB_JvqB_HZQBlBXQxqB_HB9JuVCGp0BqIB2HnnBABqI94BAB_P_cCqBhHABkiB1TApB7IvBA0BsDoGiEsI8B1EAsHA8I1ExCpFrCA0ByDkHuEwJgClFAsGA8J3C0FlFBzDB_WnVAB0UAyCuF2CjEA-CAuEpBqCtCBzBBvUrUAB4UAsCmF4CnEA-CAqEpBuCvCB5BBnUnND-MAAuVCE5qC2WB5I3_BAB6IuVEEt_ByB71B8ahN0G91B_aE71BvG_MwG91BgbhNzG7TCXtcwTBvTrVABkiBhUARzIfAwCiE4KgFhJAkHA0KlD8F5FB5DB3VnVAB0TA8C6FqDnFAuDAmFvB6C5C2UEjB1nBVuJAuO2D2IqGb6DpVAgBlC0GtC5EA0FAwHqD0DkGBkEPA6BhC-G9C-IvBjFAiIAyM4DiHyGBmEA4E8IqH8PiEtKAsHAwNtCwKpFoGzIBnGAzFqF_I-JpGiOpDRjI6XkDAoFkB4DgCoC0CByBAiC2DqDqG-BjEA-DAyG9ByDpDBhCAjC0DpDwG7BmUDyKPA7TFxKAAuMmEAvUIE1pBA9OwtB5PA_OvtBEn4B8K5C8H9nCAzC7HEr_B7K9OwtB5PA7OvtBEjT2a1C8H9nCAzC7HrTEQ5mBT2KAqPuEmI8HBoFAoFoI-HsPuE5KA0KAsPtEkI9HBnFAnFiI7HqPtEQzKkIgEA0FsC8CqEB6CA6C6CoEyFqC_DAiEAyFpC6CnEB5CA5C8CpE0FrCrTF2KAA9HuKArTF2KAA9MsEArTF2KAAgNPA3eF2KAAjJ8XArTF2KAA7JoEA5NCIlwBwtBBvtBvVABkkBTAvUhHBuJtUgH0ICIhewZBvZrNAB-TTA7KlEB8FlK8D5KCIxkB00BBvZ3PAB-STA_M5DByG1M6DmUEE1JAB0Ix_BABzIInSwtBBvtBvVABkkBTArUhHBuJpUgH_bH9KAgU3JgTAxM0gBA_aH9KAgU3JgTA1J6cA0OEkBlVgUmFAiI2ByEsDBwCA6C0FsDsJ0BtFG8EI0FO0CaBYBEAqBiEuB7DA6DA2EtBXlBvOgBkBkCwGqD8J8BxGA8EAwIhB0GnC4DjDBjCBpR_OAByDPA-B9B6HjCPnBqFkDA8EiB8C-BBoBBwCaHyDL-DJzBD-DJqEvBBnBAnBsErBtPEQ9egUuIAiMsDuG8FB-DA-DwG-FkMqDxIAsIAkMpDwG9FB9DA9DuG9FiMpDQrIkGwDA4E4BwCoDBiCAkCuCmD2E6BvDAyDA6E5BqClDBjCAhCsCnD8E3BrTF2KAA4HAArTF2KAAuM2DA-TEXhH3MB8uBlVAB7FVAsByB8E8C0H8BxFAkHAwM3D0H5HB_FA3FqH5HuM9DvHAmFAyH4B-E4CrBwBLABnSQtMyUgEA4FqC8CmEB2CA6C6CkEyFoCjEAiEA2FlC-CjEB7CA3CgDjE4FpC1SENxiCwlBjaABzUnFAiKA6N2DiHwGBkEAiEkHuG8N6DlKAtfAEjPvtBBwtBpQABvtB-LCRlJwSAkFgE-KkHiK1E0DxTAmE1EiGnKiDjKB1EA_D4C9H8FlJ9E7FvTA2HqG-H6N-LCRtDvI8E8FgGoJ4C-HB-DA2EqDkK-FoKnE2ExTA0EzDkHhKgE9KBjFA9G-H3N3HpGlgBKS9ekX2GAiJ6C2E4EB4CBsCA8C8E2EoJ6CxGA4GAoJ5C0E1EB7CBrCA5C2E1EmJ5COzGoG8DA0CyCBwBBsCAwBuC2C_DA6DAyC3CBtBBrCAvB4CxCS1mCjeyGAmJ6C2E2EB6CBsCA6C8E4EkJ6C1GA4GAoJ5C0E3EB5CBrCA5C2E1EmJ5COzGoG8DA0CyCBwBBsCAwBuC2C_DA6DA2C3CBtBBrCAvB8CxCE_jCvFx-BwtBxNAv-BvtBhLCMhWT6EAyGoDBuCAuC0GoD9EA8EA4GnDBtCAtC2GnDhLDrLAwQuVEEhiBoCBigB1RABhgBE3oB8LBsIhgCABrIuVGE5KyBBqIlgCABpIEjgC2SB-HlgCAB9HE7oBpHByW1RABxWnJCExHubpDiS1SAvHhS-TEX1oC3MnVABoSPAqBvB-E3CuH3BnFAyHAqM-DqH6HB4FAgG0H6HsM4DlHAwFA0H7BgF7CpBxBZAB8FhVAQzhBpagEA8FqCgDkEB4CA8C-CkE6FmC_DAiEAyFnC-CjEB5CA1CgDlE0FpCjSEiBhYkOBaA6DwCuE8E0CxDkBoEqB0F8CBiCAsByCgCqEkBzCAyCA2ElB6CnCDzB_TAE2EoI8F8N8CpIAkJAkO5CkIvFBhEA9D2HlFrG7BmDfyEhCiC1CB_BBZMnJ3OmFAyGiDBwCAyC0GiDpFAsFAwGhDBxCAvCuGhDjSEiBtwBgUBZA5DuCtE6EzCvDjBmEpByF7CBhCApB0ChCsEjB1CA4CA0EmB8CoCFyBlUACzEqI9F2N5CrIA-IAmO6CiIyFBgEA-D4HmFtG8BsDgBwEgCkC2CBiCBaMpJ4OsFAwGhDBvCAxCuGhDrFAmFAyGiDByCAwC0GiDqSF6LAA6LwOAiRF4LtBrmB4LuNrmBlSF3LAA3L0PA5RF4LAA4L8OArKCEpK8Z9L0TlOArFzTrKCEpK8ZtF0T1UA_LzT0JD4LtBrmBiLCEpO8ZjC0ThUA_BzTkNCUhHABkiB5UABnGZA4BsDwIqD1FAwBAoDFpBFBpJuBK6EI_BA6DAmG3BuD_CBhCBzS1UIUppByKqHA6M4CyJ-EyFuGB0DA2D0FuG0J8E8M4CtHAsHA8M3C4J7EwFtGB1DAzDuFtG2J9E6M3CQrH6EoHA4LwDgH8FByDAyDiH8FyLwDnHAiHA2LvD-G7FBxDAxDgH7F4LvDE9M-EzGwHlJAtHvHWvcABqQ9PAsDAoFpBgDrCB1BA3BiDtCqFnBvDA3KAB6ChJAgCAwCoBBmBAoBuCkB_BA7EABjN9RCsB5jBT2IAqNuCqI2EnBoD5TyBoBlCkGpCtFAwEAkFyBBqBAmBiEuBnEO7LkBiKgBiK8EB-DAuDsH6EwN0CpJAwIA0MpC4HnElB9C3SvBa4B2F-BnEA6DAqFxBBpBAhBsDxBtENhNlBkKfgKvEB3DAvDmIlFqO5C4RE_BpjBjJ6HA-L0CmH6EjBqD5RuBY7BkFlC1EAsEA0E4BB0BAiBiCwB2DmB7CMzP0CuEY2G2CyD0DBiCAoCgE-C8GsBxEBBCmG2BiG6EBqDAuFsOkGtMA8LAwNzF9B9E3RtBagCmE8BnEA-DAmE3BB3BAjBoC1BoElBlDPxPvCsEVsGxCwDvDB_BAjC6DhD-GzBrEBBD0EdsFjDoC1DB5BAtD-GlFqM3CS3ByWsBFsDO4CsBJkBIciB6BmDwBjDOrNsCqBIuDN2CpBLlBKhB0B9B0DtB1CNoLF4LxBrmBrLO6VsSCIpKA5kBukBBK_qBAB4IxhCAB7I_kBzkBmUDgM6BA2UEjB1qBTqHAuNuCyKoFiG0IBoGA0FsF-IkKqGgOoD1IAwJAwO1D4IlGZ5DjVAemC2GqCzEAyFAuHpD2D_FBjEVA8BiCgH-CkJwBhFAkIAwM3DoHxGBlEA3E-InH2PhERvKsIkEAsG8B8DsDBiCAiC2DsDqG8BnEA-CAiFjB6D_BiCzCBxBAhC0DpDwG9BmUDiMPAwMCE5wB0vBrdt2BjSApdu2B7GAqUGctFuHBsBgFA0FkCHkC_BgRWkFgImH0O6DpJAgIAgNhD0IzFpB7D7TxBW0CmF2CzEA-DA-ExBqC_CFlClB3PItCiF_C6HvByIP6GAMzBtHB6IhxBAoBAoBWBUB0B9TAB3BA5E-KlFvKAE7xBwTBuG9yBABtG-LEE9rBkiBB9HzqBAB-HQhJkIpVAB5fApB0CpB9CAkBA8DGdE5C3HyDPyGL_CA6KAmLkFB8E-TEXhwBPmFAyH4B-E4CrBwBLABnSrVABo6BtVABnRNAsByB8E8C0H8BxFAkHAwM3D0H5HB_FA3FqH5HuM9DQ3OqIgEA4FqC8CmEB2CA6C6CkEyFoCjEAiEA2FlC-CjEB7CA3CgDjE4FpCxUC1B9oBTqKA6PyDmJoGBiE1VAEvB0DpCoGnBhEAgEAgGsBwDwCB0BA2B2DwC6GuB3EA3IAB2H5IAkEAoGsBsDuCB0BAwB-CsCmFqBvDA2DA-FpBuDpCBzB3UAEiE4ImGsPuD5JA0JA4OrDoI9FB1DA3D-JhF7HRBJgHNsJ5C4EtEB5CA7DmJlGmQtDmMCtBhYH-EAiJyB6FkDDoC9NAEP8DbxCA4CAsDuBBmBAkB6DwBnDAvFAB4ExFA0CA4D0BBkBAiB6CoBvCA2CA2DjBBf7MAEoCoFsD4I8BpFA0FAoI_B0EtDBjCA_ByF1CrEJBHkGLgG5CBrCAtD2LlEiPCuB5d6amGA-KkC2G4DDuClQAAdwElBxDA0DAoEqBBiBAkBqEsBvDAnHABoEpHAkDAgEsBBiBAiB2DmBvDAqDAqEhBBb_OAAsCkG0DwKiCtGA0GAkKhCwFvDBlCAhC6GxCrFFBHwHLoH7CBnCApCuGxDiL9BmUDpMNAndHqMAgU3JuXA1JqhBAACYloB4mBmDAyEgByDsB-CgBzBA-BAiC1BDtBjLAIoE4HwEhGAkDA0Ef0DrBgDf1BAsCAgC0BFyB9KACnE-HxEsUKHl3BkdzMsQ1HAxHvKxHwK1HAzMrQEzUABsQhJABrQEtSABsQ9IABrQE78BAB8OhJAB7OE7S2MB2D9cAB1D-TCgB5GAB4HlhByO4D4BsF8C4C8CB4BA8BqD4C2FuB3DA6DA2FvBmD9CBhCvUAAyEsI4GgP0DhKAoKAoPtDoIlGBhEAxCiEhFyKnG7JnErLnFBJllBAB1I1LCb9EAB4EpSmIoDuBoCiCBkBAwByDyB3CAuCAqDpBBpB3MAA0DsKkEpIAoJAsKnEBnDAlB-B5C6GjEnHnDrClBBJpTABrFzOCd9GkbByFlW2HsCakDoBwBkBBUAsByEuBrDAqDAiEnBBnB_OAA-DsMwElKAgLAsMrEBxDAhBiBpC2DxC6H7C3GzBnDfBH5XABlGmUDwMKA7TCX5eNmHAyKmD6F6FB6DB4VtVAB1TA5C8FpDlFA0DAkFwBgD8CB-BBwTpVABjiB_TAL0IdAuCjE2K9E7TF0MAA9HgLA7TF0MAA9M-EA7TF0MAAgNAA7TF0MAA7J6EAkPCEx8BAB5Hv8BAB6H7GAmUCmBhH3MB8uBpVAB9TAhCgD3CoFtBpDAsDAkFuBgD4CBiCB-TlVAB1XAjBoCjBtCAlDABlI_JAiJA6I4EBsEBkDpDAArD2CxEqExCmFjBvCAyCAuFkBuEyC6CyEBsDpDAB_Y7ICNhHkiBtVABxjBAlE6G9EqMlCrIArEABiI1CAwEAwD2BB2BACJpVwmB_RABIhTsJtPAhTrJBH_RAzIkFACEtsBuuBBrG7jBABsGACMlTkmBuEAuGgDBkCAkCwGgDxEAwEAwG9CBlCAjCuG_CAEMx1BumB-DA6F6CBgCAgC8F6ChEAkEA4F5CB_BA_B2F5CMzfAmEA2F6CBgCAgC4F6CpEAgEA8F5CB_BA_B6F5CAEQxYwkByEA6HmCuEyDBmCAmCwEyD8HmC1EA4EA4HlC0EvDBnCAlCyExD2HlCM3EsEgDAkEiCBwBAwBiEkC_CA-CAiEjCBvBAvBkEhCAEQxYmvBiFAyHgCmEqDBkCAiCoEqD0HgClFAkFA0H_BsEpDBhCAjCqEpDyH_BMjFkEoDA4D6BBwBAuB2D6BnDAiDA6D5BBtBAvB8D5BACUtQ3MB6DhIA4CAsCcBeAeqCc3CA7FAtC0G1HABpBP1C4FGwGxCBrCA7C-GtC3HAnTCOhaAzYkiBtWApK1QkCrDgD_G1B9D_DA0B-DgDgHhCsDhK2QlWA3YjiB_aCkB9UA_TkiBtWAhF1LsBvDsDjItB3EnCA0B4E4DiIxByDxF2L9SApF1L0BxD4DhIxB3EjCAsB4EkDiIxByD9E2L1WA_TjiB3VAjHoMa6BiC4E-B8EbgCxDAa_BiC7E-B5Ef3BjHnMySCchCApa2VBpI_Y4U1WApF7E4C1C4EtFtCxCvHAwCwC4EwF9C2CxF8EpWAvZ5UBoItaxVvWAvG-F-C0C6EyFrCyCxHAqCxCyExF7CzCvG9FqTCb9G9L5E4H1CL8DP4FOkD4BDsBDuBrZmiBtWApK1QkCtDsC7G1B_DrEA0BgEoD-GlCsDhL2QlWAzc3lB-B3C2GlEqKtC3HA6DAmHSqTFnNAA9HyKAqTFnNAAgNNAjSKE1XwtBxRnWnO5F_YicE1dhWpRiW9VAnZhcElBwGB9XnVAB-XE1mBHB9F75BAB-FE95B5IB7F75BAB8FlSCMlHABkG9fuTBI7eABqIp4BAB3Gvd5SBH1eABpI0VEQprBT-LAiRyFiJuKBqHAsHkJuKkRyFhMAgMAkRxFgJtKBrHApH-ItKiRxFQ_L6IkFAkHsD4DwGB0EA2E2DwGiHuDjFAiFAiHtD2DvGB1EAzE0DvGoHrDmUEQtoBT-LA-PyF-HuKBqHAsHgIuKgQyFhMAgMAgQxF8HtKBrHApH6HtK-PxFQ_L6IgFAsGkDkDuGB-EAiFiDuGqGkD_EA-EAuGjD-CtGBhFA9EgDtGwGjDwKgBlMBvJBzLB1KBgJBqLBhIB6LBoLBpLBnIBtLB4IBiKBrLBkMBsNB8KBwMBpMB0JByJBiMBgMBoJByKB3IB_LBrKBtJB8JBxLBoIB9FBlGBmGBoGBpGBwGBxGByGBzGB4GB5GB6GB7GB8GB-GBmHBnHBoHBpHBqHBsHBxHByHBzHB0HB2HBvIBrIBwIBlIB5MB6JB5HBqIBzIB8IBjJBxJB4JBhKBjKBoKBpKBqKBtKBxKB2KBmLBwLB7LB9LBnMB0MBkNBlNBmNBnNBrNBtIBsIBuIBmIiB6MBwJB2IBmMB7IBqNBxIB-LB-IB5IBiLB9JBsKC8LBuKB9IBuLByMBrMB8HB7MBnLBsLB1IB-KBjLB-JBhLBgLBtMByLBiGB_FBgGBkGBhGBjGB-FBnGBtGBqGBrGBsGB3GB0GB1GB2GBuGB9GBjHBgHBhHBlHBiHBwKBkHBwHBtHBuHBvHB1HBrHB5JBgIB6HB7HBpIB-HBiIB_HB0IBnJBkJBlJBmJBnKBkKBlKBmKBuJB0KB7KB3KB4KBlLB5KB_IBkLB4MB1MB2MB3MBoNBoMBpNBCBvCBBBtCBDBwCBFByCBHB0CBIB1CBGBzCBKB8CBLB9CBQBjDBNBgDBPBiDBSBlDBOBhDBVBoDBUBnDBWBpDB5EB6EBZBsDBYBrDBgBByDBeBwDBcBuDBfBxDBdBhJBbBvDBiBBzDB7EB8EB1DBlBB3DB9EB-EBmBB4DBnBB5DBoBB7DBqBB9DB_EBgFBrBB-DCRBkDBvBBmEBtBBgEBuBBlEB_GB6KBxBBpEBhFBiFByBBqEB0BBsEB3BBvEB2BBuEB1BBtEBkFBjFB6BBzEB5BByEBhCB0FB-BB4EB8BB2EBgCBzFB9BB3EB_BByFBjCB2FBlCB4FBmCBoCB6FBqCB8FBpCB7FB6D00HsJBrJE3LB4LB5LC1LB2LB0LEyIEqJMvLBiJG_JBgKyDvG2DvMvDkICjI_DvKmxBiBmBjCiBsB5FiBuB5FiB0B7DiBhC9EiBqCpKiBjDrBiBkDrBiBlDrBiBnDrBiBvDrBiBxDrBiBzDViBhG9EiBpHrBiBzHrBiB2HrBkBhCpBkB0CRkB4CbkBhGpBmBiBjCmBnBjCmB0CxDmB2C7DmB3CvCmB5CzEmB8C7DmB2DjCmB3DjCmB5DjCnBmBjCnBsB5FnBuB5FnB0B7DnBhC9EnBqCpKnBjDrBnBkDrBnBlDrBnBnDrBnBvDrBnBxDrBnBzDVnBhG9EnBpHrBnBzHrBnB2HrBoBiCyBoBkCyBoBlCyBoBmCyBoBoCyBoBpCyBoBrCyBoBsCyBoBtCyBoBuCyBoBwCyBoByCyBoBiDyBoBjDFoBkDFoBlDFoBnDFoBoDyBoBqDOoBrDyBoBsDyBoBtDyBoBuDyBoBvDFoBwDyBoBxDFoByDyBoB8DyBoBpGyBoBtGyBoBpHFoBzHFoB2HFqBmBjCqBsBvIqBuBvIqB0B5CqBgCnBqBhCpGqBjCnBqBnCnBqBqC_FqBvCnBqBxCnBqB_CnEqBhGpGqBzGnBqB2GnBrByBhBrBzBFrB3B9BrBhCjCrBqC5CrB0C7ErB2CzCrB3CXrB4CzCrB5CzDrB8CzCrB4DrBrBhGjCsBhBhBsBiBzGsBnBzGsBwB9BsBxB3FsBzBpBsB1BFsB2B9BsB3B7BsB4B9BsB5BdsB_BvFsBgC3CsBjC3CsBnC3CsBvC3CsBxC3CsB0CjCsB5C5EsBzG3CsB2G3CtByBhBtBzBFtB3B9BtBhCjCtBqC5CtB0C7EtB2CzCtB3CXtB4CzCtB5CzDtB8CzCtB4DrBtBhGjCuBhBhBuBiBzGuBnBzGuBwB9BuBxB3FuBzBpBuB1BFuB2B9BuB3B7BuB4B9BuB5BduB_BvFuBgC3CuBjC3CuBnC3CuBvC3CuBxC3CuB0CjCuB5C5EuBzG3CuB2G3CvBsBvCvBuBvCvBhCvBvBqC7DvB2CWvB3CWvB8CWvBhGvBwBsB9BwBuB9BwB3BnBwB2C_BwB4CrCwB5CjCwB8C_BwB_C5CwB0DmBxBpByBxB9CyBxB_CyBxB0DexB2DYxB5DYxB9DyByB0BfzBqBFzBsBnBzBuBnBzB4CtBzB-CF0BqBzC0BsBjC0BuBjC0BxB5C0B-CzC1BqBN1BsBpB1BuBpB1B-CN2BsB3B2BuB3B2B_C5C3BjBxD3BmB5C3BsB5H3BuB5H3BwBf3BzBhB3B0BzD3B1BT3B2Bf3B3BoB3B4Bb3B5BT3B6BjC3B7BjC3B8B1F3BhC3G3BqC_F3B_C9J3BhD5C3BjDlD3BkDlD3BlDlD3BnDlD3BtDlD3BuDlD3BvDlD3BwDlD3BxDlD3ByDlD3BzDvC3BhG3G3BhH5C3BpHlD3BzHlD3B2HlD4BqBF4BsBnB4BuBnB4B4CtB4B-CF5BsB9B5BuB9B5B3BnB5B2C_B5B4CrC5B5CjC5B8C_B5B_C5C5B0DmB6B0CjC6B2C7D6B8C7D7B0CjC7B2C7D7B8C7D9BhClD9B0C5C9B2CnE9B3C7D9B4ClD9B5C_F9B8CnE9B2DvC9B4DjC9B5DvC9BhGlD-B3BzE-BhCrD-B0C9E-B2CzE-B3CzE-B4CxD-B5C1F-B6C7D-B8CzE-BhGrD_BhC7D_BhG7DgCsB3CgCuB3CgCvBvCgChC5CgC0ChCgC2CzCgC3ClCgC4C3DgC5C9CgC8CzCgC_CvCgChG5ChCiB9EhCkBpBhCnB9EhCqBpGhCrBjChCtBjChCvBQhCxBvDhC8BrDhC9BlDhC_B7DhCgC5ChChCehCjC5ChCnC5ChCvC5ChCxC5ChCzCpBhC0CzFhC1CnBhC2ClFhC3C7EhC5ChFhC8ClFhC-CpGhCjD_BhCkD_BhClD_BhCmDZhCnD_BhCvD_BhCxD_BhCzDfhC0D7BhC2DnEhC3DnEhC5DnEhC-DjChChGehCzG5ChC2G5ChC6GnBhC8GnBhCpH_BhCzH_BhC2H_BiC0CxDjChC9BjC4ClBjC_CvCjC2DQjC5DQjChG9BkCsB3CkCuB3CkCvBvCkChC5CkC0ChCkC2CzCkC3ClCkC4C3DkC5C9CkC8CzCkC_CvCkChG5CmCsBvCmCuBjCmChC1FmCqCnEmC_CjCmChDZmCjDvBmCkDvBmClDvBmCnDvBmCtDfmCuDfmCvDvBmCwDfmCxDvBmCyDfmC1DjCmC2DjCmC5DjCmC6DjCmChG1FmChHZmCpHvBmCzHvBmC2HvBmC6HjCmC8HjCnChClCnC0C9BnC2CrBnC4ClBnC5C9BnC8CrBnChGlCoCpByBoC9CyBoC_CyBoC0DeoC2DYoC5DYoC9DyBpCpByBpC9CyBpC_CyBpC0DepC2DYpC5DYpC9DyBqCsBjCqCuBjCqCvBxDqChCnBqC_ClDqChGnBrCkBTrCrB_DrCtB_DrC8BnErC9BjCrCgCzCrCjCzCrCnCzCrCvCzCrCxCzCrCzCTrCjDvCrCkDvCrClDvCrCnDvCrCpDIrCvDvCrCxDvCrC1DjCrC2DvCrC3D7DrC5DvCrC-D_DrCzGzCrC2GzCrCpHvCrCtHIrCzHvCrC2HvCrC6HjCrC8HjCsCiB1FsCnB1FsCqBvCsCrB1DsCtBlDsCxB5CsCgC3BsCjC3BsCnC3BsCvC3BsCxC3BsC0CxFsC2ChFsC3CnDsC5C3GsC8ChFsC-CjIsC0DrBsC2DnEsC5DnEsC-DvCsCzG3BsC2G3BtCpByBtC9CyBtC_CyBtC0DetC2DYtC5DYtC9DyBuCpByBuC9CyBuC_CyBuC0DeuC2DYuC5DYuC9DyBvCsB3CvCuB3CvCvBvCvChC5CvC0ChCvC2CzCvC3ClCvC4C3DvC5C9CvC8CzCvC_CvCvChG5CwCmBjCwCrBVwCsBvCwCtBVwCuBjCwChCtFwCqC_FwChDjBwCjDTwCkDTwClDTwCnDTwCvDTwCxDTwC-DVwChGtFwChHjBwCpHTwCzHTwC2HTxCsB3CxCuB3CxCvBvCxChC5CxC0ChCxC2CzCxC3ClCxC4C3DxC5C9CxC8CzCxC_CvCxChG5CyC2CpByC5C9ByC8CpByChDJyCjDVyCkDVyClDVyCnDVyCvDVyCxDVyChHJyCpHVyCzHVyC2HVzChCpBzC0CRzC4CbzChGpB0CkBN0CmBjC0CrB1C0CsBjC0CtB1C0CuBjC0CvBlD0CwBjC0C0BnE0C2BjC0C3B9E0C6BjC0C7BjC0C8B9E0C9BjC0CgChC0ChCzF0CjChC0CnChC0CqC1F0CvChC0CxChC0CzCN0C5CK0C_CxD0ChDxE0CjD7E0CkD7E0ClD7E0CnD7E0CtDxD0CuDxD0CvD7E0CwDxD0CxD7E0CyDxD0CzDzE0C0DrG0C1DzE0C2D7D0C3D7D0C4DlB0C5D7D0C6D5C0C-D1C0ChGzF0CzGhC0C2GhC0ChHxE0CpH7E0CzH7E0C2HlD0C6HzE0C8HlD1CsBjC1CuBjC1CvBxD1ChCnB1C_ClD1ChGnB2CmBlD2CrB3D2CsB_F2CtB3D2CuB_F2CvBhD2CwB_B2C0BjC2C2B_B2C6B7D2C7B7D2C8BzE2C9B7D2CgCjC2ChClF2CjCzC2CnCzC2CqC_F2CvCzC2CxCzC2C2Ce2C8Ce2C_C9E2ChD7D2CjDhE2CkDhE2ClDhE2CnDhE2CtDV2CuDV2CvDhE2CwDV2CxDhE2CyDV2CzD5C2C-D3D2ChGlF2CzGzC2C2GzC2ChH7D2CpHhE2CzHhE2C2HhE3CkBP3CmBlD3CrBrC3CsB_F3CtBrC3CuB_F3CvB3C3C0BjC3C6BlD3C7BlD3C8BzE3C9B7D3CgClC3ChC7E3CjClC3CnClC3CqC7D3CvClC3CxClC3CzCP3C2CW3C3CqB3C8CW3ChD5D3CjDhD3CkDhD3ClDhD3CnDhD3CtDjC3CuDjC3CvDhD3CwDjC3CxDhD3CyDjC3CzDjC3C-DrC3ChG7E3CzGlC3C2GlC3ChH5D3CpHhD3CzHhD3C2HhD4CkBb4CrBzC4CtBzC4CwBrC4CzBtB4C0BvC4C2BrC4C4BtB4C8BxD4C9BlD4CgC3D4CjC3D4CnC3D4CvC3D4CxC3D4CzCb4C0CvC4ChDxD4CjD3B4CkD3B4ClD3B4CnD3B4CvD3B4CxD3B4C-DjC4CzG3D4C2G3D4ChHxD4CpH3B4CzH3B4C2H3B5CmB7D5CrBzD5CsB5E5CtBzD5CuB5E5C0BnE5C6B7D5C7B7D5C8BrG5C9B_F5CgC9C5ChChF5CjC9C5CnC9C5CqCjC5CvC9C5CxC9C5C0CK5ChDjH5CjD1H5CkD1H5ClD1H5CnD1H5CpDjB5CtDtC5CuDtC5CvD1H5CwDtC5CxD1H5CyDtC5CzDnE5C1DvC5C-DzD5ChGhF5CzG9C5C2G9C5ChHjH5CpH1H5CtHtC5CzH1H5C2H1H5C6HvC5C8HvC6CrBlC6CtBlC6C8B7D6CgCjC6CjCjC6CnCjC6CvCjC6CxCjC6C-DlC6CzGjC6C2GjC7CiCyB7CkCyB7ClCyB7CmCyB7CoCyB7CpCyB7CrCyB7CsCyB7CtCyB7CuCyB7CwCyB7CyCyB7CiDyB7CjDF7CkDF7ClDF7CnDF7CoDyB7CqDO7CrDyB7CsDyB7CtDyB7CuDyB7CvDF7CwDyB7CxDF7CyDyB7C8DyB7CpGyB7CtGyB7CpHF7CzHF7C2HF8CiB9E8CkBpB8CnB9E8CqBpG8CrBjC8CtBjC8CvBQ8CxBvD8C8BrD8C9BlD8C_B7D8CgC5C8ChCe8CjC5C8CnC5C8CvC5C8CxC5C8CzCpB8C0CvC8C1CnB8C2ChD8C3CzD8C5ChF8C8ChD8C-CpG8CjD_B8CkD_B8ClD_B8CmDZ8CnD_B8CvD_B8CxD_B8CzDf8C0D7B8C2DlD8C3DnE8C5DlD8C-DjC8ChGe8CzG5C8C2G5C8C6GnB8C8GnB8CpH_B8CzH_B8C2H_B-CmBjC-CsBvI-CuBvI-C0B5C-CgCnB-ChCpG-CjCnB-CnCnB-CqC_F-CvCnB-CxCnB-C_CnE-ChGpG-CzGnB-C2GnB_CqBnE_CwB5C_CxB3G_CzB5C_C0BxD_C1B5C_C2B5C_C4B5C_C5B5C_CgCvC_CiCkC_CjCvC_CkCkC_ClCkC_CmCkC_CnCvC_CoCkC_CpCkC_CrCkC_CsCkC_CtCkC_CuCkC_CvCvC_CwCkC_CxCvC_CyCkC_C0CxD_C1CvC_C2C9E_C8C9E_C-CnE_CiDkC_CoDkC_CpDQ_CqDgG_CrDkC_CsDkC_CtDkC_CuDkC_CwDkC_CyDkC_C2D9E_C5D9E_C8DkC_CpGkC_CtGkC_CzGvC_C2GvC_C6GvC_C8GvC_CtHQhDiB7BhDnB7BhDxBvChD0CvEhD2ClDhD3ClDhD5CzGhD8ClDhD2DlBhD5DlBiDiBrBiDnBrBiDpBbiDxBjCiDhCjCiD0C7EiD2ChEiD3ChDiD4C3BiD5C5HiD8ChEiD9CbiDhDUiD2DhBiD3DXiD4DlBiD5DhBiD6DrBiD9DbiDhGjCiDhHUjDiBrBjDnBrBjDpBbjDxBjCjDhCjCjD0C7EjD2ChEjD3ChDjD4C3BjD5C5HjD8ChEjD9CbjDhDUjD2DhBjD3DXjD4DlBjD5DhBjD6DrBjD9DbjDhGjCjDhHUkDpByBkD9CyBkD_CyBkD0DekD2DYkD5DYkD9DyBlDiBrBlDnBrBlDpBblDxBjClDhCjClD0C7ElD2ChElD3ChDlD4C3BlD5C5HlD8ChElD9CblDhDUlD2DhBlD3DXlD4DlBlD5DhBlD6DrBlD9DblDhGjClDhHUmDrBjBmDsBxDmDtBjBmDuBxDmDvBNmD0B7DmDhCjCmDqC7DmD_CbmDhDpBmDjDjBmDkDjBmDlDjBmDmD1CmDnDjBmDpDYmDqDOmDvDjBmDxDjBmDzDfmD0DzCmD3DsBmD-DjBmDhGjCmDhHpBmDpHjBmDtHYmDzHjBmD2HjBnD0ClDnDqDaoDiB7BoDnB7BoDxBvCoD0CvEoD2ClDoD3ClDoD5CzGoD8ClDoD2DlBoD5DlBrDrB7DrDtB7DrD0B5CrD8BpFrD0CxDrDjDrBrDkDrBrDlDrBrDnDrBrDvDrBrDxDrBrD2DWrD5DWrD-D7DrDpHrBrDzHrBrD2HrBsDpByBsD9CyBsD_CyBsD0DesD2DYsD5DYsD9DyBtDiB7BtDnB7BtDxBvCtD0CvEtD2ClDtD3ClDtD5CzGtD8ClDtD2DlBtD5DlBuDiB7BuDnB7BuDxBvCuD0CvEuD2ClDuD3ClDuD5CzGuD8ClDuD2DlBuD5DlBvDiBrBvDnBrBvDpBbvDxBjCvDhCjCvD0C7EvD2ChEvD3ChDvD4C3BvD5C5HvD8ChEvD9CbvDhDUvD2DhBvD3DXvD4DlBvD5DhBvD6DrBvD9DbvDhGjCvDhHUwDiBrBwDnBrBwDpBbwDxBjCwDhCjCwD0C7EwD2ChEwD3ChDwD4C3BwD5C5HwD8ChEwD9CbwDhDUwD2DhBwD3DXwD4DlBwD5DhBwD6DrBwD9DbwDhGjCwDhHUxD0ClDxDqDayDrBlCyDsB7DyDtBlCyDuB7DyDvB7ByD8BvCyDhCvCyDiCgByDkCgByDlCgByDmCgByDoCgByDpCgByDqCxDyDrCgByDsCgByDtCgByDuCgByDwCgByDyCgByD0CxDyD6CjCyDhDnByDiDgByDjD3ByDkD3ByDlD3ByDmDqByDnD3ByDoDgByDqDeyDrDgByDsDgByDtDIyDuDIyDvD3ByDwDIyDxD3ByDyDIyD0DqByD2DgByD3DQyD4DgByD5DgByD8DgByD-DlCyDhGvCyDpGgByDtGgByDhHnByDpH3ByDzH3ByD2H3BzDiBVzDnBVzD0CzEzD2C5CzD3CjCzD5CzEzD8C5C0DrBf0DtBf0D0BF0D8B3B0DiCI0DkCI0DlCI0DmCI0DoCI0DpCI0DrCI0DsCI0DtCI0DuCI0DwCI0DyCI0D0CjC0D5CH0DhDK0DiDI0DjDT0DkDT0DlDT0DmDnC0DnDT0DoDI0DqDM0DrDI0DsDI0DvDT0DxDT0DzDL0D0Dd0D2DuB0D3DsB0D5DuB0D8DI0D-Df0DpGI0DtGI0DhHK0DpHT0DzHT0D2HT1DrBlC1DtBlC1DvBjC1D8BvC1D0ClD1D5CxD1D_CjC1D-DlC2DrBvC2DsBpC2DtBvC2DuBpC2DvBxD2D8BjC2D9BvC2DhCnE2DqC7D2D0CjC2D5CjC2D_C9E2DhDX2DjDhB2DkDhB2DlDhB2DmDe2DnDhB2DvDhB2DxDhB2D0DmB2D-DvC2DhGnE2DhHX2DpHhB2DzHhB2D2HhB3DmBjC3DsBzE3DuBzE3DhCnE3DqCxD3D0ClD3D6CjC3DhDH3DjDX3DkDX3DlDX3DnDX3DvDX3DxDX3DhGnE3DhHH3DpHX3DzHX3D2HX4DrBrB4DtBrB4D9BjC4D0ClB4DhDF4DjDlB4DkDlB4DlDlB4DmDY4DnDlB4DvDlB4DxDlB4D0DY4D-DrB4DhHF4DpHlB4DzHlB4D2HlB5DrBvC5DsBpC5DtBvC5DuBpC5DvBxD5D8BjC5D9BvC5DhCnE5DqC7D5D0CjC5D5CjC5D_C9E5DhDX5DjDhB5DkDhB5DlDhB5DmDe5DnDhB5DvDhB5DxDhB5D0DmB5D-DvC5DhGnE5DhHX5DpHhB5DzHhB5D2HhB6D0CjC6DjDrB6DkDrB6DlDrB6DnDrB6DvDrB6DxDrB6DpHrB6DzHrB6D2HrB7DiCyB7DkCyB7DlCyB7DmCyB7DoCyB7DpCyB7DrCyB7DsCyB7DtCyB7DuCyB7DwCyB7DyCyB7DiDyB7DjDF7DkDF7DlDF7DnDF7DoDyB7DqDO7DrDyB7DsDyB7DtDyB7DuDyB7DvDF7DwDyB7DxDF7DyDyB7D8DyB7DpGyB7DtGyB7DpHF7DzHF7D2HF8DpByB8D9CyB8D_CyB8D0De8D2DY8D5DY8D9DyB-DyBhB-DzBF-D3B9B-DhCjC-DqC5C-D0C7E-D2CzC-D3CX-D4CzC-D5CzD-D8CzC-D4DrB-DhGjChGiB9EhGkBpBhGnB9EhGqBpGhGrBjChGtBjChGvBQhGxBvDhG8BrDhG9BlDhG_B7DhGgC5ChGhCehGjC5ChGnC5ChGvC5ChGxC5ChGzCpBhG0CzFhG1CnBhG2ClFhG3C7EhG5ChFhG8ClFhG-CpGhGjD_BhGkD_BhGlD_BhGmDZhGnD_BhGvD_BhGxD_BhGzDfhG0D7BhG2DnEhG3DnEhG5DnEhG-DjChGhGehGzG5ChG2G5ChG6GnBhG8GnBhGpH_BhGzH_BhG2H_BtGpByBtG9CyBtG_CyBtG0DetG2DYtG5DYtG9DyBzGsB3CzGuB3CzGvBvCzGhC5CzG0ChCzG2CzCzG3ClCzG4C3DzG5C9CzG8CzCzG_CvCzGhG5C2GsB3C2GuB3C2GvBvC2GhC5C2G0ChC2G2CzC2G3ClC2G4C3D2G5C9C2G8CzC2G_CvC2GhG5C6GsBjC6GuBjC6GvBxD6GhCnB6G_ClD6GhGnB8GsBjC8GuBjC8GvBxD8GhCnB8G_ClD8GhGnBhHiB7BhHnB7BhHxBvChH0CvEhH2ClDhH3ClDhH5CzGhH8ClDhH2DlBhH5DlBpHiBrBpHnBrBpHpBbpHxBjCpHhCjCpH0C7EpH2ChEpH3ChDpH4C3BpH5C5HpH8ChEpH9CbpHhDUpH2DhBpH3DXpH4DlBpH5DhBpH6DrBpH9DbpHhGjCpHhHUzHiBrBzHnBrBzHpBbzHxBjCzHhCjCzH0C7EzH2ChEzH3ChDzH4C3BzH5C5HzH8ChEzH9CbzHhDUzH2DhBzH3DXzH4DlBzH5DhBzH6DrBzH9DbzHhGjCzHhHU2HiBrB2HnBrB2HpBb2HxBjC2HhCjC2H0ClD2H2ChE2H3ChD2H4C3B2H5C5H2H8ChE2H9Cb2HhDU2H2DhB2H3DX2H4DlB2H5DhB2H6DrB2H9Db2HhGjC2HhHU6HrBlC6HtBlC6HvBjC6H8BvC6H0ClD6H5CxD6H_CjC6H-DlC8HrBlC8HtBlC8HvBjC8H8BvC8H0ClD8H5CxD8H_CjC8H-DlCtN_KzMsM2JzJjMhMpJzKpehP4WiR","d8":"uN2XEOZA1ewtBxfAlfvtBraArL6SmDsF-F-K7CgGlGA-C_F-F9KjDrFzL5SE7DsIBiJxxBABhJ2XFAAAoFqJ6M2XFAAAnF0L6M2XFAAAhEweA8WCmBhvBVqMA6TuFuLwKBuHAyHwLuK8TwFtMAwIAsOtC8KzE4GtGhB_D3XAS4B6C0CqE8B6FgBvDAuGAiJjD6E9FBlEAlE4E7FoJjDxGAwDA4FgBsE8BgD0CV2B5XAa3DyGrG2K1EqOxC8WFEAAuCqQ6M8WFEAAtF4J6M8WFEAAmF4J6M8WFEAApF8N6MnWEWloBAvYAB6JtXA8HAkK4CgF4FBsEAwEiF2FqK4C7HArXAB8J5YAgOAwUxFoLnKB_GA9GiLlKuUxFE_YwtBBvtBvXABwtBnWFJAAtFsE6MgYFJwDA6CdAvTCM1FABwtBhkCAB9JvsBAB9HlpBABxJjpBABlIxsBAB7JvTFMAAoFuF6MvTFMAAtFoG6MvTFMAApFsK6MvTFMAAnF4H6MmXEQpyB3MBgJoBAkEBtCAgDA0CoBBqBB6ExXABtFAvFmMxFrMA2DAuGEczuB6MBwtBxYA9XpT4BpBsEhE8E1ElCpCzCvCGsCOkGG4FB4BBmS1XABvtBvYAjW4RiC4BmFyE6F0FnDkDlEWQnDQjGE9EBtBB3RvTFMAAwFqUAmXCoBxvBVqNA6T4F-KwKBkHAwH0LwK8TwFtMAkIAoOpCgLpE8G7FZzD_XASsByCmCiEwBqFavDAyGAqJjD6E7FBlEAnE8E7FwJjD5GA0FAgI8BkEoDBmC9EHnWABwIpoBABpGA7FqK5IyS3EmXFTAAoF-I6MmXFTAAmF2J6MmXFTAApF6N6M6WCM1FABwtBxXABrRhhBABsRxXABvtBvXABmS_gBABlSrZEE1iDsmBB3F7_CAB4FM1HrmBBwtBxXABrR9gBABsR1XABvtBzXABmS7gBABlS6WFXAAmFoJ6M2ICEldwtBBvtBvXABwtB8aFaAAhBsRA2IFaAAoFzF6M2IFaAApFX6M2IFaAAnFrD6M2IFaAAwF9BA2IFaAA0E5G6MnSCS5iBViPA2Q4HBmHBqDpWABtDAvC8EzCxEAsEA8E0CBwCBsfxXABvfAhH-QzHnSFhBAAmFmO6M1WGKhXyHBuNgDkC8FiEoGiEtDmCpTiMxbAjmBjXjCEHrqBvWBwtBxXABvKD1MFzFB1QExhBAnX8SpO6IlkB1b5RCG1FABwtBxXABzjBpnBAB7J5RFkBAAuC0B6M5RFkBAA2CkRA-RFkBGApF4N_OoTFkB8CAwEJnBmXCc1FABwtBxYA9XpT4BpBsEhE8E1ElCpCzCvCGsCOkGG4FB4BBmS1XABvtBvYAjW4RiC4BmFyE6F0FnDkDlEWQnDQjGE9EBtBB3RmXFpBAAuCmQ6MmXFpBAAtF2J6MwXEQhvBVmMA6TwFyLuKBuHAwH0LwK8TwFpMAsMA8TvF0LvKBvHAtHyLvK6TtFQrMmKsGA8IkD4E8FBmEAoE2E8F6IkDrGAiGA-IjD6E7FBnEAlE8E7FgJjDwXFsBAAoFmJ6MwXFsBAAtDoJ6MwXFsBAAnFuL6M2UEY1FABwtBlmBA0KAsP5DwI9GB5EA1E2I5G-PzD_KAvWABmJpVAoEAkGuBoD0CB8BA8BmD0CiGuBnEAjMAB7jBE9aAvU2UtYAhV1U2UFwBAAuCyN6M2UFwBAAtFgH6MhVCzBxqBViMAmR0DiJiHBmFtWAEhCkE7CkHvB9EAoEAsGkBwDgCBqBAmBiD4ByGsBnFQnJe6MqB2NyGBiFAoEoJuGoQ0D9KAgLAkQzD4I1GJzE7VAKyCqH-CnGA2DA6FjBmD7BBnBAnBgDzBkGnB5EP1HX0HXgLpCgHnDwDnEB1CAzE-IvG6QtDhVFzBAAuCgO6MhVFzBAAtFwH6MhVFzBAAvFqIAhVFzBAAmFwH6MyUCI5CyjBB-J1sCAB9JvaABxjBvXAByjByUF4BAA5C6EhCyUF4BAAtFgH6MlWCWpsBVyLAqRmE2JyHBiFBsdlXABtcAnCgEtDgHhC1EA4EAgHgCgEwDBoCBuclXABrdAhF2JxHqRlElWF7BAAoF6H6MlWF7BAAtD8H6MlWF7BAAnFiK6MlWF7BAAiEoNAlWF7BAAsFwJAlWF7BAA0E0G6MsgBCmBhZAnYwtB1ZAlI9SsBlDsCzGoC1GlBlDjFAoBmDsC2G0C0GxBmD9I-SpXA9I9SwBlD0CzGsC1GtBlDnFAkBmDoC2GsC0GtBmDlI-S1ZAjYvtBjaA3KwVuBgD2C4H_B8ExGAiC7EyC3HvB_C3KvVsgBFiCAAmF6S6M5WCQxiBAB-P3hBydlbA5NlN4B3BkDtD1B7B3DAwB8BgDuD1B4BhNmNhbA_gBxdB9P5WFkCAAmFoJ6M5WFkCAAqFwD6MwUCY9DABsItjByVgEuC0I6ExEsCxC7DmGBuMBnGAndAB-JppCABtI3iBtViEvCyI5EvEtCvC-DsGC4MApGAtdAB7JwUFnCAAuCwN6MwUFnCAAtFgH6MwUFnCAApFiL6MuMCR5KABujBA0DkF0EwKoC9HAgEAwHF1BBXxIeC-DCvBAyDA-CxBB1BB_hBjSEoBtZRuGA6JkC2FoEBoDA4C8D4D8GuCkJoBlFG4FG8GUkDiBBeBGAc-BoByDYzCAyCA-DZmCtBLf7UGYwDsH8EoN2CxJAkHAkLxB4H9CkEjEB1CB_VjWAByEHA-B5BuFnC-GhBS5CoHkDAsFmBoDoCByBB4CaDmCL2CJ-CJ3BD2CF-DdiCtBBdAdgCrBwDVjSFsCAAoF0DAACExFykBlL8J9UA3Q7JjSFsCAAnF8FAjSFsCAAjE6QAlSCmBplBVmKAqPoEqI2HBiFAiFsI2HsPoEpKAgHAsL9B0IzD8E7ENhDzVJGkByB6ByCqBuDYjCAyDAiF_B2CzDBxCAxC4CzDkF_B1DAkCAwDY0CqB0B8BJmB1VJChD6E9EuI1D2L9BlSFxCAAuC0LAlSFxCAAtFkFAlSFxCAAmFkFAlSFxCAApFmJAuHCEtHikBB6L9PAnD5LrJCLhJkkBBsEAyCkCgEgE6C5Cc5KnCqBhBuDtEB7CB_DjPCEpFyTBsG9xBABrG4PCEhDiTBsHh5BABrHsOCEhDiTBsHxzBABrHvTEXhfVmIAuMkE-G0HBqFAmFkH0HwMkE9HAsEA8GnBsFrC9B1BFABwR5WABvtBzWABkFDAuB5BqFzCiHrBQxCgJ0DAwFgCkD0DBuCAuCiDyDuFgCzDAyDAmF9ByCzDBtCAvC0CzDoF9B8XF7CAA2CikBAvTF7CAA4CuMiQzICE5FAB0gB9WABzgBnSCoBllBViKAmPoEuI2HBiFAgFwI2HgPqE9JAsHAoMrC8IvE4EjGB3DB_Cv7BAByGhxBAvKpBAgC2C4CmFwB3DAyDAmFvB6C3CB9BB9EAjCkD9CwFvBhEA4CAwEYkDsBZgBpUJmBnD-I7EyN3CnSF_CAAoF-DAnSF_CAAtF4EAnSF_CAApF6IAnSF_CAAnFmGApTEQ5kB3MB8I4BAwCA9BAgDA4CoBBsBBoB5WAB7BAvF2LxFrMAyDA2EEXnKyeB3R7WAB0gBpWAF1IzCA8CkEkLoFxJAkHAgKjDoF1FB7DBzU3WABmSA0CmF8CzEAiDAyEpBqCzCnSF_CAAkEiRAwTEmBpmBnNiKAqN4CuH2EfiDpVMQb4CrBwEXhDA0FA4FgDBiDBkFLAyB5BmFtCiHlBnEAmIAuMgE-GqHB-EAiFkHwHwMkE9HAsEAgHpBwFtC5B1BFAB4E1WAB5eAlFiI1GmPlDQ7KqW4DAsF8BkDwDBsCAsCiDuDqF-B3DAyDAmF7ByCvDBrCAtC0CvDoF5BwTFmDAAoFyEAwTFmDAAmFqFAwTFmDAApFuJApTCX1c4RB3R7WABwtB5WABxV_CA8CkEkLoFxJAkHAgKjDoF1FB7DBzU3WABmSA0CmF8CzEAiDAyEpBqCzCpTFqDAA4C5DiQpTFqDAAmFhF6M1QEE5UykBnPAlI8JhTAElL7JzPAtM8J5UAzIF-CAAoF3FAmRJ-CAApFdAlFmRApFqQAzIF-CAAnFvDAzIH-CAAwFnCApFdAzIF-CAA0E9GAzIFlFAAmF9EAnSGHpagIBuN1CAhSmLhaA_b_QjGAE_gBzPBwtB9WABvtBEhTAzQkN5OgI9bjV-SGE1c0gBBzgB7WAB0gBG9mCAvd5U3VA3B0I5KA5PmMEjBzgB3OuMhT8ElXpRzICE1cwtBBvtB7WABwtBzIF2DAAuCyB6MgNF2DAA2CoOAhPF2DAAnEiOqRzKDrCvCAzIF2DAAxFjBApTCX1c4RB3R7WAB0gBpWAF1IzCA8CkEkLoFxJAkHAgKjDoF1FB7DBzU3WABmSA0CmF8CzEAiDAyEpBqCzCpTF8DAAuCmMApTF8DAAtF2FA9SEQ9lBVqKAyPmEyI0HBmFAkF0I0H0PoEtKAsKAwPnE0IzHBjFAlFyIzHuPlEQrK8IsDAkF8BgD0DB0CA0C-C0DiF8BrDAqDAmF7B-CzDBzCAzCgDzDoF7B9SF_DAAoFyEAtICUpV5M-IAyKsDBmDAkCkEoDlDuBlYR2EnB6D_BBjBAdsCfpCAgBA4BCdChBpGqCDqHFlOCd9W5M-IA-JuDBkDAqCkFkDsImCgKgCgKkCsIiDkFsEBmD1FAA9DuErFiHxD-HrCiH9BuE9BBrBAdoCftCAcA4BChBCdpGmCDyGFjJCUlW5M-IA-JuDBkDAiCoEkD1DyBhWP2EnB6D_BBjBAdsCfpCAgBA4BCdChBnGqCFuGF7JCYxV5MiJA-JuDBiDAiBgB4B8B0B0C0B1Bc5ZyJarC6DpEmEzD6ChDBlBAdoCftCAcA8BCdChBpGqCDmGF9SF_DAAtD2EA9SF_DAAnF6GA7ICM5RTiFA-GwDByCAwCgHwDlFAgFAgHvDBvCAxC-GvD6MCU5FAB0gBlWAB7FJA4BoD4H4CpGA4BA8CBtBABrJmBEiFAnCA2DA2FzBiDlDBlCBtQ6MFoEAAuC-GA6MFoEAAtFOAsRCsBpjBXmJA-N2CuIgFXsDlWMU1BoFhCxEA8DAwEqBBkBAgB2DmB7DK7LiB2JaiK8EB-DAqDkH4EwN0CtJAoJAwNzC0H7ENrD3UJCwBmFiC7DA2DAqErBBhBAdsDnBpDJtNlBoKb0JpEB1DArD6HjFmO7CsRFrEAAuCuKAsRFrEAAtF8DAsRFrEAAvF2EAsRFrEAAmF8DA9NCEBgLBwJ13BiQBtJyMEEtvB0gBBzIjuBAB0IQtK2I5WABjeAtBsCjBpDA0BA0ECdAZzIiCBiHD3DA-LAmL0EB-EyMGEtvB8UBrGjuBABsGEluB4LBzIjuBAB0IQtK2I5WABjeAtBsCjBpDA0BA0ECdAZzIiCBiHD3DA-LAmL0EB-EuPFxEAA2CwRQACYhoB8kBqDA2EiBuDsB-CiB3BA-BAmC1BDxBvLAEyEkIyEpGAoDA4EhB0DpBgDhB1BAsCAkC2BByBxLACtEqI3EpTCXlcTiHA-JiDmF2FB-DByU9WABlSAzCkF7C5EAkDAwEqBwC2CB-BB4R5WABzgBnWAD4I1CA6ClEiLlFpTF1EAAoF-EApTF1EAAtDiFApTF1EAAnFmHAmXFTAAuFiPAwTFmDAA3C0KA1WFjBAAuFmOAnSF0DAAuFuKA5RFkBAAuF-JAzIF2DAAuFOAmXFpBAAuFkPApTF8DAAuFkLA2UFwBAAuF6MA6MFoEAAuFQAyMFxEAAvF-CAyUF4BAAvF6HAzICN9F0gB5WABjiBA5D6F_EqLtCnIA7HAB2IhEAwDAkD0BB8BACJpT2kB_QABCpQ2J9QA5Q1JBBjRA_HgFACEpqBssBB3GnkBAB4GACQ1cokBuGAuK0CiGyEB4C5MAA7B8FvCxEA0EA4FwCB8B9MAA3CiGxEuKzCACM9SwjBmFA6GmDBsCAuC8GkDpFAoFAgHjDBtCArC-GlDAEM10B4jB6EAuGiDBqCAqCwGiD9EA8EAwGhDBpCApCuGhDM_gBA-EAqGiDBqCAqCwGiD9EA8EAwGhDBpCApCuGhDAEQtZkjByEAqH-BiEsDBmCAkCkEsDsH-B1EA0EAoH9BoErDBjCAlCmErDmH9BMzEsE0CAwD6BBqBAqBuD4BzCAyCAuD3BBpBApBwD5BAEQtZ6vB2EAqH8B-DqDBkCAmCgEoDsH-B5EA4EAoH9BkEnDBlCAjCiEpDmH7BM3EqE0CAsD2BBqBAqBmD2B3CA2CAqD1BBpBApBsD1BACJpTuuB5H_EhIgFlRABB3Q1J7QAnQ2JBCACENpO5F2K1UA3K1KACUhR3MBiExHAwCAwCcBaAcuCcvCArFAxCwGlIABnBHtC0FCoG5CBnCAzCyH1CrHAACUlW5M-IA-JuDBkDAiCsEwD1D0B9Vd2EnB6D_BBjBAdsCfpCAgBA4BCdChBpGqCDuGF2JCEBuNBqI5mBmLBpIpTF1EAAwFkTApTF1EAArF0GApTF1EAA0E4DA-aCkB9TA3T0gB9XAxE5J0BxDkD7HxB_D7CA4BgE0D8H5ByDhF6J9TA9E5J4BxD0D7H5B_D3CAsBgEgD8HxByDtE6JtYA7TzgBrXA_G2La2B6B4D2B-Df6B5DAa5B6B9D2B5DjBzB7G1L-aF1FAAmFsNAvSCbxHxMlB0IhIBwCDoDQ8BuBNmBRgB7Y0gB5XAhJzO8BnDoDvG1BrD_FA0BsDsDwGhCoDtJ0OxXA3b1kBiC_CiG7D2I7BjGA6DA6HEvSF3FAAmFoEAvRCMpGABkHhe2QBC7dAB4Ix4BABzH7clQBD1dAB1IvRF5FAAuCsKAvRF5FAAtF8DAvRF5FAApF-HA2XEOZA1ewtBxfAlfvtBraArL6SmDsF-F-K7CgGlGA-C_F-F9KjDrFzL5SE7DsIBiJxxBABhJ2gBEQZAlkBwtB55CAB9JvsBAB_HhpBABxJ_oBABjItsBAB7J_iCABikB3GArbhkBE_CmJByIptBABxI2XF9FAA9H0Q6M2XF9FAA9MkK6M2XF9FAAgNsE6M2XF9FAA7JoJ6M2XF9FAAiNgLA2XF9FAAuMkI6MsUGU1FABwtB1mBAoKAgO9CkHjFBtDAxCmElE2H3CnFRBD4FDoJ5CwF5EBlDA3DqH5FmOpD_JAKzSiJlOA0FAoGyCBqCAyB2CoCmFmB3DAnOAKBoI5MAoDA4EkB0CiCBuBAkC2FwC3EA7MA8WCmBhvBVqMA6TuFuLwKBuHAyHwLuK8TwFtMAwIAsOtC8KzE4GtGhB_D3XAS4B6C0CqE8B6FgBvDAuGAiJjD6E9FBlEAlE4E7FoJjDxGAwDA4FgBsE8BgD0CV2B5XAa3DyGrG2K1EqOxC8WFmGAAjNsKEnWEWloBAvYAB6JtXA8HAkK4CgF4FBsEAwEiF2FqK4C7HArXAB8J5YAgOAwUxFoLnKB_GA9GiLlKuUxFE_YwtBBvtBvXABwtBvTCM1FABwtBhkCAB9JvsBAB9HlpBABxJjpBABlIxsBAB7JvTFpGAA9H6M6MvTFpGAA9MoG6MvTFpGAAgNS6MvTFpGAA7JuF6MgYFoGwDA6IdArVGE1jCgevEhFj8BA5DiFEh0BvJjFlFzyBA5DmFgB9oC4VrI_IqBKqEoBmGiB_DAuFA2HzCiE5FB5EA5EkE5F4HvCxFAgEAkGiBsEoBlBMxI_I-E7BiM9B_GA6LAqSuFqKuKBsHAuHsKwKsSwF9LAoHAkM9B0SCK1FABwtBhiCAB9JvqBABpJ1nBABvJznBAB3QmXCoBxvBVqNA6T4F-KwKBkHAwH0LwK8TwFtMAkIAoOpCgLpE8G7FZzD_XASsByCmCiEwBqFavDAyGAqJjD6E7FBlEAnE8E7FwJjD5GA0FAgI8BkEoDBmC9EHnWABwIpoBABpGA7FqK5IyS3E6WCM1FABwtBxXABrRhhBABsRxXABvtBvXABmS_gBABlS2ICEldwtBBvtBvXABwtB2IFzGAA9H2B6M2IFzGAA9M7E6M2IFzGAAgNxK6M2IFzGAA7J1F6MnSCS5iBViPA2Q4HBmHBqDpWABtDAvC8EzCxEAsEA8E0CBwCBsfxXABvfAhH-QzH1WGKhXyHBuNgDkC8FiEoGiEtDmCpTiMxbAjmBjXjCEHrqBvWBwtBxXABvKD1MFzFB1QExhBAnX8SpO6IlkB1b5RCG1FABwtBxXABzjBpnBAB7J8cCuB1FABwtBxjBA9JhQgB3B4CjF4C1FsClFZ5BzFAY6BsCmF4C2F4CkFhB4B5JiQxjBABvtBnXAB0SAyBI4EM2FM6FBwCtCAqBzC6C5F-CxFyC3EfxB3LzSjTA_L0SeyB2C2E-C0F-C6FrB0C9CAAvCI5FM1FI3EBxBBzSmXCc1FABwtBxYA9XpT4BpBsEhE8E1ElCpCzCvCGsCOkGG4FB4BBmS1XABvtBvYAjW4RiC4BmFyE6F0FnDkDlEWQnDQjGE9EBtBB3RmXF8GAAuM2H6MwXEQhvBVmMA6TwFyLuKBuHAwH0LwK8TwFpMAsMA8TvF0LvKBvHAtHyLvK6TtFQrMmKsGA8IkD4E8FBmEAoE2E8F6IkDrGAiGA-IjD6E7FBnEAlE8E7FgJjD3gBEW5wBA-NAqUyFiLmKB-GAgHoLmKwU0F9NA5XAB7JrWA2HAuK3CiF1FBvEArEgF3FoK3C1HAxWAB5JMzNABwtBlkCAB9JvsBAB9HhpBABxJ_oBABlItsBAB7JwXF-GAA9HwQ6MwXF-GAA9M-J6MwXF-GAAgNoE6MwXF-GAA7JkJ6MwXF-GAA3HwDAwXF-GAAuMgI6MmUCY1FABwtBhmBA0KAwP7DsIhHB3EA5EuI_GyP7DzKAjYAB0J9VAoEAkGwBoD2CB8BA6BmD2CiGwBnEA_LAB5jBzXGIxmByQtSAtHzE1KhGxPrJrUArKsGzH6EQ_ErImMA6TwFyLuKBuHAwH0LwK8TwFpMAsMA8TvF0LvKBvHAtHyLvK6TtFQrMmKsGA8IkD4E8FBmEAoE2E8F6IkDrGAiGA-IjD6E7FBnEAlE8E7FgJjD2UEY1FABwtBlmBA0KAsP5DwI9GB5EA1E2I5G-PzD_KAvWABmJpVAoEAkGuBoD0CB8BA8BmD0CiGuBnEAjMAB7jBE9aAvU2UtYAhV1UhVCzBxqBViMAmR0DiJiHBmFtWAEhCkE7CkHvB9EAoEAsGkBwDgCBqBAmBiD4ByGsBnFQnJe6MqB2NyGBiFAoEoJuGoQ0D9KAgLAkQzD4I1GJzE7VAKyCqH-CnGA2DA6FjBmD7BBnBAnBgDzBkGnB5EP1HX0HXgLpCgHnDwDnEB1CAzE-IvG6QtDyUCI5CyjBB-J1sCAB9JvaABxjBvXAByjBkVEE1FwtBlXABvtBjXAW5K0lB1XA0LAgQ1DoItGBjEAnEmItG-PxDzLAzXABwI1XAkFCgG0B4CyCBsBAsB2C0C-F4BjFAzXAlWCWpsBVyLAqRmE2JyHBiFBsdlXABtcAnCgEtDgHhC1EA4EAgHgCgEwDBoCBuclXABrdAhF2JxHqRlElWFsHAA9HkP6MlWFsHAA9M0I6MlWFsHAAgN8C6MlWFsHAA7J4H6MsXCO1fA7ewtBhaA1L5SoDpFgGjLlD5FvGA8C6F4FkLlDqFlL6S1ZA_dvtBsgBCmBhZAnYwtB1ZAlI9SsBlDsCzGoC1GlBlDjFAoBmDsC2G0C0GxBmD9I-SpXA9I9SwBlD0CzGsC1GtBlDnFAkBmDoC2GsC0GtBmDlI-S1ZAjYvtBjaA3KwVuBgD2C4H_B8ExGAiC7EyC3HvB_C3KvVjXCgBZA5mBwbB5InjB6a5aAhItGkCzBwDnDwDjD1BvB3GA8BwBwDkD4DoDhC0BlIuGlaAriBjaBoI1lBzbvbAzKoIyBsB-CuC2CqCzBoBpDAqBnB6CpC-CtC3BrBnLnI5WCQxiBAB-P3hBydlbA5NlN4B3BkDtD1B7B3DAwB8BgDuD1B4BhNmNhbA_gBxdB9P5WF0HAA9H4P6MwUCY9DABsItjByVgEuC0I6ExEsCxC7DmGBuMBnGAndAB-JppCABtI3iBtViEvCyI5EvEtCvC-DsGC4MApGAtdAB7J-TCEtHxCrL6E5sC4tBpL5E9SCEtKvBvGgDx9B2gBxGhDjSEoBtZRuGA6JkC2FoEBoDA4C8D4D8GuCkJoBlFG4FG8GUkDiBBeBGAc-BoByDYzCAyCA-DZmCtBLf7UGYwDsH8EoN2CxJAkHAkLxB4H9CkEjEB1CB_VjWAByEHA-B5BuFnC-GhBS5CoHkDAsFmBoDoCByBB4CaDmCL2CJ-CJ3BD2CF-DdiCtBBdAdgCrBwDVjSF5HAA9H-KAjSF5HAA9MuEA3KD9HAAACExFykBlL8J9UA3Q7JjSF5HAAgNpBAgcC1CxbRuHA6KkC6FqEBmDAgDoFoE4JyCkNoB9HA15BA_IpBEgC6C4CiFwB7DAyDAmFvB2C3CB9BB9EAjCgD9C0FvB9DA8CAwEYkDsBZgBtUBmBnD6IhF2N5CvIA2FA-J2BuH-CjCgCBkVgD-BkH6CgJwB1FAwHAkMrC8IvE8EjGB3DB_C7oCAyDAiFfyC3BBhBAvBoExBxDAkDAoFmBoDoCByBB4KAciCoByDYzCAyCA-DZmCtBLf7UGUiDkHgFgNgDlJAkIAkL3C0FhFFrDHhO_DA6BzCqGpD6H9BuIXjSF5HAA7J0DAjVChCtiBXyJA-NwDuH6FBwDAyC4DgEoHsDhF0B9TqGkCUsCuBkBuBBUAmByD6BvDAmCAmDZ2BxBBfArB4C3CoFlDxD_B5rBrYjXAvkB2TmD4ByGqEyEiFBgDAuD0GyF0LqD9HAwHA8KhDgGjFBjDAjC6C5DqFpD7DtB3SzGuCduDjCBzBArB4ChC8EjBpDA0EAkJoCwHiE0EuFBoDtSAA7DqDhH6G7FzF_BnGxBmF5BuM5BjSF5HAAhNqFApdCc1pD4WjvBxX_uByX5L-F9R7I4CpB0FnDoFlDtCrB7FRKqBSwDO6DB2BBiZxRABhZA1BO5DWvDHpB3FS4BiB8DqCoEwCkEqC9Be9R8IpdCcxL2WlvByXhvBxX7L9F7R8IyCsByFmDmFoDvCqBhGUIpBUxDQ5DB1BB_YrRABgZA2BQ6DUyDJqB9FT6Bf6DrCiEtCiEpC_Bf3R7IjPEE1cioBlDABvCjDAI3Z3MhT6T1QAhT5TjQAzLyNdAzLxNkVCcpI4LGuEsEsGkJwD5GAgEA4HzB5ElCoCdsDnBtCA4CAgEsCH0C9QAMrEyEtGmJvDrGAqEA6H6BzE-BuCkB6CkBnCA6CA6DrCJzCmSCSxd8TxBiIrNxE7G6F1OuDzOwD9G8FtNxEvBiIxNAnBhItNyE5G7FvOvDxOtD3G5FrNyEpBhIogBEqC1hC3NqOA-WkEqQ4HyIgLB6GA6GwIgLoQ-HgXoEtOA8NAoW9D4PpHwIlKBpGApE6D3GuH1E2KtC3GA2EAiHoBmEmCTuBDAuB9BuJ5CvHA2IA6MgEiHmHB4EAiF8HgH8MyD1HAkGAoJhC1B1BJABiD9OAB7UArBkCf1BAoDAwEuCwCyEBkDA0EyFoHyKgFmPyCzJAqKAqQ9CqLxF-F7HB7EA9EgG5HsLvFsQ7CpKA8FAgKa0HkBpCQtG7H6CVmJvByMhBQ7JoWsEA8F4BkDuDBsCAuCiDsD6F4BrEAqEAmG3BmDrDBtCArCoDtDoG3BjSF5HAAuMuCAvTEXhvBVuEAiHsBqF0CvB6BDABjFzWABwtB9WABvRBAgC2BoFsC8GoBtEA8HAwMjEkHzHBlFApF-GzHqMjEQnPgJ4DAkF-B4C0DBwCAuC2C0DiF-B3DAyDAuF_BiDxDBtCAtCkDzDwF_BoMCEtd5Gndu2BxTApdt2B-LCE9iBk8BB3qCjWAB4qC_OGU1HuSBiG0HAgGiDBqDBqEAyE0FmF0JsCsMS5GABtIqHA-EtCBlDB3FAzB2CtDyH5C-N3BU5kBpb2GAqMUyJqCyFmFB0EBoEAqD-FiDzHABiGoLAgO3B0H5C4CtDBzBB1FAlDgFtCtHAE_vB8OBgKtUAB_J_OGUp0BuSmLAiO4BuH6C6CuDB0BB4FAmD-EuCrHABuI8GAsMR0JrCwFlFBxEBpEApDgGhD5HAUjwBrhBBwIsHAgFuCBmDB2FA0B8CuDwH6CkO4BpLABhG2HA-FhDBpDBnEAzEuFlFyJpCqMTEppBsXrUABgKtUAnLCIxH7IB44BphBABzIzKABvnB1KABzInLCIlE7IB0I5KABwnB3KAB0IphBAB34BwLEEhN8MlUABtVjUAElUi2BBrVjUABsVnMCQtYqIqFA6I0CmFuEB2CA4CoFsE8I0CtFAwFA8IzCoFrEB3CA1CmFtE6IzClSCmBplBVmKAqPoEqI2HBiFAiFsI2HsPoEpKAgHAsL9B0IzD8E7ENhDzVJGkByB6ByCqBuDYjCAyDAiF_B2CzDBxCAxC4CzDkF_B1DAkCAwDY0CqB0B8BJmB1VJChD6E9EuI1D2L9BlSFzIAAjN8FA7MDjNAAlSEEliBABwtB9GABvtBmB3D4FmKAqPoEqI2HBiFAiFsI2HsPoEpKAgHAsL9B0IzD8E9EN_CzVLGmByB6ByCqBuDYjCAyDAiF_B2CzDBxCAxC4C1DkF9B1DAkCAwDY0CqB0B8BJmB1VJChD6E9EuI1D2L9B7IFrLAArLAiU7ID4LdzlBkcGgBpgB2WAsDwGyFkLqD5GAgGAkKzCsGxEV5CrOAOsB-E4BnDA6CA6ErB-CtCBvBAtBgDtC8EvB9CAoDA8E4BRsBtOAS5CqGxE-JzC_FA2GAiLqDuGyFUhYhUyJA-Q0D-MuGmHwIB8EA6EoHwIgNwGgR0D1JA4JAgRzD8MvGoHvIB5EA7EmHvI6MtG-QzDU3JuIoGA8KqCoIkE4EuFBkDAkD2EsFmImE6KqCnGAmGA6KpCmIlEyErFBjDAjD0EtFoIjE8KpCsOCEhDiTBsHxzBABrHjYMUpwBT6HA2N-CqKmF6FgHBiEAiE8F-GsKmF4N-C9HA4HA0N9CwKlFgG9GBhEAhE-F_GuKlFyN9CQ3HoGkHA4LsDgH8FB2DA2D-G8F2LsDjHAmHA2LrD6G7FB1DA1D8G7F4LrDE9iBkW_I2E1MqGtJ1EErJ_iBzMqGhJyEhNjGE3nC3EjJ4E5MkGpJxEEnJsW3MqGlJ2E9MpGvTEXhfVmIAuMkE-G0HBqFAmFkH0HwMkE9HAsEA8GnBsFrC9B1BFABwR5WABvtBzWABkFDAuB5BqFzCiHrBQxCgJ0DAwFgCkD0DBuCAuCiDyDuFgCzDAyDAmF9ByCzDBtCAvC0CzDoF9BgOEQlcqXqGAiKgDiGiFBkDAkDkGkFoK-ClGAkGAoK9CkGjFBjDAjDiGhFiK_CQnGkHoCA4DkBoC6BBkBAkBmC6B2DkBnCAiCA2DjBiC5BBjBAhBkC7B4DjBpTDgNAAkVGExqC4WB3IvgCAB4IMpgBjX-EC-GwDBwCAuCgHwDhFA8EAgHvDBtCAvC-GvDM7EwZ-EB-GyDBwCAwCgHuDhFA8EAgHtDBvCAvC-GxDhVEEllBvGBu6BxLABt6BzBjG6FiMAmR0DiJiHBmFtWAEhCkE7CkHvB9EAoEAsGkBwDgCBqBAmBiD4ByGsBnFQnJe6MqB2NyGBiFAoEoJuGoQ0D9KAgLAkQzD4I1GJzE7VAKyCqH-CnGA2DA6FjBmD7BBnBAnBgDzBkGnB5EP1HX0HXgLpCgHnDwDnEB1CAzE-IvG6QtDzICE5FAB0gB9WABzgBqSFvLAAvLqSAnSCoBllBViKAmPoEuI2HBiFAgFwI2HgPqE9JAsHAoMrC8IvE4EjGB3DB_Cv7BAByGhxBAvKpBAgC2C4CmFwB3DAyDAmFvB6C3CB9BB9EAjCkD9CwFvBhEA4CAwEYkDsBZgBpUJmBnD-I7EyN3CnSFjJAA9HoLAnSFjJAA9M4EAnSFjJAAgNfAnSFjJAA7J8DAjUGgBloBV-KAyQoDmJ8FB8DAiD0F2EsKgD9GQBAiJY6KqFBmEA0D0IyFsPmDhKAoKAoPjDwIxFB1DAlE2KpFjJXBA8GPoK_C4F1EBhDA7DqJ7FyQnDQ_KiI8DA4FwBsD2CB0BA4BqD0C2FwB7DA2DA6FvBqDzCB3BA1BsDzC8FvBQ5DgUwDAkFqB8CsCByBAyB6CqCiFqBvDAuDAiFpB2CpCBxBAxB4CrCkFpBlUDoJCAxaHrLAArL2RArLsjBAofCEh9DiWB3I_8DAB4I0PCEx-BiWB3Iv-BAB4IkVEElKwVBoJpgCABnJEngCvPBqJpgCABpJ0SGE94B0qB_rBtLL4EhsBuLb3TjwB-JCiPiEqIsHB8EAsE8GmHwMmExIA0DAoGZgFvB9BdhBAqDqD-LyFmOiE3GiBR2FwLd8U9EsQ1HwJnKBjGAxFmIrIuPzEQ_JuI8DA4FiCkD8DB2CAyC6C4DyFiCnEAmEAyFhC2C1DBxCAzCgD9D0FjC_IEE9HmO_BqflYA_BpfM_J5OiFAiHwDBwCAyCkHuDlFAkFAgHtDBxCAvC-GvDgJEE9FtMhCgfpUAhC_eMjM6hBiFAiHuDByCAyCkHuDlFAkFAkHtDBxCAxCiHtD9MEE9wB0gBBzIzvBAB0IR1LzgBBujBA0DoF0EsKoC9HAgEAwHF1BBXxIiBC6DCvBAyDA-CxBB1BB_hBtTCnB1mBVmKAyP2DiJ2GP0ElWAA5B0D5CgGxB9DA8DAkG6BsDkDBkCAkCqDqDiG6B7DA6EA6GjCnB5BjVO9Cyat9BABpJ_oBAvB3IJA8C0B8I4BxFAkGAgLpCwIjE8ExFBnDA3E6IpHiQlElUDyJWAtVEKlE2IB-I1lB8bpPABhLrIAzW3QBFx3BAB5IG3gB1IBuLF-DBkehWABvtByMEK1DyEBsFlU0PpJAB3GjFAjL5IBDleABpFG_SxEBmGFsCBgRtNABxZlUD0JpBA-GCE7YAx-BwtB9OAv-BvtBwTEmBpmBnNiKAqN4CuH2EfiDpVMQb4CrBwEXhDA0FA4FgDBiDBkFLAyB5BmFtCiHlBnEAmIAuMgE-GqHB-EAiFkHwHwMkE9HAsEAgHpBwFtC5B1BFAB4E1WAB5eAlFiI1GmPlDQ7KqW4DAsF8BkDwDBsCAsCiDuDqF-B3DAyDAmF7ByCvDBrCAtC0CvDoF5B-UCsB1FABohBAiEoI2FkPiDpKAwJAgQ3C4JxFBnEArDyG5E_FXBRgJHkKtGB5EAjE2HzF2N3C7IA_MABiJtIAwFAsGyCBoCAoCiH0CnGAvGABuIpEA0CA8DoBoCiCBsBAkC2F4CjFAqFAmG9CBxCBnf3KD7JAAACElWykB3Q8J9UAlL7JkVCKtrCuN_gCpNBwKtqB0HTPBoBVRrqB2HByKhhCrNsVF_JAA_JwPAsVFgKAAgKwPA0NCG9asE7W2N9W0N5YAvWzNxW1N0NCG9CsExW2NvW0N1YAhXzN_W1NpTCX1c4RB3R7WABwtB5WABxV_CA8CkEkLoFxJAkHAgKjDoF1FB7DBzU3WABmSA0CmF8CzEAiDAyEpBqCzCrOCE9xBiWB3InqBAB4IzIFhJAA_MdAzIFhJAA9HyBAzIFhJAA9M_EAzIFhJAAgN1KAzIFhJAA7J5FAzIF8MAA_MbAnSGHpagIBuN1CAhSmLhaA_b_QjGAE_gBzPBwtB9WABvtBEhTAzQkN5OgI9bjVzICE1cwtBBvtB7WABwtBkVCKhJuNB8JhhCsNBxKjqB1HVSBnBTQlqBzHBvKkVCG9zBoJBuGjnBAB-I55BABrP1cCqB5FAB0gB5VAJ9HjBA0BgDoG6DsI6B1EAoHA0KrEtBtE7BAkB-C0G-DoJ-BlFAwGA4J5C0FjFBxDB5V7WABkTAsC6E0C_DA2CA-DnBmCnCBxBBhTzVABmTAqC6E0CjEAyCA-DlBmCpCB1BB9SjMD-MAAkVCExqCiXBrJvgCABsJkVEEx-BqBv2BkblOiHp2BnbEn2B9GjO-Gx2Bob9NhHpTCX1c4RB3R7WAB0gBpWAF1IzCA8CkEkLoFxJAkHAgKjDoF1FB7DBzU3WABmSA0CmF8CzEAiDAyEpBqCzClUEjB1mBX6JA6O2D2IqGX6D9VAgBlC4GzClFA0FAoHiDwDwFB4DHAiC5BqGrCiIlB3EA6IA6N8D6H8GBqEA6EkJkHkQgEtKA8IAkO9CkK3FsFvIBxFAxFmF9I-JpGuOrDRzIoYgDA8EiB0D6BgCwCBwBAgCuDiD-F6B7DA6DAiG5BuDhDB_BA_BsDjDkG3BlUDyKAApTFxKAAuM4DAlUIExoBA9OwtB5QA_OvtBEj5B0K9CsIxoCA7CrIE__BzK9OwtB5QA7OvtBE_Tua5CsI1oCA7CrI9SEQ9lBVqKAyPmEyI0HBmFAkF0I0H0PoEtKAsKAwPnE0IzHBjFAlFyIzHuPlEQrK8IsDAkF8BgD0DB0CA0C-C0DiF8BrDAqDAmF7B-CzDBzCAzCgDzDoF7B9SF2KAA9H8LA9SF2KAA9MqFA9SF2KAAgNLA-dF2KAAjJuXA9SF2KAA7JwEAgNCItuBwtBBvtB7WABkjBDAvUvGB-J9V-GgICIhcyZBxZ3NABuTHAjL1DBgGhM6DiJCI5f-zBBzZ7PAB0SDArMvDB2GtN6DlUEEtKABoJ1-BABnJI7RwtBBvtB3WABkjBHAvUvGB-JhW-GmbH9KA8T3JuRAxMofAoaH9KA8T3JuRA1JsbAsOEkBxUwTiFA-H0ByEuDByCA6CsFuDgJ0BxFG4EG0FQwCcBYBEAiB6DqBjDAqDA-DrBLnBjQGU2C8F8DwKiCtHA0FA4IlBkGpCoDpDBhCBrR7QAB0DHAqCjCqH9BPB0F0CAwEe0C6BBoBBoCaD2CLqDJ_BFqDJ-DrBBlBAjB4DnBhPEQlesTmIAqMqD6GgGBiEAiE8GiGsMqDpIAoIAoMpD8GhGBhEAhE6G_FmMpDQnI6G8CAsEyBsC-CBiCAkCqC-CqEyB7CA6CAqExBuC9CBjCAhCwC9CsExB9SF2KAA4HAA9SF2KAAuMsDAvTEX5F3MBstB1WABvEJA8B0BoFqCgHoBtEA8HAwMjEkHzHBlFApF-GzHqMjEnIAuEA-GsBiFwCzB4BDAB1RQtLiV4DAkF-B4C0DBwCAuC2C0DiF-B3DAyDAuF_BiDxDBtCAtCkDzDwF_BmSENhiCilB7aABlUnFAiKA-N2DiHwGBkEAiEkHuGgO6DlKAlgBAE7PvtBBwtBhRABvtBnLCR5GmSAsF0DiLwG6JlEuD1VAyDpE6F9JqDtKB_EArE8CrI4F_IpEpFzVA-G-FmH4NnLCRtC7IoEqF0FgJ8CsIBsEAgFmDuK6F-JzDqExVAoEtDsG5J4DhLBrFArHqH3N_G9FtfKSpegWyGA-J8CyFmFBsDBoBAuD4FmF8J8C1GA0GAgK7C0FlFBtDBnBAtDyFjFiK7COvG0GsDA0DwCBqCBoBAsCyD0CrDAqDAyDzCBrCBnBApC0DvCSxkCrdyGA6J8CyFmFBsDBoBAwD0FkFgK8CxGA0GAgK7C0FjFBvDBnBArDyFlF-J7COzG0GsDA0DuCBsCBoBAsCyD0CrDAqDAuDzCBrCBnBArC0DtCE_jC7Fx-BwtB9OAv-BvtB7ICM5RTiFA-GwDByCAwCgHwDlFAgFAgHvDBvCAxC-GvD7IDrLAkQkVEE9gBwBBugB5SABtgBE3pB4LB-I5gCAB9IkVGE5JwBB4IhhCAB3IE_gC4SBsIhhCABrIE7pBhHBwW1SABvWlJCE9GobpDoSxTArHnSvTEXloC3M3WAB2RHAyB3BiFvC-GrBrEAmIAuMkE-G0HBqFAmFkH0HwMkE9HAsEAgHnBoFpC9BzBJABwE1WAQniBpY0DAwFgCkD0DBuCAuCiDyDuFgCzDAyDAmF9ByCzDBtCAvC0CzDoF9BySEiBlZkOB4BAiD0C6D4F4C5EoBoEmBsE8CB4BAqByCkCyEkB_CAmDAiFrB6CxCB3BnVAAuEsIyG4O0D1JAwJAwOhDoIzFB1DA1DqGrF_F9BuDhBqFjCiDtCB1BBnBMvJ3OiFAiHwDBwCAyCkHuDlFAkFAgHtDBxCAvC-GvDySEiBlxBwSB3BA_CyC7D2F1C3EnBqElBqE7CB3BArB0ChC0ElBlDAsDAgFuB8CwCB4BpVAAtEqIxG2OzD3JAqJAuOiDmI0FB4DA0DoGsFlG-BwDkBsFiCgDwCB0BBoBM1J4OoFAgHtDBxCAvC-GvDnFAiFA-GwDBwCAyCgHuD4QF6LAA6L2OAkPF4LnBzlB4LsNzlBlQF3LAA3LuPA4PF4LAA4L0OAuICEtF8alK0SxPAnEzSuICEtF8apE0StVAjKzS6HD4LnBzlBsJCExK8a_B0SxUA_BzS6MCU5FAB0gBlWAB7FJA4BoD4H4CpGA4BA8CBtBABrJmBEiFAnCA2DA2FzBiDlDBlCBtQmUIUtoByKqHA6M4C2J-EuFuGB0DA2DwFuG4J8E8M4CtHAsHA8M3C4J7EwFtGB1DAzDuFtG2J9E6M3CQrH-EkHA4LuD8G6FByDAyD-G6FyLwDjHAiHA2LvD6G5FBxDAxD8G5F4LtDExM4EzGuH9JApHtHWvdABqQlPAkEA8FrBoDzCB3BA3BqDvCiGpBnEAzIAB2DlIAgCAsCgBBcAaqCgB_BAjEABrMsRCsBpjBXmJA-N2CuIgFXsDlWMU1BoFhCxEA8DAwEqBBkBAgB2DmB7DK7LiB2JaiK8EB-DAqDkH4EwN0CtJAoJAwNzC0H7ENrD3UJCwBmFiC7DA2DAqErBBhBAdsDnBpDJtNlBoKb0JpEB1DArD6HjFmO7ChRE_BhiBjJuIA6MgDqHuFH2DtTKI1B8E5BtEAgEAwEwBBsBAe6BsB6DkB7CMrPoCyEW6G0CyD0DBkCAoC4DiD8F0BhDCBCuEwByFwEBuDAyF4OqG1MA8MA0OpGJxFvTJCyBiE2B7DAyDA-DxBBtBAfkCxBoElBlDNpPlCwER0GvCwDtDBhCAlC6DnD6F5BnDHBA0Df0E7CkCvDB5BAxDmHpFyM7CSjCiXoBFgDMwCmBNgBMae4BmDuBjDO3M8BmBImDLyCjBLhBOhBwB7B4DrBxCL-IF4LdzlBrLEiUgSCIhJApkB6jBBCvqBAB0JxiCABrJvkBjkBlUDgMkCAlUEjB5pBV6IAiO-CiK2FqFyIByFAyFoF8IgKqGsOsDlJA8JA4O1D8InGZ7D_VAaoC2GyCjFAyFAmH_CuDvFB3DFAoC6BsGsCkImB5EA8IA8N9D8H5GBrEA3EiJjHiQ_DRzK-I8DAkG4BwDkDBgCA-BuDkD-F6B7DA-CA6EhByD5B-BvCBvBA_BsDjDoG3BlUDiMAAoMCE9wB0vBndt2BvTApdu2BjGA6TGc5D2HB2B4EAgFgCLgCjCsQSsF0IoHsP6DtJAgJAoO3DsI7GJ3EvVLCuDmF8CzEAmDA2EpBqC5CFnChB9OIpC6D7C6GzBqIZuIDM7D1HBsJlxBAkBAkBUBQB0BpVAB7BA9EuLpF3KAEryBkSBmIpwBABlIyMEEtvB0gBBzIjuBAB0IQtK2I5WABjeAtBsCjBpDA0BA0ECdAZzIiCBiHD3DA-LAmL0EB-EwTEXhvBVqEA-GsBiFwCzB4BHAB1R7WABo6B9WABrRJA8B0BkFqCgHoBtEA8HAsMjEoHzHBlFApF-GzHuMjEQjPgJ0DAkF-B4C0DBwCAuC2C0DiF-BzDAyDAuF_BiDxDBtCAtCkDzDwF_BgUC1BhoBViMAiQqE-HmHBoExWAAhCsDhDkGzBlEAgEA8FsBsDuCByBA0ByDsCyGsBzEAzIABkI1IAoEAkGmBsDoCByBAyBiDsCmFsBvDAyDAyFvBmDxCB3BjWAAmEwIwGwP6D1KA8JAoPnDwI3FB3DA_DiKjF7HRBD8GJoJjD8ExEB3CA9DmJjGyQvD8LCtB9XL2GAiJsCuEgEBsC1NAAvB4D5BhDA4CA0DwBBoBAoB-DwBnDAjFAB8ElFAgDA4DsBBmBAmBmDwBvCA2CAuDzBBnBrNAAqC8E2D8ImC9FA0FAwI9B8EnDBjCAnC6F5CjEHBB8FJ4FtDBpCApDuLpEtNCuB9a-ZyHAiK0CiFoEBsC1PAAtB8D1BtDAgDAgEoBBiBAiBmEoBvDA_FABkFhGAsDA8DoBBgBAiBuDqB7CA6CA2DtBBhBnPAAsCoF6DgKmC1GAsGA0J5BsFpDBlCAnCuG5C3EFBBwGJ0GrDBpCAnC-FvDqK_BlUDpMHAgdHqMA8T3J8WA1J6gBAACYhoB8kBqDA2EiBuDsB-CiB3BA-BAmC1BDxBvLAEyEkIyEpGAoDA4EhB0DpBgDhB1BAsCAkC2BByBxLACtEqI3ElUKH52BkdrMsQ9HAlHpKpHqK9HArMrQE_UABsQtJABrQE5RABsQtJABrQEz9BAB8OxJAB7OErTwMB8DtdAB7DyTCgBlFABqI5hBgOkDqBwFyC0DiDB-BA4BiD0CuFwBzDA6DA6F3BmDpDBrC3VAAkFwIsH0PiE5KAgKAsPvD4IrGBtEAlD6EnFuJhF_G7CzOjGBDxkBABnJyLCbhEABgF5S6HoCe8DkCByBAuBqD0BzCA6CAyD9BB7BjNAAqE0KgFhJA0IA4KrEB1DA3ByC9CuF_CnE5BvG5CBBlTABxFiNCd1EqaB2FhVyHwBQkDmBkCsBBeAmByDsB7CAiDA6D3BB1B_OAAwE8LkFlKA0JAkMrEB5DAtByBtCqDlCqFhCzDhB7GnCBBpVABpGlUDwMWApTCXlcTiHA-JiDmF2FB-DByU9WABlSAzCkF7C5EAkDAwEqBwC2CB-BB4R5WABzgBnWAD4I1CA6ClEiLlFpTF0MAA9HoMApTF0MAA9M2FApTF0MAAgNAApTF0MAA7J8EApPCEl9BABnIj9BABoIjGA4TCmB5F3MBstB5WABpSA7BwCxCwErBlDAkDAwEsBsCyCB8BBqS5WAB5VAfkCjBhCAtDAB1IjLAiJA-I8EBwEBkDtDAAtDqCvE6DzC6EjBvCAyCA-EkBiE0CqCwEBuDpDABnZzICN9F0gB5WABjiBA5D6F_EqLtCnIA7HAB2IhEAwDAkD0BB8BACJpT2kB_QABCpQ2J9QA5Q1JBBjRA_HgFACEpqBssBB3GnkBAB4GACM9SwjBmFA6GmDBsCAuC8GkDpFAoFAgHjDBtCArC-GlDAEM10B4jB6EAuGiDBqCAqCwGiD9EA8EAwGhDBpCApCuGhDM_gBA-EAqGiDBqCAqCwGiD9EA8EAwGhDBpCApCuGhDAEQtZkjByEAqH-BiEsDBmCAkCkEsDsH-B1EA0EAoH9BoErDBjCAlCmErDmH9BMzEsE0CAwD6BBqBAqBuD4BzCAyCAuD3BBpBApBwD5BAEQtZ6vB2EAqH8B-DqDBkCAmCgEoDsH-B5EA4EAoH9BkEnDBlCAjCiEpDmH7BM3EqE0CAsD2BBqBAqBmD2B3CA2CAqD1BBpBApBsD1BACUhR3MBiExHAwCAwCcBaAcuCcvCArFAxCwGlIABnBHtC0FCoG5CBnCAzCyH1CrHAuSCO5XAvX0gB5XA9IzO8BnDsDxG1BpDjFA0BqDoDyG9BoD1I0OxXAzXzgB-aCkB9TA3T0gB9XAxE5J0BxDkD7HxB_D7CA4BgE0D8H5ByDhF6J9TA9E5J4BxD0D7H5B_D3CAsBgEgD8HxByDtE6JtYA7TzgBrXA_G2La2B6B4D2B-Df6B5DAa5B6B9D2B5DjBzB7G1L2RCcNA1ZqTPhFvXsSpYAhEzDwCnCkEpElChCzGAoCiCoEqExCoClE0D9XArYrSNiFhZpTrYAvE-DuCoCmEmEjCiCxFAiChCmElEvCnCzE9DvSCbxHxMlB0IhIBwCDoDQ8BuBNmBRgB7Y0gB5XAhJzO8BnDoDvG1BrD_FA0BsDsDwGhCoDtJ0OxXA3b1kBiC_CiG7D2I7BjGA6DA6HEvSFnNAA9H4KAvSFnNAAgNtBA5RKElYwtB1Q5V_OrG3YmcE5dxVpQyVpXA_YlcEtB2GB_X3WABgYE5nBFBlG76BABmGE96B3IBlG76BABmGvRCMpGABkHhe2QBC7dAB4Ix4BABzH7clQBD1dAB1IoVEQxqBVmMAyR0FqJwKBoHAqHsJwKwR2FtMAoMA0R1FsJvKBpHAnHqJvKyRzFQnMmJkFAwHsDgEsGBuEAwE-DsGuHsDjFAmFAqHrD-DrGBvEAtEgErGsHrDlUEQpoBVmMAyQ0FuIwKBoHAqHwIwK0Q2FpMAsMA0Q1FsIvKBpHAnHqIvKyQzFQrMmJoFAwGqDkDsGBwEAyEiDsGuGqDnFAiFAuGpDmDrGBxEAvEoDrGwGpDwKgBlMBvJBzLB1KBgJBqLBhIB6LBoLBpLBnIBtLB4IBiKBrLBkMBsNB8KBwMBpMB0JByJBiMBgMBoJByKB3IB_LBrKBtJB8JBxLBoIB9FBlGBmGBoGBpGBwGBxGByGBzGB4GB5GB6GB7GB8GB-GBmHBnHBoHBpHBqHBsHBxHByHBzHB0HB2HBvIBrIBwIBlIB5MB6JB5HBqIBzIB8IBjJBxJB4JBhKBjKBoKBpKBqKBtKBxKB2KBmLBwLB7LB9LBnMB0MBkNBlNBmNBnNBrNBtIBsIBuIBmIiB6MBwJB2IBmMB7IBqNBxIB-LB-IB5IBiLB9JBsKC8LBuKB9IBuLByMBrMB8HB7MBnLBsLB1IB-KBjLB-JBhLBgLBtMByLBiGB_FBgGBkGBhGBjGB-FBnGBtGBqGBrGBsGB3GB0GB1GB2GBuGB9GBjHBgHBhHBlHBiHBwKBkHBwHBtHBuHBvHB1HBrHB5JBgIB6HB7HBpIB-HBiIB_HB0IBnJBkJBlJBmJBnKBkKBlKBmKBuJB0KB7KB3KB4KBlLB5KB_IBkLB4MB1MB2MB3MBoNBoMBpNBCBvCBBBtCBDBwCBFByCBHB0CBIB1CBGBzCBKB8CBLB9CBQBjDBNBgDBPBiDBSBlDBOBhDBVBoDBUBnDBWBpDB5EB6EBZBsDBYBrDBgBByDBeBwDBcBuDBfBxDBdBhJBbBvDBiBBzDB7EB8EB1DBlBB3DB9EB-EBmBB4DBnBB5DBoBB7DBqBB9DB_EBgFBrBB-DCRBkDBvBBmEBtBBgEBuBBlEB_GB6KBxBBpEBhFBiFByBBqEB0BBsEB3BBvEB2BBuEB1BBtEBkFBjFB6BBzEB5BByEBhCB0FB-BB4EB8BB2EBgCBzFB9BB3EB_BByFBjCB2FBlCB4FBmCBoCB6FBqCB8FBpCB7FB6D00HsJBrJE3LB4LB5LC1LB2LB0LEyIEqJMvLBiJG_JBgKyDvG2DvMvDkICjI_DvKqyBiBmBjCiBsB9FiBuB9FiB0B7DiBhC9EiBqCpKiBjDtBiBkDtBiBlDtBiBnDtBiBvDtBiBxDtBiBzDnBiBhG9EiBpHtBiBzHtBiB2HtBkB3BTkBhCxBkB0ChBkB4C3BkBhGxBmBiBjCmBnBjCmB0CxDmB2C7DmB3CvCmB5CzEmB8C7DmB2DjCmB3DjCmB5DjCnBmBjCnBsB9FnBuB9FnB0B7DnBhC9EnBqCpKnBjDtBnBkDtBnBlDtBnBnDtBnBvDtBnBxDtBnBzDnBnBhG9EnBpHtBnBzHtBnB2HtBoBiCMoBkCMoBlCMoBmCMoBoCMoBpCMoBrCMoBsCMoBtCMoBuCMoBwCMoByCMoBiDMoBoDMoBqDGoBrDMoBsDMoBtDMoBuDMoBwDMoByDMoB8DMoBpGMoBtGMqBmBjCqBsBvIqBuBvIqB0B5CqBgCJqBhCvGqBjCJqBnCJqBqC_FqBvCJqBxCJqB_CnEqBhGvGqBzGJqB2GJrByBbrB3B_BrBhCjCrBqC5CrB0C7ErB2CxCrB3C5BrB4C5CrB5CrDrB8CxCrB2DpBrB4DrBrB5DpBrBhGjCsBhBnBsBiB5GsBnB5GsBwB9BsBxB7GsBzBlBsB2B9BsB3BtCsB4BdsB5BfsB_BzIsBgC3CsBjC3CsBnC3CsBvC3CsBxC3CsB0CjCsB5CnFsBzG3CsB2G3CtByBbtB3B_BtBhCjCtBqC5CtB0C7EtB2CxCtB3C5BtB4C5CtB5CrDtB8CxCtB2DpBtB4DrBtB5DpBtBhGjCuBhBnBuBiB5GuBnB5GuBwB9BuBxB7GuBzBlBuB2B9BuB3BtCuB4BduB5BfuB_BzIuBgC3CuBjC3CuBnC3CuBvC3CuBxC3CuB0CjCuB5CnFuBzG3CuB2G3CvBsBvCvBuBvCvBhC1EvBqC7DvB2CavB3CavB8CavBhG1EwBsB9BwBuB9BwB3BnBwBhC5BwB2C9CwB4C5CwB5CjCwB8C9CwB_C5CwB0DoBwBhG5BxBpBMxB9CMxB_CMxB0DOxB2DUxB5DUxB9DMyB0BfzBqBZzBsBZzBuBZzB4CvBzB-CZ0BqB5D0BsBjC0BuBjC0BxBzD0B3B3C0BhCN0B-C5D0B0D_B0BhGN1BqBhB1BsBhB1BuBhB1BxBd1B-ChB1B0DV2BsB1B2BuB1B2B_C5C3BjBxD3BlBc3BmB5C3BqBY3BsB5H3BuB5H3BwBf3BzBhB3B0BzD3B1BT3B2Bf3B3BoB3B4Bb3B5BT3B6BjC3B7BjC3B8B1F3BhC3G3BqC_F3B-CY3B_C9J3BhD5C3BjDlD3BkDlD3BlDlD3BnDlD3BtDlD3BuDlD3BvDlD3BwDlD3BxDlD3ByDlD3BzDtD3BhG3G3BhH5C3BpHlD3BzHlD3B2HlD4BqBZ4BsBZ4BuBZ4B4CvB4B-CZ5BsB9B5BuB9B5B3BnB5BhC5B5B2C9C5B4C5C5B5CjC5B8C9C5B_C5C5B0DoB5BhG5B6B0CjC6B2C7D6B8C7D7B0CjC7B2C7D7B8C7D9BhClD9B0C5C9B2CnE9B3C7D9B4ClD9B5C_F9B8CnE9B2DvC9B4DjC9B5DvC9BhGlD-B3BzE-BhC7D-B0C9E-B2CzE-B3CzE-B4CxD-B5C1F-B6C7D-B8CzE-BhG7D_BhC7D_BhG7DgCsB3CgCuB3CgCvBvCgChC7CgC0ClCgC2CjDgC3CrCgC4CjEgC5ChDgC8CjDgC_CvCgChG7ChCiB9EhCkBxBhCnB9EhCqBvGhCrBjChCtBjChCvBUhCwB5BhCxBpGhC2B5BhC8B7DhC9BlDhC_B7DhCgC7ChChCchCjC7ChCnC7ChCvC7ChCxC7ChCzCxBhC0C_FhC1CzChC2C3GhC3CpGhC5CrGhC8C3GhC-CvGhCjD1BhCkD1BhClD1BhCmD7BhCnD1BhCvD1BhCxD1BhCzDlBhC0DxChC2DnEhC3DnEhC5DnEhC-DjChChGchCzG7ChC2G7ChC6GzChC8GzChCpH1BhCzH1BhC2H1BiC0C7BjChC_BjC4CpBjC_CvCjC2DUjC5DUjChG_BkCsB3CkCuB3CkCvBvCkChC7CkC0ClCkC2CjDkC3CrCkC4CjEkC5ChDkC8CjDkC_CvCkChG7CmCsBvCmCuBjCmCvBjCmChC1FmCqCnEmC_CjCmChDhBmCjDRmCkDRmClDRmCnDRmCtDPmCuDPmCvDRmCwDPmCxDRmCyDPmC1DjCmC2DjCmC5DjCmC6DjCmChG1FmChHhBmCpHRmCzHRmC2HRmC6HjCmC8HjCnChCpCnC0C_BnC2CrBnC4CpBnC5C_BnC8CrBnChGpCoCpBMoC9CMoC_CMoC0DOoC2DUoC5DUoC9DMpCpBMpC9CMpC_CMpC0DOpC2DUpC5DUpC9DMqCsBjCqCuBjCqCvBxDqChCzCqC_ClDqChGzCrCkBjCrCrBzDrCtBzDrC8BnErC9BjCrCgCxDrCjCxDrCnCxDrCvCxDrCxCxDrCzCjCrCjDvCrCkDvCrClDvCrCnDvCrCvDvCrCxDvCrC1DjCrC2DvCrC3D7DrC5DvCrC-DzDrCzGxDrC2GxDrCpHvCrCzHvCrC2HvCrC6HjCrC8HjCsCiB1FsCnB1FsCqBvCsCrBtDsCtBlDsCxB5CsC_BNsCgC3BsCjC3BsCnC3BsCvC3BsCxC3BsC0CvFsC2ClFsC3C3DsC5CjIsC8ClFsC-CjIsC0DrBsC2DnEsC5DnEsC-DvCsCzG3BsC2G3BtCpBMtC9CMtC_CMtC0DOtC2DUtC5DUtC9DMuCpBMuC9CMuC_CMuC0DOuC2DUuC5DUuC9DMvCsB3CvCuB3CvCvBvCvChC7CvC0ClCvC2CjDvC3CrCvC4CjEvC5ChDvC8CjDvC_CvCvChG7CwCmBjCwCrBJwCsBvCwCtBJwCuBjCwChCxFwCqC_FwC0CHwChDpBwCjDrBwCkDrBwClDrBwCnDrBwCvDrBwCxDrBwC-DJwChGxFwChHpBwCpHrBwCzHrBwC2HrBxCsB3CxCuB3CxCvBvCxChC7CxC0ClCxC2CjDxC3CrCxC4CjExC5ChDxC8CjDxC_CvCxChG7CyCgCFyCjCFyCnCFyCvCFyCxCFyC0ClByC2CrByC5ChCyC8CrByChDXyCjDvByCkDvByClDvByCnDvByCvDvByCxDvByCzGFyC2GFyChHXyCpHvByCzHvByC2HvBzC3BTzChCxBzC0ChBzC4C3BzChGxB0CkBX0CmBjC0CrBpE0CsBjC0CtBpE0CuBjC0CvBlD0CwBjC0C0BnE0C2BjC0C3B9E0C6BjC0C7BjC0C8B9E0C9BjC0CgClC0ChC_F0CjClC0CnClC0CqC1F0CvClC0CxClC0CzCX0C_CxD0ChDhG0CjDlH0CkDlH0ClDlH0CnDlH0CtD3D0CuD3D0CvDlH0CwD3D0CxDlH0CyD3D0CzD5E0C0D5F0C1DrG0C2DlE0C3DlE0C4Df0C5DlE0C6DlD0C-DpE0ChG_F0CzGlC0C2GlC0ChHhG0CpHlH0CzHlH0C2HlD0C6HrG0C8HhG1CsBjC1CuBjC1CvBxD1ChCzC1C_ClD1ChGzC2CmBlD2CrB5D2CsB_F2CtB5D2CuB_F2CvBvF2CwB9C2C0BjC2C2B9C2C6B7D2C7B7D2C8BzE2C9B7D2CgCjC2ChC3G2CjCjD2CnCjD2CqC_F2CvCjD2CxCjD2C2CgB2C8CgB2C_C9E2ChD3E2CjDjF2CkDjF2ClDjF2CnDjF2CtDhC2CuDhC2CvDjF2CwDhC2CxDjF2CyDhC2CzD5C2C-D5D2ChG3G2CzGjD2C2GjD2ChH3E2CpHjF2CzHjF2C2HjF3CkBT3CmBlD3CrBnC3CsB_F3CtBnC3CuB_F3CvBlD3C0BjC3C6BlD3C7BlD3C8BzE3C9B7D3CgCrC3ChCpG3CjCrC3CnCrC3CqC7D3CvCrC3CxCrC3CzCT3C2CG3C3CmB3C8CG3ChD7D3CjD1D3CkD1D3ClD1D3CnD1D3CtD5B3CuD5B3CvD1D3CwD5B3CxD1D3CyD5B3CzDjC3C-DnC3ChGpG3CzGrC3C2GrC3ChH7D3CpH1D3CzH1D3C2H1D4CkB3B4CrB5C4CtB5C4CwB5C4CzBvB4C0BvC4C2B5C4C4BvB4C8BxD4C9BlD4CgCjE4CjCjE4CnCjE4CvCjE4CxCjE4CzC3B4C0CR4ChDxD4CjD3B4CkD3B4ClD3B4CnD3B4CvD3B4CxD3B4C-DjC4CzGjE4C2GjE4ChHxD4CpH3B4CzH3B4C2H3B5CmB7D5CrBrD5CsBnF5CtBrD5CuBnF5C0BnE5C6B7D5C7B7D5C8BrG5C9B_F5CgChD5ChCrG5CjChD5CnChD5CqCjC5CvChD5CxChD5ChDhI5CjDnI5CkDnI5ClDnI5CnDnI5CpDf5CtDvE5CuDvE5CvDnI5CwDvE5CxDnI5CyDvE5CzDnE5C1DvC5C-DrD5ChGrG5CzGhD5C2GhD5ChHhI5CpHnI5CtHxC5CzHnI5C2HnI5C6HvC5C8HvC6CrBjC6CtBjC6C8B7D6CgCjC6CjCjC6CnCjC6CvCjC6CxCjC6C-DjC6CzGjC6C2GjC7CiCM7CkCM7ClCM7CmCM7CoCM7CpCM7CrCM7CsCM7CtCM7CuCM7CwCM7CyCM7CiDM7CoDM7CqDG7CrDM7CsDM7CtDM7CuDM7CwDM7CyDM7C8DM7CpGM7CtGM8CiB9E8CkBxB8CnB9E8CqBvG8CrBjC8CtBjC8CvBU8CwB5B8CxBpG8C2B5B8C8B7D8C9BlD8C_B7D8CgC7C8ChCc8CjC7C8CnC7C8CvC7C8CxC7C8CzCxB8C0CvC8C1CzC8C2CvF8C3CzD8C5CrG8C8CvF8C-CvG8CjD1B8CkD1B8ClD1B8CmD7B8CnD1B8CvD1B8CxD1B8CzDlB8C0DxC8C2DlD8C3DnE8C5DlD8C-DjC8ChGc8CzG7C8C2G7C8C6GzC8C8GzC8CpH1B8CzH1B8C2H1B-CmBjC-CsBvI-CuBvI-C0B5C-CgCJ-ChCvG-CjCJ-CnCJ-CqC_F-CvCJ-CxCJ-C_CnE-ChGvG-CzGJ-C2GJ_CqBnE_CwB5C_CxB3G_CzB5C_C0BxD_C1B5C_C2B5C_C4B5C_C5B5C_CgCvC_CiCO_CjCvC_CkCO_ClCO_CmCO_CnCvC_CoCO_CpCO_CrCO_CsCO_CtCO_CuCO_CvCvC_CwCO_CxCvC_CyCO_C0CxD_C1CvC_C2C9E_C8C9E_C-CnE_CiDO_CoDO_CqDgG_CrDO_CsDO_CtD-B_CuD-B_CwD-B_CyD-B_C2D9E_C5D9E_C8DO_CpGO_CtGO_CzGvC_C2GvC_C6GvC_C8GvChDiB_BhDnB_BhDxBvChD0C3FhD2ClDhD3ClDhD5C9GhD8ClDhD2DnBhD5DnBiDiB7BiDnB7BiDpBbiDxBjCiDhC5BiD0CzGiD2CjFiD3C1DiD4C3BiD5CnIiD8CjFiD9CbiDhDSiD2DhBiD3DViD4DtBiD5DhBiD6DzBiD9DbiDhG5BiDhHSjDiB7BjDnB7BjDpBbjDxBjCjDhC5BjD0CzGjD2CjFjD3C1DjD4C3BjD5CnIjD8CjFjD9CbjDhDSjD2DhBjD3DVjD4DtBjD5DhBjD6DzBjD9DbjDhG5BjDhHSkDpBMkD9CMkD_CMkD0DOkD2DUkD5DUkD9DMlDiB7BlDnB7BlDpBblDxBjClDhC5BlD0CzGlD2CjFlD3C1DlD4C3BlD5CnIlD8CjFlD9CblDhDSlD2DhBlD3DVlD4DtBlD5DhBlD6DzBlD9DblDhG5BlDhHSmDrBfmDsBxDmDtBfmDuBxDmDvBFmD0B7DmDhCjCmDqC7DmD_CbmDhDpBmDjDVmDkDVmDlDVmDmD7DmDnDVmDpDGmDvDVmDxDVmDzDdmD0D7CmD2DImD3DqBmD5DImD-DfmDhGjCmDhHpBmDpHVmDtHGmDzHVmD2HVnD0ClDnDqDeoDiB_BoDnB_BoDxBvCoD0C3FoD2ClDoD3ClDoD5C9GoD8ClDoD2DnBoD5DnBpDpBGpD9CGpD0DIpD9DGqDpBGqD9CGqD0DIqD9DGrDrBhErDtBhErD0B5CrD8BpFrD0CxDrDjDrBrDkDrBrDlDrBrDnDrBrDvDrBrDxDrBrD2DarD5DarD-DhErDpHrBrDzHrBrD2HrBsDpBMsD9CMsD_CMsD0DOsD2DUsD5DUsD9DMtDiB_BtDnB_BtDxBvCtD0C3FtD2ClDtD3ClDtD5C9GtD8ClDtD2DnBtD5DnBuDiB_BuDnB_BuDxBvCuD0C3FuD2ClDuD3ClDuD5C9GuD8ClDuD2DnBuD5DnBvDiB7BvDnB7BvDpBbvDxBjCvDhC5BvD0CzGvD2CjFvD3C1DvD4C3BvD5CnIvD8CjFvD9CbvDhDSvD2DhBvD3DVvD4DtBvD5DhBvD6DzBvD9DbvDhG5BvDhHSwDiB7BwDnB7BwDpBbwDxBjCwDhC5BwD0CzGwD2CjFwD3C1DwD4C3BwD5CnIwD8CjFwD9CbwDhDSwD2DhBwD3DVwD4DtBwD5DhBwD6DzBwD9DbwDhG5BwDhHSxD0ClDxDqDeyDrBdyDsB7DyDtBdyDuB7DyDvB5ByD8BlByDhCvCyDiCSyDkCSyDlCSyDmCSyDoCSyDpCSyDqCxDyDrCSyDsCSyDtCSyDuCSyDwCSyDyCSyD0CxDyD6CjCyDhDLyDiDSyDjDNyDkDNyDlDNyDmDsByDnDNyDoDSyDpDOyDqDUyDrDSyDsDSyDtDUyDuDUyDvDNyDwDUyDxDNyDyDUyD0DsByD2DkByD3DgByD4DiByD5DkByD8DSyD-DdyDhGvCyDpGSyDtGSyDhHLyDpHNyDtHOyDzHNyD2HNzDiBlBzDnBlBzD0CzEzD2C5CzD3CjCzD5CzEzD8C5CzD0DQzD2DPzD5DP0DrBd0DtBd0D8B3B0D0CjC0DhDM0DjDL0DkDL0DlDL0DmDpD0DnDL0DvDL0DxDL0DzDL0D0DxC0D2DqB0D3DwB0D5DqB0D-Dd0DhHM0DpHL0DzHL0D2HL1DrBjC1DtBjC1DvBjC1D8BvC1D0ClD1D5CxD1D_CjC1D-DjC2DrB7B2DsBlE2DtB7B2DuBlE2DvBxD2D8BjC2D9BvC2DhCnE2DiCO2DkCO2DlCO2DmCO2DoCO2DpCO2DqC7D2DrCO2DsCO2DtCO2DuCO2DwCO2DyCO2D0CjC2D5CjC2D_C9E2DhDjB2DiDO2DjDhB2DkDhB2DlDhB2DmDe2DnDhB2DoDO2DrDO2DsDO2DvDhB2DxDhB2DzDP2D0DgB2D8DO2D-D7B2DhGnE2DpGO2DtGO2DhHjB2DpHhB2DzHhB2D2HhB3DmBjC3DsBzE3DuBzE3DhCnE3DqCxD3D0ClD3D6CjC3DhDV3DjDV3DkDV3DlDV3DnDV3DvDV3DxDV3DhGnE3DhHV3DpHV3DzHV3D2HV4DrBrB4DtBrB4D9BjC4D0CX4DhDP4DjD1B4DkD1B4DlD1B4DmDc4DnD1B4DvD1B4DxD1B4D0Dc4D-DrB4DhHP4DpH1B4DzH1B4D2H1B5DrB7B5DsBlE5DtB7B5DuBlE5DvBxD5D8BjC5D9BvC5DhCnE5DiCO5DkCO5DlCO5DmCO5DoCO5DpCO5DqC7D5DrCO5DsCO5DtCO5DuCO5DwCO5DyCO5D0CjC5D5CjC5D_C9E5DhDjB5DiDO5DjDhB5DkDhB5DlDhB5DmDe5DnDhB5DoDO5DrDO5DsDO5DvDhB5DxDhB5DzDP5D0DgB5D8DO5D-D7B5DhGnE5DpGO5DtGO5DhHjB5DpHhB5DzHhB5D2HhB6D0CjC6DjDzB6DkDzB6DlDzB6DnDzB6DvDzB6DxDzB6DpHzB6DzHzB6D2HzB7DiCM7DkCM7DlCM7DmCM7DoCM7DpCM7DrCM7DsCM7DtCM7DuCM7DwCM7DyCM7DiDM7DoDM7DqDG7DrDM7DsDM7DtDM7DuDM7DwDM7DyDM7D8DM7DpGM7DtGM8DpBM8D9CM8D_CM8D0DO8D2DU8D5DU8D9DM-DyBb-D3B_B-DhCjC-DqC5C-D0C7E-D2CxC-D3C5B-D4C3C-D5CrD-D8CxC-D2DpB-D4DrB-D5DpB-DhGjChGiB9EhGkBxBhGnB9EhGqBvGhGrBjChGtBjChGvBUhGwB5BhGxBpGhG2B5BhG8B7DhG9BlDhG_B7DhGgC7ChGhCchGjC7ChGnC7ChGvC7ChGxC7ChGzCxBhG0C_FhG1CzChG2C3GhG3CpGhG5CrGhG8C3GhG-CvGhGjD1BhGkD1BhGlD1BhGmD7BhGnD1BhGvD1BhGxD1BhGzDlBhG0DxChG2DnEhG3DnEhG5DnEhG-DjChGhGchGzG7ChG2G7ChG6GzChG8GzChGpH1BhGzH1BhG2H1BtGpBMtG9CMtG_CMtG0DOtG2DUtG5DUtG9DMzGsB3CzGuB3CzGvBvCzGhC7CzG0ClCzG2CjDzG3CrCzG4CjEzG5ChDzG8CjDzG_CvCzGhG7C2GsB3C2GuB3C2GvBvC2GhC7C2G0ClC2G2CjD2G3CrC2G4CjE2G5ChD2G8CjD2G_CvC2GhG7C6GsBjC6GuBjC6GvBxD6GhCzC6G_ClD6GhGzC8GsBjC8GuBjC8GvBxD8GhCzC8G_ClD8GhGzChHiB_BhHnB_BhHxBvChH0C3FhH2ClDhH3ClDhH5C9GhH8ClDhH2DnBhH5DnBpHiB7BpHnB7BpHpBbpHxBjCpHhC5BpH0CzGpH2CjFpH3C1DpH4C3BpH5CnIpH8CjFpH9CbpHhDSpH2DhBpH3DVpH4DtBpH5DhBpH6DzBpH9DbpHhG5BpHhHStHpBGtH9CGtH0DItH9DGzHiB7BzHnB7BzHpBbzHxBjCzHhC5BzH0CzGzH2CjFzH3C1DzH4C3BzH5CnIzH8CjFzH9CbzHhDSzH2DhBzH3DVzH4DtBzH5DhBzH6DzBzH9DbzHhG5BzHhHS2HiB7B2HnB7B2HpBb2HxBjC2HhC5B2H0ClD2H2CjF2H3C1D2H4C3B2H5CnI2H8CjF2H9Cb2HhDS2H2DhB2H3DV2H4DtB2H5DhB2H6DzB2H9Db2HhG5B2HhHS6HrBjC6HtBjC6HvBjC6H8BvC6H0ClD6H5CxD6H_CjC6H-DjC8HrBjC8HtBjC8HvBjC8H8BvC8H0ClD8H5CxD8H_CjC8H-DjCtN_KzMsM2JzJjMhMpJzKpehP4WqQ"};
const ART_ICON_DATA = {"crown":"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","medal_1":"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","medal_2":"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","medal_3":"iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAAC/VBMVEUAAACqZjDKhky2cjr+a2qbWiUEAgC5eEP9/f19ov6Ep/3TqYbBfUSgXinZk1j8c3P9fHzSl2v/VlQLBQJ/f///amrj1crWpX3/AAB+of9Vqv/cyLjv6OMtGAtVAAB1Ojp9of+WWCbYsZL/amrt49z///8vJAl8SB27hFgAAP8eEQUtAAAqFRVQKCh/AABmZjOUWSqIUSWpajazcjyqqv/BeT7DjWLUu6f/Pz//bW3/amr4aWjltY0WFgAA//9WNBdaNBVVVQBoPBV1RBx/fwB/fz96nfp+pf9/ov90pv9///+BSyCFpP+Ao/+Ntf+nZjKvcj68knEeEQgiFgdILRtes/9lPBptSCR2RyV1SCV/f39/f6p/n/99n/9/o/+ZMzOBTiSLUB+QXTOZXS6fYzOfYC2UdFWcnNeAl+CRmuqDoP+Aof+qVVWsaTSvcD62dUK/f3+/hrWmkHmok9WqqlWuo7LYe5fBhFDMnXjPonnWpn/TpoHfz8Le0MX/AP//YVP/aWn/a2vgiXL/qqoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADGkCJ/AAAA/3RSTlMB/f7+/fsu/v/9/P39/P/+Bf4FUAK6//sBuQP//zADBM/O/s//AQ6r/wFSBgwGAgWSqJLTA//2/wQqToT/CwEahgOFkQIE/i5UagKuFb3/0mX/OkMcG2oHboICBghDgAVVwlViqsYYDYX/I4kDqYONBP8X/wP7/quDa4SY//8BbhFm+wMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAObymMAAADFElEQVR42q2W51PbQBDF93zoDqvggrEMNgQbY2oIvSf03tN77733nn88u6czYSxL5APPYxiP32/37a2kMcBBrTcpDbfTh0zSUxyOSu2w2bjVSNpagVQcJhq04tBenUilWrdN0vZ1SI3DVKwmFsN3Wzwo1DBcM6Mks/Xq90yyrcbTJCQDQw23amIVYDLm+dv+ZAKnSMGaBhoBGjwg9guCj+lU12ZUEaZ5LqkD1fzMtENIiye6xdoP3WAKxiEMeGzqFuUGExC6uHVoJMCMvvHssYZwPzR1rXjA+3KDTDJ83bg8E/2PdIPgpf2bYhVXHX2lgcnQkdXJXn7QGl1eLi8tHs8cArzsgofmOyvhuonEbzxTOBZqzyzB/c+W5boWyXXdj69DiT6AT9Y0WguWlju6C3PB/rdXvkxPW4WCmxjt7OwcTSQiko8M9jztCwBOwIcESTIlw2Fccj7yLCjVDXgRQXGHSfofsTkzGBJ8EEtVrb9LNob2urqIhyDBOeN3qvVYnJuxlR/tJA/hSOBrpmXRBxyH5+R3lN+WErNgC9sj+vHryg3AWUxuO5z80krncmkLCSkxFaoElRtfgtsRmwJhB5muVfrKEMAzQN30TXEBBjEAw6J1PIvmLEEWK7fwZyrBEJ1ohIBvuZzFGWJZZkuugHvQ45t6yEuEg+DEDqdcFrNxDQTsVLpboJljIuYdZt2Ilc3V1o5xW2rAaUZLJYBxNRBRYxT3mFQAjm1UAgBiiABbA3tjNHSBrgw1Q174RhA72N/g5JadOAMbQ4IaBAAluGtTXNu2papNp1Qrcc0KGIDeCqAXLlI1R0qbUZpiEf+klZ+A8z6gBM1Mtcc5Zc7bdG6/gXG6yh5EP12XRDBmpYvFtCX3Gyz4Z4aTcIauS8eg24ztS/mNbvzaL3GJjEhgNqWyn82LqreoEAN8v6gub9AMHaI6gEReE2VhQ4fdCvIjUT+gazuO4dCNgO+OehH8JBNigR0QXUTzQoQ9K4Wo33AOnBGWF+EPYyFE9+xGngbId8x2i8P8HiLqlcT/2MuIp6P4CfMX2MFOlGkczEMAAAAASUVORK5CYII=","trophy":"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","fire":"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","chart":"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","flag":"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","car":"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","calendar":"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","megaphone":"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","judge":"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","stopwatch":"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","swords":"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","target":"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"};
// @@ART-DATA-END
