-- CHT Drift Judge – one tandem run of a battle (phase 2, A05 / A06 / A14 / A15 / A17, DM 1.11–1.16).
--
-- Both cars are judged at once on this PC (a solo judge each, fed with their samples), and the two are
-- compared every frame:
--   proximity: chase front bumper → the lead car's outline; 0.2–4 m is tandem, above 3 m „gyenge”
--              (A14 / A17: no automatic invalidation – the judges decide), measured over the whole run;
--   initiation: the chase may not initiate later than the lead (DM 1.11);
--   angle:      the chase should match or beat the lead's angle;
--   line:       how far the chase is from the lead's path (mimic the line);
--   contact:    when the outlines touch, with a suggestion who is at fault (DM 1.16: the lead if it lost
--               drift, went off line or slowed down too sharply – else the chase); the judges decide (A06);
--   passing:    the chase got ahead of the lead (DM 1.13);
--   decel map:  the lead's green / orange / red sections (src/decelmap.lua);
--   incompletes: spin (over-rotation), two wheels off, reset, stop drifting, leaving the run (DM 1.12).
-- The points shown (lead max 60, chase max 40) are only a suggestion: the judges vote (A03, A13).
--
-- 0.5.2 (the client's tandem video, 2026-12-03): the three things a chase does, live every frame:
--   ① door:   the chase's nose points at the lead's door (the side of the lead facing it), ±doorAngle;
--   ② mirror: the same angle (±mirrorAngle) and the same line (≤ mirrorLine from the lead's path);
--   ③ gap:    within `near` (2 m).
-- The gap colours: up to 2 m green, 2–5 m orange, above 5 m red (the client: „2 / 5 m”). Proximity points are
-- continuous: the closer, the more (full up to proxFull, none from proxZero). The chase suggestion counts ①
-- too (the client: „az 1. változtassa a pontokat”); ② and ③ are only shown (the angle, line and proximity parts
-- were in it already). Also: hard braking of the chase in a drift (the most common mistake) and how often the
-- pair broke up (the chase straightened, or the gap grew above 5 m).

local geom = require('src/geom')
local scoring = require('src/scoring')
local telemetry = require('src/telemetry')
local decelmap = require('src/decelmap')

local T = {}
local function clampN(v, a, b) return math.max(a, math.min(b, v)) end

T.near, T.weak = 2, 5          -- m: up to 2 m good (green), 2–5 m weak (orange), above 5 m far (red) – 0.5.2
T.proxFull, T.proxZero = 0.5, 5 -- m: proximity points 100 % up to 0.5 m, then less and less, 0 from 5 m
T.weights = { prox = 0.4, angle = 0.2, line = 0.2, door = 0.2 } -- chase suggestion (0.5.2: + ① door; 2 : 1 : 1 kept)
T.doorAngle = 25               -- °: ① the chase's nose points at the lead's door within this
T.mirrorAngle = 5              -- °: ② the same angle within this …
T.mirrorLine = 1.5             -- m: … and the chase this close to the lead's line
T.brakeHard = 0.5              -- the chase's brake pedal above this …
T.brakeTime = 0.3              -- s: … for this long in a drift = hard braking
T.breakTime = 0.5              -- s: the pair is broken up (chase straight or > weak m) for this long = one break-up
T.stopDriftAngle = 8           -- °: below this (at speed) for stopDriftTime = stopped drifting
T.stopDriftTime = 1.0
T.passAhead = 1.0              -- m: the chase's front is this far ahead of the lead's front (along its direction)
T.passTime = 0.5
T.endWait = 8                  -- s: after the first car finished, wait at most this for the other

-- Proximity points of one gap (0–1): the closer, the more.
function T.proxPoints(d)
  if d == nil then return 0 end
  return clampN((T.proxZero - d) / (T.proxZero - T.proxFull), 0, 1)
end
-- Which band a gap is in: 'near' (green) | 'weak' (orange) | 'far' (red)
function T.band(d)
  if d == nil then return nil end
  if d <= T.near then return 'near' end
  if d <= T.weak then return 'weak' end
  return 'far'
end

local function clamp(v, a, b) return math.max(a, math.min(b, v)) end

-- Outline of a car from its four bumper corners (front left, front right, rear right, rear left).
local function outline(s)
  return { { x = s.flx, z = s.flz }, { x = s.frx, z = s.frz }, { x = s.rrx, z = s.rrz }, { x = s.rlx, z = s.rlz } }
end
local function hasOutline(s) return s.flx and s.frx and s.rrx and s.rlx end

local function segDist(px, pz, ax, az, bx, bz)
  local dx, dz = bx - ax, bz - az
  local l2 = dx * dx + dz * dz
  local t = l2 > 1e-9 and clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) or 0
  return geom.dist(px, pz, ax + dx * t, az + dz * t)
end

-- Distance of point p from polygon poly (0 if inside).
local function pointPolyDist(px, pz, poly)
  if geom.pointInPolygon(px, pz, poly) then return 0 end
  local best = math.huge
  for i = 1, #poly do
    local a, b = poly[i], poly[i % #poly + 1]
    best = math.min(best, segDist(px, pz, a.x, a.z, b.x, b.z))
  end
  return best
end

local function overlap(p1, p2)
  for _, p in ipairs(p1) do if geom.pointInPolygon(p.x, p.z, p2) then return true end end
  for _, p in ipairs(p2) do if geom.pointInPolygon(p.x, p.z, p1) then return true end end
  for i = 1, #p1 do
    local a, b = p1[i], p1[i % #p1 + 1]
    for j = 1, #p2 do
      local c, d = p2[j], p2[j % #p2 + 1]
      if geom.segmentIntersect(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z) then return true end
    end
  end
  return false
end

-- Proximity: from the chase's front bumper (both corners and the middle) to the lead's outline.
function T.proximity(lead, chase)
  if not hasOutline(lead) or not hasOutline(chase) then
    return geom.dist(lead.px, lead.pz, chase.px, chase.pz)
  end
  local poly = outline(lead)
  local mx, mz = (chase.flx + chase.frx) / 2, (chase.flz + chase.frz) / 2
  return math.min(pointPolyDist(chase.flx, chase.flz, poly), pointPolyDist(chase.frx, chase.frz, poly), pointPolyDist(mx, mz, poly))
end

function T.touching(a, b)
  if not hasOutline(a) or not hasOutline(b) then return false end
  return overlap(outline(a), outline(b))
end

-- ① The lead's door – the middle of its side facing the chase – and how far (°) the chase's nose points from it.
-- Returns aimError, doorX, doorZ, noseX, noseZ (nil without the outlines). The sides: front-left + rear-left and
-- front-right + rear-right are always the same side of the car (src/telemetry.lua takes them from the AABB).
function T.doorAim(L, C)
  if not hasOutline(L) or not hasOutline(C) then return nil end
  local lmx, lmz = (L.flx + L.rlx) / 2, (L.flz + L.rlz) / 2
  local rmx, rmz = (L.frx + L.rrx) / 2, (L.frz + L.rrz) / 2
  local nx, nz = (C.flx + C.frx) / 2, (C.flz + C.frz) / 2
  local left = geom.dist(nx, nz, lmx, lmz) <= geom.dist(nx, nz, rmx, rmz)
  local dx, dz = left and lmx or rmx, left and lmz or rmz
  local hx, hz = nx - (C.rlx + C.rrx) / 2, nz - (C.rlz + C.rrz) / 2
  local hl = math.sqrt(hx * hx + hz * hz)
  if hl < 0.5 then return nil end
  local vx, vz = dx - nx, dz - nz
  local vl = math.sqrt(vx * vx + vz * vz)
  if vl < 0.3 then return 0, dx, dz, nx, nz end -- the nose is at the door
  local c = clampN((hx * vx + hz * vz) / (hl * vl), -1, 1)
  return math.deg(math.acos(c)), dx, dz, nx, nz
end

-- The chase's distance from the lead's path (the last 60 m of it), signed: + = to the right of the lead's
-- direction of travel, − = to the left (the panel moves the chase's icon by it).
local function lineDev(path, x, z)
  local best, bi = math.huge, nil
  for i = #path, math.max(1, #path - 120), -1 do
    local q = path[i]
    local dd = geom.dist(q.x, q.z, x, z)
    if dd < best then best, bi = dd, i end
  end
  if not bi then return nil, nil end
  local a, b = path[math.max(1, bi - 1)], path[math.min(#path, bi + 1)]
  local tx, tz = b.x - a.x, b.z - a.z
  local q = path[bi]
  local cross = tx * (z - q.z) - tz * (x - q.x)
  return best, cross > 0 and -best or best
end
T.lineDev = lineDev

local function angleOf(s, cfg)
  if (s.spd or 0) < cfg.minSpeed then return 0, 0 end
  local a, dir = geom.driftAngle(s.lvx or 0, s.lvz or 0)
  return a, dir or 0
end

local function faultCount(judge)
  local f = judge.run and judge.run.faults
  if not f then return 0 end
  return (f.oneWheel or 0) + (f.twoWheel or 0)
end

-- A short summary of a solo result (what the battle keeps of it).
function T.compactResult(res)
  if not res then return nil end
  local sp = res.split or {}
  local f = res.faults or {}
  return {
    final = res.final, zero = res.zeroRun == true, zeroReasons = res.zeroReasons or {},
    line = sp.line, angle = sp.angle, style = sp.style, finished = res.finished,
    avgAngle = res.avgAngle, maxAngle = res.maxAngle, avgSpeed = res.avgSpeed,
    faults = { oneWheel = f.oneWheel, twoWheel = f.twoWheel, corrections = f.corrections, wallSaves = f.wallSaves, overRot = f.overRotations },
  }
end

-- cars: { lead = carIndex, chase = carIndex, leadName, chaseName }, compiled layout, cfg (judge config)
function T.new(cars, compiled, cfg, opts)
  opts = opts or {}
  local self = setmetatable({
    cars = cars, compiled = compiled, cfg = cfg, opts = opts,
    state = 'armed', t = 0,
    own = { lead = {}, chase = {} },
  }, { __index = T })
  -- 0.5.2: the two cars' models and skins (the 3D replay shows the real cars)
  for _, role in ipairs({ 'lead', 'chase' }) do
    local idx = cars[role]
    if idx ~= nil and cars[role .. 'Car'] == nil then
      local okI, id = pcall(ac.getCarID, idx)
      local okS, sk = pcall(function() return ac.getCarSkinID(idx) end)
      cars[role .. 'Car'] = okI and type(id) == 'string' and id or nil
      cars[role .. 'Skin'] = okS and type(sk) == 'string' and sk or nil
      local okB, bottom = pcall(function()
        local c = ac.getCar(idx)
        return c.aabbCenter.y - c.aabbSize.y / 2
      end)
      cars[role .. 'Bottom'] = okB and type(bottom) == 'number' and bottom or nil
    end
  end
  self.judges = {
    lead = scoring.newJudge(compiled, cfg, { steerLock = opts.steerLead or 450 }),
    chase = scoring.newJudge(compiled, cfg, { steerLock = opts.steerChase or 450 }),
  }
  self.restarts = 0
  self:resetStats()
  return self
end

-- Clears what was measured (a restart of the lead starts the comparison again; the judges restart on their own).
function T:resetStats()
  self.results = {}
  self.ended = {}
  self.firstEndT = nil
  self.prox = { sum = 0, time = 0, near = 0, weak = 0, far = 0, min = math.huge, max = 0, series = {}, nextSeries = 0, now = nil, pts = 0 }
  self.aim = { door = 0, mirror = 0, dist = 0 }      -- 0.5.2: seconds with ① ② ③ while judged
  self.flags = { door = false, mirror = false, dist = false, straight = false, far = false }
  self.brakes, self.brakeT, self.braking = 0, 0, false
  self.breaks, self.breakT, self.broken = 0, 0, false
  self.lineNow, self.lineSigned, self.aimErr, self.door = nil, nil, nil, nil
  self.contacts = {}
  self.inContact, self.contactLastT = false, -100
  self.init = {}
  self.angle = { diffSum = 0, time = 0, within = 0 }
  self.line = { sum = 0, time = 0 }
  self.path = {}
  self.chasePath = {}       -- 0.5.0 (F12): both cars' lines for the judges (3D, after the run)
  self.pass = nil
  self.passTime = 0
  self.stop = { lead = 0, chase = 0 }
  self.opp = { time = 0, noted = false }
  self.incomplete = { lead = {}, chase = {} }
  self.warnings = { lead = {}, chase = {} }
  self.hist = {}
  self.mapCheck = decelmap.newChecker(self.compiled and self.compiled.decel)
  self.started = false
end

local function addReason(list, text)
  for _, r in ipairs(list) do if r == text then return end end
  list[#list + 1] = text
end

-- One frame. getCar(i) → ac.StateCar (default ac.getCar). dt in seconds.
function T:update(dt, getCar)
  if self.state == 'done' or self.state == 'aborted' then return end
  getCar = getCar or ac.getCar
  self.t = self.t + (dt or 0)
  local okL, lc = pcall(getCar, self.cars.lead)
  local okC, cc = pcall(getCar, self.cars.chase)
  if not okL or not okC or not lc or not cc then return end
  local L = telemetry.sample(lc, self.t, self.own.lead)
  local C = telemetry.sample(cc, self.t, self.own.chase)
  self.last = { lead = L, chase = C }
  local cfg = self.cfg
  -- the two solo judges
  for role, s in pairs({ lead = L, chase = C }) do
    local j = self.judges[role]
    local ok, ev = pcall(j.feed, j, s)
    if ok and ev then
      if ev.type == 'runStarted' then
        if role == 'lead' then
          if ev.restarted or self.started then
            self.restarts = self.restarts + 1
            local keepChase = self.judges.chase
            self:resetStats()
            self.judges.chase = keepChase
          end
          self.started, self.state = true, 'running'
        end
      elseif ev.type == 'runFinished' then
        self.results[role] = ev.result
        self.ended[role] = 'finished'
        self.firstEndT = self.firstEndT or self.t
      elseif ev.type == 'runAborted' then
        self.ended[role] = 'aborted'
        addReason(self.incomplete[role], 'a futás megszakadt: ' .. tostring(ev.reason or ''))
        self.firstEndT = self.firstEndT or self.t
      end
    end
  end
  local al, dl = angleOf(L, cfg)
  local ac_, dc = angleOf(C, cfg)
  self.dirs = { lead = dl, chase = dc }
  if not self.started then
    self.prox.now = T.proximity(L, C)
    self.aimErr, self.door = T.doorAim(L, C), nil
    self.flags = { door = false, mirror = false, dist = self.prox.now <= T.near, straight = false, far = self.prox.now > T.weak }
    return
  end
  local jl, jc = self.judges.lead, self.judges.chase
  local judgingL = jl.state == 'judging'
  local judgingC = jc.state == 'judging'

  -- lead's path (for the chase's line) and a short history of the lead (for contacts)
  -- (0.5.1, F42: with the car's heading – front bumper middle minus rear – for the 3D replay)
  local function heading(s)
    if not (s.flx and s.frx and s.rlx and s.rrx) then return nil, nil end
    local hx, hz = (s.flx + s.frx - s.rlx - s.rrx) / 2, (s.flz + s.frz - s.rlz - s.rrz) / 2
    local l = math.sqrt(hx * hx + hz * hz)
    if l < 0.5 then return nil, nil end
    return math.floor(hx / l * 1000 + 0.5) / 1000, math.floor(hz / l * 1000 + 0.5) / 1000
  end
  local lp = self.path[#self.path]
  if not lp or geom.dist(lp.x, lp.z, L.px, L.pz) >= 0.5 then
    local hx, hz = heading(L)
    self.path[#self.path + 1] = { x = L.px, y = L.py, z = L.pz, t = self.t, a = al, hx = hx, hz = hz }
    if #self.path > 4000 then table.remove(self.path, 1) end
  end
  local cp = self.chasePath[#self.chasePath]
  if not cp or geom.dist(cp.x, cp.z, C.px, C.pz) >= 0.5 then
    local hx, hz = heading(C)
    self.chasePath[#self.chasePath + 1] = { x = C.px, y = C.py, z = C.pz, t = self.t, a = ac_, hx = hx, hz = hz }
    if #self.chasePath > 4000 then table.remove(self.chasePath, 1) end
  end
  self.hist[#self.hist + 1] = { t = self.t, spd = L.spd or 0, angle = al, faults = faultCount(jl), brake = L.brake or 0, hb = L.hb or 0 }
  while #self.hist > 0 and self.t - self.hist[1].t > 1.5 do table.remove(self.hist, 1) end

  -- initiation (first time the angle reaches the minimum after the start line)
  if not self.init.lead and al >= cfg.angleMin then self.init.lead = { t = self.t, x = L.px, z = L.pz } end
  if not self.init.chase and ac_ >= cfg.angleMin then self.init.chase = { t = self.t, x = C.px, z = C.pz } end

  -- proximity, angle, line: while the lead is being judged and the chase is on course
  local d = T.proximity(L, C)
  self.prox.now = d
  -- 0.5.2: ① ② ③ now (the panel shows them every frame; they are counted while judged)
  local drifting = al >= cfg.angleMin and ac_ >= cfg.angleMin
  local best, signed = lineDev(self.path, C.px, C.pz)
  self.lineNow, self.lineSigned = best, signed
  local aimErr, doorX, doorZ, noseX, noseZ = T.doorAim(L, C)
  self.aimErr = aimErr
  self.door = doorX and { x = doorX, z = doorZ, nx = noseX, nz = noseZ } or nil
  local straight = self.init.chase ~= nil and (C.spd or 0) > 20 and ac_ < T.stopDriftAngle
  self.flags = {
    door = drifting and aimErr ~= nil and aimErr <= T.doorAngle and d <= T.weak,
    mirror = drifting and math.abs(ac_ - al) <= T.mirrorAngle and best ~= nil and best <= T.mirrorLine,
    dist = d <= T.near,
    straight = straight, far = d > T.weak,
  }
  if judgingL and not self.ended.chase then
    local p = self.prox
    p.sum, p.time = p.sum + d * dt, p.time + dt
    p.pts = p.pts + T.proxPoints(d) * dt
    p.min, p.max = math.min(p.min, d), math.max(p.max, d)
    if d <= T.near then p.near = p.near + dt elseif d <= T.weak then p.weak = p.weak + dt else p.far = p.far + dt end
    if self.t >= p.nextSeries and #p.series < 600 then
      p.series[#p.series + 1] = { math.floor((self.t) * 10 + 0.5) / 10, math.floor(d * 100 + 0.5) / 100 }
      p.nextSeries = self.t + 0.25
    end
    if drifting then
      local diff = ac_ - al
      self.angle.diffSum, self.angle.time = self.angle.diffSum + diff * dt, self.angle.time + dt
      if diff >= -5 then self.angle.within = self.angle.within + dt end
    end
    for k, on in pairs({ door = self.flags.door, mirror = self.flags.mirror, dist = self.flags.dist }) do
      if on then self.aim[k] = self.aim[k] + dt end
    end
    -- line: distance of the chase from the lead's path (the last 60 m of it)
    if best then self.line.sum, self.line.time = self.line.sum + best * dt, self.line.time + dt end
    -- hard braking of the chase in a drift (the video: the most common mistake – the car straightens)
    if (C.brake or 0) >= T.brakeHard and ac_ >= cfg.angleMin then
      self.brakeT = self.brakeT + dt
      if not self.braking and self.brakeT >= T.brakeTime then
        self.braking, self.brakes = true, self.brakes + 1
      end
    elseif (C.brake or 0) < T.brakeHard then
      self.braking, self.brakeT = false, 0
    end
    -- the pair broke up: the chase straightened (after its initiation) or fell back beyond `weak`
    if straight or d > T.weak then
      self.breakT = self.breakT + dt
      if not self.broken and self.breakT >= T.breakTime then self.broken, self.breaks = true, self.breaks + 1 end
    else
      self.broken, self.breakT = false, 0
    end
    -- passing: the chase's front ahead of the lead's front, along the lead's direction
    local fx, fz = (L.flx and (L.flx + L.frx) / 2 or L.px), (L.flz and (L.flz + L.frz) / 2 or L.pz)
    local cx, cz = (C.flx and (C.flx + C.frx) / 2 or C.px), (C.flz and (C.flz + C.frz) / 2 or C.pz)
    local hx, hz = fx - (L.rlx and (L.rlx + L.rrx) / 2 or L.px), fz - (L.rlz and (L.rlz + L.rrz) / 2 or L.pz)
    local hl = math.sqrt(hx * hx + hz * hz)
    if hl > 0.5 then
      local ahead = ((cx - fx) * hx + (cz - fz) * hz) / hl
      if ahead > T.passAhead then self.passTime = self.passTime + dt else self.passTime = 0 end
      if not self.pass and self.passTime >= T.passTime then
        self.pass = { t = self.t, x = C.px, z = C.pz }
      end
    end
  end
  if judgingL then self.mapCheck.feed(L) end

  -- drifting in the opposite direction (DM 1.12): both sideways, the other way, for a second
  if judgingL and al >= 15 and ac_ >= 15 and dl ~= 0 and dc ~= 0 and dl ~= dc then
    self.opp.time = self.opp.time + dt
    if not self.opp.noted and self.opp.time >= 1.0 then
      self.opp.noted = true
      addReason(self.warnings.chase, string.format('ellenkező irányban driftelt, mint a lead (%.0f s)', self.t))
    end
  else
    self.opp.time = 0
  end

  -- stopped drifting (DM 1.12): at speed, under the stop angle for a second, while judged
  for role, info in pairs({ lead = { s = L, a = al, judging = judgingL }, chase = { s = C, a = ac_, judging = judgingC } }) do
    if info.judging and (info.s.spd or 0) > 20 and info.a < T.stopDriftAngle and self.init[role] then
      self.stop[role] = self.stop[role] + dt
      if self.stop[role] >= T.stopDriftTime then addReason(self.incomplete[role], 'abbahagyta a driftet') end
    else
      self.stop[role] = 0
    end
  end

  -- contact
  local touch = T.touching(L, C) or ((L.col or -1) > 0 and (L.cd or 0) > 0 and (C.col or -1) > 0)
  if touch then
    if not self.inContact and self.t - self.contactLastT > 0.5 then self:addContact(L, C, al, ac_) end
    self.inContact, self.contactLastT = true, self.t
  elseif self.t - self.contactLastT > 0.3 then
    self.inContact = false
  end

  -- end of the run
  if (self.ended.lead and self.ended.chase) or (self.firstEndT and self.t - self.firstEndT > T.endWait) then
    self:finish()
  end
end

function T:addContact(L, C, al, ac_)
  local reasons = {}
  local maxSpd, lowAngle, faults0 = 0, false, nil
  for _, h in ipairs(self.hist) do
    if self.t - h.t <= 0.8 then maxSpd = math.max(maxSpd, h.spd) end
    if self.t - h.t <= 1.0 then
      if h.angle < self.cfg.angleMin then lowAngle = true end
      faults0 = faults0 or h.faults
    end
  end
  local drop = maxSpd - (L.spd or 0)
  local seg = nil
  local cm = self.compiled and self.compiled.decel
  if cm then seg = decelmap.segmentAt(cm, (decelmap.project(cm, L.px, L.pz))) end
  if lowAngle then reasons[#reasons + 1] = 'a lead elvesztette a driftet' end
  if drop > 10 and not (seg and seg.color == 'red') then
    reasons[#reasons + 1] = string.format('a lead hirtelen lassított (−%.0f km/h)', drop)
  end
  if faults0 and faultCount(self.judges.lead) > faults0 then reasons[#reasons + 1] = 'a lead elhagyta a pályát' end
  local leadFault = #reasons > 0
  if not leadFault then reasons[#reasons + 1] = 'a lead tartotta a driftet és a tempót: a chase ment neki' end
  self.contacts[#self.contacts + 1] = {
    t = math.floor(self.t * 10 + 0.5) / 10, x = (L.px + C.px) / 2, z = (L.pz + C.pz) / 2,
    leadFault = leadFault, reasons = reasons, leadAngle = math.floor(al + 0.5), chaseAngle = math.floor(ac_ + 0.5),
    leadDrop = math.floor(drop + 0.5), mapColor = seg and seg.color or nil,
  }
end

function T:finish(forced)
  if self.state == 'done' then return self.summary end
  for _, role in ipairs({ 'lead', 'chase' }) do
    if not self.results[role] then
      local j = self.judges[role]
      local res = j.finishNow and j:finishNow()
      if res then self.results[role] = res end
      if not self.ended[role] then addReason(self.incomplete[role], forced and 'a futást lezárták' or 'nem ért célba') end
    end
  end
  self.state = 'done'
  self.summary = self:buildSummary()
  return self.summary
end

function T:abort(why)
  self.state = 'aborted'
  self.abortReason = why
end

function T:buildSummary()
  local cfg = self.cfg
  local lr, cr = T.compactResult(self.results.lead), T.compactResult(self.results.chase)
  for role, r in pairs({ lead = lr, chase = cr }) do
    if r and r.zero then
      for _, z in ipairs(r.zeroReasons or {}) do addReason(self.incomplete[role], z) end
    end
    if not r then addReason(self.incomplete[role], 'nincs bírált futás') end
  end
  local p = self.prox
  local total = p.time > 0 and p.time or 1
  local prox = {
    avg = p.time > 0 and p.sum / p.time or nil, min = p.min < math.huge and p.min or nil, max = p.max,
    near = p.near / total, weak = p.weak / total, far = p.far / total, time = p.time, series = p.series,
  }
  local init = { lead = self.init.lead and self.init.lead.t or nil, chase = self.init.chase and self.init.chase.t or nil }
  if init.lead and init.chase then
    init.diff = init.chase - init.lead
    init.late = init.diff > 0.3
  elseif init.lead and not init.chase then
    init.late = true
  end
  -- (a late initiation is a fault for the judges, not an incomplete: it shows in init.late)
  local angle = { avgDiff = self.angle.time > 0 and self.angle.diffSum / self.angle.time or nil,
    within = self.angle.time > 0 and self.angle.within / self.angle.time or nil }
  local line = { avgDev = self.line.time > 0 and self.line.sum / self.line.time or nil }
  if self.pass then
    addReason(self.warnings.lead, 'a chase megelőzte – ha szabályosan (a lead hibája után), a lead futása incomplete')
    addReason(self.warnings.chase, 'megelőzte a leadet – ha szabálytalanul, a chase futása incomplete')
  end
  if self.restarts >= 3 then addReason(self.warnings.lead, string.format('%d újraindítás – a DM szabály szerint a 3. már incomplete', self.restarts)) end
  -- 0.5.2: ① ② ③ shares of the judged time, hard braking, break-ups
  local aim = { door = p.time > 0 and self.aim.door / p.time or nil, mirror = p.time > 0 and self.aim.mirror / p.time or nil,
    dist = p.time > 0 and self.aim.dist / p.time or nil }
  if self.brakes > 0 then addReason(self.warnings.chase, string.format('erős fékezés driftben: %d×', self.brakes)) end
  if self.breaks > 0 then addReason(self.warnings.chase, string.format('a páros %d× szétesett (kiegyenesedett vagy 5 m-nél messzebb került)', self.breaks)) end
  local map = { has = self.compiled and self.compiled.decel ~= nil and #self.compiled.decel.segments > 0 or false,
    violations = self.mapCheck.result(self.t) }
  -- suggestion (informational): lead 60 % of its solo score, chase 40 % × closeness / angle / line / ① door
  local leadInc = #self.incomplete.lead > 0
  local chaseInc = #self.incomplete.chase > 0
  local leadPts = (lr and not leadInc) and 0.6 * (lr.final or 0) or 0
  local scores = T.scoresOf(p.time > 0 and p.pts / p.time or 0, angle.avgDiff, line.avgDev, aim.door or 0)
  local chasePts = (cr and not chaseInc) and T.chaseFrom(scores, init.late) or 0
  return {
    lead = self.cars.leadName, chase = self.cars.chaseName, leadIndex = self.cars.lead, chaseIndex = self.cars.chase,
    leadCar = self.cars.leadCar, chaseCar = self.cars.chaseCar, leadSkin = self.cars.leadSkin, chaseSkin = self.cars.chaseSkin,
    leadResult = lr, chaseResult = cr,
    prox = prox, contacts = self.contacts, init = init, angle = angle, line = line, pass = self.pass,
    map = map, incomplete = self.incomplete, warnings = self.warnings, restarts = self.restarts,
    aim = aim, brakes = self.brakes, breaks = self.breaks,
    leadPts = math.floor(leadPts * 10 + 0.5) / 10, chasePts = math.floor(chasePts * 10 + 0.5) / 10,
    scores = scores,
  }
end

-- The chase suggestion's parts (0–1): proximity points (continuous, 0.5.2), angle, line, ① door.
function T.scoresOf(proxPts, avgAngleDiff, avgLineDev, door)
  return {
    prox = clampN(proxPts or 0, 0, 1),
    angle = avgAngleDiff and clampN(1 + avgAngleDiff / 20, 0, 1) or 0,
    line = avgLineDev and clampN(1 - avgLineDev / 4, 0, 1) or 0,
    door = clampN(door or 0, 0, 1),
  }
end
-- 40 × the weighted parts (a late initiation: × 0.9)
function T.chaseFrom(scores, late)
  local w = T.weights
  local pts = 40 * (w.prox * (scores.prox or 0) + w.angle * (scores.angle or 0) + w.line * (scores.line or 0) + w.door * (scores.door or 0))
  if late then pts = pts * 0.9 end
  return pts
end

-- Live numbers for the HUDs (nil before the start).
function T:live()
  local l = self.last
  if not l then return nil end
  local la, ld = angleOf(l.lead, self.cfg)
  local ca, cd = angleOf(l.chase, self.cfg)
  local f = self.flags or {}
  return {
    state = self.state, prox = self.prox.now, near = self.prox.now and self.prox.now <= T.near, band = T.band(self.prox.now),
    leadAngle = la, chaseAngle = ca, leadDir = ld, chaseDir = cd,
    leadSpeed = l.lead.spd, chaseSpeed = l.chase.spd,
    contacts = #self.contacts, pass = self.pass ~= nil,
    leadJudge = self.judges.lead.state, chaseJudge = self.judges.chase.state,
    -- 0.5.2 (the panel): ① ② ③, the chase straightened (the pair broke up), its line and pedals
    door = f.door == true, mirror = f.mirror == true, dist = f.dist == true, straight = f.straight == true, far = f.far == true,
    aimErr = self.aimErr, line = self.lineNow, lineSigned = self.lineSigned,
    gas = l.chase.gas or 0, brake = l.chase.brake or 0,
    doorPoint = self.door, leadPos = { x = l.lead.px, y = l.lead.py, z = l.lead.pz }, chasePos = { x = l.chase.px, y = l.chase.py, z = l.chase.pz },
    leadCar = self.cars.lead, chaseCar = self.cars.chase, leadName = self.cars.leadName, chaseName = self.cars.chaseName,
  }
end

return T
