-- CHT Drift Judge – live view: the Élő tab (switchable, reorderable blocks) and the HUD window
-- (switchable, reorderable modules, presets, size and background). CSP only.

local geom = require('src/geom')
local U = require('src/ui_common')
local telemetry = require('src/telemetry')
local modlist = require('src/modlist')
local platform = require('src/platform')
local visibility = require('src/visibility')
local TP = require('src/ui_tandem')

local Live = {}

local stateNames = {
  idle = 'Várakozás – hajts át a START (vagy JUDGING) vonalon',
  started = 'Futás elindult – a bírálat a JUDGING vonalnál kezdődik',
  judging = 'BÍRÁLAT FOLYAMATBAN',
}
local stateColors = { idle = U.col.dim, started = U.col.yellow, judging = U.col.green }

-- HUD modules ---------------------------------------------------------------------------------------

Live.hudItems = {
  { key = 'angle', label = 'Driftszög', desc = 'Középről mutat balra / jobbra. Zöld sáv: célszög fölött, sárga: túldobás, piros: beforgás.' },
  { key = 'speed', label = 'Sebesség', desc = 'km/h, nagy számmal.' },
  { key = 'gear', label = 'Fokozat és fordulatszám', desc = 'Fokozat, rpm és egy sáv, ami a tiltó előtt pirosra vált.' },
  { key = 'steer', label = 'Kormányállás', desc = 'Középről kitérő sáv, fokban.' },
  { key = 'gas', label = 'Gáz', desc = 'Gázpedál 0–100%.' },
  { key = 'brake', label = 'Fék', desc = 'Fékpedál 0–100%.' },
  { key = 'handbrake', label = 'Kézifék', desc = 'Kézifék 0–100%.' },
  { key = 'clutch', label = 'Kuplung', desc = 'Kuplungpedál: 100% = teljesen lenyomva (nincs hajtás).' },
  { key = 'drive', label = 'Hajtás jelző', desc = 'VAN / NINCS (és miért: üres, kuplung, nincs gáz). (A kipörgésjelzőt a megrendelő kérésére kivettük, D26: hibásan mutatott.)' },
  { key = 'zone', label = 'Aktuális zóna', desc = 'Melyik zónában vagy éppen.' },
  { key = 'faults', label = 'Hibaszámláló', desc = '1 kerék, 2 kerék, korrekció, fal utáni mentés, túldobás – a futás alatt.' },
  { key = 'last', label = 'Utolsó futás pontja', desc = 'Futás után a végső pontszám (vagy NULLÁS).' },
  { key = 'summary', label = 'Futás összesítő', desc = 'Futás közben az eddig szerzett zónapont; futás után a végső pont Line / Angle / Stílus bontásban és a hibák.' },
  -- 0.5.2
  { key = 'tandem', label = 'Tandem panel', desc = 'Tandemben (edzés, a saját csatád, vagy amit bíróként / közvetítőként mérsz): a két autó a szögével, a távolság nagy számmal (2 m-ig zöld, 5 m-ig narancs, fölötte piros), ① ajtó · ② tükör · ③ távolság, a chase gázpedálja. A HUD tetején.' },
}

Live.hudPresets = {
  { id = 'practice', label = 'Edzés', desc = 'Élő adatok (szög, sebesség, fokozat, kormány, pedálok, hajtás, zóna, hibák) és a futás összesítője.',
    on = { 'angle', 'speed', 'gear', 'steer', 'gas', 'brake', 'handbrake', 'clutch', 'drive', 'zone', 'faults', 'summary', 'tandem' } },
  { id = 'full', label = 'Részletes', desc = 'Minden modul be van kapcsolva (hangolás, hibakeresés).',
    on = { 'angle', 'speed', 'gear', 'steer', 'gas', 'brake', 'handbrake', 'clutch', 'drive', 'zone', 'faults', 'last', 'summary', 'tandem' } },
  { id = 'minimal', label = 'Minimál', desc = 'Csak a szög, a sebesség, a fokozat, a zóna és az utolsó pont.',
    on = { 'angle', 'speed', 'gear', 'zone', 'last', 'tandem' } },
  { id = 'stream', label = 'Közvetítő', desc = 'Nézőknek: szög, sebesség, kormány, pedálok, zóna, hibák, pont.',
    on = { 'angle', 'speed', 'steer', 'gas', 'brake', 'handbrake', 'zone', 'faults', 'last', 'tandem' } },
}

-- HUD state lives in settings.ui.hudMods = { order, off }. Older versions stored settings.ui.hud[key] = false.
function Live.hudState(app)
  local ui_ = app.settings.ui
  if type(ui_.hudMods) ~= 'table' then
    ui_.hudMods = { order = {}, off = {} }
    if type(ui_.hud) == 'table' then
      for k, v in pairs(ui_.hud) do if v == false then ui_.hudMods.off[k] = true end end
    end
  end
  return modlist.normalize(ui_.hudMods, Live.hudItems)
end

-- Modules that show points are hidden on an online pilot PC when the server keeps the points for the
-- judges (pilotScores = 0 in the server's [SCRIPT_…] section).
local scoreModules = { summary = true } -- 0.5.0 (F08): „Utolsó” stays – without points it shows valid / zero
function Live.hudEnabled(app, key)
  if scoreModules[key] and not platform.canSeeScores() then return false end
  return modlist.isOn(Live.hudState(app), key)
end

-- Élő tab blocks ------------------------------------------------------------------------------------

Live.tabBlocks = {
  { key = 'gauge', label = 'Driftszög és autó adatai', desc = 'A HUD moduljai nagyban (a HUD-nál kikapcsolt modulok itt is rejtve vannak).' },
  { key = 'faults', label = 'Hibaszámláló', desc = 'A futás hibái kategóriánként, a szabállyal együtt.' },
  { key = 'zones', label = 'Zónák eddig', desc = 'Futás közben zónánként a Line, az Angle és a pont.' },
  { key = 'controls', label = 'Futás kezelése', desc = 'Futás lezárása, elvetése, szabad felvétel.' },
  -- 0.5.0
  { key = 'practice', label = 'Tandem edzés', desc = 'Verseny nélkül, mint egy csata: két futás, az 1. után csere, a 2. után kiderül, ki volt a jobb. Közben a tandem panel, futás után a közelség, ① ② ③, a szög, a vonal és a kontaktusok (F35, 0.5.2).' },
  { key = 'testtag', label = 'Teszt jelölése', desc = 'A futások mellé a teszt száma (pl. T82) kerül – a közös táblázatban egy teszt minden futása egyben látszik (F40).' },
}

function Live.tabState(app)
  local ui_ = app.settings.ui
  if type(ui_.liveMods) ~= 'table' then ui_.liveMods = { order = {}, off = {} } end
  return modlist.normalize(ui_.liveMods, Live.tabBlocks)
end

-- Clutch: AC reports 1 = engaged (pedal up) on most setups, but some docs say the opposite. The meaning
-- is detected while driving (in gear, on throttle, at speed the clutch must be engaged).
local clutchVote = 0
function Live.clutchPressed(car)
  local c = car.clutch or 0
  if (car.gear or 0) > 0 and (car.speedKmh or 0) > 30 and (car.gas or 0) > 0.5 then
    clutchVote = geom.clamp(clutchVote + (c > 0.5 and 1 or -1), -200, 200)
  end
  if clutchVote >= 0 then return 1 - c end -- engaged-value semantics
  return c
end

-- Drawing helpers (k = scale) -----------------------------------------------------------------------

local function angleGauge(angle, dir, size, cfg, flip)
  local p = ui.getCursor()
  local c = p + vec2(size / 2, size * 0.56)
  local r = size * 0.44
  local maxDeg = 120
  local function arcPoint(deg)
    local a = math.rad(270 + deg / maxDeg * 90)
    return c + vec2(math.cos(a), math.sin(a)) * r
  end
  local function seg(d0, d1, col, th)
    local steps = math.max(1, math.floor(math.abs(d1 - d0) / 3))
    for i = 0, steps - 1 do
      local a0 = d0 + (d1 - d0) * i / steps
      local a1 = d0 + (d1 - d0) * (i + 1) / steps
      ui.drawLine(arcPoint(a0), arcPoint(a1), col, th)
    end
  end
  local th = math.max(6, size * 0.045)
  seg(-maxDeg, maxDeg, rgbm(1, 1, 1, 0.1), th)
  for _, sgn in ipairs({ -1, 1 }) do
    seg(sgn * cfg.angleMin, sgn * cfg.angleTarget, rgbm(0.35, 0.88, 0.55, 0.25), th)
    seg(sgn * cfg.angleTarget, sgn * math.min(cfg.overAngle, maxDeg), rgbm(0.35, 0.88, 0.55, 0.6), th)
    seg(sgn * math.min(cfg.overAngle, maxDeg), sgn * math.min(cfg.spinAngle, maxDeg), rgbm(1, 0.75, 0.2, 0.55), th)
    seg(sgn * math.min(cfg.spinAngle, maxDeg), sgn * maxDeg, rgbm(1, 0.35, 0.35, 0.55), th)
  end
  ui.drawLine(arcPoint(0) + vec2(0, -th), arcPoint(0) + vec2(0, th), rgbm(1, 1, 1, 0.5), 2)
  local a = angle or 0
  local sd = (dir or 0) * (flip and -1 or 1)
  local shown = geom.clamp(a, 0, maxDeg) * (sd == 0 and 1 or sd)
  local col = a >= cfg.spinAngle and U.col.red or (a >= cfg.overAngle and U.col.orange or (a >= cfg.angleTarget and U.col.green or U.col.text))
  ui.drawLine(c, arcPoint(shown), col, math.max(3, size * 0.02))
  ui.drawCircleFilled(c, math.max(5, size * 0.03), col, 16)
  local txt = string.format('%.0f°', a)
  local fs = size * 0.19
  local m = U.measure(txt, fs, true)
  U.drawText(txt, fs, c + vec2(-m.x / 2, size * 0.05), col, true)
  local ls = math.max(11, size * 0.06)
  U.drawText('BAL', ls, c + vec2(-r - ls * 1.2, size * 0.05), U.col.dim)
  local jm = U.measure('JOBB', ls)
  U.drawText('JOBB', ls, c + vec2(r + ls * 1.2 - jm.x, size * 0.05), U.col.dim)
  ui.dummy(vec2(size, size * 0.86))
end

Live.angleGauge = angleGauge -- (the broadcaster HUD uses it too)

local function hbar(label, v, col, width, labelW, k, valueText)
  U.text(label, 13 * k, U.col.dim)
  ui.sameLine(labelW)
  local w = width - labelW - (valueText and 46 * k or 0)
  U.bar(math.max(20, w), 10 * k, v, col)
  if valueText then
    ui.sameLine(0, 6)
    U.text(valueText, 13 * k, U.col.text)
  end
end

local function cbar(label, v, width, labelW, text, k)
  U.text(label, 13 * k, U.col.dim)
  ui.sameLine(labelW)
  local p = ui.getCursor()
  local w = math.max(20, width - labelW - 46 * k)
  local h = 10 * k
  ui.drawRectFilled(p, p + vec2(w, h), rgbm(1, 1, 1, 0.08), h / 2)
  local mid = p.x + w / 2
  local f = geom.clamp(v or 0, -1, 1)
  local x2 = mid + f * w / 2
  ui.drawRectFilled(vec2(math.min(mid, x2), p.y), vec2(math.max(mid, x2), p.y + h), U.col.cyan, 3)
  ui.drawLine(vec2(mid, p.y - 2), vec2(mid, p.y + h + 2), rgbm(1, 1, 1, 0.6), 1)
  ui.dummy(vec2(w, h))
  if text then
    ui.sameLine(0, 6)
    U.text(text, 13 * k, U.col.text)
  end
end

local gearNames = { [-1] = 'R', [0] = 'N' }
local function pct(v) return string.format('%.0f%%', geom.clamp(v or 0, 0, 1) * 100) end

-- Module drawers: function(ctx) where ctx = { app, live, car, s, cfg, width, k, big, labelW }
local drawers = {}

drawers.angle = function(c)
  angleGauge(c.live.angle, c.live.dir, math.min(c.width, (c.big and 300 or 220) * c.k), c.cfg, c.app.settings.ui.hudFlipDir == true)
end
drawers.speed = function(c)
  U.text(string.format('%.0f km/h', c.live.speed or 0), (c.big and 28 or 22) * c.k, U.col.text, true)
end
drawers.gear = function(c)
  local car = c.car
  if not car then return end
  local g = car.gear or 0
  U.text(string.format('%s  ·  %.0f rpm', gearNames[g] or tostring(g), car.rpm or 0), (c.big and 20 or 16) * c.k, U.col.dim, true)
  local lim = (car.rpmLimiter and car.rpmLimiter > 0) and car.rpmLimiter or 8000
  local f = (car.rpm or 0) / lim
  U.bar(c.width, 6 * c.k, f, f > 0.95 and U.col.red or U.col.purple)
end
drawers.steer = function(c)
  local car = c.car
  if not car then return end
  local lock = (car.steerLock and car.steerLock > 1) and car.steerLock or 450
  cbar('Kormány', (car.steer or 0) / lock, c.width, c.labelW, string.format('%.0f°', car.steer or 0), c.k)
end
drawers.gas = function(c) if c.car then hbar('Gáz', c.car.gas, U.col.green, c.width, c.labelW, c.k, pct(c.car.gas)) end end
drawers.brake = function(c) if c.car then hbar('Fék', c.car.brake, U.col.red, c.width, c.labelW, c.k, pct(c.car.brake)) end end
drawers.handbrake = function(c) if c.car then hbar('Kézifék', c.car.handbrake, U.col.orange, c.width, c.labelW, c.k, pct(c.car.handbrake)) end end
drawers.clutch = function(c)
  if not c.car then return end
  local v = Live.clutchPressed(c.car)
  hbar('Kuplung', v, U.col.yellow, c.width, c.labelW, c.k, pct(v))
end
drawers.drive = function(c)
  local car = c.car
  if not car then return end
  local pressed = Live.clutchPressed(car)
  local engaged = (car.gear or 0) ~= 0 and pressed < 0.5 and (car.gas or 0) > 0.05
  local why = ''
  if not engaged then
    if (car.gear or 0) == 0 then why = ' (üres)' elseif pressed >= 0.5 then why = ' (kuplung)' else why = ' (nincs gáz)' end
  end
  U.text('Hajtás', 13 * c.k, U.col.dim)
  ui.sameLine(c.labelW)
  U.text(engaged and 'VAN' or ('NINCS' .. why), 14 * c.k, engaged and U.col.green or U.col.orange, true)
  -- (0.3.14: the wheelspin bar is gone – the client found it wrong on the HUD, D26; the recording still
  -- keeps the driven-wheel slip „dslip” for analysis)
end
drawers.zone = function(c)
  if c.live.activeZone then U.text('Zóna: ' .. c.live.activeZone, 15 * c.k, U.col.purple, true) end
end
drawers.faults = function(c)
  local f = c.live.faults
  if f then
    U.text(string.format('1K %d · 2K %d · Korr %d · Fal %d · Túl %d', f.oneWheel, f.twoWheel, f.corrections, f.wallSaves, f.overRotations), 13 * c.k, U.col.dim)
  elseif c.live.state == 'idle' then
    U.text('Hibák: futás közben látszanak', 13 * c.k, U.col.dim)
  end
end
-- 0.5.0: on a judge's / spectator's PC the followed car's score is the pilot's own (official) one as soon
-- as it arrives – everyone sees the same result (src/official.lua)
local function viewOf(app, r)
  local v = app.officialView and app.officialView(r) or nil
  if v then return v end
  local sp = r.split or {}
  local f = r.faults or {}
  return { final = r.final or 0, zero = r.zeroRun == true, reason = table.concat(r.zeroReasons or {}, ', '), line = sp.line, angle = sp.angle, style = sp.style,
    faults = { oneWheel = f.oneWheel or 0, twoWheel = f.twoWheel or 0, corrections = f.corrections or 0, wallSaves = f.wallSaves or 0, overRot = f.overRotations or 0 },
    source = 'own' }
end
Live.viewOf = viewOf

local sourceMark = { official = ' ✓', waiting = ' …', missing = ' (ez a gép)' }

drawers.last = function(c)
  local r = c.app.lastResult
  if r and c.live.state == 'idle' and not require('src/platform').canSeeScores() then
    -- the points are for the judges: only valid / zero (F08)
    U.text(r.zeroRun and 'Utolsó: NULLÁS' or 'Utolsó: érvényes', 16 * c.k, r.zeroRun and U.col.red or U.col.green, true)
    if r.zeroRun then U.text(table.concat(r.zeroReasons or {}, ', '), 12 * c.k, U.col.red) end
    return
  end
  if r and c.live.state == 'idle' then
    local v = viewOf(c.app, r)
    U.text((v.zero and 'Utolsó: NULLÁS' or ('Utolsó: ' .. U.t1(v.final))) .. (sourceMark[v.source] or ''), 16 * c.k, v.zero and U.col.red or U.col.green, true)
    if v.source ~= 'own' then
      U.tip(v.source == 'official' and 'Hivatalos: a pilóta saját gépének eredménye (mindenki ezt kapja).'
        or (v.source == 'waiting' and 'Ezen a gépen mérve – a pilóta gépének eredménye pár másodpercen belül megjön, akkor az látszik.'
        or 'Ezen a gépen mérve: a pilóta gépéről nem jött eredmény.'))
    end
  end
end
-- run summary: during the run the zone points so far, after it the final score by criterion and the faults
drawers.summary = function(c)
  local live, app, k = c.live, c.app, c.k
  if live.state == 'judging' then
    local lp = app.livePartial
    if lp then U.text(string.format('Eddig: %s pont (zónák)', U.t1(lp.sum or 0)), 15 * k, U.col.text, true) end
    return
  end
  local r = app.lastResult
  if not r or live.state ~= 'idle' then
    if live.state == 'idle' then U.text('Összesítő: futás után', 13 * k, U.col.dim) end
    return
  end
  local v = viewOf(app, r)
  if v.zero then
    U.text('NULLÁS KÖR', 18 * k, U.col.red, true)
    U.text(v.reason or '', 12 * k, U.col.red)
  else
    U.text(string.format('Pont: %s', U.t1(v.final)), 18 * k, U.col.green, true)
    if v.source == 'own' and (r.deductionTotal or 0) > 0 then U.text(string.format('levonás: −%s', U.t1(r.deductionTotal)), 12 * k, U.col.orange) end
  end
  local note = app.official and app.official.note(v)
  if note then U.text(note, 11 * k, v.source == 'official' and U.col.green or U.col.yellow) end
  local sp = r.split
  if sp then
    local txt = string.format('Line %s/%s · Angle %s/%s', U.t1(v.line or sp.line), U.t1(sp.lineMax), U.t1(v.angle or sp.angle), U.t1(sp.angleMax))
    if (sp.styleMax or 0) > 0 then txt = txt .. string.format(' · Stílus %s/%s', U.t1(v.style or sp.style), U.t1(sp.styleMax)) end
    U.text(txt, 13 * k, U.col.text)
  end
  local f = v.faults
  U.text(string.format('1K %d · 2K %d · Korr %d · Fal %d · Túl %d', f.oneWheel or 0, f.twoWheel or 0, f.corrections or 0, f.wallSaves or 0, f.overRot or 0), 12 * k, U.col.dim)
  U.text(string.format('%.1f s · átlag %.0f km/h · max %.0f°', r.duration or 0, r.avgSpeed or 0, r.maxAngle or 0), 12 * k, U.col.dim)
end

-- Draws the enabled HUD modules in the chosen order.
function Live.drawDetails(app, width, big, k)
  k = k or 1
  local live = app.judge and app.judge:live() or { state = 'idle' }
  local ctx = {
    app = app, live = live, car = app.car(), s = app.lastSample, cfg = app.cfg,
    width = width, k = k, big = big, labelW = (big and 90 or 74) * k,
  }
  for _, m in ipairs(modlist.ordered(Live.hudState(app), Live.hudItems)) do
    if m.on and drawers[m.key] then drawers[m.key](ctx) end
  end
  return live
end

-- Spectating / following a car with the camera (0.3.14): whose run is shown.
function Live.watchedName(app)
  local idx = app.watchedCar
  if not idx or idx == 0 then return nil end
  local ok, n = pcall(ac.getDriverName, idx)
  return ok and n and n ~= '' and n or ('autó #' .. tostring(idx))
end
function Live.drawWatched(app, k, withButton)
  local n = Live.watchedName(app)
  if not n then return end
  U.text('Néző mód – ' .. n, 13 * (k or 1), U.col.purple, true)
  U.tip('A program azt az autót pontozza és mutatja, amelyiket a kamera követ. Ez az eredmény tájékoztató: a hivatalos pontot a pilóta saját programja küldi (Versenyzők fül). Beállítások → Figyelt autó.')
  -- 0.5.2: a way back when the camera got stuck on another car
  if withButton and app.camera then
    ui.sameLine(0, 10)
    if U.button('Vissza a saját autómhoz##camOwn', 0, false, 'A kamera vissza a saját autódra (Ctrl+Shift+V). Ha a követett autó lemegy a szerverről, a program magától visszaállítja (Beállítások → Kamera-őr).') then app.camera.own() end
  end
end

-- Élő tab ---------------------------------------------------------------------------------------------

local function faultRow(f)
  f = f or {}
  local items = {
    { '1 kerék', f.oneWheel or 0, U.col.red, 'Egykerekes pályaelhagyás: −1 pont darabonként, a 3. nullás kör (Beállítások → Pályaelhagyás).' },
    { '2+ kerék', f.twoWheel or 0, U.col.red, 'Kétkerekes pályaelhagyás: nullás kör.' },
    { 'Korrekció', f.corrections or 0, U.col.orange, 'Gyors szögesés majd visszanövés, vagy legyezés. Csak jelzés (alapból nem von le).' },
    { 'Fal utáni mentés', f.wallSaves or 0, U.col.orange, 'Korrekció falérintés után – külön kategória, csak jelzés.' },
    { 'Túldobás', f.overRotations or 0, U.col.yellow, 'A szög a túldobás határa (90°) fölött – csak jelzés.' },
    { 'Beforgás', f.spins or 0, U.col.red, 'A szög a beforgás határa (100°) fölött 0,25 mp-ig – nullás kör.' },
    { 'Fal (flow)', f.wallFlow or 0, U.col.cyan, 'Falhúzás folyamatos driftben – nem von le.' },
  }
  for i, it in ipairs(items) do
    if i > 1 then ui.sameLine(0, 6) end
    U.pill(string.format('%s: %d', it[1], it[2]), it[2] > 0 and it[3] or U.col.dim)
    U.tip(it[4])
  end
end

local editBlocks = false

local blockDraw = {}
blockDraw.gauge = function(app, live)
  ui.beginGroup()
  Live.drawDetails(app, 360, true)
  ui.endGroup()
end
blockDraw.faults = function(app, live)
  faultRow(live.faults)
  U.text('Vidd az egeret egy kategória fölé a szabályért.', 12, U.col.dim)
end
blockDraw.zones = function(app, live)
  local partial, sum = nil, nil
  if app.livePartial then partial, sum = app.livePartial.zones, app.livePartial.sum end
  if not partial then
    U.text('Futás közben itt látszik zónánként a Line, az Angle és a pont.', 13, U.col.dim)
    return
  end
  U.text(string.format('Zónák eddig: %s pont', U.t1(sum)), 16, U.col.text, true)
  for _, z in ipairs(partial) do
    ui.textColored(string.format('%-10s', z.name), U.col.text)
    ui.sameLine(110)
    ui.textColored(string.format('Line %s   Angle %s   = %s / %s', U.t1(z.line), U.t1(z.angle), U.t1(z.points), U.t1(z.maxPoints)), z.entered and U.col.text or U.col.dim)
  end
end
blockDraw.controls = function(app, live)
  if U.button('Futás lezárása most', 150, live.state ~= 'judging', 'A futást itt lezárja és kiértékeli (mintha átment volna a FINISH-en).') then app.finishNow() end
  ui.sameLine()
  if U.button('Futás elvetése', 110, live.state == 'idle', 'A futás eredmény nélkül elvész (nem mentődik).') then app.discardRun() end
  ui.sameLine()
  local rec = app.freeRecorder:active()
  if U.button(rec and 'Szabad felvétel leállítása' or 'Szabad felvétel indítása', 190, false,
    'Pályaterv nélkül is rögzíti a telemetriát (max. 10 perc). A fájlt elküldve offline is ki tudjuk értékelni.') then
    app.toggleFreeRecording()
  end
  if rec then ui.textColored(string.format('Felvétel: %.0f s', app.freeRecordTime()), U.col.red) end
end

-- F35: tandem practice (src/practice.lua) – 0.5.2: pairs of two runs (the roles swap after run 1), who was
-- better after run 2, and the tandem panel (src/ui_tandem.lua)
local function roleWord(r) return r == 'lead' and 'LEAD' or 'CHASE' end
blockDraw.practice = function(app, live)
  local P = app.practice
  if not P then return end
  local lv = P.live()
  if not P.on then
    local cands = P.candidates()
    if #cands == 0 then U.text('Nincs más autó a szerveren.', 12, U.col.dim) return end
    U.text('Ki a másik autó, és ki vezet először?', 12, U.col.dim)
    for i, c in ipairs(cands) do
      if i > 12 then break end
      ui.sameLine(0, 6)
      if U.button(string.format('%s vezet először##prL%d', c.name, c.index), 0, false, 'Az 1. futásban ő a lead, te a chase; a 2. futásban fordítva.') then P.start(c.index, 'chase') end
      ui.sameLine(0, 4)
      if U.button(string.format('én vezetek először##prC%d', c.index), 0, false, 'Az 1. futásban te vagy a lead, ő a chase; a 2. futásban fordítva.') then P.start(c.index, 'lead') end
    end
    U.wrapped('Két futás egy pár, mint a csatában: az 1. futás után a program magától cserél (a lead lesz a chase), a 2. után kiírja, ki volt a jobb (lead-pont + chase-pont). A futás a lead START-áthaladásától számít. Ha a szerver engedi az üzeneteket, a másik pilóta gépén is elindul, és a két gép ugyanazt az eredményt mutatja. Az eredmény sehova nem megy.', 11, U.col.dim)
  else
    local okN, other = pcall(ac.getDriverName, P.other)
    other = okN and tostring(other) or '?'
    U.text(string.format('Tandem edzés (párod: %s) · %d. pár, %d. futás · te vagy a %s', other, P.pairNo or 1, P.run or 1, roleWord(P.myRole)), 14, U.col.text, true)
    ui.sameLine(0, 12)
    U.text(lv.state == 'running' and 'fut' or 'vár a lead START-áthaladására', 12, lv.state == 'running' and U.col.green or U.col.yellow)
    ui.sameLine(0, 12)
    if U.button('Leállítás##prStop', 0, false, 'A tandem edzés vége (a másik gépen is).') then P.stop() end
    ui.sameLine(0, 6)
    if U.button('Ki kezd: csere##prSwap', 0, false, 'Újrakezdi a párt fordított sorrenddel (a másik vezet először).') then P.swapFirst() end
    U.text(P.synced and 'A másik pilóta gépe is méri (a pontok a saját gépükről jönnek).' or 'A másik gép még nem jelzett (nincs üzenet a szerveren, vagy régebbi a programja): minden ezen a gépen mért.', 11, P.synced and U.col.green or U.col.dim)
    TP.draw(TP.data(P.tracker), nil, 1.0)
    -- the current pair so far
    local pr = P.current
    for run = 1, 2 do
      local r = pr and pr.runs and pr.runs[run]
      if r then
        U.text(string.format('%d. futás – lead %s: %s%s · chase %s: %s%s', run, tostring(r.lead), U.t1(r.leadPts), r.leadSrc == 'pilot' and ' ✓' or '',
          tostring(r.chase), U.t1(r.chasePts), r.chaseSrc == 'pilot' and ' ✓' or ''), 12, U.col.text)
        U.tip('✓ = a pilóta saját gépéről jött (ott a saját autója pontos). Lead: a solo pont 60%-a; chase: 40 × (közelség 40% · szög 20% · vonal 20% · ① ajtó 20%).')
      end
    end
  end
  -- the finished pairs: who was better
  for i, e in ipairs(P.pairs or {}) do
    if i > 5 then break end
    local who = e.winner == 'tie' and 'döntetlen' or string.format('%s volt a jobb', tostring(e.winner == 'me' and e.me or e.other))
    U.text(string.format('%s  %d. pár: %s %s – %s %s → %s', tostring(e.time or ''), e.no or 0, tostring(e.me), U.t1(e.meTotal), tostring(e.other), U.t1(e.otherTotal), who),
      13, e.winner == 'me' and U.col.green or (e.winner == 'tie' and U.col.text or U.col.orange), i == 1)
  end
  for i, h in ipairs(P.history) do
    if i > 10 then break end
    U.text(tostring(h.time or ''), 12, U.col.dim)
    ui.sameLine(0, 8)
    U.wrapped(P.text(h), 12, h.contacts > 0 and U.col.orange or U.col.dim)
  end
end

-- F40: the test's number goes with every run (the shared data sheet shows a test's runs together)
blockDraw.testtag = function(app, live)
  local ui_ = app.settings.ui
  local cur = tostring(ui_.testTag or '')
  U.text('Teszt száma:', 12, U.col.dim)
  ui.sameLine(100)
  ui.setNextItemWidth(120)
  local t = ui.inputText('##testTag', cur)
  if type(t) == 'string' and t ~= cur then
    ui_.testTag = t:gsub('^%s+', ''):gsub('%s+$', ''):sub(1, 24)
    if app.saveSoon then app.saveSoon() end
  end
  U.tip('Pl. T82 – a következő futások mellé ez kerül (a Futások lapon a „Teszt” oszlopba). Üresen hagyva nincs jelölés.')
  for _, q in ipairs({ 'T79', 'T80', 'T81', 'T82', 'T83' }) do
    ui.sameLine(0, 4)
    if U.button(q .. '##tt' .. q, 0, false, q .. ' jelölése') then ui_.testTag = q; if app.saveSoon then app.saveSoon() end end
  end
  ui.sameLine(0, 8)
  if U.button('Törlés##ttClear', 0, cur == '', 'Nincs jelölés.') then ui_.testTag = ''; if app.saveSoon then app.saveSoon() end end
  if cur ~= '' then U.text('A következő futások jelölése: ' .. cur, 12, U.col.purple, true) end
end

local blockSub = {
  gauge = 'szög, sebesség, pedálok, hajtás', faults = 'kategóriák és szabályok', zones = 'élő részpontok', controls = 'lezárás, elvetés, felvétel',
  practice = '2 futás, csere, ki volt a jobb – verseny nélkül', testtag = 'a teszt száma a futások mellé',
}

function Live.drawTab(app)
  local live = app.judge and app.judge:live() or { state = 'idle' }
  Live.drawWatched(app, 1.1, true)
  U.text(stateNames[live.state] or live.state, 15, stateColors[live.state] or U.col.text, true)
  if live.zeroReasons and #live.zeroReasons > 0 then
    ui.sameLine(0, 12)
    U.text('NULLÁS KÖR: ' .. table.concat(live.zeroReasons, ', '), 15, U.col.red, true)
  end
  ui.sameLine(math.max(300, ui.availableSpaceX() - 150))
  if U.button(editBlocks and 'Elrendezés kész' or 'Elrendezés…', 140, false, 'Az Élő fül blokkjainak ki-be kapcsolása és sorrendje.') then
    editBlocks = not editBlocks
  end
  ui.offsetCursorY(4)
  if editBlocks then
    U.notice('liveLayout', 'info', 'Élő fül elrendezése', 'Kapcsold ki, amit nem használsz, a Fel / Le gombokkal pedig rendezd a blokkokat. A HUD saját modulokat használ (Beállítások → HUD modulok).')
    if U.moduleManager('live', Live.tabState(app), Live.tabBlocks) then app.saveSettings() end
    ui.separator()
  end
  for _, b in ipairs(modlist.ordered(Live.tabState(app), Live.tabBlocks)) do
    if b.on and blockDraw[b.key] and not (b.key == 'zones' and not platform.canSeeScores()) then
      U.collapsible('live_' .. b.key, b.label, { sub = blockSub[b.key], tip = b.desc }, function() blockDraw[b.key](app, live) end)
    end
  end
end

-- HUD window -----------------------------------------------------------------------------------------

-- 0.5.2: the tandem panel on the HUD – the tandem practice, the pilot's own battle (the client: „nem csak
-- edzésben”), or the run a judge / the broadcaster measures; the last practice pair's result for 15 s.
function Live.drawTandem(app, w, k)
  if not Live.hudEnabled(app, 'tandem') then return end
  local P = app.practice
  local tr, kind = nil, nil
  if app.tandemNow then tr, kind = app.tandemNow() end
  local e = P and P.on and P.lastPair or nil
  if e then e.shownAt = e.shownAt or os.clock() end
  if e and os.clock() - e.shownAt < 15 then
    local txt = e.winner == 'tie' and string.format('%d. pár: döntetlen (%s – %s)', e.no or 0, U.t1(e.meTotal), U.t1(e.otherTotal))
      or string.format('%d. pár: %s volt a jobb (%s – %s)', e.no or 0, tostring(e.winner == 'me' and e.me or e.other), U.t1(e.meTotal), U.t1(e.otherTotal))
    U.text(txt, 15 * k, e.winner == 'me' and U.col.green or U.col.orange, true)
  end
  if not tr then return end
  if kind == 'practice' then
    U.text(string.format('Tandem edzés · %d. pár, %d. futás · te: %s', P.pairNo or 1, P.run or 1, P.myRole == 'lead' and 'LEAD' or 'CHASE'), 12 * k, U.col.cyan, true)
  elseif kind == 'mine' then
    local E = app.event
    U.text(string.format('Csata · te: %s', (E and E.trackMine == 'lead') and 'LEAD' or 'CHASE'), 12 * k, U.col.cyan, true)
  end
  local gap = nil
  local E = app.event
  if kind ~= 'practice' and E and E.proxNow then
    local d, _, src = E.proxNow()
    if src == 'chase' then gap = d end
  end
  local sc = math.min(k * 0.8, math.max(0.4, (w - 4) / TP.w))
  TP.draw(TP.data(tr, gap), nil, sc)
end

function Live.drawHud(app)
  local ui_ = app.settings.ui
  local alpha = ui_.hudBg
  if type(alpha) ~= 'number' then alpha = 0.55 end
  if alpha > 0 then
    local sz = ui.windowSize()
    if sz then ui.drawRectFilled(vec2(0, 0), sz, rgbm(0.04, 0.04, 0.06, alpha), 8) end
  end
  local k = type(ui_.hudScale) == 'number' and geom.clamp(ui_.hudScale, 0.75, 1.5) or 1
  local w = math.max(160, ui.availableSpaceX())
  Live.drawWatched(app, k)
  -- 0.5.2 (F65): an older program than others on the server
  local vt = app.versions and app.versions.hudText and app.versions.hudText() or nil
  if vt then U.text(vt, 12 * k, U.col.orange, true) end
  if (ui_.testTag or '') ~= '' then U.text('teszt: ' .. tostring(ui_.testTag), 11 * k, U.col.purple) end
  Live.drawTandem(app, w, k)
  Live.drawDetails(app, w, false, k)
  if not visibility.masterOn(app.settings) then
    U.text('Pályarajz: KI' .. (app.hotkeyText and ('  (' .. app.hotkeyText('zones') .. ')') or ''), 12 * k, U.col.dim)
  end
end

-- HUD settings: HUD window's settings (gear) button and Beállítások → HUD modulok.
function Live.drawHudSettings(app)
  local ui_ = app.settings.ui
  local changed = false
  U.text('HUD modulok', 15, U.col.text, true)
  U.text('Pipa = látszik. Fel / Le = sorrend. Az Élő fül „Driftszög és autó adatai” blokkja is ezt követi.', 12, U.col.dim)
  if U.moduleManager('hud', Live.hudState(app), Live.hudItems, Live.hudPresets) then changed = true end
  ui.offsetCursorY(6)
  U.text('Megjelenés', 14, U.col.text, true)
  ui.setNextItemWidth(200)
  local sc, scc = ui.slider('##hudScale', type(ui_.hudScale) == 'number' and ui_.hudScale or 1, 0.75, 1.5, 'Méret: %.2f×')
  U.tip('A HUD betűi és sávjai ekkora méretben jelennek meg (az ablakot is igazítsd hozzá).')
  if scc then ui_.hudScale = sc; changed = true end
  ui.sameLine(0, 12)
  ui.setNextItemWidth(200)
  local bg, bgc = ui.slider('##hudBg', (type(ui_.hudBg) == 'number' and ui_.hudBg or 0.55) * 100, 0, 100, 'Háttér: %.0f%%', 1)
  U.tip('A HUD sötét hátterének erőssége (0% = nincs saját háttér).')
  if bgc then ui_.hudBg = bg / 100; changed = true end
  if ui.checkbox('Szögmérő irányának megfordítása (ha a jobbos drift balra mutat)', ui_.hudFlipDir == true) then
    ui_.hudFlipDir = not (ui_.hudFlipDir == true); changed = true
  end
  if changed then app.saveSettings() end
  return changed
end

return Live
