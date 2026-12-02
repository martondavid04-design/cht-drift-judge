-- CHT Drift Judge – tandem practice without a competition (0.5.0, F35). A pilot picks the other car (and
-- who leads); every time the lead crosses the START line, the run is measured on this PC like in a battle
-- (src/tandem.lua): proximity, angle difference, line, contacts, who could be at fault. After the run the
-- summary shows in the Élő tab (and the status line), the last 10 are kept, and the next run is armed by
-- itself. Nothing is sent anywhere – it is the pilot's own practice.

local tandem = require('src/tandem')

local P = {}
P.on = false
P.other = nil          -- the other car's index on this PC
P.myRole = 'chase'     -- 'chase' | 'lead' (this PC's own car)
P.tracker = nil
P.history = {}         -- newest first: { at, lead, chase, prox = {avg, min, near, weak, far}, angle, line, contacts, faults, pass, leadPts, chasePts }
P.maxHistory = 10
P.clockFn = nil
local function clock() return (P.clockFn or os.clock)() end
local app = nil

function P.init(a) app = a end

local function nameOf(i)
  local ok, n = pcall(ac.getDriverName, i)
  return ok and n and tostring(n) or '?'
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

local function newTracker()
  if not app or not app.compiled or P.other == nil then return nil end
  local lead = P.myRole == 'lead' and 0 or P.other
  local chase = P.myRole == 'lead' and P.other or 0
  local okL, lc = pcall(ac.getCar, lead)
  local okC, cc = pcall(ac.getCar, chase)
  return tandem.new({ lead = lead, chase = chase, leadName = nameOf(lead), chaseName = nameOf(chase) }, app.compiled, app.cfg,
    { steerLead = okL and lc and lc.steerLock or nil, steerChase = okC and cc and cc.steerLock or nil })
end

function P.start(other, myRole)
  P.other = other
  P.myRole = myRole == 'lead' and 'lead' or 'chase'
  P.on = true
  P.tracker = newTracker()
  return P.tracker ~= nil
end

function P.stop()
  P.on, P.tracker = false, nil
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
  }
end
P.summarize = summarize

-- One line for the status bar / the list.
function P.text(h)
  if not h then return '' end
  local function m(v) return v and string.format('%.1f m', v) or '–' end
  local parts = { string.format('közelség átlag %s, legkisebb %s, 3 m-en belül %s', m(h.prox.avg), m(h.prox.min),
    h.prox.near and string.format('%.0f%%', h.prox.near * 100) or '–') }
  if h.angle then parts[#parts + 1] = string.format('szög a leadhez %+.0f°', h.angle) end
  if h.line then parts[#parts + 1] = string.format('vonal %.1f m', h.line) end
  if h.contacts > 0 then parts[#parts + 1] = string.format('KONTAKTUS %d (%s hibája lehet)', h.contacts, h.fault == 'lead' and 'a lead' or 'a chase') end
  if h.pass then parts[#parts + 1] = 'ELŐZÉS' end
  return table.concat(parts, ' · ')
end

-- Every frame.
function P.update(dt)
  if not P.on then return end
  local okC, c = pcall(ac.getCar, P.other or -1)
  if not okC or not c or c.isConnected == false then
    P.stop()
    if app and app.status then app.status('Tandem edzés: a másik autó lement a szerverről – leállítva.', rgbm(1, 0.62, 0.22, 1)) end
    return
  end
  if not P.tracker then P.tracker = newTracker() end
  local tr = P.tracker
  if not tr or not dt or dt <= 0 then return end
  local ok, err = pcall(tr.update, tr, dt)
  if not ok then P.tracker = nil return end
  if tr.state == 'done' then
    local h = summarize(tr.summary)
    if h then
      table.insert(P.history, 1, h)
      while #P.history > P.maxHistory do table.remove(P.history) end
      if app and app.status then app.status('Tandem edzés: ' .. P.text(h), rgbm(0.35, 0.88, 0.55, 1), 12) end
    end
    P.lastPaths = { lead = tr.path, chase = tr.chasePath }
    P.tracker = newTracker() -- the next run, armed by itself
  end
end

-- The live state for the UI: 'off' | 'armed' | 'running' and the proximity now.
function P.live()
  if not P.on then return { state = 'off' } end
  local tr = P.tracker
  if not tr then return { state = 'armed' } end
  local lv = tr:live()
  return { state = tr.state == 'running' and 'running' or 'armed', prox = lv and lv.prox, contacts = lv and lv.contacts or 0 }
end

function P._reset() P.on, P.other, P.tracker, P.history, P.lastPaths = false, nil, nil, {}, nil end

return P
