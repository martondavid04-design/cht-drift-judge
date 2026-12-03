-- CHT Drift Judge – tandem practice without a competition (0.5.0, F35; 0.5.2: in pairs of two runs).
-- A pilot picks the other car and who leads first. Like a battle: run 1 with that order, then the roles swap
-- by themselves (the client: „az első kör után meg kéne változnia a felállásnak”), and after run 2 the pair's
-- result says who was better – each driver's points as lead (60 % of the solo score) + as chase (40 × the
-- chase parts, src/tandem.lua). Then the next pair starts with the first order again.
-- Every run is measured on this PC (src/tandem.lua: proximity, ① ② ③, angle, line, contacts …); the tandem
-- panel shows it live (src/ui_tandem.lua). With direct messaging (AssettoServer) the other pilot's PC follows:
--   cht.driftjudge.prac.v1  start (it starts the same practice there, with the roles mirrored), stop, and each
--                           run's own points (the lead's PC sends the lead's points, the chase's PC the chase's:
--                           their own car is exact there) – so both PCs show the same result.
-- Nothing goes to the data sheet – it is the pilots' own practice.

local tandem = require('src/tandem')
local callable = require('src/fn').callable

local P = {}
P.on = false
P.other = nil          -- the other car's index on this PC
P.firstLead = 'other'  -- 'me' | 'other': who leads run 1 of every pair
P.pairNo, P.run = 1, 1 -- the pair (1, 2, …) and its run (1 | 2)
P.myRole = 'chase'     -- this PC's own car in the current run: 'chase' | 'lead'
P.tracker = nil
P.history = {}         -- runs, newest first: { at, lead, chase, prox = {avg, min, near, weak, far}, angle, line, contacts, faults, pass, leadPts, chasePts, aim … }
P.maxHistory = 10
P.current = nil        -- the pair being driven: { no, runs = { [1] = run, [2] = run } }
P.pairs = {}           -- finished pairs, newest first: { no, at, time, me, other, meTotal, otherTotal, winner = 'me' | 'other' | 'tie', runs }
P.maxPairs = 10
P.synced = false       -- the other PC answered / sent (it runs the same practice)
P.clockFn = nil
local function clock() return (P.clockFn or os.clock)() end
local app = nil
local msgFn = nil

local function nameOf(i)
  local ok, n = pcall(ac.getDriverName, i)
  return ok and n and tostring(n) or '?'
end
local function status(text, color, secs)
  if app and app.status then app.status(text, color or rgbm(0.35, 0.88, 0.55, 1), secs or 8) end
end

-- server slot ↔ local index (the same on every PC: src/event.lua)
local function slotOf(i)
  local E = app and app.event
  if E and E.sessionOf then return E.sessionOf(i) end
  return i
end
local function localOf(s)
  local E = app and app.event
  if E and E.localOf then return E.localOf(s) end
  return s
end

-- The cars to choose from (connected, not this PC's own).
function P.candidates()
  local out = {}
  local okS, sim = pcall(ac.getSim)
  local n = okS and sim and sim.carsCount or 1
  for i = 1, n - 1 do
    local ok, c = pcall(ac.getCar, i)
    if ok and c and c.isConnected ~= false then out[#out + 1] = { index = i, name = nameOf(i) } end
  end
  return out
end

-- This PC's role in run `run` of the pair.
function P.roleIn(run)
  local leadFirst = P.firstLead == 'me'
  if (run or P.run) == 1 then return leadFirst and 'lead' or 'chase' end
  return leadFirst and 'chase' or 'lead'
end

local function newTracker()
  if not app or not app.compiled or P.other == nil then return nil end
  P.myRole = P.roleIn(P.run)
  local lead = P.myRole == 'lead' and 0 or P.other
  local chase = P.myRole == 'lead' and P.other or 0
  local okL, lc = pcall(ac.getCar, lead)
  local okC, cc = pcall(ac.getCar, chase)
  return tandem.new({ lead = lead, chase = chase, leadName = nameOf(lead), chaseName = nameOf(chase) }, app.compiled, app.cfg,
    { steerLead = okL and lc and lc.steerLock or nil, steerChase = okC and cc and cc.steerLock or nil })
end

local function newPair(no)
  P.pairNo, P.run = no or P.pairNo, 1
  P.current = { no = P.pairNo, runs = {} }
end

-- Messages ------------------------------------------------------------------------------------------------
local kinds = { start = 1, stop = 2, result = 3 }
local function available()
  local okS, sim = pcall(ac.getSim)
  return okS and sim and sim.directMessagingAvailable == true
end
local function send(kind, fields)
  if not msgFn or not available() or P.other == nil then return false end
  local msg = { kind = kinds[kind] or 0, target = slotOf(P.other) or 255, firstLead = 255, pair = P.pairNo or 1, run = P.run or 1, role = 0, pts = 0, inc = 0 }
  for k, v in pairs(fields or {}) do msg[k] = v end
  local ok, r = pcall(msgFn, msg)
  return ok and r ~= false
end

function P.start(other, myRole, quiet)
  P.other = other
  P.firstLead = myRole == 'lead' and 'me' or 'other'
  P.on = true
  P.synced = false
  newPair(1)
  P.tracker = newTracker()
  if not quiet then send('start', { firstLead = P.firstLead == 'me' and (slotOf(0) or 255) or (slotOf(other) or 255) }) end
  return P.tracker ~= nil
end

function P.stop(quiet)
  if P.on and not quiet then send('stop') end
  P.on, P.tracker, P.current, P.synced = false, nil, nil, false
end

-- Swap who leads first (between pairs, or to start over the current pair).
function P.swapFirst()
  if not P.on then return end
  local other = P.other
  P.start(other, P.firstLead == 'me' and 'chase' or 'lead')
end

-- The pair's totals: each driver's lead part + chase part (the official one where it came from that pilot's PC).
function P.totals(pr)
  local me, ot = 0, 0
  local done = 0
  for run = 1, 2 do
    local r = pr and pr.runs and pr.runs[run]
    if r then
      done = done + 1
      if r.myRole == 'lead' then me, ot = me + (r.leadPts or 0), ot + (r.chasePts or 0)
      else ot, me = ot + (r.leadPts or 0), me + (r.chasePts or 0) end
    end
  end
  local winner = nil
  if done == 2 then winner = math.abs(me - ot) < 0.05 and 'tie' or (me > ot and 'me' or 'other') end
  return math.floor(me * 10 + 0.5) / 10, math.floor(ot * 10 + 0.5) / 10, winner
end

local function finishPair()
  local pr = P.current
  if not pr then return end
  local me, ot, w = P.totals(pr)
  local entry = { no = pr.no, at = clock(), time = app and app.nowText and app.nowText() or '', me = nameOf(0), other = nameOf(P.other),
    meTotal = me, otherTotal = ot, winner = w, runs = pr.runs }
  table.insert(P.pairs, 1, entry)
  while #P.pairs > P.maxPairs do table.remove(P.pairs) end
  P.lastPair = entry
  if w == 'tie' then
    status(string.format('Tandem edzés, %d. pár: döntetlen (%s – %s)', entry.no, P.ptsText(me), P.ptsText(ot)), rgbm(0.35, 0.88, 0.55, 1), 15)
  else
    status(string.format('Tandem edzés, %d. pár: %s volt a jobb (%s – %s)', entry.no, w == 'me' and entry.me or entry.other, P.ptsText(me), P.ptsText(ot)), rgbm(0.35, 0.88, 0.55, 1), 15)
  end
  newPair((pr.no or 0) + 1)
end
P.finishPair = finishPair

-- the pair entry (current or finished) of pair number `no`
local function pairOf(no)
  if P.current and P.current.no == no then return P.current, false end
  for _, e in ipairs(P.pairs) do if e.no == no then return e, true end end
  return nil
end

-- The other PC's own points for a run (its own car is exact there).
local function applyRemote(no, run, role, pts, inc)
  local pr, finished = pairOf(no)
  if not pr then return false end
  local r = pr.runs[run]
  if not r then
    pr.pendingRemote = pr.pendingRemote or {}
    pr.pendingRemote[run] = { role = role, pts = pts, inc = inc }
    return true
  end
  -- the sender's role in that run is the opposite of this PC's
  if role == 'lead' and r.myRole == 'chase' then r.leadPts, r.leadSrc = pts, 'pilot'
  elseif role == 'chase' and r.myRole == 'lead' then r.chasePts, r.chaseSrc = pts, 'pilot' end
  if finished then
    pr.meTotal, pr.otherTotal, pr.winner = P.totals(pr)
  end
  return true
end

function P.receive(sender, msg)
  if not msg or not sender or sender.index == 0 then return end
  local target = localOf(msg.target)
  if target ~= 0 then return end -- not for this PC
  local kind = tonumber(msg.kind) or 0
  if kind == kinds.start then
    if P.on and P.other ~= sender.index then
      status(string.format('%s tandem edzést indítana veled – előbb állítsd le a mostanit.', nameOf(sender.index)), rgbm(1, 0.62, 0.22, 1), 10)
      return
    end
    local fl = localOf(msg.firstLead)
    P.start(sender.index, fl == 0 and 'lead' or 'chase', true)
    P.synced = true
    if fl == 0 then
      status(string.format('%s tandem edzést indított veled: te vezetsz először (2 futás, utána csere).', nameOf(sender.index)), rgbm(0.3, 0.85, 1.0, 1), 10)
    else
      status(string.format('%s tandem edzést indított veled: ő vezet először (2 futás, utána csere).', nameOf(sender.index)), rgbm(0.3, 0.85, 1.0, 1), 10)
    end
  elseif kind == kinds.stop then
    if P.on and P.other == sender.index then
      P.stop(true)
      status(string.format('%s leállította a tandem edzést.', nameOf(sender.index)), rgbm(1, 0.62, 0.22, 1), 8)
    end
  elseif kind == kinds.result then
    if not P.on or P.other ~= sender.index then return end
    P.synced = true
    applyRemote(tonumber(msg.pair) or 0, tonumber(msg.run) or 0, msg.role == 1 and 'lead' or 'chase', tonumber(msg.pts) or 0, msg.inc == 1)
  end
end

function P.init(a)
  app = a
  if not callable(ac.OnlineEvent) or not ac.StructItem then return end
  local S = ac.StructItem
  local layout = { S.key('cht.driftjudge.prac.v1'), kind = S.byte(), target = S.byte(), firstLead = S.byte(), pair = S.uint32(),
    run = S.byte(), role = S.byte(), pts = S.float(), inc = S.byte() }
  local ns = (ac.SharedNamespace and ac.SharedNamespace.Shared) or 'shared'
  local ok, fn = pcall(ac.OnlineEvent, layout, function(sender, msg)
    if app and app.passive then return end
    local okR, err = pcall(P.receive, sender, msg)
    if not okR then ac.log('CHT practice message: ' .. tostring(err)) end
  end, ns)
  if ok then msgFn = fn end
end

local function summarize(s)
  if not s then return nil end
  local p = s.prox or {}
  local fault = nil
  local c1 = s.contacts and s.contacts[1]
  if c1 then fault = c1.leadFault and 'lead' or 'chase' end
  return {
    at = clock(), time = app and app.nowText and app.nowText() or '', lead = s.lead, chase = s.chase,
    prox = { avg = p.avg, min = p.min, near = p.near, weak = p.weak, far = p.far },
    angle = s.angle and s.angle.avgDiff, within = s.angle and s.angle.within, line = s.line and s.line.avgDev,
    init = s.init and s.init.diff, late = s.init and s.init.late,
    contacts = #(s.contacts or {}), fault = fault, pass = s.pass ~= nil,
    leadPts = s.leadPts, chasePts = s.chasePts,
    incomplete = s.incomplete,
    aim = s.aim, brakes = s.brakes or 0, breaks = s.breaks or 0, pscore = s.scores and s.scores.prox,
  }
end
P.summarize = summarize

function P.ptsText(v)
  if v == nil then return '–' end
  local okU, U = pcall(require, 'src/ui_common')
  if okU and U and U.t1 then return U.t1(v) end
  return string.format('%.2f', v)
end

-- One line for the status bar / the list.
function P.text(h)
  if not h then return '' end
  local function m(v) return v and string.format('%.1f m', v) or '–' end
  local parts = { string.format('közelség átlag %s, legkisebb %s, %g m-en belül %s', m(h.prox.avg), m(h.prox.min), tandem.near,
    h.prox.near and string.format('%.0f%%', h.prox.near * 100) or '–') }
  if h.aim and h.aim.door then
    parts[#parts + 1] = string.format('① %.0f%% ② %.0f%% ③ %.0f%%', (h.aim.door or 0) * 100, (h.aim.mirror or 0) * 100, (h.aim.dist or 0) * 100)
  end
  if h.angle then parts[#parts + 1] = string.format('szög a leadhez %+.0f°', h.angle) end
  if h.line then parts[#parts + 1] = string.format('vonal %.1f m', h.line) end
  if (h.brakes or 0) > 0 then parts[#parts + 1] = string.format('erős fékezés %d×', h.brakes) end
  if (h.breaks or 0) > 0 then parts[#parts + 1] = string.format('szétesett %d×', h.breaks) end
  if h.contacts > 0 then parts[#parts + 1] = string.format('KONTAKTUS %d (%s hibája lehet)', h.contacts, h.fault == 'lead' and 'a lead' or 'a chase') end
  if h.pass then parts[#parts + 1] = 'ELŐZÉS' end
  return table.concat(parts, ' · ')
end

-- A run of the pair finished on this PC.
local function runDone(tr)
  local s = tr.summary
  local h = summarize(s)
  if h then
    table.insert(P.history, 1, h)
    while #P.history > P.maxHistory do table.remove(P.history) end
  end
  P.lastPaths = { lead = tr.path, chase = tr.chasePath, leadName = tr.cars.leadName, chaseName = tr.cars.chaseName,
    leadCar = tr.cars.leadCar, chaseCar = tr.cars.chaseCar, leadSkin = tr.cars.leadSkin, chaseSkin = tr.cars.chaseSkin,
    leadBottom = tr.cars.leadBottom, chaseBottom = tr.cars.chaseBottom }
  local pr = P.current or { no = P.pairNo, runs = {} }
  P.current = pr
  local run = P.run
  local r = { run = run, myRole = P.myRole, lead = s and s.lead, chase = s and s.chase,
    leadPts = s and s.leadPts or 0, chasePts = s and s.chasePts or 0, leadSrc = 'here', chaseSrc = 'here', summary = h }
  if P.myRole == 'lead' then r.leadSrc = 'own' else r.chaseSrc = 'own' end
  pr.runs[run] = r
  -- this PC's own car is exact here: its part goes to the other PC
  local own = P.myRole == 'lead' and r.leadPts or r.chasePts
  send('result', { pair = pr.no, run = run, role = P.myRole == 'lead' and 1 or 2, pts = own or 0 })
  -- the other PC's points came before this PC finished the run
  local pend = pr.pendingRemote and pr.pendingRemote[run]
  if pend then
    pr.pendingRemote[run] = nil
    applyRemote(pr.no, run, pend.role, pend.pts, pend.inc)
  end
  if h then status('Tandem edzés: ' .. P.text(h), rgbm(0.35, 0.88, 0.55, 1), 12) end
  if run == 1 then
    P.run = 2
    if P.roleIn(2) == 'lead' then
      status('Tandem edzés: 1. futás kész – csere, most te vezetsz.', rgbm(0.3, 0.85, 1.0, 1), 10)
    else
      status(string.format('Tandem edzés: 1. futás kész – csere, most %s vezet.', nameOf(P.other)), rgbm(0.3, 0.85, 1.0, 1), 10)
    end
  else
    finishPair()
  end
end

-- Every frame.
function P.update(dt)
  if not P.on then return end
  local okC, c = pcall(ac.getCar, P.other or -1)
  if not okC or not c or c.isConnected == false then
    P.stop(true)
    status('Tandem edzés: a másik autó lement a szerverről – leállítva.', rgbm(1, 0.62, 0.22, 1))
    return
  end
  if not P.tracker then P.tracker = newTracker() end
  local tr = P.tracker
  if not tr or not dt or dt <= 0 then return end
  local ok = pcall(tr.update, tr, dt)
  if not ok then P.tracker = nil return end
  if tr.state == 'done' then
    runDone(tr)
    P.tracker = newTracker() -- the next run (roles swapped after run 1), armed by itself
  end
end

-- The live state for the UI: 'off' | 'armed' | 'running', the proximity now, the run and roles.
function P.live()
  if not P.on then return { state = 'off' } end
  local tr = P.tracker
  local base = { pair = P.pairNo, run = P.run, myRole = P.myRole, synced = P.synced }
  if not tr then base.state = 'armed' return base end
  local lv = tr:live()
  base.state = tr.state == 'running' and 'running' or 'armed'
  base.prox = lv and lv.prox
  base.contacts = lv and lv.contacts or 0
  return base
end

function P._reset()
  P.on, P.other, P.tracker, P.history, P.lastPaths = false, nil, nil, {}, nil
  P.pairs, P.current, P.pairNo, P.run, P.firstLead, P.synced, P.lastPair = {}, nil, 1, 1, 'other', false, nil
end

return P
