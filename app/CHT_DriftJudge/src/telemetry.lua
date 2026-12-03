-- CHT Drift Judge – car state → plain sample tables + recorder (CSP only).

local callable = require('src/fn').callable
local telemetry = {}

-- Order of values in recorded sample rows (keeps files compact: one array per frame).
telemetry.fields = {
  't', 'px', 'py', 'pz', 'lvx', 'lvz', 'spd', 'steer', 'gas', 'brake', 'hb', 'wo', 'col', 'cd',
  'flx', 'flz', 'frx', 'frz', 'rlx', 'rlz', 'rrx', 'rrz',
  'w0x', 'w0z', 'w1x', 'w1z', 'w2x', 'w2z', 'w3x', 'w3z', 'jump', 'gear', 'rpm',
  'cpx', 'cpz', -- collision point (world), when colliding
  'sg',          -- bitmask: wheels on grass / dirt / gravel / sand
  'sv',          -- bitmask: wheels on a surface AC marks as not valid track
  'se',          -- packed surfaceExtendedType of the 4 wheels (4 bits each), for analysis
  'clutch', 'dslip', -- clutch value as AC gives it, driven wheels spin (tyre surface speed / wheel ground speed - 1)
  'wfb',         -- 0.3.14: bitmask of wheels whose contact point was missing (remote car) and was estimated
  'nvx', 'nvz',  -- 0.4.2: remote car: the local velocity as it came over the network (lvx / lvz are then
                 -- worked out from its positions, see remoteVelocity); 0 for the PC's own car
}
local precision = {
  t = 3, px = 3, py = 2, pz = 3, lvx = 3, lvz = 3, spd = 2, steer = 1, gas = 2, brake = 2, hb = 2,
  cd = 3, rpm = 0, clutch = 2, dslip = 2, nvx = 3, nvz = 3,
}

local tmpLocal = { vec3(), vec3(), vec3(), vec3() }
local corners = { vec3(), vec3(), vec3(), vec3() }
local collisionWorld = vec3()

local jumpFlags = {}
local jumpSubscriptions = {}

function telemetry.watchJumps(carIndex)
  if jumpSubscriptions[carIndex] then return end
  -- (the reset counter below catches resets too, if this CSP version has no ac.onCarJumped)
  if not callable(ac.onCarJumped) then jumpSubscriptions[carIndex] = true return end
  local ok, sub = pcall(ac.onCarJumped, carIndex, function(idx) jumpFlags[idx] = true end)
  jumpSubscriptions[carIndex] = ok and sub or true
end

local lastReset = {}

-- Remote cars (0.4.2). Their localVelocity comes over the network and does not fit their (smoothed)
-- orientation: on the real runs of 2026-11-30 (21 runs judged both on the pilot's and on a spectator's
-- PC) the drift angle came out 12–13° too big on average on the spectator's PC, with false spins above
-- 95° (7 of the 21 runs became zero runs there). Worked out from the car's own positions over the last
-- 0.1 s, in the frame of its look / side vectors, the angle is within 2–3° of the pilot's own PC
-- (bias −0.5…−0.9°, the same maximum angle, no false spin). On the PC's own car the two give the same.
telemetry.remoteWindow = 0.1
telemetry.remoteFix = true
local remoteHist = {}
local sideSign = nil -- +1 / −1: how car.side relates to localVelocity.x (learned from the cars)

-- Front wheels of a remote car (0.4.3, D51). Its wheel contact points do not follow the steering: they
-- stay where the hub is (e.g. 1.348 m forward, ±0.881 m to the side on an RX-8, whatever the steering),
-- while on the pilot's own PC the contact patch of a steered wheel moves around the kingpin (in a 61°
-- drift with 50° of counter-steer the outside front wheel 12 cm forward, the inside one 6 cm back and 8 cm
-- in). A touch-and-go zone is scored by the front wheel's distance in steps (0.7 / 1.5 / 2.3 m), so these
-- ~10 cm turned 100% into 66% on the judges' PCs (2026-12-01: 9 of 60 runs, −2.5…−4.2 points).
-- Here the wheel angle comes from where the front axle is going (car velocity + yaw rate, at most
-- maxAngle) and the contact point is turned around a pivot r inward and c forward of it (plus out:
-- the patch sits a little outside the hub). On the 10 real pairs: 0.10 m too far → within ±0.03 m.
telemetry.remoteWheelFix = true
telemetry.remoteWheel = { r = 0.10, c = 0.05, out = 0.03, maxAngle = 50 }

local function yawOf(look) return math.atan2(look.x, look.z) end

local remoteVelocity
-- lvx, lvz of a remote car from its positions (nil when there is not enough history yet).
-- Also keeps the world velocity and the yaw rate in hist.kin for the front wheels (see above).
function telemetry.fixRemote(car, t, hist, lv)
  lv = lv or car.localVelocity
  hist.pts = hist.pts or {}
  local lat, fwd = remoteVelocity(car, t, hist)
  if not lat then return nil end
  -- the side of the slide: the network value's sign is right, only its size is off; near straight the
  -- learned side-vector convention decides
  if math.abs(lv.x) > 1.5 and math.abs(lat) > 1.5 then sideSign = ((lv.x > 0) == (lat > 0)) and 1 or -1 end
  local sign
  if math.abs(lv.x) > 0.5 then sign = lv.x < 0 and -1 or 1
  else sign = ((lat < 0) and -1 or 1) * (sideSign or 1) end
  return sign * math.abs(lat), fwd
end

-- The local velocity of any car for a display (the broadcaster HUD): state = a table per car.
function telemetry.localVelocity(car, t, state)
  local lv = car.localVelocity
  if car.isRemote and telemetry.remoteFix then
    local x, z = telemetry.fixRemote(car, t, state, lv)
    if x then return x, z end
  end
  return lv.x, lv.z
end

remoteVelocity = function(car, t, hist)
  local p = car.position
  local h = hist.pts
  local last = h[#h]
  if last and (t < last.t - 1e-6 or (p.x - last.x) ^ 2 + (p.z - last.z) ^ 2 > 100) then
    h = {} -- time went back (replay, restart) or the car jumped: start again
    hist.pts = h
    last = nil
  end
  local look, side = car.look, car.side
  local yaw = yawOf(look)
  if not last or t > last.t + 1e-6 then h[#h + 1] = { t = t, x = p.x, z = p.z, yaw = yaw } end
  local W = telemetry.remoteWindow
  while #h > 2 and t - h[2].t >= W do table.remove(h, 1) end
  local a = h[1]
  local dt = t - a.t
  hist.kin = nil
  if dt < 0.02 or dt > W * 3 then return nil end
  local vx, vz = (p.x - a.x) / dt, (p.z - a.z) / dt
  local ll = math.sqrt(look.x * look.x + look.z * look.z)
  local sl = math.sqrt(side.x * side.x + side.z * side.z)
  if ll < 0.1 or sl < 0.1 then return nil end
  local dyaw = yaw - (a.yaw or yaw)
  while dyaw > math.pi do dyaw = dyaw - 2 * math.pi end
  while dyaw < -math.pi do dyaw = dyaw + 2 * math.pi end
  hist.kin = { t = t, vx = vx, vz = vz, w = dyaw / dt }
  return (vx * side.x + vz * side.z) / sl, (vx * look.x + vz * look.z) / ll
end

-- Moves the two front wheel points of a remote car (sample fields w0, w1) to where the contact patches
-- of the steered wheels are (see telemetry.remoteWheel above). kin = { vx, vz, w } or nil (then only the
-- static outward offset). Returns the wheel angle used (degrees, + = towards the car's left side).
function telemetry.fixRemoteWheels(s, car, kin)
  local look = car.look
  local ll = math.sqrt(look.x * look.x + look.z * look.z)
  if ll < 0.1 then return nil end
  local lx, lz = look.x / ll, look.z / ll
  local P = telemetry.remoteWheel
  local mx = math.rad(P.maxAngle or 50)
  local d = 0
  local px, pz = s.px, s.pz
  for i = 0, 1 do
    local kx, kz = 'w' .. i .. 'x', 'w' .. i .. 'z'
    local x, z = s[kx], s[kz]
    if x then
      local hf = (x - px) * lx + (z - pz) * lz
      local hs = (x - px) * lz - (z - pz) * lx
      local sg = hs >= 0 and 1 or -1
      d = 0
      if kin then
        local vf = kin.vx * lx + kin.vz * lz
        local vs = kin.vx * lz - kin.vz * lx
        d = math.atan2(vs + hf * kin.w, math.max(0.5, vf))
        if d > mx then d = mx elseif d < -mx then d = -mx end
      end
      local f0, s0 = -P.c, sg * P.r
      local cd, sd = math.cos(d), math.sin(d)
      local df = f0 * cd - s0 * sd - f0
      local ds = f0 * sd + s0 * cd - s0 + sg * P.out
      s[kx] = x + df * lx + ds * lz
      s[kz] = z + df * lz - ds * lx
    end
  end
  return math.deg(d)
end

-- Builds a sample for car `car` (ac.StateCar) at time `t` (seconds).
-- own (optional, 0.4.0): a table of its own for the reset detection, so a second sampler of the same car
-- (the tandem tracker) does not take the reset / jump flags away from the main one.
function telemetry.sample(car, t, own)
  local s = { t = t }
  local remoteKin = false
  local p = car.position
  s.px, s.py, s.pz = p.x, p.y, p.z
  local lv = car.localVelocity
  s.lvx, s.lvz = lv.x, lv.z
  s.nvx, s.nvz = 0, 0
  if car.isRemote and telemetry.remoteFix then
    local hist
    if own then
      own.rv = own.rv or { pts = {} }
      hist = own.rv
    else
      hist = remoteHist[car.index]
      if not hist then hist = { pts = {} }; remoteHist[car.index] = hist end
    end
    local x, z = telemetry.fixRemote(car, t, hist, lv)
    if x then
      s.nvx, s.nvz = lv.x, lv.z
      s.lvx, s.lvz = x, z
    end
    remoteKin = hist.kin
  else
    remoteKin = false
  end
  s.spd = car.speedKmh
  s.steer = car.steer
  s.gas, s.brake, s.hb = car.gas, car.brake, car.handbrake
  s.wo = car.wheelsOutside or 0
  if car.collisionDepth > 0 then
    s.col, s.cd = car.collidedWith, car.collisionDepth
    car.bodyTransform:transformPointTo(collisionWorld, car.collisionPosition)
    s.cpx, s.cpz = collisionWorld.x, collisionWorld.z
  else
    s.col, s.cd = -1, 0
  end
  s.gear, s.rpm = car.gear, car.rpm

  -- bumper corners from the AABB of the car model, classified into front / rear using the look vector
  local c, z = car.aabbCenter, car.aabbSize
  local hx, hz = z.x / 2, z.z / 2
  local y = c.y - z.y / 2 + 0.15
  tmpLocal[1]:set(c.x - hx, y, c.z + hz)
  tmpLocal[2]:set(c.x + hx, y, c.z + hz)
  tmpLocal[3]:set(c.x - hx, y, c.z - hz)
  tmpLocal[4]:set(c.x + hx, y, c.z - hz)
  local tr = car.bodyTransform
  local look = car.look
  local front, rear = {}, {}
  for i = 1, 4 do
    tr:transformPointTo(corners[i], tmpLocal[i])
    local w = corners[i]
    local d = (w.x - p.x) * look.x + (w.z - p.z) * look.z
    if d >= 0 then front[#front + 1] = w else rear[#rear + 1] = w end
  end
  if #front ~= 2 or #rear ~= 2 then
    -- degenerate AABB: fall back to a 4.4 × 1.8 m box around the car position
    local side = car.side
    local function pt(f, sd) return p.x + look.x * f + side.x * sd, p.z + look.z * f + side.z * sd end
    s.flx, s.flz = pt(2.2, -0.9); s.frx, s.frz = pt(2.2, 0.9)
    s.rlx, s.rlz = pt(-2.2, -0.9); s.rrx, s.rrz = pt(-2.2, 0.9)
  else
    s.flx, s.flz, s.frx, s.frz = front[1].x, front[1].z, front[2].x, front[2].z
    s.rlx, s.rlz, s.rrx, s.rrz = rear[1].x, rear[1].z, rear[2].x, rear[2].z
  end

  -- Wheels. A car driven on another PC (spectator / judge following it with the camera) may come without
  -- physics contact data: then the contact point is empty or far from the car and the surface reads as
  -- „grass” (0). Such a wheel is placed from its visual position (or the car's outline) and its surface
  -- flags are not used, so a spectated run is not zeroed by missing data (0.3.14).
  local sg, sv, se, fb = 0, 0, 0, 0
  for i = 0, 3 do
    local wh = car.wheels[i]
    local wp = wh.contactPoint
    local bitv = 2 ^ i
    local okP = wp ~= nil and (wp.x ~= 0 or wp.z ~= 0) and (wp.x - p.x) ^ 2 + (wp.z - p.z) ^ 2 < 25
    if okP then
      s['w' .. i .. 'x'], s['w' .. i .. 'z'] = wp.x, wp.z
      local st, ext = wh.surfaceType, wh.surfaceExtendedType or 0
      if st == 0 or st == 1 or ext == 2 or ext == 3 or ext == 6 then sg = sg + bitv end -- grass, dirt, gravel, sand
      if wh.surfaceValidTrack == false then sv = sv + bitv end
      se = se + (ext % 16) * 16 ^ i
    else
      fb = fb + bitv
      local q = wh.position
      if q ~= nil and (q.x ~= 0 or q.z ~= 0) and (q.x - p.x) ^ 2 + (q.z - p.z) ^ 2 < 25 then
        s['w' .. i .. 'x'], s['w' .. i .. 'z'] = q.x, q.z
      else
        -- wheel order: 0 front left, 1 front right, 2 rear left, 3 rear right
        local f = i < 2 and 1.3 or -1.3
        local sd = (i % 2 == 0) and -0.75 or 0.75
        local look, side = car.look, car.side
        s['w' .. i .. 'x'] = p.x + look.x * f + side.x * sd
        s['w' .. i .. 'z'] = p.z + look.z * f + side.z * sd
      end
    end
  end
  s.sg, s.sv, s.se, s.wfb = sg, sv, se, fb
  if remoteKin ~= false and telemetry.remoteWheelFix then
    telemetry.fixRemoteWheels(s, car, remoteKin or nil)
  end
  s.clutch = car.clutch
  s.dslip = telemetry.drivenSlip(car)

  local idx = car.index
  if own then
    if own.lastReset ~= nil and own.lastReset ~= car.resetCounter then s.jump = true end
    own.lastReset = car.resetCounter
    return s
  end
  if jumpFlags[idx] then
    s.jump = true
    jumpFlags[idx] = false
  end
  if lastReset[idx] and lastReset[idx] ~= car.resetCounter then s.jump = true end
  lastReset[idx] = car.resetCounter
  return s
end

-- Driven wheels: how much faster the tyre surface turns than the wheel actually moves over the ground
-- (0 = no wheelspin, 0.5 = the tyres turn 50 % faster than the car moves). The ground speed is the
-- wheel's full speed over the ground – in a drift most of it is sideways, so taking only the part along
-- the wheel (as 0.3.0–0.3.3 did) showed far too high values; below 3 m/s the ground speed is treated as
-- 3 m/s so a slow roll does not show huge percentages.
local function wheelSpeeds(wh)
  local v = wh.velocity
  local ground = math.sqrt(v.x * v.x + v.z * v.z)
  local surface = math.abs((wh.angularSpeed or 0) * (wh.tyreRadius or 0.3))
  return surface, ground
end

local function drivenIdx(car)
  local t = car.tractionType
  if t == 1 then return { 0, 1 } end
  if t == 2 or t == 3 then return { 0, 1, 2, 3 } end
  return { 2, 3 }
end

-- average tyre surface speed and ground speed of the driven wheels, m/s
function telemetry.drivenSpeeds(car)
  local idx = drivenIdx(car)
  local ss, gs = 0, 0
  for _, i in ipairs(idx) do
    local s, g = wheelSpeeds(car.wheels[i])
    ss, gs = ss + s, gs + g
  end
  return ss / #idx, gs / #idx
end

function telemetry.drivenSlip(car)
  local surface, ground = telemetry.drivenSpeeds(car)
  local slip = (surface - ground) / math.max(ground, 3)
  if slip ~= slip then return 0 end
  return math.max(-1, math.min(5, slip))
end

function telemetry.header(car, extra)
  local h = {
    driver = ac.getDriverName(car.index) or '',
    car = ac.getCarName(car.index) or '',
    carID = ac.getCarID(car.index) or '',
    skin = (function() local ok, sk = pcall(ac.getCarSkinID, car.index) return ok and type(sk) == 'string' and sk or nil end)(), -- 0.5.2: the replay's model
    track = ac.getTrackFullID('/'),
    trackName = ac.getTrackName and ac.getTrackName() or '',
    steerLock = car.steerLock,
    tractionType = car.tractionType,
    aabbCenter = { car.aabbCenter.x, car.aabbCenter.y, car.aabbCenter.z },
    aabbSize = { car.aabbSize.x, car.aabbSize.y, car.aabbSize.z },
    remote = car.isRemote,
    csp = ac.getPatchVersion and ac.getPatchVersion() or '',
    cspCode = ac.getPatchVersionCode and ac.getPatchVersionCode() or 0,
    appVersion = extra and extra.appVersion or '',
    time = extra and extra.time or '',
    carIndex = car.index,
  }
  -- 0.3.14: judged on someone else's PC (spectator / judge following the car with the camera)
  if (car.index or 0) ~= 0 then
    h.spectated = true
    local okN, me = pcall(ac.getDriverName, 0)
    h.judgedBy = okN and me or ''
  end
  return h
end

-- F53 (0.5.1): the conditions of a run (at its start): tyres, pressures and temperatures, brake bias, fuel,
-- time of day, weather, air / road temperature, grip, rain, wind. Whatever the CSP gives (a remote car's
-- tyre data may be missing: then it is left out). Every value is rounded; nil fields are not there.
local weatherNames = {
  Clear = 'tiszta', FewClouds = 'kevés felhő', ScatteredClouds = 'szórványos felhőzet', BrokenClouds = 'felhős', OvercastClouds = 'borult',
  Fog = 'köd', Mist = 'pára', Haze = 'párás', Smoke = 'füst', Dust = 'por', Sand = 'homokvihar', Windy = 'szeles', Hot = 'hőség', Cold = 'hideg',
  LightDrizzle = 'gyenge szitálás', Drizzle = 'szitálás', HeavyDrizzle = 'erős szitálás', LightRain = 'gyenge eső', Rain = 'eső', HeavyRain = 'erős eső',
  LightThunderstorm = 'gyenge zivatar', Thunderstorm = 'zivatar', HeavyThunderstorm = 'erős zivatar', LightSnow = 'gyenge havazás', Snow = 'havazás',
  HeavySnow = 'erős havazás', LightSleet = 'gyenge havas eső', Sleet = 'havas eső', HeavySleet = 'erős havas eső', Squalls = 'szélrohamok',
  Tornado = 'tornádó', Hurricane = 'hurrikán', Hail = 'jégeső',
}
telemetry.weatherNames = weatherNames
local function cnum(v, digits)
  v = tonumber(v)
  if not v or v ~= v or v <= -1e6 or v >= 1e6 then return nil end
  local m = 10 ^ (digits or 0)
  return math.floor(v * m + 0.5) / m
end
local function weatherName(code)
  if code == nil then return nil end
  local okT, wt = pcall(function() return ac.WeatherType end)
  if okT and type(wt) == 'table' then
    for k, v in pairs(wt) do if v == code then return weatherNames[k] or tostring(k) end end
  end
  return nil
end
function telemetry.conditions(car)
  local c = {}
  if not car then return c end
  pcall(function()
    local ci = car.compoundIndex
    if ci ~= nil then c.compound = ci end
    for _, fname in ipairs({ 'getTyresLongName', 'getTyresName' }) do
      local f = ac[fname]
      if not c.tyre and callable(f) then
        local ok, n = pcall(f, car.index or 0, ci)
        if ok and n and tostring(n) ~= '' then c.tyre = tostring(n) end
      end
    end
  end)
  local psi, temp = {}, {}
  local okW = pcall(function()
    for i = 0, 3 do
      local w = car.wheels and car.wheels[i]
      psi[i + 1] = w and cnum(w.tyrePressure, 1) or nil
      temp[i + 1] = w and cnum(w.tyreCoreTemperature, 0) or nil
    end
  end)
  local function all4(t)
    local any = false
    for i = 1, 4 do if t[i] == nil then return nil end if t[i] > 0 then any = true end end
    return any and t or nil
  end
  if okW then c.psi, c.temp = all4(psi), all4(temp) end
  pcall(function()
    local bb = cnum(car.brakeBias, 3)
    if bb and bb > 0 and bb < 1 then c.brakeBias = bb end
    local fuel = cnum(car.fuel, 1)
    if fuel and fuel > 0 then c.fuel = fuel end
  end)
  local okS, sim = pcall(ac.getSim)
  if okS and sim then
    pcall(function()
      local h, m = tonumber(sim.timeHours), tonumber(sim.timeMinutes)
      if h and m then c.time = string.format('%02d:%02d', math.floor(h) % 24, math.floor(m) % 60) end
      c.weather = weatherName(sim.weatherType)
      c.air = cnum(sim.ambientTemperature, 0)
      c.road = cnum(sim.roadTemperature, 0)
      local g = cnum(sim.roadGrip, 3)
      if g and g > 0 then c.grip = g end
      local rain = cnum(sim.rainIntensity, 2)
      if rain and rain > 0 then c.rain = rain end
      local wind = cnum(sim.windSpeedKmh, 0)
      if wind and wind > 0 then c.wind = wind end
    end)
  end
  return c
end

local function join4(t, fmt) local o = {} for i = 1, 4 do o[i] = string.format(fmt, t[i]) end return table.concat(o, '/') end
-- one line (the result header, the data sheet): short = without fuel / brake bias / wind
function telemetry.conditionsText(c, short)
  if type(c) ~= 'table' then return '' end
  local parts = {}
  if c.tyre then parts[#parts + 1] = 'Gumi: ' .. c.tyre end
  if c.psi then parts[#parts + 1] = join4(c.psi, '%.1f') .. ' psi' end
  if c.temp then
    local lo, hi = math.huge, -math.huge
    for i = 1, 4 do lo, hi = math.min(lo, c.temp[i]), math.max(hi, c.temp[i]) end
    parts[#parts + 1] = lo == hi and string.format('gumi %.0f °C', lo) or string.format('gumi %.0f–%.0f °C', lo, hi)
  end
  if not short and c.brakeBias then parts[#parts + 1] = string.format('fék %.0f%% elöl', c.brakeBias * 100) end
  if not short and c.fuel then parts[#parts + 1] = string.format('%.0f l üzemanyag', c.fuel) end
  if c.time then parts[#parts + 1] = c.time end
  if c.weather then parts[#parts + 1] = c.weather end
  if c.air then parts[#parts + 1] = string.format('levegő %.0f °C', c.air) end
  if c.road then parts[#parts + 1] = string.format('aszfalt %.0f °C', c.road) end
  if c.grip then parts[#parts + 1] = string.format('tapadás %.1f%%', c.grip * 100) end
  if c.rain then parts[#parts + 1] = string.format('eső %.0f%%', c.rain * 100) end
  if not short and c.wind then parts[#parts + 1] = string.format('szél %.0f km/h', c.wind) end
  return table.concat(parts, ' · ')
end

-- rows for the Eredmény fül: { label, value }
function telemetry.conditionRows(c)
  local rows = {}
  if type(c) ~= 'table' then return rows end
  local function add(l, v) rows[#rows + 1] = { l, v } end
  if c.tyre then add('Gumi', c.tyre) end
  if c.psi then add('Guminyomás (BE / JE / BH / JH)', join4(c.psi, '%.1f'):gsub('/', ' / ') .. ' psi') end
  if c.temp then add('Gumihőmérséklet (mag)', join4(c.temp, '%.0f'):gsub('/', ' / ') .. ' °C') end
  if c.brakeBias then add('Fékerő-elosztás', string.format('%.1f%% elöl', c.brakeBias * 100)) end
  if c.fuel then add('Üzemanyag', string.format('%.1f l', c.fuel)) end
  if c.time then add('Napszak (a játékban)', c.time) end
  if c.weather then add('Időjárás', c.weather) end
  if c.air or c.road then add('Levegő / aszfalt', string.format('%s / %s', c.air and string.format('%.0f °C', c.air) or '–', c.road and string.format('%.0f °C', c.road) or '–')) end
  if c.grip then add('Tapadás', string.format('%.1f%%', c.grip * 100)) end
  if c.rain then add('Eső', string.format('%.0f%%', c.rain * 100)) end
  if c.wind then add('Szél', string.format('%.0f km/h', c.wind)) end
  if #rows == 0 then add('Adat', 'a CSP ennél az autónál nem adott adatot') end
  return rows
end

-- Converts a sample to a compact row.
function telemetry.pack(s)
  local row = {}
  for i, k in ipairs(telemetry.fields) do
    local v = s[k]
    if k == 'jump' then v = v and 1 or 0
    elseif v == nil or v ~= v or v == math.huge or v == -math.huge then v = 0 end
    local pr = precision[k]
    if pr and type(v) == 'number' then
      local m = 10 ^ pr
      v = math.floor(v * m + 0.5) / m
    elseif type(v) == 'number' and k ~= 'wo' and k ~= 'col' and k ~= 'gear' then
      v = math.floor(v * 1000 + 0.5) / 1000
    end
    row[i] = v
  end
  return row
end

function telemetry.unpack(row, fields)
  fields = fields or telemetry.fields
  local s = {}
  for i, k in ipairs(fields) do s[k] = row[i] end
  s.jump = s.jump == 1 or s.jump == true
  return s
end

---------------------------------------------------------------------------------------------------
-- Recorder: keeps a short pre-buffer so recordings always include the START crossing.
---------------------------------------------------------------------------------------------------

local Recorder = {}
Recorder.__index = Recorder

function telemetry.newRecorder(preSeconds, maxSeconds)
  return setmetatable({ pre = {}, rows = nil, preSeconds = preSeconds or 3, maxSeconds = maxSeconds or 600 }, Recorder)
end

function Recorder:push(s) return self:pushRow(telemetry.pack(s)) end

-- Adds an already packed row (row[1] is the time).
function Recorder:pushRow(row)
  local t = row[1]
  if self.rows then
    self.rows[#self.rows + 1] = row
    if t - self.startT > self.maxSeconds then self.overflow = true end
  else
    local pre = self.pre
    pre[#pre + 1] = row
    local t0 = t - self.preSeconds
    local cut = 0
    for i = 1, #pre do if pre[i][1] < t0 then cut = i else break end end
    if cut > 0 then
      local n = #pre
      for i = 1, n - cut do pre[i] = pre[i + cut] end
      for i = n - cut + 1, n do pre[i] = nil end
    end
  end
end

function Recorder:start(t)
  self.rows = {}
  for i = 1, #self.pre do self.rows[i] = self.pre[i] end
  self.startT = t
  self.overflow = false
end

function Recorder:active() return self.rows ~= nil end

function Recorder:stop()
  local rows = self.rows
  self.rows = nil
  self.pre = {}
  return rows
end

function Recorder:cancel()
  self.rows = nil
end

return telemetry
