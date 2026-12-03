-- CHT Drift Judge – a competition: qualifying table, Top 32 bracket, tandem battles, judges' votes (0.4.0).
--
-- One PC directs the competition (the race director: a server admin or a judge – Verseny tab). Its PC
-- keeps the competition, measures the tandem runs and collects the votes; everything is saved on the PC
-- (versenyek/<id>.json, kept online too) and sent to the Google script (Versenyek sheet + a Drive file),
-- from where the other judges', the broadcaster's PCs read it. Live state goes over the server:
--   cht.driftjudge.evt.v1   director → everyone: which battle, who leads, run n, phase, the saved version
--   cht.driftjudge.vote.v1  judge → director: A / B / One More Time for a battle (and for its OMT)
--   cht.driftjudge.tded.v1  judge → director: a deduction / note on one driver of one tandem run (A16)
--   cht.driftjudge.tmes.v1  pilot → director (0.4.1): the run as the lead's / chase's own PC measured it
-- Every PC with a role measures the armed tandem run too (src/tandem.lua), so the judges and the
-- broadcaster see proximity, angles and contacts at once; the director's measurement is the one saved.
-- 0.4.1: the two pilots' PCs measure it as well and send a summary: on the chase's PC its own car is
-- exact, so its proximity is the better one; on the lead's PC the pedals are its own (accel / decel map).
-- Cars go in the messages by their server slot (session ID): the local index differs between the PCs
-- (index 0 is always the PC's own car).
--
-- Rules: see src/bracket.lua and src/tandem.lua (A02–A06, A11, A13–A17, B01, B06, DM 2025 1.8–1.16).

local callable = require('src/fn').callable
local storage = require('src/storage')
local platform = require('src/platform')
local bracket = require('src/bracket')
local tandem = require('src/tandem')

local E = {}

E.ev = nil                 -- the competition being shown (directed here or read from the director)
E.tracker = nil            -- tandem tracker of the armed run on this PC
E.trackKey = nil           -- '<battle>#<run>' the tracker belongs to
E.live = nil               -- last live message from the director (other PCs)
E.localRuns = {}           -- ['<battle>#<run>'] = summary measured on this PC (for the judges until the saved one arrives)
E.myVotes = {}             -- ['<battle>#p<pair>'] = 'a' | 'b' | 'omt' sent from this PC
E.trackMine = nil          -- 'lead' | 'chase' when this PC's own car is in the measured run (0.4.1)
E.pending = {}             -- director: pilots' measurements that came before the run was recorded
E.decidedAt = {}           -- [battle] = clock() when its decision was seen here (broadcaster HUD)
E.screens = { 'auto', 'battle', 'bracket', 'quali', 'top' }
E.messages = {}            -- short log of what happened (UI)
E.fetch = { state = 'none' }
E.saveDelay = 2            -- s: changes are sent together
E.refreshEvery = 60        -- s: other PCs re-read the competition at least this often
E.autoNext = true          -- after run 1 of a pair, the 2nd run (lead swapped) is armed by itself
E.clockFn = nil
local function clock() return (E.clockFn or os.clock)() end
-- 0.5.0
E.call = nil               -- the last call (F04 / F05): { kind = 'quali' | 'battle', now, next, lead, chase (local car indices), seq, at, countdownAt }
E.autoCall = true          -- director: the pilots are called by themselves (qualifying order, arming a run)
E.callSeq = 0
E.liveProx = nil           -- F19: the chase pilot's own proximity, live: { key, d, contacts, at }
E.votingSeen = {}          -- F11: ['<battle>#p<pair>'] = clock() when the voting was first seen here
E.voteRemindAfter = 20     -- s
E.lastPaths = nil          -- F12: the last measured run's lines: { key, lead = {…}, chase = {…}, at, leadName, chaseName }
E.runStartSim = {}         -- F13: ['<battle>#<run>'] = sim time (s) when the run started (replay)
E.onArmed = nil            -- F09 / F18: set by the app – function(info) when a run is armed (camera)
E.season = { state = 'none' } -- F06: the championship standings read from the data sheet

local app = nil
local liveFn, voteFn, dedFn, measFn, measFn1 = nil, nil, nil, nil, nil
local callFn, proxFn = nil, nil
local saveAt, savingRev, savedRev = nil, nil, 0
local nextFetchAt, nextListAt = math.huge, math.huge
local wantFetch = nil

local function now() return storage.timestampHuman() end
local function ownName()
  local ok, n = pcall(ac.getDriverName, 0)
  return ok and n and tostring(n) or '?'
end
local function namespace()
  return (ac.SharedNamespace and ac.SharedNamespace.Shared) or 'shared'
end
-- Can messages go between the PCs? (custom server with direct messaging, like netsync)
local function available()
  local okS, sim = pcall(ac.getSim)
  return okS and sim and sim.directMessagingAvailable == true
end

local function note(text, level)
  table.insert(E.messages, 1, { t = now(), text = text, level = level or 'info' })
  while #E.messages > 40 do table.remove(E.messages) end
end
E.note = note

-- Roles --------------------------------------------------------------------------------------------------
-- 'admin' | 'judge' | 'streamer' | nil. The installed app has no Steam ID: there the PC's own choice counts
-- (Beállítások → Szerep), and it can always direct (it sees the points too).
function E.myRole()
  if platform.online then return platform.serverRole() end
  local r = app and app.settings and app.settings.ui and app.settings.ui.role
  if r == 'judge' or r == 'streamer' then return r end
  return 'admin'
end
function E.canDirect()
  local r = E.myRole()
  return r == 'admin' or r == 'judge'
end
function E.isJudge()
  local r = E.myRole()
  return r == 'admin' or r == 'judge'
end
function E.involved() return E.myRole() ~= nil end
function E.isDirector()
  return E.ev ~= nil and E.ev.director ~= nil and E.ev.director.name == ownName() and E.canDirect()
end

-- Cars -----------------------------------------------------------------------------------------------------
function E.carOf(name)
  if not name then return nil end
  if callable(ac.getCarByDriverName) then
    local ok, i = pcall(ac.getCarByDriverName, name)
    if ok and type(i) == 'number' and i >= 0 then return i end
  end
  local okS, sim = pcall(ac.getSim)
  local n = okS and sim and sim.carsCount or 1
  for i = 0, n - 1 do
    local okN, d = pcall(ac.getDriverName, i)
    if okN and d == name then
      local okC, c = pcall(ac.getCar, i)
      if okC and c and c.isConnected ~= false then return i end
    end
  end
  return nil
end

-- Car of this PC (local index) → server slot, and back. ac.getCar(0) is always the PC's own car, so the
-- local index of a car differs from PC to PC; the session ID is the same everywhere.
function E.sessionOf(idx)
  if idx == nil then return nil end
  local ok, c = pcall(ac.getCar, idx)
  local sid = ok and c and c.sessionID
  if type(sid) == 'number' and sid >= 0 then return sid end
  return idx
end

function E.localOf(sid)
  sid = tonumber(sid)
  if not sid or sid < 0 or sid == 255 then return nil end
  local okF, f = pcall(function() return ac.getCar.serverSlot end)
  if okF and callable(f) then
    local ok, c = pcall(f, sid)
    if ok and c and type(c.index) == 'number' and c.index >= 0 then return c.index end
  end
  local okS, sim = pcall(ac.getSim)
  local n = okS and sim and sim.carsCount or 0
  local known = false
  for i = 0, n - 1 do
    local ok, c = pcall(ac.getCar, i)
    if ok and c and type(c.sessionID) == 'number' and c.sessionID >= 0 then
      known = true
      if c.sessionID == sid then return i end
    end
  end
  if known then return nil end -- session IDs are known, none matches: not on the server (any more)
  return sid                   -- no session IDs (single player, tests): the same index
end

-- Saving ---------------------------------------------------------------------------------------------------
local function path(id) return storage.eventsDir() .. '/' .. tostring(id) .. '.json' end

function E.list()
  local out = {}
  local okD, files = pcall(function() return io.scanDir(storage.eventsDir(), '*.json') end)
  for _, f in ipairs(okD and files or {}) do
    local ev = storage.readJSON(storage.eventsDir() .. '/' .. f)
    if type(ev) == 'table' and ev.format == 'cht-drift-event' then out[#out + 1] = ev end
  end
  table.sort(out, function(a, b) return tostring(a.updated or '') > tostring(b.updated or '') end)
  return out
end

-- A copy for the store: without the measured series (a battle keeps its stats only).
local function compactForStore(ev)
  return ev
end

-- After every change on the director's PC: new version, saved here at once, sent in a moment.
function E.touch(why)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.rev = (ev.rev or 0) + 1
  ev.updated = now()
  -- the classification (0.4.3): the Állás view, the copy for Discord and the data sheet's Discord message
  local okS, st = pcall(bracket.standings, ev.bracket, ev.quali and ev.quali.table)
  ev.standings = okS and st or ev.standings
  if why then
    ev.log = ev.log or {}
    table.insert(ev.log, 1, { t = ev.updated, text = why, by = ownName() })
    while #ev.log > 150 do table.remove(ev.log) end
  end
  pcall(storage.writeJSON, path(ev.id), ev)
  saveAt = clock() + E.saveDelay
  E.sendLive()
end

local function post()
  local ev = E.ev
  if not ev or not app or not app.upload or not app.upload.event then return end
  local ok, text = pcall(JSON.stringify, compactForStore(ev))
  if not ok then note('A verseny nem menthető: ' .. tostring(text), 'error') return end
  local rev = ev.rev
  savingRev = rev
  local queued = app.upload.event({ id = ev.id, name = ev.name, rev = rev, track = ev.track, layout = ev.layout,
    director = ev.director and ev.director.name, phase = ev.phase, text = text }, function(done, err)
    savingRev = nil
    if done then
      if E.ev and E.ev.id == ev.id and rev > savedRev then savedRev = rev end
      E.saveState = 'ok'
      E.sendLive()
    else
      E.saveState = 'error'
      E.saveError = tostring(err)
      saveAt = clock() + 15
    end
  end)
  if not queued then E.saveState, E.saveError = 'error', 'nem fért a küldési sorba'; saveAt = clock() + 15; savingRev = nil end
  if queued then E.saveState = 'sending' end
end

-- New competition (this PC directs it).
function E.create(name, opts)
  opts = opts or {}
  local okT, t = pcall(os.date, '%Y%m%d-%H%M%S')
  local id = 'v' .. ((okT and t) or tostring(math.floor(clock())))
  E.ev = {
    format = 'cht-drift-event', version = 1, id = id, name = (name and name ~= '') and name or 'CHT verseny',
    created = now(), updated = now(), rev = 0,
    track = storage.trackKey(), layout = app and app.layout and app.layout.name or '',
    director = { name = ownName(), steamId = platform.steamID() },
    judgeCount = 2, judges = {}, phase = 'quali', discord = true,
    season = '', round = '',            -- 0.5.0 (F06): championship name and round (points in the data sheet)
    start = tostring(opts.start or ''), announceSeq = opts.announce and 1 or 0, -- 0.5.0 (F24): Discord announcement
    quali = { from = now(), manual = {}, table = {} },
    current = nil, log = {},
  }
  savedRev = 0
  E.touch('verseny létrehozva: ' .. E.ev.name)
  return E.ev
end

-- Discord (0.4.3, B05): the data sheet script sends the competition's standing to the Discord channel
-- (if a webhook is set there). Off: e.g. for a trial competition – the message already sent is deleted.
function E.setDiscord(on)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.discord = on and true or false
  E.touch(on and 'Discord: az állás a csatornára megy' or 'Discord: kikapcsolva (az elküldött üzenet törlődik)')
end

-- F24: (again) an announcement to the competition's Discord channel (the data sheet sends it).
function E.announce(start)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  if start ~= nil then ev.start = tostring(start) end
  ev.announceSeq = (tonumber(ev.announceSeq) or 0) + 1
  E.touch('bejelentés Discordra' .. ((ev.start or '') ~= '' and (' (kezdés: ' .. ev.start .. ')') or ''))
end

-- F22: the square result picture for Facebook (the data sheet makes it) – opened in the browser.
function E.openFacebookImage(cb)
  local ev = E.ev
  if not ev then return false end
  if not (app and app.upload and app.upload.target():find('^https://')) then return false end
  storage.fetchJSON(E.url('fbimage', { id = ev.id }), function(err, data)
    local ok = not err and type(data) == 'table' and data.ok == true and type(data.url) == 'string'
    if ok and callable(os.openURL) then pcall(os.openURL, data.url) end
    if cb then cb(ok, ok and data.url or tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz')) end
  end)
  return true
end

function E.standings()
  local ev = E.ev
  if not ev then return {} end
  local ok, st = pcall(bracket.standings, ev.bracket, ev.quali and ev.quali.table)
  return ok and st or (ev.standings or {})
end

function E.standingsText()
  local ev = E.ev
  if not ev then return '' end
  local title = string.format('%s – %s (%s · %s)', tostring(ev.name), ev.phase == 'done' and 'végeredmény' or 'állás',
    tostring(ev.track or ''):gsub('__', ' / '), tostring(ev.layout or ''))
  return bracket.standingsText(title, E.standings())
end

function E.open(ev)
  E.ev = ev
  savedRev = ev and ev.rev or 0
  E.tracker, E.trackKey = nil, nil
end

-- Another admin / judge takes over directing (e.g. the director's PC dropped out).
function E.takeOver()
  if not E.ev or not E.canDirect() then return false end
  local prev = E.ev.director and E.ev.director.name or '?'
  E.ev.director = { name = ownName(), steamId = platform.steamID() }
  E.touch(string.format('a vezetést átvette: %s (előtte: %s)', ownName(), prev))
  return true
end

-- Qualifying ------------------------------------------------------------------------------------------------
-- Drivers with the qualifying runs (the competition's layout, from the start of the qualifying).
function E.qualiDrivers()
  local ev = E.ev
  if not ev or not app or not app.drivers then return {} end
  local list = app.drivers.collect(app, { layout = ev.layout, allLayouts = false })
  local from, to = ev.quali and ev.quali.from or '', ev.quali and ev.quali.to or nil
  local out = {}
  for _, d in ipairs(list) do
    local runs = {}
    local pilot = {}
    for _, r in ipairs(d.runs) do if r.source == 'pilot' then pilot[#pilot + 1] = r end end
    for _, r in ipairs(#pilot > 0 and pilot or d.runs) do
      local t = tostring(r.time or '')
      if (from == '' or t == '' or t >= from) and (not to or t == '' or t <= to) then runs[#runs + 1] = r end
    end
    out[#out + 1] = { name = d.name, runs = runs, connected = d.connected, carIndex = d.carIndex }
  end
  return out
end

local function compactRun(r)
  if not r then return nil end
  return { final = r.zero and 0 or (r.effective or r.final), zero = r.zero == true, line = r.line, angle = r.angle, style = r.style,
    reason = r.zero and r.zeroReason or nil, time = r.time }
end

-- Director: the table from the runs here (worked out at most once a second). Others: the one the
-- director saved (with its runs' points).
local qualiCache = { at = -100, rows = nil, id = nil }
function E.qualiTable(fresh)
  local ev = E.ev
  if not ev then return {} end
  if not E.isDirector() or ev.phase ~= 'quali' then return ev.quali and ev.quali.table or {} end
  if not fresh and qualiCache.rows and qualiCache.id == ev.id and clock() - qualiCache.at < 1 then return qualiCache.rows end
  local rows = bracket.qualiTable(E.qualiDrivers(), ev.quali.manual)
  local out = {}
  for _, e in ipairs(rows) do
    out[#out + 1] = { name = e.name, place = e.place, status = e.status, why = e.why, best = compactRun(e.best), second = compactRun(e.second),
      runs = #e.counted, all = e.all, zeros = e.zeros, third = e.third or nil, connected = e.connected or nil }
  end
  qualiCache.at, qualiCache.rows, qualiCache.id = clock(), out, ev.id
  return out
end

local qualiSig, qualiCheckAt = nil, 0
-- Director: keeps the saved table up to date (checked every 2 s, saved when it changed).
local function updateQuali()
  local ev = E.ev
  if not ev or ev.phase ~= 'quali' or not E.isDirector() then return end
  if clock() < qualiCheckAt then return end
  qualiCheckAt = clock() + 2
  local t = E.qualiTable(true)
  local okJ, sig = pcall(JSON.stringify, t)
  if not okJ then return end
  if sig ~= qualiSig then
    local first = qualiSig == nil
    qualiSig = sig
    ev.quali.table = t
    if not first or #t > 0 then E.touch(nil) end
  end
  -- F04: the driver whose turn it is has done the counted runs → the next one is called
  local q = ev.quali
  if q.order and q.pos and q.order[q.pos] then
    local name = q.order[q.pos]
    for _, e in ipairs(t) do
      if e.name == name then
        local need = e.third and 3 or 2
        if (e.runs or 0) >= need or e.status == 'out' then
          if q.pos < #q.order then
            q.pos = q.pos + 1
            E.touch(string.format('kvalifikáció: %s végzett, most %s jön', name, tostring(q.order[q.pos])))
          else
            q.pos = #q.order + 1
            E.touch(string.format('kvalifikáció: %s végzett – a sorrend végére értünk', name))
          end
          if E.autoCall then E.sendCall('quali') end
        end
        break
      end
    end
  end
end

-- manual: 'third' (3rd chance), 'out' (removed), 'back' (counts despite two zero runs), value true / nil
function E.setManual(name, what, value)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.quali.manual[name] = ev.quali.manual[name] or {}
  ev.quali.manual[name][what] = value or nil
  if next(ev.quali.manual[name]) == nil then ev.quali.manual[name] = nil end
  qualiSig, qualiCache.rows = nil, nil
  local names = { third = '3. esély', out = 'kivéve', back = 'visszavéve' }
  E.touch(string.format('%s: %s %s', name, names[what] or what, value and 'be' or 'ki'))
end

function E.restartQuali()
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.quali.from, ev.quali.to = now(), nil
  qualiSig = nil
  E.touch('a kvalifikáció újraindult (csak az ezután futott körök számítanak)')
end

-- Bracket ---------------------------------------------------------------------------------------------------
-- Allowed sizes for n qualified drivers: at most the size that fits everyone (fewer = only the best).
function E.sizesFor(n)
  local out = {}
  local max = bracket.sizeFor(n)
  for _, s in ipairs({ 4, 8, 16, 32 }) do if s <= max and n >= 2 then out[#out + 1] = s end end
  return out
end

function E.buildBracket(size)
  local ev = E.ev
  if not ev or not E.isDirector() then return false, 'nem te vezeted a versenyt' end
  local t = E.qualiTable(true)
  local seeds = {}
  for _, e in ipairs(t) do if e.status == 'ok' then seeds[#seeds + 1] = e.name end end
  if #seeds < 2 then return false, 'legalább 2 továbbjutó kell' end
  size = size or bracket.sizeFor(#seeds)
  while #seeds > size do table.remove(seeds) end
  ev.quali.table = t
  ev.quali.to = ev.quali.to or now()
  ev.seeds = seeds
  ev.bracket = bracket.build(seeds, size)
  ev.phase = 'bracket'
  ev.current = nil
  local nb = bracket.nextBattle(ev.bracket)
  if nb then E.select(nb.id, true) end
  E.touch(string.format('tábla összeállítva: Top %d, %d pilóta', size, #seeds))
  return true
end

function E.unbuildBracket()
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.bracket, ev.seeds, ev.current, ev.phase = nil, nil, nil, 'quali'
  E.tracker, E.trackKey = nil, nil
  qualiSig = nil
  E.touch('a tábla törölve – vissza a kvalifikációhoz')
end

function E.battle(id)
  return E.ev and E.ev.bracket and bracket.battle(E.ev.bracket, id) or nil
end

-- Which pair of runs a battle is in (1 = main, 2 = One More Time), and the lead of its next run.
function E.pairOf(b) return b.omt and 2 or 1 end
function E.pairRuns(b, pair)
  local out = {}
  for _, r in ipairs(b.runs or {}) do if (r.pair or 1) == pair then out[#out + 1] = r end end
  return out
end
function E.nextLead(b)
  local pair = E.pairOf(b)
  local runs = E.pairRuns(b, pair)
  local first = b.firstLead or 'a'
  if #runs == 0 then return first end
  if #runs == 1 then return runs[1].leadSide == 'a' and 'b' or 'a' end
  return nil -- the pair is complete: vote
end

function E.select(id, quiet)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  local b = E.battle(id)
  if not b or not b.a or not b.b then return end
  if not b.firstLead then
    -- the better qualifier leads first by default (the director can switch it before the first run)
    b.firstLead = (b.seedA or 99) <= (b.seedB or 99) and 'a' or 'b'
  end
  ev.current = { battle = id, state = 'idle', run = #(b.runs or {}) }
  E.tracker, E.trackKey = nil, nil
  if not quiet then E.touch(string.format('kiválasztva: %s – %s', b.a, b.b)) end
end

function E.current()
  local ev = E.ev
  if not ev or not ev.current then return nil end
  return E.battle(ev.current.battle), ev.current
end

function E.setFirstLead(side)
  local b, cur = E.current()
  if not b or #(b.runs or {}) > 0 then return end
  b.firstLead = side
  E.touch(string.format('%s vezet először', side == 'a' and b.a or b.b))
end

-- Runs -------------------------------------------------------------------------------------------------------
-- b = { a, b } names; cars (optional) = { a = carIndex, b = carIndex } (from the director's live message)
local function newTracker(b, leadSide, cars)
  local lead = leadSide == 'a' and b.a or b.b
  local chase = leadSide == 'a' and b.b or b.a
  local li = cars and cars[leadSide] or E.carOf(lead)
  local ci = cars and cars[leadSide == 'a' and 'b' or 'a'] or E.carOf(chase)
  if not li or not ci then
    return nil, string.format('%s nincs fent a szerveren', not li and tostring(lead) or tostring(chase))
  end
  if not app or not app.compiled then return nil, 'nincs pályaterv' end
  local okL, lc = pcall(ac.getCar, li)
  local okC, cc = pcall(ac.getCar, ci)
  local tr = tandem.new({ lead = li, chase = ci, leadName = lead, chaseName = chase }, app.compiled, app.cfg,
    { steerLead = okL and lc and lc.steerLock or nil, steerChase = okC and cc and cc.steerLock or nil })
  return tr
end

-- Director: get the next run ready – the program waits for the lead to cross the START line.
function E.arm()
  local b, cur = E.current()
  if not b then return false, 'nincs kiválasztott csata' end
  if b.winner then return false, 'ez a csata már eldőlt' end
  local side = E.nextLead(b)
  if not side then return false, 'a két futás megvan: szavazás' end
  local tr, err = newTracker(b, side)
  if not tr then return false, err end
  cur.run = #(b.runs or {}) + 1
  cur.leadSide = side
  cur.state = 'armed'
  cur.armedAt, cur.startedAt = now(), nil
  E.tracker, E.trackKey = tr, b.id .. '#' .. cur.run
  E.touch(string.format('%d. futás élesítve: %s vezet', cur.run, side == 'a' and b.a or b.b))
  E.chat(string.format('%s – %s, %d. futás: %s vezet', b.a, b.b, cur.run, side == 'a' and b.a or b.b))
  E.armed({ key = E.trackKey, battle = b.id, run = cur.run, leadCar = tr.cars.lead, chaseCar = tr.cars.chase,
    leadName = tr.cars.leadName, chaseName = tr.cars.chaseName })
  if E.autoCall then E.sendCall('battle') end
  return true
end

-- A run was armed (here, or the director's live message): the judges' / broadcaster's camera (F09, F18).
local lastArmedKey = nil
function E.armed(info)
  if not info or info.key == lastArmedKey then return end
  lastArmedKey = info.key
  if E.onArmed then pcall(E.onArmed, info) end
end

function E.disarm()
  local b, cur = E.current()
  if not cur then return end
  cur.state = 'idle'
  E.tracker, E.trackKey = nil, nil
  E.touch('élesítés visszavonva')
end

-- Director: end the run now (e.g. the cars stopped before the FINISH line).
function E.finishNow()
  if E.tracker and E.tracker.state ~= 'done' then
    E.tracker:finish(true)
  end
end

-- What the store keeps of a tandem run (no series: small enough for the sheet).
local function storeSummary(s)
  if not s then return nil end
  local p = s.prox or {}
  local contacts = {}
  for i, c in ipairs(s.contacts or {}) do
    if i > 6 then break end
    contacts[#contacts + 1] = { t = c.t, leadFault = c.leadFault, reasons = c.reasons, mapColor = c.mapColor }
  end
  local viol = {}
  for i, v in ipairs(s.map and s.map.violations or {}) do
    if i > 6 then break end
    viol[#viol + 1] = { color = v.color, kind = v.kind, value = v.value, t0 = v.t0, t1 = v.t1 }
  end
  return {
    lead = s.lead, chase = s.chase, leadPts = s.leadPts, chasePts = s.chasePts,
    leadResult = s.leadResult, chaseResult = s.chaseResult,
    prox = { avg = p.avg, min = p.min, near = p.near, weak = p.weak, far = p.far, time = p.time },
    contacts = contacts, contactCount = #(s.contacts or {}), init = s.init, angle = s.angle, line = s.line,
    pass = s.pass and { t = s.pass.t } or nil, incomplete = s.incomplete, warnings = s.warnings, restarts = s.restarts,
    map = { has = s.map and s.map.has, violations = viol, count = #(s.map and s.map.violations or {}) },
    scores = s.scores, aim = s.aim, brakes = s.brakes, breaks = s.breaks, -- 0.5.2
    leadCar = s.leadCar, chaseCar = s.chaseCar, leadSkin = s.leadSkin, chaseSkin = s.chaseSkin,
  }
end
E.storeSummary = storeSummary

-- The pilot's own result of the run (its program sends it to everyone when the run ends), if it has
-- arrived: the first one after the run started (`since`), before the next run started (`untilT`).
function E.ownResult(name, since, untilT)
  local found = nil
  for _, e in ipairs(app and app.netsync and app.netsync.runs or {}) do -- newest first
    local t = tostring(e.time or '')
    if e.driver == name and (not since or t >= since) and (not untilT or t < untilT) then
      found = { final = e.final, zero = e.zero, zeroReason = e.zeroReason, line = e.line, angle = e.angle, style = e.style, time = e.time }
    end
  end
  return found
end

-- Director: the pilots' own results usually arrive a moment after the run was recorded – add them then.
local ownCheckAt = 0
local function updateOwnResults()
  if clock() < ownCheckAt then return end
  ownCheckAt = clock() + 2
  local b = E.current()
  if not b then return end
  local changed = false
  local runs = b.runs or {}
  for i, r in ipairs(runs) do
    local since = r.startedAt or r.armedAt
    local untilT = runs[i + 1] and (runs[i + 1].startedAt or runs[i + 1].armedAt) or nil
    if since and not r.leadOwn then
      r.leadOwn = E.ownResult(r.lead, since, untilT)
      changed = changed or r.leadOwn ~= nil
    end
    if since and not r.chaseOwn then
      r.chaseOwn = E.ownResult(r.chase, since, untilT)
      changed = changed or r.chaseOwn ~= nil
    end
  end
  if changed then E.touch(nil) end
end

local function recordRun(summary)
  local b, cur = E.current()
  if not b or not cur then return end
  b.runs = b.runs or {}
  local run = {
    n = cur.run or (#b.runs + 1), pair = E.pairOf(b), leadSide = cur.leadSide,
    lead = summary.lead, chase = summary.chase, at = now(), armedAt = cur.armedAt, startedAt = cur.startedAt,
    summary = storeSummary(summary), deductions = {}, notes = {},
  }
  run.leadOwn = E.ownResult(run.lead, run.startedAt or run.armedAt)
  run.chaseOwn = E.ownResult(run.chase, run.startedAt or run.armedAt)
  for _, role in ipairs({ 'lead', 'chase' }) do
    local k = b.id .. '#' .. tostring(run.n) .. '#' .. role
    local m = E.pending[k]
    if m and m.by == run[role] then
      run.measured = run.measured or {}
      run.measured[role] = m
    end
    E.pending[k] = nil
  end
  b.runs[#b.runs + 1] = run
  local pairRuns = E.pairRuns(b, run.pair)
  cur.state = #pairRuns >= 2 and 'voting' or 'review'
  if cur.state == 'voting' then cur.votingAt = clock(); E.votingSeen[b.id .. '#p' .. run.pair] = clock() end
  E.tracker, E.trackKey = nil, nil
  E.touch(string.format('%d. futás kész (%s vezetett)%s', run.n, run.lead,
    cur.state == 'voting' and ' – szavazás' or ''))
  if cur.state == 'review' and E.autoNext then
    local ok, err = E.arm()
    if not ok then note('A 2. futás nem élesíthető: ' .. tostring(err), 'warn') end
  end
end

-- Director: drop the last run (false start, technical problem: it is run again).
function E.deleteLastRun()
  local b, cur = E.current()
  if not b or not b.runs or #b.runs == 0 or b.winner then return end
  local r = table.remove(b.runs)
  local pairKey = 'p' .. (r.pair or 1)
  if b.votes then b.votes[pairKey] = nil end
  cur.state, cur.run = 'idle', #b.runs
  E.tracker, E.trackKey = nil, nil
  E.touch(string.format('%d. futás törölve (újrafutás)', r.n or 0))
end

-- Votes --------------------------------------------------------------------------------------------------------
function E.judgeNeeded() return math.max(1, tonumber(E.ev and E.ev.judgeCount) or 2) end

function E.votesOf(b, pair)
  b.votes = b.votes or {}
  local k = 'p' .. (pair or E.pairOf(b))
  b.votes[k] = b.votes[k] or {}
  return b.votes[k]
end

-- F45 (0.5.1): the competition's main moments in the game chat too – the call, the run armed, the decision,
-- One More Time, the final result. Only the race director's PC sends them (one message each), at most one
-- every E.chatGap seconds; can be switched off per competition (Verseny fül → Beállítások).
E.chatGap = 1.5
E.chatQueue = {}
local chatAt = -1e9
local function utf8cut(s, n)
  if #s <= n then return s end
  local i = n
  while i > 1 and s:byte(i + 1) and s:byte(i + 1) >= 0x80 and s:byte(i + 1) < 0xC0 do i = i - 1 end
  return s:sub(1, i) .. '…'
end
function E.chat(text)
  local ev = E.ev
  if not ev or ev.chat == false or not E.isDirector() or not callable(ac.sendChatMessage) then return false end
  text = tostring(text or ''):gsub('%s+', ' ')
  if text == '' then return false end
  E.chatQueue[#E.chatQueue + 1] = utf8cut('[CHT] ' .. text, 190)
  while #E.chatQueue > 8 do table.remove(E.chatQueue, 1) end
  return true
end
function E.setChat(on)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  ev.chat = on and true or false
  E.touch(on and 'chat-üzenetek: be' or 'chat-üzenetek: ki')
end
local function chatTick()
  if #E.chatQueue == 0 or clock() - chatAt < E.chatGap then return end
  chatAt = clock()
  pcall(ac.sendChatMessage, table.remove(E.chatQueue, 1))
end

-- votes of the deciding pair for the winner / the other (e.g. 2–0)
local function voteScore(b)
  local votes = b.votes and b.votes['p' .. E.pairOf(b)] or {}
  local w, l = 0, 0
  for _, v in pairs(votes) do
    if v == b.winner then w = w + 1 elseif v == 'a' or v == 'b' then l = l + 1 end
  end
  return w, l
end
E.voteScore = voteScore

local function decideBattle(b)
  local pair = E.pairOf(b)
  if #E.pairRuns(b, pair) < 2 then return end
  local votes = E.votesOf(b, pair)
  local d, why = bracket.decide(votes, E.judgeNeeded(), b.omt)
  if d == 'a' or d == 'b' then
    E.setWinner(b, d, 'szavazás (' .. why .. ')')
  elseif d == 'omt' then
    b.omt = true
    local cur = E.ev.current
    if cur and cur.battle == b.id then cur.state = 'idle' end
    E.touch(string.format('%s – %s: One More Time', b.a, b.b))
    E.chat(string.format('One More Time: %s – %s', b.a, b.b))
  elseif d == 'deadlock' then
    note('Az OMT után sincs többség: a versenyigazgató dönt (Kézi döntés).', 'warn')
  end
end

function E.setWinner(b, side, how)
  local ev = E.ev
  b.winner = side
  b.done = true
  b.decision = { winner = side, how = how, at = now(), by = ownName(), omt = b.omt or nil }
  E.decidedAt[b.id] = clock()
  bracket.propagate(ev.bracket)
  local cur = ev.current
  if cur and cur.battle == b.id then cur.state = 'decided' end
  E.tracker, E.trackKey = nil, nil
  local champ = bracket.champion(ev.bracket)
  if champ then ev.phase = 'done' end
  E.touch(string.format('%s nyert (%s ellen) – %s', bracket.winnerName(b), bracket.loserName(b) or '?', how)
    .. (champ and (' · GYŐZTES: ' .. champ) or ''))
  local w, l = voteScore(b)
  E.chat(string.format('%s továbbjut (%s ellen%s)', bracket.winnerName(b), bracket.loserName(b) or '?', (w + l) > 0 and string.format(', %d–%d', w, l) or ''))
  if champ then
    local podium = {}
    for _, e in ipairs(bracket.standings(ev.bracket, ev.quali and ev.quali.table) or {}) do
      if e.place and e.place <= 3 then podium[#podium + 1] = string.format('%d. %s', e.place, e.name) end
    end
    E.chat('Végeredmény: ' .. (#podium > 0 and table.concat(podium, ', ') or champ))
  end
end

-- Director: record a vote (own, received, or typed in for a judge who said it on Discord).
function E.addVote(battleId, pair, judge, vote)
  local ev = E.ev
  if not ev or not E.isDirector() then return false end
  local b = E.battle(battleId)
  if not b or b.winner then return false end
  if (pair or 1) ~= E.pairOf(b) then return false end
  if vote ~= 'a' and vote ~= 'b' and vote ~= 'omt' then return false end
  if vote == 'omt' and b.omt then return false end -- after an OMT a winner must be named
  E.votesOf(b, pair)[judge] = vote
  E.touch(string.format('szavazat: %s (%s)', judge, #E.pairRuns(b, pair) >= 2 and 'beérkezett' or 'előre'))
  decideBattle(b)
  return true
end

function E.clearVote(battleId, pair, judge)
  local b = E.battle(battleId)
  if not b or b.winner or not E.isDirector() then return end
  E.votesOf(b, pair)[judge] = nil
  E.touch('szavazat törölve: ' .. judge)
end

-- Judge (this PC): vote. On the director's PC it counts at once, else it goes to the director.
function E.vote(vote)
  if vote ~= 'a' and vote ~= 'b' and vote ~= 'omt' then return false, 'rossz szavazat' end
  if E.isDirector() then
    local b = E.current()
    if not b then return false, 'nincs kiválasztott csata' end
    local pair = E.pairOf(b)
    local ok = E.addVote(b.id, pair, ownName(), vote)
    if ok then E.myVotes[b.id .. '#p' .. pair] = vote end
    return ok
  end
  local live = E.live
  if not live or live.battle == '' then return false, 'nincs folyamatban csata' end
  if not voteFn or not available() then return false, 'az üzenetküldés nem elérhető ezen a szerveren' end
  local code = vote == 'a' and 1 or (vote == 'b' and 2 or 3)
  local ok, r = pcall(voteFn, { eventId = live.eventId, battle = live.battle, pair = live.pair or 1, vote = code })
  if ok and r ~= false then E.myVotes[live.battle .. '#p' .. (live.pair or 1)] = vote return true end
  return false, 'nem ment el'
end

-- Undo a decision (only while the next battle of the winner has not started).
function E.undoDecision(battleId)
  local ev = E.ev
  local b = E.battle(battleId)
  if not b or not b.winner or not E.isDirector() then return false end
  local r = b.round
  local nxt = ev.bracket.rounds[r + 1] and ev.bracket.rounds[r + 1].battles[math.ceil(b.slot / 2)]
  if nxt and (#(nxt.runs or {}) > 0 or nxt.winner) then return false, 'a következő csata már elkezdődött' end
  b.winner, b.done, b.decision = nil, nil, nil
  bracket.propagate(ev.bracket)
  if ev.phase == 'done' then ev.phase = 'bracket' end
  ev.current = { battle = b.id, state = 'voting', run = #(b.runs or {}) }
  if #E.pairRuns(b, E.pairOf(b)) < 2 then ev.current.state = 'idle' end
  E.touch(string.format('döntés visszavonva: %s – %s', b.a or '?', b.b or '?'))
  return true
end

-- Deductions / notes on one driver of a tandem run (A16): { judge, target = 'lead' | 'chase', amount, note }
function E.setDeduction(battleId, runN, target, judge, amount, noteText)
  local b = E.battle(battleId)
  if not b or not E.isDirector() then return false end
  for _, r in ipairs(b.runs or {}) do
    if r.n == runN then
      r.deductions = r.deductions or {}
      local key = judge .. '|' .. target
      if (tonumber(amount) or 0) == 0 and (noteText or '') == '' then r.deductions[key] = nil
      else r.deductions[key] = { judge = judge, target = target, amount = tonumber(amount) or 0, note = noteText or '' } end
      E.touch(string.format('levonás / megjegyzés: %d. futás, %s (%s)', runN, target == 'lead' and 'lead' or 'chase', judge))
      return true
    end
  end
  return false
end

function E.sendDeduction(battleId, runN, target, amount, noteText)
  if E.isDirector() then return E.setDeduction(battleId, runN, target, ownName(), amount, noteText) end
  if not dedFn or not available() then return false end
  local ok, r = pcall(dedFn, { eventId = E.ev and E.ev.id or (E.live and E.live.eventId) or '', battle = battleId, run = runN, target = target == 'lead' and 1 or 2,
    amount = tonumber(amount) or 0, note = tostring(noteText or ''):sub(1, 47) })
  return ok and r ~= false
end

-- Total deductions of a run per target.
function E.deductionTotal(run, target)
  local s = 0
  for _, d in pairs(run.deductions or {}) do if d.target == target then s = s + (tonumber(d.amount) or 0) end end
  return s
end

-- Suggested chase points of a run: with the chase's own PC's proximity when it came (0.4.1: more exact,
-- its own car is not an interpolated remote one), else the director's measurement. 0.5.2: the proximity points
-- are continuous (the closer, the more) and ① (the nose at the lead's door) counts too – from the chase's PC
-- when its program sent them (tmes.v2), else the director's; a run saved before 0.5.2 keeps its old formula.
function E.chasePoints(r)
  local s = r.summary or {}
  local m = r.measured and r.measured.chase
  if not m or not s.scores or (s.chasePts or 0) <= 0 then return s.chasePts or 0 end
  local pts
  if s.scores.door == nil then
    if not m.near then return s.chasePts or 0 end
    local prox = (m.near or 0) + 0.5 * (m.weak or 0)
    pts = 40 * (0.5 * prox + 0.25 * (s.scores.angle or 0) + 0.25 * (s.scores.line or 0))
    if s.init and s.init.late then pts = pts * 0.9 end
  else
    local prox = m.pscore
    if prox == nil and m.proxAvg then prox = tandem.proxPoints(m.proxAvg) end -- an older program's message
    if prox == nil then return s.chasePts or 0 end
    local door = m.door
    if door == nil then door = s.scores.door or 0 end
    pts = tandem.chaseFrom({ prox = prox, angle = s.scores.angle, line = s.scores.line, door = door }, s.init and s.init.late)
  end
  return math.floor(pts * 10 + 0.5) / 10
end

-- Suggested battle total per driver (informational, after deductions): lead part + chase part of the pair.
function E.suggestion(b)
  local pair = E.pairOf(b)
  local runs = E.pairRuns(b, pair)
  local out = {}
  for _, r in ipairs(runs) do
    local s = r.summary or {}
    if r.lead then
      out[r.lead] = out[r.lead] or {}
      out[r.lead].lead = math.max(0, (s.leadPts or 0) - E.deductionTotal(r, 'lead'))
    end
    if r.chase then
      out[r.chase] = out[r.chase] or {}
      out[r.chase].chase = math.max(0, E.chasePoints(r) - E.deductionTotal(r, 'chase'))
    end
  end
  for _, v in pairs(out) do v.total = (v.lead or 0) + (v.chase or 0) end
  return out
end

-- Messages ----------------------------------------------------------------------------------------------------
local phases = { idle = 0, armed = 1, running = 2, review = 3, voting = 4, decided = 5 }
local phaseNames = { [0] = 'idle', 'armed', 'running', 'review', 'voting', 'decided' }

-- (names go as server slots – the same on every PC – so a long or accented name is never cut in two;
-- the director as a short fingerprint of the name; screen = what the broadcaster HUD should show)
local screenCodes = { auto = 0, battle = 1, bracket = 2, quali = 3, top = 4, next = 5 }   -- 0.5.1: next (F48)
local screenNames = { [0] = 'auto', 'battle', 'bracket', 'quali', 'top', 'next' }
local function liveLayout()
  local S = ac.StructItem
  return { S.key('cht.driftjudge.evt.v1'), eventId = S.string(24), rev = S.uint32(), director = S.uint32(), battle = S.string(8),
    carA = S.byte(), carB = S.byte(), lead = S.byte(), phase = S.byte(), run = S.byte(), pair = S.byte(), winner = S.byte(),
    screen = S.byte() }
end

-- A pilot's PC → the director: the run as it was measured there (fractions as 0–200, −1 / 255 = none).
-- 0.5.2: v2 adds the continuous proximity points (pscore), ① ② ③ shares, hard braking and break-ups; v1 is
-- still received (a PC with an older program).
local function measLayout(v2)
  local S = ac.StructItem
  local l = { S.key(v2 and 'cht.driftjudge.tmes.v2' or 'cht.driftjudge.tmes.v1'), eventId = S.string(24), battle = S.string(8), run = S.byte(), role = S.byte(),
    proxAvg = S.float(), proxMin = S.float(), near = S.byte(), weak = S.byte(), far = S.byte(),
    contacts = S.byte(), contactT = S.float(), fault = S.byte(), initDiff = S.float(), angleDiff = S.float(), lineDev = S.float(),
    pass = S.byte(), mapCount = S.byte(), mColor = S.byte(), mKind = S.byte(), mFrom = S.float(), mTo = S.float(),
    solo = S.float(), soloZero = S.byte(), zeroReason = S.string(24) }
  if v2 then
    l.pscore, l.door, l.mirror, l.dist, l.brakes, l.breaks = S.byte(), S.byte(), S.byte(), S.byte(), S.byte(), S.byte()
  end
  return l
end

-- Fingerprint of a name (31-multiplier rolling hash, fits a uint32).
function E.nameHash(name)
  local h = 7
  local s = tostring(name or '')
  for i = 1, #s do h = (h * 31 + s:byte(i)) % 2147483647 end
  return h
end
local function voteLayout()
  local S = ac.StructItem
  return { S.key('cht.driftjudge.vote.v1'), eventId = S.string(24), battle = S.string(8), pair = S.byte(), vote = S.byte() }
end
local function dedLayout()
  local S = ac.StructItem
  return { S.key('cht.driftjudge.tded.v1'), eventId = S.string(24), battle = S.string(8), run = S.byte(), target = S.byte(),
    amount = S.float(), note = S.string(48) }
end

local lastLiveSent = -100
local lastCallSent, lastProxSent = -100, -100
function E.sendLive()
  if not liveFn or not E.isDirector() or not available() then return false end
  local ev = E.ev
  local b, cur = E.current()
  local ca, cb = b and E.sessionOf(E.carOf(b.a)), b and E.sessionOf(E.carOf(b.b))
  local msg = { eventId = ev.id, rev = savedRev, director = E.nameHash(ownName()), battle = b and b.id or '',
    carA = ca or 255, carB = cb or 255, screen = screenCodes[ev.screen or 'auto'] or 0,
    lead = cur and cur.leadSide == 'b' and 2 or (cur and cur.leadSide == 'a' and 1 or 0),
    phase = cur and phases[cur.state] or 0, run = cur and cur.run or 0, pair = b and E.pairOf(b) or 1,
    winner = b and (b.winner == 'a' and 1 or (b.winner == 'b' and 2 or 0)) or 0 }
  if E.tracker and E.tracker.state == 'running' then msg.phase = phases.running end
  lastLiveSent = clock()
  local ok, r = pcall(liveFn, msg)
  return ok and r ~= false
end

local function scheduleFetch(id, delay)
  wantFetch = id
  nextFetchAt = math.min(nextFetchAt, clock() + (delay or 0))
end

function E.receiveLive(sender, msg)
  if not msg or not sender or sender.index == 0 then return end
  local id = tostring(msg.eventId or '')
  if id == '' then return end
  local function car(v) return E.localOf(v) end
  local function nameOf(i)
    if not i then return '' end
    local okN, n = pcall(ac.getDriverName, i)
    return okN and n and tostring(n) or ''
  end
  local ca, cb = car(msg.carA), car(msg.carB)
  local okD, dn = pcall(ac.getDriverName, sender.index)
  local live = { eventId = id, rev = tonumber(msg.rev) or 0, battle = tostring(msg.battle or ''), carA = ca, carB = cb,
    a = nameOf(ca), b = nameOf(cb), directorHash = tonumber(msg.director) or 0,
    director = okD and dn and tostring(dn) or '?', leadSide = msg.lead == 2 and 'b' or (msg.lead == 1 and 'a' or nil),
    phase = phaseNames[tonumber(msg.phase) or 0] or 'idle', run = tonumber(msg.run) or 0, pair = tonumber(msg.pair) or 1,
    winner = msg.winner == 1 and 'a' or (msg.winner == 2 and 'b' or nil), at = clock(), from = sender.index,
    screen = screenNames[tonumber(msg.screen) or 0] or 'auto' }
  E.live = live
  if live.winner and live.battle ~= '' and not E.decidedAt[live.battle] then E.decidedAt[live.battle] = clock() end
  if live.phase == 'voting' and live.battle ~= '' then
    local vk = live.battle .. '#p' .. tostring(live.pair or 1)
    E.votingSeen[vk] = E.votingSeen[vk] or clock()
  end
  if live.phase == 'armed' and live.leadSide and live.battle ~= '' then
    E.armed({ key = live.battle .. '#' .. live.run, battle = live.battle, run = live.run,
      leadCar = live.leadSide == 'a' and live.carA or live.carB, chaseCar = live.leadSide == 'a' and live.carB or live.carA,
      leadName = live.leadSide == 'a' and live.a or live.b, chaseName = live.leadSide == 'a' and live.b or live.a })
  end
  -- someone else directs now (took over): this PC follows
  if E.ev and E.ev.id == id and E.isDirector() and live.directorHash ~= E.nameHash(ownName()) then
    note('A versenyt most ' .. live.director .. ' vezeti.', 'warn')
    E.ev.director = { name = live.director }
  end
  if not E.ev or E.ev.id ~= id or (live.rev > (E.ev.rev or 0)) then scheduleFetch(id, 0.5) end
  -- measure the armed run here too (judges, broadcaster – and 0.4.1: the two pilots, on their own PC)
  local mine = nil
  if live.leadSide and (live.carA == 0 or live.carB == 0) then
    local ownSide = live.carA == 0 and 'a' or 'b'
    mine = ownSide == live.leadSide and 'lead' or 'chase'
  end
  if not E.isDirector() and (E.involved() or mine) and (live.phase == 'armed' or live.phase == 'running') and live.leadSide then
    local key = live.battle .. '#' .. live.run
    if E.trackKey ~= key then
      local b = { id = live.battle, a = live.a, b = live.b }
      local tr = (live.carA and live.carB) and newTracker(b, live.leadSide, { a = live.carA, b = live.carB }) or nil
      E.tracker, E.trackKey, E.trackMine = tr, tr and key or nil, tr and mine or nil
    end
  elseif not E.isDirector() and E.tracker and E.tracker.state ~= 'done' and live.phase ~= 'armed' and live.phase ~= 'running' then
    -- the director ended / dropped the run
    if live.phase == 'idle' then E.tracker, E.trackKey, E.trackMine = nil, nil, nil end
  end
end

-- Pilot's PC: the summary of its own measurement to the director.
local kindCodes = { drop = 1, brake = 2, handbrake = 3 }
local kindNames = { 'drop', 'brake', 'handbrake' }
local colorCodes = { green = 1, orange = 2, red = 3 }
local colorNames = { 'green', 'orange', 'red' }
local function frac(v) if v == nil then return 255 end return math.max(0, math.min(200, math.floor(v * 200 + 0.5))) end
local function unfrac(v) v = tonumber(v) if not v or v > 200 then return nil end return v / 200 end
local function opt(v) if v == nil then return -999 end return v end
local function unopt(v) v = tonumber(v) if not v or v <= -998 then return nil end return v end

function E.sendMeasure(key, role, s)
  if not measFn or not available() or not s then return false end
  local battle, run = tostring(key):match('^(.-)#(%d+)$')
  if not battle then return false end
  local p = s.prox or {}
  local c1 = s.contacts and s.contacts[1]
  local v1 = s.map and s.map.violations and s.map.violations[1]
  local res = role == 'lead' and s.leadResult or s.chaseResult
  local msg = {
    eventId = (E.live and E.live.eventId) or (E.ev and E.ev.id) or '', battle = battle, run = tonumber(run), role = role == 'lead' and 1 or 2,
    proxAvg = opt(p.avg), proxMin = opt(p.min), near = frac(p.near), weak = frac(p.weak), far = frac(p.far),
    contacts = math.min(254, #(s.contacts or {})), contactT = opt(c1 and c1.t), fault = c1 and (c1.leadFault and 1 or 2) or 0,
    initDiff = opt(s.init and s.init.diff), angleDiff = opt(s.angle and s.angle.avgDiff), lineDev = opt(s.line and s.line.avgDev),
    pass = s.pass and 1 or 0, mapCount = math.min(254, #(s.map and s.map.violations or {})),
    mColor = v1 and colorCodes[v1.color] or 0, mKind = v1 and kindCodes[v1.kind] or 0, mFrom = opt(v1 and v1.from), mTo = opt(v1 and v1.to),
    solo = opt(res and res.final), soloZero = res and res.zero and 1 or 0,
    zeroReason = tostring(res and res.zeroReasons and res.zeroReasons[1] or ''):sub(1, 23),
    pscore = frac(s.scores and s.scores.prox), door = frac(s.aim and s.aim.door), mirror = frac(s.aim and s.aim.mirror),
    dist = frac(s.aim and s.aim.dist), brakes = math.min(254, s.brakes or 0), breaks = math.min(254, s.breaks or 0),
  }
  local ok, r = pcall(measFn, msg)
  return ok and r ~= false
end

function E.receiveMeasure(sender, msg)
  if not msg or not sender or sender.index == 0 or not E.isDirector() then return end
  if tostring(msg.eventId or '') ~= E.ev.id then return end
  local b = E.battle(tostring(msg.battle or ''))
  if not b then return end
  local okN, name = pcall(ac.getDriverName, sender.index)
  name = okN and name and tostring(name) or ''
  if name ~= b.a and name ~= b.b then return end -- only the two pilots of the battle
  local role = msg.role == 1 and 'lead' or 'chase'
  local m = {
    by = name, proxAvg = unopt(msg.proxAvg), proxMin = unopt(msg.proxMin), near = unfrac(msg.near), weak = unfrac(msg.weak), far = unfrac(msg.far),
    contacts = tonumber(msg.contacts) or 0, contactT = unopt(msg.contactT), fault = msg.fault == 1 and 'lead' or (msg.fault == 2 and 'chase' or nil),
    initDiff = unopt(msg.initDiff), angleDiff = unopt(msg.angleDiff), lineDev = unopt(msg.lineDev), pass = msg.pass == 1,
    mapCount = tonumber(msg.mapCount) or 0, solo = unopt(msg.solo), soloZero = msg.soloZero == 1,
    zeroReason = tostring(msg.zeroReason or ''), at = now(),
    -- 0.5.2 (tmes.v2; nil from an older program)
    pscore = unfrac(msg.pscore), door = unfrac(msg.door), mirror = unfrac(msg.mirror), dist = unfrac(msg.dist),
    brakes = msg.brakes ~= nil and tonumber(msg.brakes) or nil, breaks = msg.breaks ~= nil and tonumber(msg.breaks) or nil,
  }
  if m.mapCount > 0 and colorNames[tonumber(msg.mColor) or 0] then
    m.map1 = { color = colorNames[msg.mColor], kind = kindNames[tonumber(msg.mKind) or 0] or 'drop', from = unopt(msg.mFrom), to = unopt(msg.mTo) }
  end
  local n = tonumber(msg.run) or 0
  for _, r in ipairs(b.runs or {}) do
    if r.n == n then
      if r[role] ~= name then return end
      r.measured = r.measured or {}
      r.measured[role] = m
      E.touch(string.format('%d. futás: %s gépének mérése megérkezett (%s)', n, name, role))
      return
    end
  end
  E.pending[b.id .. '#' .. n .. '#' .. role] = m -- the director's run is not recorded yet
end

-- Director: what the broadcaster HUD shows ('auto' | 'battle' | 'next' | 'bracket' | 'quali' | 'top').
function E.setScreen(sc)
  if not E.ev or not E.isDirector() or not screenCodes[sc] then return end
  E.ev.screen = sc
  E.touch(nil)
end

-- The screen the director asked for (on any PC that follows the competition).
function E.requestedScreen()
  if E.isDirector() then return E.ev and E.ev.screen or 'auto' end
  if E.live and E.ev and E.live.eventId == E.ev.id then return E.live.screen or 'auto' end
  return E.ev and E.ev.screen or 'auto'
end

function E.receiveVote(sender, msg)
  if not msg or not sender or sender.index == 0 or not E.isDirector() then return end
  if tostring(msg.eventId or '') ~= E.ev.id then return end
  local okN, name = pcall(ac.getDriverName, sender.index)
  name = okN and name and tostring(name) or ('#' .. sender.index)
  if not E.acceptsJudge(sender.index, name) then
    note(string.format('Szavazat elutasítva: %s nem bíró (Versenyzők fül → Bíró).', name), 'warn')
    return
  end
  local v = msg.vote == 1 and 'a' or (msg.vote == 2 and 'b' or (msg.vote == 3 and 'omt' or nil))
  if not v then return end
  if not E.addVote(tostring(msg.battle or ''), tonumber(msg.pair) or 1, name, v) then
    note(string.format('Szavazat nem számít: %s (%s)', name, tostring(msg.battle)), 'warn')
  end
end

function E.receiveDeduction(sender, msg)
  if not msg or not sender or sender.index == 0 or not E.isDirector() then return end
  if tostring(msg.eventId or '') ~= E.ev.id then return end
  local okN, name = pcall(ac.getDriverName, sender.index)
  name = okN and name and tostring(name) or ('#' .. sender.index)
  if not E.acceptsJudge(sender.index, name) then return end
  E.setDeduction(tostring(msg.battle or ''), tonumber(msg.run) or 0, msg.target == 1 and 'lead' or 'chase', name,
    tonumber(msg.amount) or 0, tostring(msg.note or ''))
end

-- Is the driver of car `idx` a judge? (named in the competition, or judge / admin by role)
function E.acceptsJudge(idx, name)
  local ev = E.ev
  for _, j in ipairs(ev and ev.judges or {}) do if j == name then return true end end
  local peer = app and app.netsync and app.netsync.peers and app.netsync.peers[idx]
  if peer then
    local r = app.roles and app.roles.roleOf and app.roles.roleOf(peer.steamId)
    if r == 'judge' then return true end
    if peer.role == 'judge' or peer.role == 'admin' then return true end
  end
  return false
end

-- Qualifying order (0.5.0, F04) ------------------------------------------------------------------------------------
-- The director draws the order of the qualifying (B01: the order changes, the 2 runs of a driver go one
-- after the other). „Most / Készül” is shown on the broadcast and on the pilots' screen (call message);
-- when the driver whose turn it is has done the counted runs (2, with a 3rd chance 3), the next one is
-- called by itself. Candidates: the drivers on the server (not the judges / broadcaster) and anyone with a
-- qualifying run.
function E.qualiCandidates()
  local ev = E.ev
  if not ev then return {} end
  local out, seen = {}, {}
  local function add(n) if n and n ~= '' and n ~= '?' and not seen[n] then seen[n] = true; out[#out + 1] = n end end
  local skip = {}
  for _, j in ipairs(ev.judges or {}) do skip[j] = true end
  for idx, p in pairs(app and app.netsync and app.netsync.peers or {}) do
    local r = app.roles and app.roles.roleOf and app.roles.roleOf(p.steamId)
    if r == 'judge' or r == 'streamer' or p.role == 'judge' or p.role == 'streamer' then skip[p.name or ''] = true end
  end
  local own = ownName()
  if E.myRole() == 'judge' or E.myRole() == 'streamer' or E.isDirector() then skip[own] = true end
  for _, e in ipairs(E.qualiTable()) do if not skip[e.name] then add(e.name) end end
  for _, d in ipairs(E.qualiDrivers()) do if d.connected and not skip[d.name] then add(d.name) end end
  return out
end

-- shuffle (rnd = optional function returning 0..1, for the tests)
function E.drawOrder(rnd, names)
  local ev = E.ev
  if not ev or not E.isDirector() then return false end
  names = names or E.qualiCandidates()
  if #names == 0 then return false, 'nincs pilóta a sorsoláshoz' end
  local list = {}
  for i, n in ipairs(names) do list[i] = n end
  rnd = rnd or math.random
  for i = #list, 2, -1 do
    local j = math.floor(rnd() * i) + 1
    if j > i then j = i end
    list[i], list[j] = list[j], list[i]
  end
  ev.quali.order, ev.quali.pos = list, 1
  E.touch('kvalifikációs sorrend kisorsolva: ' .. table.concat(list, ', '))
  if E.autoCall then E.sendCall('quali') end
  return true
end

function E.orderSet(pos)
  local q = E.ev and E.ev.quali
  if not q or not q.order or not E.isDirector() then return end
  q.pos = math.max(1, math.min(#q.order + 1, pos))
  E.touch(q.order[q.pos] and ('kvalifikáció: most ' .. q.order[q.pos] .. ' jön') or 'kvalifikáció: a sorrend végére értünk')
  if E.autoCall then E.sendCall('quali') end
end
function E.orderMove(delta) local q = E.ev and E.ev.quali if q and q.pos then E.orderSet(q.pos + delta) end end
function E.orderClear()
  local q = E.ev and E.ev.quali
  if not q or not E.isDirector() then return end
  q.order, q.pos = nil, nil
  E.touch('kvalifikációs sorrend törölve')
  E.sendCall('none')
end

-- name now, name next (or nil)
function E.orderNow()
  local q = E.ev and E.ev.quali
  if not q or not q.order or not q.pos then return nil, nil end
  return q.order[q.pos], q.order[q.pos + 1]
end

-- Calls (0.5.0, F04 / F05) -----------------------------------------------------------------------------------------
-- The director → everyone: whose turn it is (qualifying: now / next; battle: lead / chase), optionally with a
-- 3-2-1 countdown. The pilots concerned get a big text on their screen (src/ui_call.lua); the broadcast shows
-- „Most / Készül”. Sent when it changes and every 5 s (a PC that joins meanwhile gets it too); a countdown
-- only with a new call (seq).
local callKinds = { none = 0, quali = 1, battle = 2 }
local callKindNames = { [0] = 'none', 'quali', 'battle' }
local function callLayout()
  local S = ac.StructItem
  return { S.key('cht.driftjudge.call.v1'), eventId = S.string(24), seq = S.uint32(), kind = S.byte(),
    nowCar = S.byte(), nextCar = S.byte(), leadCar = S.byte(), chaseCar = S.byte(), countdown = S.byte() }
end
local function proxLayout()
  local S = ac.StructItem
  return { S.key('cht.driftjudge.prox.v1'), eventId = S.string(24), battle = S.string(8), run = S.byte(), d = S.float(), contacts = S.byte() }
end

local function slot(idx) local s = idx and E.sessionOf(idx) return (s and s >= 0 and s < 255) and s or 255 end

-- kind: 'quali' | 'battle' | 'none'; countdown: seconds (0 / nil = none)
function E.sendCall(kind, countdown)
  local ev = E.ev
  if not ev or not E.isDirector() then return false end
  E.callSeq = (E.callSeq or 0) + 1
  local c = { kind = kind, seq = E.callSeq, at = clock(), countdown = countdown or 0 }
  if kind == 'quali' then
    local now, nxt = E.orderNow()
    c.nowName, c.nextName = now, nxt
    c.now, c.next = E.carOf(now), E.carOf(nxt)
    if now then E.chat(string.format('Kvalifikáció: most %s%s', now, nxt and (', készül: ' .. nxt) or '')) end
  elseif kind == 'battle' then
    local b, cur = E.current()
    if not b then return false end
    local side = (cur and cur.leadSide) or E.nextLead(b) or b.firstLead or 'a'
    c.leadName, c.chaseName = side == 'a' and b.a or b.b, side == 'a' and b.b or b.a
    c.lead, c.chase = E.carOf(c.leadName), E.carOf(c.chaseName)
  end
  if (countdown or 0) > 0 then c.countdownAt = clock() + countdown end
  E.call = c
  return E.resendCall()
end

function E.resendCall()
  local c = E.call
  if not c or not callFn or not available() or not E.isDirector() then return false end
  lastCallSent = clock()
  local msg = { eventId = E.ev.id, seq = c.seq or 0, kind = callKinds[c.kind] or 0,
    nowCar = slot(c.now), nextCar = slot(c.next), leadCar = slot(c.lead), chaseCar = slot(c.chase),
    countdown = (c.countdownAt and c.countdownAt > clock()) and math.max(1, math.ceil(c.countdownAt - clock())) or 0 }
  local ok, r = pcall(callFn, msg)
  return ok and r ~= false
end

function E.receiveCall(sender, msg)
  if not msg or not sender or sender.index == 0 then return end
  local kind = callKindNames[tonumber(msg.kind) or 0] or 'none'
  local seq = tonumber(msg.seq) or 0
  local prev = E.call
  local function nameOf(i)
    if not i then return nil end
    local okN, n = pcall(ac.getDriverName, i)
    return okN and n and tostring(n) or nil
  end
  local c = { kind = kind, seq = seq, at = (prev and prev.seq == seq) and prev.at or clock(), eventId = tostring(msg.eventId or ''),
    now = E.localOf(msg.nowCar), next = E.localOf(msg.nextCar), lead = E.localOf(msg.leadCar), chase = E.localOf(msg.chaseCar) }
  c.nowName, c.nextName, c.leadName, c.chaseName = nameOf(c.now), nameOf(c.next), nameOf(c.lead), nameOf(c.chase)
  if prev and prev.seq == seq then
    c.countdownAt = prev.countdownAt
  elseif (tonumber(msg.countdown) or 0) > 0 then
    c.countdownAt = clock() + tonumber(msg.countdown)
  end
  E.call = c
end

-- What the call means for this PC's own car (car 0): nil | 'now' | 'next' | 'lead' | 'chase'
function E.callForMe()
  local c = E.call
  if not c or c.kind == 'none' then return nil end
  if c.kind == 'quali' then
    if c.now == 0 then return 'now' end
    if c.next == 0 then return 'next' end
  elseif c.kind == 'battle' then
    if c.lead == 0 then return 'lead' end
    if c.chase == 0 then return 'chase' end
  end
  return nil
end

-- F19: the chase pilot's PC sends its own proximity live; the others keep the last one
function E.sendProx(key, d, contacts)
  if not proxFn or not available() or d == nil then return false end
  local battle, run = tostring(key or ''):match('^(.-)#(%d+)$')
  if not battle then return false end
  local ok, r = pcall(proxFn, { eventId = (E.live and E.live.eventId) or (E.ev and E.ev.id) or '', battle = battle, run = tonumber(run),
    d = d, contacts = math.min(254, contacts or 0) })
  return ok and r ~= false
end

function E.receiveProx(sender, msg)
  if not msg or not sender or sender.index == 0 then return end
  E.liveProx = { key = tostring(msg.battle or '') .. '#' .. tostring(msg.run or 0), d = tonumber(msg.d), contacts = tonumber(msg.contacts) or 0,
    at = clock(), from = sender.index }
end

-- The live proximity for the broadcast: the chase's own one if fresh (1 s), else this PC's measurement.
function E.proxNow()
  local lp = E.liveProx
  if lp and clock() - lp.at < 1 and lp.d then return lp.d, lp.contacts, 'chase' end
  local lv = E.tracker and E.tracker:live() or nil
  if lv then return lv.prox, lv.contacts, 'here' end
  return nil, nil, nil
end

-- The judges of the competition: the assigned ones (Verseny fül → Beállítások → Kijelölt bírók), or – when
-- nobody is assigned – the judges by role on the server (0.5.1: the checklist and the vote reminder counted
-- only the assigned ones, so with role judges they showed „0 / 2” and nobody missing).
function E.judgeList()
  local ev = E.ev
  if ev and ev.judges and #ev.judges > 0 then return ev.judges end
  local out, seen = {}, {}
  local function add(n) if n and n ~= '' and n ~= '?' and not seen[n] then seen[n] = true; out[#out + 1] = n end end
  if E.myRole() == 'judge' or (platform.online and E.myRole() == 'admin') then add(ownName()) end
  for idx, p in pairs(app and app.netsync and app.netsync.peers or {}) do
    local r = app.roles and app.roles.roleOf and app.roles.roleOf(p.steamId)
    local okC, c = pcall(ac.getCar, idx)
    if (r == 'judge' or p.role == 'judge') and okC and c and c.isConnected ~= false then add(p.name) end
  end
  return out
end

-- Votes (F11): which judges have not voted yet, and is it late (20 s after the voting started)?
function E.voteMissing(b, pair)
  local ev = E.ev
  if not ev or not b then return {} end
  local votes = (b.votes and b.votes['p' .. (pair or E.pairOf(b))]) or {}
  local out = {}
  for _, j in ipairs(E.judgeList()) do if not votes[j] then out[#out + 1] = j end end
  return out
end
function E.voteOverdue(b, pair)
  if not b or b.winner then return false end
  local since = E.votingSeen[b.id .. '#p' .. tostring(pair or E.pairOf(b))]
  if not since then
    local cur = E.ev and E.ev.current
    if cur and cur.battle == b.id and cur.votingAt then since = cur.votingAt end
  end
  return since ~= nil and clock() - since >= E.voteRemindAfter
end

-- Championship (0.5.0, F06) ----------------------------------------------------------------------------------------
-- A competition can belong to a championship (name + round). The data sheet adds up the points of the
-- finished competitions of the same championship (src/… tools/gsheet_collector.gs: placing points + a small
-- qualifying bonus) and sends the standings to Discord after every round; here it is read back.
E.seasonPoints = { 100, 88, 81, 75, 69, 68, 67, 66, 50, 49, 48, 47, 46, 45, 44, 43,
  32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17 }
E.seasonQualiOnly = 10
E.seasonQualiBonus = { 3, 2, 1 }

function E.setSeason(name, round)
  local ev = E.ev
  if not ev or not E.isDirector() then return end
  name = tostring(name or ''):gsub('^%s+', ''):gsub('%s+$', '')
  round = tostring(round or ''):gsub('^%s+', ''):gsub('%s+$', '')
  if name == (ev.season or '') and round == (ev.round or '') then return end
  ev.season, ev.round = name, round
  E.touch(name ~= '' and string.format('bajnokság: %s%s', name, round ~= '' and (' · ' .. round) or '') or 'nem bajnoki verseny')
end

-- Points of one competition by the classification (the same rule as the data sheet uses).
function E.pointsOf(standings, quali)
  local pts = {}
  local inBracket = {}
  for _, e in ipairs(standings or {}) do
    if not e.out and e.place then
      local p = (e.stage == 'Kvalifikáció') and E.seasonQualiOnly or (E.seasonPoints[e.place] or E.seasonQualiOnly)
      pts[e.name] = p
      if e.stage ~= 'Kvalifikáció' then inBracket[e.name] = true end
    end
  end
  for _, q in ipairs(quali or {}) do
    if q.status == 'ok' and q.place and E.seasonQualiBonus[q.place] and pts[q.name] then pts[q.name] = pts[q.name] + E.seasonQualiBonus[q.place] end
  end
  return pts
end

function E.fetchSeason(name, cb)
  if not name or name == '' then return end
  if not (app and app.upload and app.upload.target():find('^https://')) then E.season = { state = 'off' } return end
  if E.season.state == 'loading' then return end
  E.season = { state = 'loading', name = name, at = clock() }
  storage.fetchJSON(E.url('season', { name = name }), function(err, data)
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.rows) ~= 'table' then
      E.season = { state = 'error', name = name, error = tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz'), at = clock() }
    else
      E.season = { state = 'ok', name = name, rows = data.rows, rounds = data.rounds or {}, at = clock() }
    end
    if cb then cb(E.season.state == 'ok') end
  end)
end

-- Reading (other PCs) -------------------------------------------------------------------------------------------
function E.url(action, params)
  local base = app and app.upload and app.upload.target() or ''
  local u = base .. '?action=' .. action
  for k, v in pairs(params or {}) do
    u = u .. '&' .. k .. '=' .. tostring(v):gsub('[^%w%-_%.~]', function(c) return string.format('%%%02X', c:byte()) end)
  end
  return u
end

function E.fetchEvent(id, cb)
  if E.fetch.state == 'loading' then return end
  if not (app and app.upload and app.upload.target():find('^https://')) then return end
  E.fetch.state = 'loading'
  storage.fetchJSON(E.url('event', { id = id }), function(err, data)
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.event) ~= 'table' then
      E.fetch.state, E.fetch.error = 'error', tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz')
    else
      local ev = data.event
      E.fetch.state, E.fetch.error, E.fetch.at = 'ok', nil, clock()
      -- a newer copy than what this PC has (or another competition) – not over the director's own
      if not (E.ev and E.ev.id == ev.id and E.isDirector() and (E.ev.rev or 0) >= (ev.rev or 0)) then
        if not E.ev or E.ev.id ~= ev.id or (ev.rev or 0) >= (E.ev.rev or 0) then
          E.ev = ev
          savedRev = ev.rev or 0
        end
      end
    end
    if cb then cb(E.fetch.state == 'ok') end
  end)
end

-- The newest competition on this track (a PC with a role that joined later).
function E.fetchLatest(cb)
  if not (app and app.upload and app.upload.target():find('^https://')) then return end
  storage.fetchJSON(E.url('events', { track = storage.trackKey() }), function(err, data)
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.events) ~= 'table' then if cb then cb(false) end return end
    E.remoteList = data.events
    local best = nil
    for _, e in ipairs(data.events) do
      if e.phase ~= 'done' and (not best or tostring(e.updated or '') > tostring(best.updated or '')) then best = e end
    end
    if best and not E.ev then E.fetchEvent(best.id, cb) elseif cb then cb(best ~= nil) end
  end)
end

-- Every frame ---------------------------------------------------------------------------------------------------
function E.update(dt)
  local t = clock()
  chatTick()
  -- the tandem run being measured here
  if E.tracker and dt and dt > 0 then
    local ok, err = pcall(E.tracker.update, E.tracker, dt)
    if ok and E.tracker and E.tracker.state == 'running' and E.trackKey and not E.runStartSim[E.trackKey] then
      local okS, sim = pcall(ac.getSim)
      E.runStartSim[E.trackKey] = (okS and sim and sim.time or 0) / 1000
      E.lastPaths = nil -- the previous run's lines stay on the track until the next run starts (F12)
    end
    -- F19: the chase pilot's own PC sends its proximity live (4 per second) for the broadcast
    if ok and E.tracker and E.trackMine == 'chase' and E.tracker.state == 'running' and t - lastProxSent >= 0.25 then
      lastProxSent = t
      E.sendProx(E.trackKey, E.tracker.prox and E.tracker.prox.now, #(E.tracker.contacts or {}))
    end
    if not ok then
      note('Hiba a tandem mérésben: ' .. tostring(err), 'error')
      E.tracker, E.trackKey = nil, nil
    elseif E.tracker.state == 'done' then
      local s = E.tracker.summary
      local cs = E.tracker.cars or {}
      E.lastPaths = { key = E.trackKey, lead = E.tracker.path, chase = E.tracker.chasePath, at = clock(),
        leadName = cs.leadName, chaseName = cs.chaseName, leadCar = cs.leadCar, chaseCar = cs.chaseCar, leadSkin = cs.leadSkin, chaseSkin = cs.chaseSkin,
        leadBottom = cs.leadBottom, chaseBottom = cs.chaseBottom }
      if E.isDirector() then
        recordRun(s)
      else
        E.localRuns[E.trackKey] = storeSummary(s)
        if E.trackMine then E.sendMeasure(E.trackKey, E.trackMine, s) end
        E.tracker, E.trackMine = nil, nil
      end
    elseif E.isDirector() and E.tracker.state == 'running' then
      local _, cur = E.current()
      if cur and cur.state == 'armed' then cur.state = 'running'; cur.startedAt = now(); E.touch(nil) end
    end
  end
  if E.isDirector() then
    updateQuali()
    updateOwnResults()
    if saveAt and t >= saveAt and not savingRev then saveAt = nil; post() end
    -- the live state every 5 s (a PC that joined meanwhile gets it too)
    if t - lastLiveSent > 5 then E.sendLive() end
    -- the call too (F04 / F05: a PC that joined meanwhile sees whose turn it is)
    if E.call and t - lastCallSent > 5 then E.resendCall() end
  elseif E.involved() then
    if wantFetch and t >= nextFetchAt then
      local id = wantFetch
      wantFetch, nextFetchAt = nil, math.huge
      E.fetchEvent(id)
    end
    if E.ev and E.fetch.at and t - E.fetch.at > E.refreshEvery and E.fetch.state ~= 'loading' then
      E.fetch.at = t
      E.fetchEvent(E.ev.id)
    end
    if not E.ev and t >= nextListAt then
      nextListAt = t + 120
      E.fetchLatest()
    end
  end
end

function E.init(a)
  app = a
  nextListAt = clock() + 12
  -- the competition directed on this PC last time (a reconnect does not lose it)
  local list = E.list()
  for _, ev in ipairs(list) do
    if ev.phase ~= 'done' and ev.director and ev.director.name == ownName() then E.open(ev) break end
  end
  if not callable(ac.OnlineEvent) or not ac.StructItem then return end
  local function wrap(fn)
    return function(sender, msg)
      if app and app.passive then return end
      local ok, err = pcall(fn, sender, msg)
      if not ok then note('Üzenet hiba: ' .. tostring(err), 'error') end
    end
  end
  local okL, l = pcall(ac.OnlineEvent, liveLayout(), wrap(E.receiveLive), namespace())
  if okL then liveFn = l end
  local okV, v = pcall(ac.OnlineEvent, voteLayout(), wrap(E.receiveVote), namespace())
  if okV then voteFn = v end
  local okD, d = pcall(ac.OnlineEvent, dedLayout(), wrap(E.receiveDeduction), namespace())
  if okD then dedFn = d end
  local okM, m = pcall(ac.OnlineEvent, measLayout(true), wrap(E.receiveMeasure), namespace())
  if okM then measFn = m end
  local okM1, m1 = pcall(ac.OnlineEvent, measLayout(false), wrap(E.receiveMeasure), namespace())
  if okM1 then measFn1 = m1 end
  local okC, c = pcall(ac.OnlineEvent, callLayout(), wrap(E.receiveCall), namespace())
  if okC then callFn = c end
  local okP, pf = pcall(ac.OnlineEvent, proxLayout(), wrap(E.receiveProx), namespace())
  if okP then proxFn = pf end
end

-- Text exports --------------------------------------------------------------------------------------------------
function E.qualiText()
  local lines = { 'Hely\tPilóta\tLegjobb\tMásodik\tLine\tAngle\tStílus\tFutás\tÁllapot' }
  for _, e in ipairs(E.qualiTable()) do
    local b = e.best or {}
    local function sc(r) if not r then return '' end if r.zero then return '0' end return string.format('%.2f', tonumber(r.final) or 0) end
    lines[#lines + 1] = table.concat({ e.place and tostring(e.place) or '', e.name, sc(e.best), sc(e.second),
      b.line and string.format('%.2f', b.line) or '', b.angle and string.format('%.2f', b.angle) or '', b.style and string.format('%.2f', b.style) or '',
      tostring(e.runs or 0), e.status == 'ok' and '' or (e.why or e.status) }, '\t')
  end
  return table.concat(lines, '\n')
end

function E.challongeText()
  local seeds = E.ev and E.ev.seeds
  if not seeds then
    seeds = {}
    for _, e in ipairs(E.qualiTable()) do if e.status == 'ok' then seeds[#seeds + 1] = e.name end end
  end
  return bracket.challongeText(seeds)
end

function E.resultsText()
  return bracket.resultsText(E.ev and E.ev.bracket)
end

function E._reset()
  E.ev, E.tracker, E.trackKey, E.live = nil, nil, nil, nil
  E.localRuns, E.myVotes, E.messages = {}, {}, {}
  E.pending, E.decidedAt, E.trackMine = {}, {}, nil
  E.call, E.liveProx, E.votingSeen, E.lastPaths, E.runStartSim, E.callSeq = nil, nil, {}, nil, {}, 0
  E.season = { state = 'none' }
  lastArmedKey, lastCallSent, lastProxSent = nil, -100, -100
  E.fetch = { state = 'none' }
  saveAt, savingRev, savedRev = nil, nil, 0
  nextFetchAt, nextListAt, wantFetch = math.huge, math.huge, nil
  qualiSig, qualiCheckAt = nil, 0
  qualiCache.rows = nil
end
E._phases = phases

return E
