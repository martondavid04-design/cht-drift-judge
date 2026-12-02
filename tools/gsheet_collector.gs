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
const DC_IMAGE_URL = 'https://quickchart.io/chart'; // a dobogó-kép rajzolója (Chart.js; ha nem megy: kép nélkül)
const QC_CREATE = 'https://quickchart.io/chart/create';   // 0.5.0: rövid kép-cím (a logóhoz és a játékbeli gombhoz)
const QC_WATERMARK = 'https://quickchart.io/watermark';   // 0.5.0: logó a Facebook-képre (LOGO_URL a Script Properties-ben)
const QC_GRAPHVIZ = 'https://quickchart.io/graphviz';     // 0.5.0: az ágrajz képe (Graphviz)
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
function dcTrack_(t) { return trackName_(t); }
function dcShortTime_(t) { return String(t || '').replace(/:\d\d$/, ''); }

// Egy kérés a webhookra. method: post | patch | delete. png: kép (Blob) vagy null.
// keep (0.5.1): an edit without new pictures keeps the message's pictures (the live standing changes every
// few seconds, the bracket picture only when a battle is decided)
function dcSend_(hook, method, msgId, payload, png, keep) {
  const url = hook + (msgId ? '/messages/' + msgId : '') + (method === 'post' ? '?wait=true' : '');
  const opt = { method: method, muteHttpExceptions: true };
  if (method !== 'delete') {
    const body = JSON.parse(JSON.stringify(payload));
    body.allowed_mentions = { parse: [] };
    const files = png ? (Array.isArray(png) ? png.filter(function (x) { return x; }) : [png]) : [];
    if (files.length) {
      body.attachments = files.map(function (f, i) { return { id: i, filename: f.getName() }; });
      opt.payload = { payload_json: JSON.stringify(body) };
      files.forEach(function (f, i) { opt.payload['files[' + i + ']'] = f; });
    } else {
      if (method === 'patch' && !keep) body.attachments = [];
      opt.contentType = 'application/json';
      opt.payload = JSON.stringify(body);
    }
  }
  const res = UrlFetchApp.fetch(url, opt);
  let data = null;
  try { data = JSON.parse(res.getContentText() || 'null'); } catch (err) { data = null; }
  return { code: res.getResponseCode(), data: data };
}

// Új üzenet vagy a régi szerkesztése (ha közben törölték: új). Visszaadja az üzenet azonosítóját vagy null-t.
function dcPublish_(hook, msgId, payload, png, where) {
  let r = null;
  if (msgId) {
    r = dcSend_(hook, 'patch', msgId, payload, png);
    if (r.code === 200) return msgId;
    if (r.code !== 404) { dcLog_(where, 'szerkesztés: HTTP ' + r.code, r.data); return null; }
  }
  r = dcSend_(hook, 'post', null, payload, png);
  if (r.code === 200 && r.data && r.data.id) return String(r.data.id);
  dcLog_(where, 'küldés: HTTP ' + r.code, r.data);
  return null;
}

// Dobogó-kép (Chart.js a QuickChart-on). top: [{ name, line }] az 1., 2., 3. helyezett. Hiba esetén null.
// extra: the 4th–8th place under the podium (the Facebook picture). QuickChart does not run drawing plugins
// (afterDraw gets no canvas – the picture failed with HTTP 400 until 0.5.2), so the list is the label of a second,
// label-only x axis: one multi-line label in the middle, under the 1st place.
function dcPodiumChart_(title, subtitle, top, extra) {
  const idx = [1, 0, 2].filter(function (i) { return top[i]; });
  const J = function (v) { return JSON.stringify(v); };
  const list = (extra || []).map(function (x) { return String(x).slice(0, 48); }).slice(0, 8);
  const k = list.length ? 1.2 : 1;   // the square Facebook picture is 1080 wide (the Discord one 900): bigger letters
  const names = idx.map(function (i) { return String(top[i].name).slice(0, 32); });
  const lines = idx.map(function (i) { return String(top[i].line || '').slice(0, 40); });
  const places = idx.map(function (i) { return String(i + 1); });
  const h = { 0: 3.0, 1: 2.25, 2: 1.6 };
  const colors = { 0: '#E8B923', 1: '#B8C1CB', 2: '#C47A3D' };
  // a long name gets a smaller font, so it stays above its own step
  const fs = names.map(function (n) { return Math.round(k * (n.length > 22 ? 16 : (n.length > 18 ? 19 : (n.length > 14 ? 21 : 24)))); });
  const xAxes = "[{ id: 'p', display: false, barPercentage: 1.0, categoryPercentage: 0.94 }" +
    (list.length ? ", { id: 'list', type: 'category', position: 'bottom', labels: " + J(['', list, '']) + ", gridLines: { display: false, drawBorder: false }," +
      " ticks: { fontColor: '#FFFFFF', fontSize: 30, fontStyle: 'bold', lineHeight: 1.5, autoSkip: false, maxRotation: 0, minRotation: 0, padding: 24 } }" : '') + "]";
  return "{ type: 'bar', data: { labels: " + J(places) + ", datasets: [{ data: " + J(idx.map(function (i) { return h[i]; })) +
    ", backgroundColor: " + J(idx.map(function (i) { return colors[i]; })) + ", borderWidth: 0, xAxisID: 'p', datalabels: { labels: {" +
    " place: { anchor: 'start', align: 'end', offset: 14, color: 'rgba(20,20,24,0.55)', font: { size: " + Math.round(72 * k) + ", weight: 'bold' }," +
    " formatter: function (v, ctx) { return " + J(places) + "[ctx.dataIndex]; } }," +
    " name: { anchor: 'end', align: 'end', offset: 8, color: '#FFFFFF', textAlign: 'center', font: function (ctx) { return { size: " + J(fs) + "[ctx.dataIndex], weight: 'bold' }; }," +
    " formatter: function (v, ctx) { return [" + J(names) + "[ctx.dataIndex], " + J(lines) + "[ctx.dataIndex]]; } } } } }] }," +
    " options: { layout: { padding: { top: 10, left: 50, right: 50, bottom: " + (list.length ? 30 : 0) + " } }, legend: { display: false }," +
    " title: { display: true, text: " + J([String(title).slice(0, 70), String(subtitle).slice(0, 90)]) + ", fontColor: '#FFFFFF', fontSize: " + Math.round(26 * k) + ", padding: 24 }," +
    " scales: { xAxes: " + xAxes + ", yAxes: [{ display: false, ticks: { min: 0, max: 4.1 } }] }," +
    " plugins: { datalabels: { clip: false } } } }";
}
function dcPodium_(title, subtitle, top) {
  if (String(dcProps_().getProperty('DISCORD_IMAGE') || '1') === '0' || !top || !top.length) return null;
  try {
    const res = UrlFetchApp.fetch(DC_IMAGE_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ version: '2', backgroundColor: '#2B2D31', width: 900, height: 500, devicePixelRatio: 2, format: 'png',
        chart: dcPodiumChart_(title, subtitle, top) }) });
    if (res.getResponseCode() !== 200) { dcLog_('kép', 'QuickChart HTTP ' + res.getResponseCode(), {}); return null; }
    const b = res.getBlob();
    if (String(b.getContentType()).indexOf('image/png') !== 0) return null;
    return b.setName('dobogo.png');
  } catch (err) { dcLog_('kép', String(err)); return null; }
}

// TOP ---------------------------------------------------------------------------------------------
function dcTopScope_() { return String(dcProps_().getProperty('DISCORD_TOP_SCOPE') || 'track') === 'all' ? 'all' : 'track'; }
function dcTopKey_(track, layout) { return 'dc_top_' + dcHash_(dcTopScope_() === 'all' ? '*' : track + '|' + layout); }
function dcTopPayload_(track, layout, res) {
  const all = track === '*';
  const medal = ['🥇', '🥈', '🥉'];
  const lines = res.top.slice(0, 5).map(function (e, i) {
    return (medal[i] || ('**' + (i + 1) + '.**')) + ' **' + dcEsc_(e.name) + '** — **' + dcNum_(e.final) + '** pont\n' +
      ' Line ' + dcNum_(e.line) + ' · Angle ' + dcNum_(e.angle) + ' · Stílus ' + dcNum_(e.style) + ' · ' + dcShortTime_(e.time) +
      (e.car ? ' · ' + dcEsc_(e.car) : '') + (all ? ' · ' + dcEsc_(dcTrack_(e.track)) + (e.layout ? ' / ' + dcEsc_(e.layout) : '') : '');
  });
  const title = all ? '🏆 TOP 5 – minden pálya' : '🏆 TOP 5 – ' + dcTrack_(track) + (layout ? ' · ' + layout : '');
  // 0.5.0 (F34): the best run of every car (when more than one car drove here)
  const fields = [];
  const byCar = res.byCar || [];
  if (byCar.length >= 2) {
    fields.push({ name: 'Autónként a legjobb', value: byCar.slice(0, 8).map(function (e) {
      return '**' + dcEsc_(e.car) + '**: ' + dcEsc_(e.name) + ' – ' + dcNum_(e.final); }).join('\n').slice(0, 1000) });
  }
  return {
    embeds: [{
      title: title.slice(0, 250),
      description: (lines.join('\n') || 'Még nincs értékelhető futás.').slice(0, 4000),
      fields: fields,
      color: 0xE8B923,
      footer: { text: 'Pilótánként a legjobb futás – a pilóta saját gépének eredménye, szerveren, nullás és bírói levonás nélkül · ' +
        res.drivers + ' pilóta, ' + res.runs + ' futás · CHT Drift Judge' },
      timestamp: new Date().toISOString()
    }]
  };
}
// force: akkor is küldi, ha nem változott (kézi frissítés)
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
    (res.byCar || []).slice(0, 8).map(function (e) { return [e.car, e.name, Math.round(e.final * 1000)]; })]);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  // 0.5.0 (F21): a new track record gets a short message of its own (editing the TOP message notifies nobody)
  const first = res.top[0];
  if (first && st.first && !force && (st.first.name !== first.name || Number(first.final) > Number(st.first.final) + 1e-9)) {
    dcRecord_(hook, all ? '' : dcTrack_(track) + (layout ? ' · ' + layout : ''), first, st.first);
  }
  const payload = dcTopPayload_(track, layout, res);
  const top3 = res.top.slice(0, 3).map(function (e) { return { name: e.name, line: dcNum_(e.final) + ' pont' }; });
  const png = dcPodium_(payload.embeds[0].title.replace(/^🏆 /, ''), 'Minden idők legjobbjai · CHT Drift Judge', top3);
  if (png) payload.embeds[0].image = { url: 'attachment://' + png.getName() };
  const id = dcPublish_(hook, st.id, payload, png, 'TOP');
  if (!id) return 'hiba';
  const last = res.top[res.top.length - 1];
  const cars = {};
  (res.byCar || []).slice(0, 20).forEach(function (e) { cars[e.car] = e.final; });
  dcSetState_(key, { id: id, sig: sig, track: track, layout: layout, count: res.top.length, min: last ? last.final : 0, at: now_(),
    first: first ? { name: first.name, final: first.final } : null, cars: cars });
  return st.id === id ? 'szerkesztve' : 'elküldve';
}
function dcRecord_(hook, where, e, prev) {
  const text = '🔥 **Új pályacsúcs**' + (where ? ' – ' + dcEsc_(where) : '') + ': **' + dcEsc_(e.name) + '** ' + dcNum_(e.final) + ' pont' +
    (e.car ? ' (' + dcEsc_(e.car) + ')' : '') + (prev ? '\nAz előző: ' + dcEsc_(prev.name) + ' – ' + dcNum_(prev.final) : '');
  const r = dcSend_(hook, 'post', null, { content: text.slice(0, 1900) });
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

function dcEventPayload_(ev) {
  const quali = (ev.quali && ev.quali.table) || [];
  const st = dcStandings_(ev);
  const medal = ['🥇', '🥈', '🥉'];
  const head = [];
  const name = String(ev.name || 'CHT verseny').slice(0, 120);
  head.push('**Pálya:** ' + dcEsc_(dcTrack_(ev.track)) + (ev.layout ? ' · ' + dcEsc_(ev.layout) : '') + ' · ' + dcEsc_(String(ev.created || '').slice(0, 10)));
  const body = [];
  const live = dcLive_(ev);
  if (live) { body.push(live); body.push(''); }
  let status = '', done = false;
  if (ev.phase === 'done') {
    done = true;
    status = 'Végeredmény';
    st.filter(function (e) { return e.place && e.place <= 3; }).forEach(function (e) {
      body.push(medal[e.place - 1] + ' **' + dcEsc_(e.name) + '** – ' + dcEsc_(dcStageName_(e)));
    });
    const rest = st.filter(function (e) { return !(e.place && e.place <= 3); });
    if (rest.length) {
      body.push('');
      body.push('```');
      rest.slice(0, 40).forEach(function (e) {
        const pos = e.place ? (e.place + '.') : (e.range ? e.range + '.' : '–');
        body.push((pos + '      ').slice(0, 7) + (dcPlain_(e.name) + '                         ').slice(0, 24) + ' ' + dcPlain_(e.out ? (e.why || 'kiesett') : e.stage) +
          (e.quali && e.stage !== 'Kvalifikáció' ? ' (kvali ' + e.quali + '.)' : ''));
      });
      body.push('```');
    }
    const jl = dcJudgesLine_(ev);
    if (jl) { body.push(''); body.push(jl); }
  } else if (ev.phase === 'bracket' && ev.bracket) {
    const rounds = ev.bracket.rounds || [];
    let current = null;
    rounds.forEach(function (r) {
      if (current) return;
      (r.battles || []).forEach(function (b) { if (!current && b.a && b.b && !b.winner) current = r; });
    });
    status = 'Top ' + ev.bracket.size + (current ? ' · most: ' + current.name : '');
    const decided = [];
    rounds.forEach(function (r) {
      (r.battles || []).forEach(function (b) {
        if (b.winner && b.a && b.b) {
          const w = b.winner === 'a' ? b.a : b.b, l = b.winner === 'a' ? b.b : b.a;
          decided.push(r.name + ': **' + dcEsc_(w) + '** › ' + dcEsc_(l) + (b.omt ? ' (One More Time után)' : ''));
        }
      });
    });
    if (decided.length) { body.push('**Csaták**'); decided.slice(-12).forEach(function (x) { body.push(x); }); body.push(''); }
    const alive = [];
    const lost = {};
    rounds.forEach(function (r) { (r.battles || []).forEach(function (b) { if (b.winner && b.a && b.b) lost[b.winner === 'a' ? b.b : b.a] = true; }); });
    rounds.forEach(function (r) { (r.battles || []).forEach(function (b) { [b.a, b.b].forEach(function (n) { if (n && !lost[n] && alive.indexOf(n) < 0) alive.push(n); }); }); });
    if (alive.length) body.push('**Még versenyben:** ' + alive.map(dcEsc_).join(', '));
    const out = st.filter(function (e) { return e.stage !== 'Kvalifikáció' && (e.place || e.range); });
    if (out.length) {
      body.push('');
      body.push('**Kiesett**');
      out.forEach(function (e) { body.push((e.place ? e.place + '.' : e.range + '.') + ' ' + dcEsc_(e.name) + ' – ' + dcEsc_(e.stage)); });
    }
  } else {
    const ok = quali.filter(function (q) { return q.status === 'ok'; });
    status = 'Kvalifikáció · ' + ok.length + ' pilóta';
    body.push('```');
    quali.slice(0, 40).forEach(function (q) {
      const b = q.best, s2 = q.second;
      const v = function (r) { return r ? (r.zero ? 'nullás' : dcNum_(r.final)) : '–'; };
      if (q.status === 'ok') body.push((q.place + '.     ').slice(0, 5) + (dcPlain_(q.name) + '                         ').slice(0, 24) + ' ' + (v(b) + '      ').slice(0, 7) + ' ' + v(s2));
      else if (q.status === 'out') body.push('–    ' + (dcPlain_(q.name) + '                         ').slice(0, 24) + ' ' + dcPlain_(q.why || 'kiesett'));
    });
    body.push('```');
  }
  const payload = {
    embeds: [{
      title: ('🏁 ' + name + ' – ' + status).slice(0, 250),
      description: (head.concat([''], body).join('\n')).slice(0, 4000),
      color: done ? 0x57F287 : 0x5865F2,
      footer: { text: 'CHT Drift Judge · ' + (done ? 'a verseny véget ért' : 'élő állás, frissül') + ' · ' + (ev.rev ? 'v' + ev.rev : '') },
      timestamp: new Date().toISOString()
    }]
  };
  return { payload: payload, done: done, top3: done ? st.filter(function (e) { return e.place && e.place <= 3; }).map(function (e) { return { name: e.name, line: e.stage }; }) : null };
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
  const r = dcEventPayload_(ev);
  const sig = dcHash_([r.payload.embeds[0].title, r.payload.embeds[0].description]);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  let png = null;
  const images = [];
  const sub = dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '') + ' · ' + String(ev.created || '').slice(0, 10);
  // F55: only the live line changed (the bracket picture is the same): the message is edited, its picture kept
  let bsig = '';
  if (ev.bracket && (ev.phase === 'bracket' || ev.phase === 'done')) { try { bsig = dcHash_(dcBracketDot_(ev) || ''); } catch (err) { bsig = ''; } }
  if (!r.done && st.id && st.img && bsig && st.bsig === bsig) {
    r.payload.embeds[0].image = { url: 'attachment://' + st.img };
    const k = dcSend_(hook, 'patch', st.id, r.payload, null, true);
    if (k.code === 200) { dcSetState_(key, { id: st.id, sig: sig, at: now_(), bsig: bsig, img: st.img }); return 'szerkesztve'; }
    if (k.code !== 404) { dcLog_('verseny', 'szerkesztés: HTTP ' + k.code, k.data); return 'hiba'; }
    st.id = null;   // deleted meanwhile: a new message with the picture
  }
  if (r.done && r.top3 && r.top3.length) {
    png = dcPodium_(String(ev.name || 'CHT verseny') + ' – végeredmény', sub, r.top3);
    if (png) { r.payload.embeds[0].image = { url: 'attachment://' + png.getName() }; images.push(png); }
    // 0.5.0 (F22): a square picture for Facebook (podium + 4–8., with the logo if LOGO_URL is set)
    const fb = dcFacebook_(ev);
    if (fb) images.push(fb);
  }
  // 0.5.0 (F23): the bracket as a picture (during the bracket as the message's picture, at the end attached)
  let img = '';
  if (ev.bracket && (ev.phase === 'bracket' || ev.phase === 'done')) {
    const br = dcBracketImage_(ev);
    if (br) {
      if (!r.done) { r.payload.embeds[0].image = { url: 'attachment://' + br.getName() }; img = br.getName(); }
      images.push(br);
    }
  }
  const id = dcPublish_(hook, st.id, r.payload, images.length ? images : null, 'verseny');
  if (!id) return 'hiba';
  dcSetState_(key, { id: id, sig: sig, at: now_(), bsig: img ? bsig : '', img: img });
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
// top&track=…&layout=… | event&id=… | preview&kind=top&track=…&layout=… / preview&kind=event&id=…
function discordAdmin_(p) {
  const what = String(p.do || 'status');
  const mask = function (u) { return u ? u.replace(/\/[\w-]+$/, '/…' + u.slice(-4)) : ''; };
  if (what === 'status') {
    const props = dcProps_().getProperties();
    return { ok: true, top: mask(dcHook_('top')), event: mask(dcHook_('event')), scope: dcTopScope_(),
      image: String(props.DISCORD_IMAGE || '1') !== '0', messages: Object.keys(props).filter(function (k) { return k.indexOf('dc_') === 0; }).length };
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
  if (what === 'test') {
    const kind = p.kind === 'event' ? 'event' : 'top';
    const hook = dcHook_(kind);
    if (!hook) return { ok: false, error: 'nincs webhook' };
    const r = dcSend_(hook, 'post', null, { content: '✅ CHT Drift Judge: ez a csatorna kapja ' + (kind === 'top' ? 'a TOP 5 listát.' : 'a verseny állását és végeredményét.') });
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
    if (p.kind === 'event') {
      const ev = eventLoad_(p.id);
      return ev ? { ok: true, payload: dcEventPayload_(ev) } : { ok: false, error: 'nincs ilyen verseny' };
    }
    const track = runTrack_(p.track) || '*';
    const res = top_({ track: track, layout: String(p.layout || ''), days: 0, n: 5 });
    return { ok: true, payload: dcTopPayload_(track, String(p.layout || ''), res), chart: dcPodiumChart_('TOP 5', 'előnézet', res.top.slice(0, 3).map(function (e) { return { name: e.name, line: dcNum_(e.final) + ' pont' }; })) };
  }
  return { ok: false, error: 'do' };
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

// Facebook-kép (F22): négyzetes (1080×1080) eredménykép – dobogó, alatta a 4–8. hely, a verseny neve; ha a
// Script Properties-ben van LOGO_URL (https kép), a logó a bal felső sarokba kerül (QuickChart watermark).
function dcFacebookBody_(ev) {
  const st = dcStandings_(ev);
  const top3 = st.filter(function (e) { return e.place && e.place <= 3; }).map(function (e) { return { name: e.name, line: e.stage }; });
  if (!top3.length) return null;
  const rest = st.filter(function (e) { return e.place && e.place >= 4 && e.place <= 8; }).map(function (e) { return e.place + '. ' + e.name; });
  const title = String(ev.name || 'CHT verseny') + ' – végeredmény';
  const sub = dcTrack_(ev.track) + (ev.layout ? ' · ' + ev.layout : '') + ' · ' + String(ev.created || '').slice(0, 10);
  return { version: '2', backgroundColor: '#2B2D31', width: 1080, height: 1080, devicePixelRatio: 2, format: 'png',
    chart: dcPodiumChart_(title, sub, top3, rest) };
}
function dcFacebook_(ev) {
  if (String(dcProps_().getProperty('DISCORD_IMAGE') || '1') === '0') return null;
  const body = dcFacebookBody_(ev);
  if (!body) return null;
  try {
    const logo = String(dcProps_().getProperty('LOGO_URL') || '').trim();
    if (logo) {
      const c = UrlFetchApp.fetch(QC_CREATE, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body) });
      const d = c.getResponseCode() === 200 ? JSON.parse(c.getContentText() || '{}') : null;
      if (d && d.url) {
        const w = UrlFetchApp.fetch(QC_WATERMARK, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
          payload: JSON.stringify({ mainImageUrl: d.url, markImageUrl: logo, markRatio: 0.2, position: 'topLeft', margin: 30 }) });
        if (w.getResponseCode() === 200 && String(w.getBlob().getContentType()).indexOf('image/png') === 0) return w.getBlob().setName('facebook.png');
        dcLog_('Facebook-kép', 'logó: HTTP ' + w.getResponseCode(), {});
      }
    }
    const res = UrlFetchApp.fetch(DC_IMAGE_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body) });
    if (res.getResponseCode() !== 200) { dcLog_('Facebook-kép', 'QuickChart HTTP ' + res.getResponseCode(), {}); return null; }
    const b = res.getBlob();
    if (String(b.getContentType()).indexOf('image/png') !== 0) return null;
    return b.setName('facebook.png');
  } catch (err) { dcLog_('Facebook-kép', String(err)); return null; }
}
// A játék „Facebook-kép” gombja: egy megnyitható kép-cím (a logóval, ha van).
function fbImageUrl_(id) {
  const ev = eventLoad_(id);
  if (!ev) return { ok: false, error: 'nincs ilyen verseny' };
  const body = dcFacebookBody_(ev);
  if (!body) return { ok: false, error: 'még nincs végeredmény' };
  const c = UrlFetchApp.fetch(QC_CREATE, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify(body) });
  const d = c.getResponseCode() === 200 ? JSON.parse(c.getContentText() || '{}') : null;
  if (!d || !d.url) return { ok: false, error: 'QuickChart HTTP ' + c.getResponseCode() };
  const logo = String(dcProps_().getProperty('LOGO_URL') || '').trim();
  const url = logo ? QC_WATERMARK + '?mainImageUrl=' + encodeURIComponent(d.url) + '&markImageUrl=' + encodeURIComponent(logo) +
    '&markRatio=0.2&position=topLeft&margin=30' : d.url;
  return { ok: true, url: url };
}

// Ágrajz-kép (F23): Graphviz (QuickChart) – körönként egy oszlop, a továbbjutó zölden, a győztes a végén.
function htmlEsc_(v) { return String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function dcBracketDot_(ev) {
  const rounds = (ev.bracket && ev.bracket.rounds) || [];
  if (!rounds.length) return '';
  const nid = function (r, i) { return 'b' + r + '_' + i; };
  const lines = ['digraph G {', 'rankdir=LR; bgcolor="#2B2D31"; nodesep=0.25; ranksep=0.6; pad=0.3;',
    'node [shape=plaintext, fontname="Helvetica", fontsize=13, fontcolor="#FFFFFF"]; edge [color="#6D6F78", arrowhead=none];'];
  rounds.forEach(function (round, r) {
    const ids = [];
    lines.push('t' + r + ' [label=<<B>' + htmlEsc_(round.name || ('Top ' + (round.battles || []).length * 2)) + '</B>>, fontcolor="#B5BAC1"];');
    (round.battles || []).forEach(function (b, i) {
      const row = function (side) {
        const n = b[side];
        const seed = side === 'a' ? b.seedA : b.seedB;
        const won = b.winner === side;
        const txt = n ? (seed ? '(' + seed + ') ' : '') + n : (b.bye ? '– (bye)' : '…');
        const col = n ? (b.winner ? (won ? '#57F287' : '#80848E') : '#FFFFFF') : '#80848E';
        return '<TR><TD ALIGN="LEFT" WIDTH="190"><FONT COLOR="' + col + '">' + (won ? '<B>' + htmlEsc_(txt) + '</B>' : htmlEsc_(txt)) + '</FONT></TD></TR>';
      };
      lines.push(nid(r, i) + ' [label=<<TABLE BORDER="1" COLOR="' + (b.winner ? '#3BA55C' : '#4F545C') + '" CELLBORDER="0" CELLSPACING="0" CELLPADDING="5" BGCOLOR="#1E1F22">' +
        row('a') + row('b') + (b.omt ? '<TR><TD ALIGN="RIGHT"><FONT COLOR="#FEE75C" POINT-SIZE="10">OMT</FONT></TD></TR>' : '') + '</TABLE>>];');
      ids.push(nid(r, i));
      if (r + 1 < rounds.length) lines.push(nid(r, i) + ' -> ' + nid(r + 1, Math.floor(i / 2)) + ';');
    });
    lines.push('{ rank=same; t' + r + '; ' + ids.join('; ') + '; }');
    if (ids.length) lines.push('t' + r + ' -> ' + ids[0] + ' [style=invis];');
  });
  const last = rounds[rounds.length - 1].battles[0];
  const champ = last && last.winner ? (last.winner === 'a' ? last.a : last.b) : null;
  lines.push('champ [label=<<TABLE BORDER="1" COLOR="' + (champ ? '#E8B923' : '#4F545C') + '" CELLBORDER="0" CELLPADDING="8" BGCOLOR="#1E1F22"><TR><TD><FONT COLOR="#B5BAC1" POINT-SIZE="10">GYŐZTES</FONT></TD></TR><TR><TD><FONT COLOR="' + (champ ? '#E8B923' : '#80848E') + '" POINT-SIZE="16"><B>' + htmlEsc_(champ || '?') + '</B></FONT></TD></TR></TABLE>>];');
  lines.push(nid(rounds.length - 1, 0) + ' -> champ;');
  lines.push('}');
  return lines.join('\n');
}
function dcBracketImage_(ev) {
  if (String(dcProps_().getProperty('DISCORD_IMAGE') || '1') === '0') return null;
  const dot = dcBracketDot_(ev);
  if (!dot) return null;
  try {
    const res = UrlFetchApp.fetch(QC_GRAPHVIZ, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ graph: dot, layout: 'dot', format: 'png' }) });
    if (res.getResponseCode() !== 200) { dcLog_('ágrajz', 'QuickChart HTTP ' + res.getResponseCode(), {}); return null; }
    const b = res.getBlob();
    if (String(b.getContentType()).indexOf('image/png') !== 0) return null;
    return b.setName('agrajz.png');
  } catch (err) { dcLog_('ágrajz', String(err)); return null; }
}

// Verseny-bejelentő (F24): a versenyigazgató gombjára (ev.announceSeq nő) egy üzenet a verseny-csatornára.
function dcAnnounce_(ev) {
  const hook = dcHook_('event');
  if (!hook || !ev || !ev.id || ev.discord === false) return '';
  const seq = Number(ev.announceSeq || 0);
  if (!(seq > 0)) return '';
  const key = 'dc_ann_' + String(ev.id).replace(/[^\w-]/g, '').slice(0, 40);
  const st = dcState_(key) || {};
  if (st.seq !== undefined && Number(st.seq) >= seq) return '';
  const lines = ['**Pálya:** ' + dcEsc_(dcTrack_(ev.track)) + (ev.layout ? ' · ' + dcEsc_(ev.layout) : '')];
  if (ev.start) lines.push('**Kezdés:** ' + dcEsc_(String(ev.start).slice(0, 60)));
  if (ev.season) lines.push('**Bajnokság:** ' + dcEsc_(ev.season) + (ev.round ? ' · ' + dcEsc_(ev.round) : ''));
  lines.push('**Versenyigazgató:** ' + dcEsc_(ev.director && ev.director.name || '?'));
  lines.push('');
  lines.push('Kvalifikáció: 2 futás, a jobb számít · utána Top ' + (ev.bracket && ev.bracket.size ? ev.bracket.size : '32 / 16 / 8') + ' tandem tábla.');
  if (ev.note) lines.push(dcEsc_(String(ev.note).slice(0, 300)));
  const r = dcSend_(hook, 'post', null, { embeds: [{ title: ('📣 ' + String(ev.name || 'CHT verseny')).slice(0, 250), description: lines.join('\n').slice(0, 3000),
    color: 0xFEE75C, footer: { text: 'CHT Drift Judge · az állás ebben a csatornában frissül' }, timestamp: new Date().toISOString() }] });
  if (r.code !== 200) { dcLog_('bejelentés', 'HTTP ' + r.code, r.data); return 'bejelentés: hiba'; }
  dcSetState_(key, { seq: seq === 1e9 ? (Number(st.seq) || 0) + 1 : seq, at: now_() });
  return 'bejelentve';
}

// Heti összefoglaló (F26): hétfőn reggel 8 után az első futáskor (időzítő nélkül: nem kell új engedély),
// a TOP csatornára – az előző hét legjobb futásai, hány futás / pilóta, ki javított a legtöbbet.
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
// from: a hét hétfője (yyyy-MM-dd); null = az előző hét
function dcWeekly_(from) {
  const hook = dcHook_('top');
  if (!hook) return 'nincs webhook';
  const start = from || dayStr_(new Date(new Date(mondayOf_(new Date()) + 'T12:00:00').getTime() - 7 * 86400000));
  const end = dayStr_(new Date(new Date(start + 'T12:00:00').getTime() + 7 * 86400000));
  const sh = sheet_('Futások');
  const last = sh.getLastRow();
  const a = last >= 2 ? sh.getRange(2, 1, last - 1, 14).getValues() : [];
  const b = last >= 2 ? sh.getRange(2, 26, last - 1, 2).getValues() : [];
  const week = [], before = {}, drivers = {};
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
    const k = name + '|' + clean_(r[5]) + '|' + clean_(r[6]).trim();
    if (day < start) { if (ok && (!(k in before) || fin > before[k])) before[k] = fin; continue; }
    if (day >= end) continue;
    runs++;
    drivers[name] = true;
    if (ok) week.push({ name: name, final: fin, track: clean_(r[5]), layout: clean_(r[6]).trim(), car: clean_(r[4]), k: k });
  }
  if (!runs) return 'üres hét';
  week.sort(function (x, y) { return y.final - x.final; });
  const best = {};
  week.forEach(function (e) { if (!(e.k in best) || e.final > best[e.k].final) best[e.k] = e; });
  let improved = null;
  Object.keys(best).forEach(function (k) {
    if (!(k in before)) return;
    const gain = best[k].final - before[k];
    if (gain > 0 && (!improved || gain > improved.gain)) improved = { e: best[k], gain: gain, from: before[k] };
  });
  const medal = ['🥇', '🥈', '🥉'];
  const seen = {};
  const top = [];
  week.forEach(function (e) { if (top.length < 3 && !seen[e.name]) { seen[e.name] = true; top.push(e); } });
  const lines = ['**' + runs + '** futás · **' + Object.keys(drivers).length + '** pilóta', ''];
  top.forEach(function (e, i) {
    lines.push(medal[i] + ' **' + dcEsc_(e.name) + '** – ' + dcNum_(e.final) + ' pont · ' + dcEsc_(dcTrack_(e.track)) + (e.layout ? ' / ' + dcEsc_(e.layout) : '') + (e.car ? ' · ' + dcEsc_(e.car) : ''));
  });
  if (improved) {
    lines.push('');
    lines.push('📈 **A hét javulása:** ' + dcEsc_(improved.e.name) + ' +' + dcNum_(improved.gain) + ' pont (' + dcNum_(improved.from) + ' → ' + dcNum_(improved.e.final) + ', ' +
      dcEsc_(dcTrack_(improved.e.track)) + ')');
  }
  const r = dcSend_(hook, 'post', null, { embeds: [{ title: ('📅 Heti összefoglaló – ' + start + ' – ' + dayStr_(new Date(new Date(end + 'T12:00:00').getTime() - 86400000))).slice(0, 250),
    description: lines.join('\n').slice(0, 4000), color: 0x5865F2, footer: { text: 'CHT Drift Judge · a pilóták saját gépének eredményei, nullás nélkül' },
    timestamp: new Date().toISOString() }] });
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
function dcSeasonUpdate_(name, force) {
  const hook = dcHook_('event');
  if (!hook || !name) return 'nincs webhook';
  try { CacheService.getScriptCache().remove(seasonKey_(name)); } catch (err) { /* nem baj */ }
  const s = season_(name);
  if (!s.ok || !s.rows.length) return 'nincs még befejezett forduló';
  const key = 'dc_season_' + dcHash_(name);
  const st = dcState_(key) || {};
  const body = ['```'];
  s.rows.slice(0, 32).forEach(function (e) {
    body.push((e.place + '.     ').slice(0, 5) + (dcPlain_(e.name) + '                         ').slice(0, 24) + ' ' + (String(e.points) + ' pont     ').slice(0, 10) +
      (e.wins ? ' ' + e.wins + ' győzelem' : ''));
  });
  body.push('```');
  const payload = { embeds: [{ title: ('🏆 ' + name + ' – állás').slice(0, 250),
    description: (s.rounds.length + ' forduló: ' + s.rounds.map(dcEsc_).join(', ') + '\n' + body.join('\n')).slice(0, 4000),
    color: 0xE8B923, footer: { text: 'Pontok: 1. 100 · 2. 88 · 3. 81 · 4. 75 · 5–8. 69–66 · 9–16. 50–43 · 17–32. 32–17 · csak kvali 10 · kvali 1–3. +3/+2/+1' },
    timestamp: new Date().toISOString() }] };
  const sig = dcHash_(payload.embeds[0].description);
  if (!force && st.sig === sig && st.id) return 'nem változott';
  const id = dcPublish_(hook, st.id, payload, null, 'bajnokság');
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
