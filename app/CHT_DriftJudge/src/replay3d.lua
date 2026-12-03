-- CHT Drift Judge – 3D replay of a run on the track (F42, 0.5.1).
-- The AC replay cannot be controlled from the online script (only the installed app can rewind it), so the
-- program plays the run back itself: the car's outline (a box the size of the car) moves along the recorded
-- line, coloured by the drift angle, with a short trail and the angle / speed above it. Play / pause,
-- speed (¼× … 4×) and scrubbing on the Eredmény fül. Several cars at once on one timeline:
--   this run + the own best (ghost) or the track's TOP 1 (each from its own start),
--   a tandem run: lead and chase together (the same clock, so the gap is real).
-- Sources: the result's trace (10 Hz: centre, rear axle, angle, speed), the tandem paths (every 0.5 m with
-- time and heading), the ghost / TOP 1 series (every 1 m with speed – the time is worked out from it).
-- 0.5.2 (the client: „egy teljes autót kéne renderelnie, amivel ment a menet”): the car the run was driven with
-- – its 3D model (the car's KN5 from content/cars, with the run's skin) moves along the line instead of the box.
-- It loads in the background (no stutter); until then, or if it cannot load (not on this PC, protected model),
-- the box stays. The model sits on the road (track raycast + the car's own bounding box from the recording).

local geom = require('src/geom')
local callable = require('src/fn').callable

local R = {}
R.clockFn = os.clock
R.speeds = { 0.25, 0.5, 1, 2, 4 }
R.trail = 3.0             -- s of the trail behind each car
R.carLength, R.carWidth = 4.4, 1.8

R.tracks = nil            -- { { name, color, pts = { { t, x, y, z, hx, hz, a, v } }, len, wid, car?, skin?, bottom? } }
R.useModels = true        -- 0.5.2: Beállítások → Megjelenés → Valódi autó a 3D visszajátszásban
R.models = {}             -- [track index] = { state = 'loading' | 'ok' | 'failed', holder, ref, car, tried, err }
R.onFail = nil            -- set by the app: function({ car, err, tried }) – the reason goes to the data sheet's Debug tab
R.t, R.dur = 0, 0
R.playing = false
R.speed = 1
R.title = ''

local function norm(x, z)
  local l = math.sqrt(x * x + z * z)
  if l < 1e-6 then return nil, nil end
  return x / l, z / l
end

-- fills missing headings from the movement (next point minus previous point)
local function fillHeadings(pts)
  for i, p in ipairs(pts) do
    if not p.hx then
      local a, b = pts[math.max(1, i - 1)], pts[math.min(#pts, i + 1)]
      local hx, hz = norm(b.x - a.x, b.z - a.z)
      if hx then p.hx, p.hz = hx, hz end
    end
  end
  -- the first / last points without movement take the neighbour's
  local last = nil
  for _, p in ipairs(pts) do if p.hx then last = p elseif last then p.hx, p.hz = last.hx, last.hz end end
  for i = #pts, 1, -1 do local p = pts[i] if p.hx then last = p elseif last then p.hx, p.hz = last.hx, last.hz end end
  return pts
end

-- the result's trace: rows { px, pz, angle, speed, rx, rz, py } every 0.1 s
function R.fromTrace(trace, dt)
  dt = dt or 0.1
  local pts = {}
  for i, r in ipairs(trace or {}) do
    local x, z = tonumber(r[1]), tonumber(r[2])
    if x and z then
      local p = { t = (i - 1) * dt, x = x, y = tonumber(r[7]) or 0, z = z, a = tonumber(r[3]) or 0, v = tonumber(r[4]) or 0 }
      local rx, rz = tonumber(r[5]), tonumber(r[6])
      if rx and rz then p.hx, p.hz = norm(x - rx, z - rz) end
      pts[#pts + 1] = p
    end
  end
  return fillHeadings(pts)
end

-- a tandem path: { x, y, z, t, a?, hx?, hz? } (every 0.5 m); t0 = the common start (so the two cars keep their gap)
function R.fromPath(path, t0)
  local pts = {}
  t0 = t0 or (path and path[1] and path[1].t) or 0
  local prev = nil
  for _, q in ipairs(path or {}) do
    if q.x and q.z then
      local p = { t = (tonumber(q.t) or 0) - t0, x = q.x, y = q.y or 0, z = q.z, a = tonumber(q.a) or 0, hx = q.hx, hz = q.hz }
      if prev and p.t > prev.t then
        p.v = geom.dist(prev.x, prev.z, p.x, p.z) / (p.t - prev.t) * 3.6
      else
        p.v = prev and prev.v or 0
      end
      pts[#pts + 1] = p
      prev = p
    end
  end
  return fillHeadings(pts)
end

-- a series along the track { x, y, z, a, v, d } (ghost line, TOP 1): the time from the distance and the speed
function R.fromSeries(series)
  local pts, t = {}, 0
  local prev = nil
  for _, q in ipairs(series or {}) do
    if prev then
      local dd = (q.d and prev.d) and (q.d - prev.d) or geom.dist(prev.x, prev.z, q.x, q.z)
      local v = math.max(5, ((tonumber(q.v) or 0) + (tonumber(prev.v) or 0)) / 2) / 3.6
      t = t + math.max(0, dd) / v
    end
    pts[#pts + 1] = { t = t, x = q.x, y = q.y or 0, z = q.z, a = tonumber(q.a) or 0, v = tonumber(q.v) or 0 }
    prev = q
  end
  return fillHeadings(pts)
end

-- tracks: { { name = …, color = rgbm, pts = …, len?, wid? } }; title: what is played
function R.load(tracks, title)
  local list, dur = {}, 0
  for _, tr in ipairs(tracks or {}) do
    if tr and tr.pts and #tr.pts >= 2 then
      list[#list + 1] = tr
      dur = math.max(dur, tr.pts[#tr.pts].t or 0)
    end
  end
  if #list == 0 then R.clear() return false end
  R.disposeModels()
  R.tracks, R.dur, R.t, R.playing, R.title = list, dur, 0, true, tostring(title or '')
  if R.useModels ~= false then
    for i, tr in ipairs(list) do
      if type(tr.car) == 'string' and tr.car ~= '' then R.loadModel(i, tr.car, tr.skin) end
    end
  end
  R.placeModels()
  return true
end

function R.clear()
  R.disposeModels()
  R.tracks, R.t, R.dur, R.playing, R.title = nil, 0, 0, false, ''
end

-- 0.5.2: the cars' models ----------------------------------------------------------------------------------------
-- The KN5 files to try for a car, in order: <id>.kn5 (most cars), the LOD_A / first LOD of lods.ini, then the
-- biggest other .kn5 of the folder (not a collider, driver or a lower LOD).
function R.modelFiles(carID)
  local okF, root = pcall(function() return ac.getFolder(ac.FolderID.ContentCars) end)
  if not okF or type(root) ~= 'string' or root == '' then root = 'content/cars' end
  local dir = root .. '/' .. carID
  local out, seen = {}, {}
  local function add(f) if f and f ~= '' and not seen[f:lower()] then seen[f:lower()] = true out[#out + 1] = dir .. '/' .. f end end
  add(carID .. '.kn5')
  if callable(io and io.load) then
    local okL, ini = pcall(io.load, dir .. '/lods.ini')
    if okL and type(ini) == 'string' then
      local first = nil
      for sec, body in ini:gmatch('%[(LOD_[^%]]+)%]([^%[]*)') do
        local f = body:match('FILE%s*=%s*([^\r\n;]+)')
        if f then
          f = f:gsub('%s+$', '')
          if sec:upper() == 'LOD_A' or sec:upper() == 'LOD_0' then add(f) end
          first = first or f
        end
      end
      add(first)
    end
  end
  if callable(io and io.scanDir) then
    local list = {}
    pcall(io.scanDir, dir, '*.kn5', function(name, attr)
      local low = tostring(name):lower()
      if not (low:find('collider') or low:find('driver') or low:find('lod_[b-z]') or low:find('_lod[b-z]')) then
        list[#list + 1] = { name = name, size = type(attr) == 'table' and tonumber(attr.fileSize) or (attr and tonumber(attr.fileSize)) or 0 }
      end
    end)
    table.sort(list, function(a, b) return (a.size or 0) > (b.size or 0) end)
    for _, f in ipairs(list) do add(f.name) end
  end
  return out, dir
end

local function carsRoot()
  local ok, r = pcall(ac.findNodes, 'carsRoot:yes')
  if ok and r then return r end
  local ok2, r2 = pcall(ac.findNodes, 'trackRoot:yes')
  return ok2 and r2 or nil
end

function R.loadModel(i, carID, skin)
  local m = { state = 'loading', car = carID, tried = 0 }
  R.models[i] = m
  local root = carsRoot()
  if not root or not callable(root.createBoundingSphereNode) then m.state, m.err = 'failed', 'nincs jelenet' return m end
  local okH, holder = pcall(root.createBoundingSphereNode, root, 'chtReplay' .. i, 6)
  if not okH or not holder then m.state, m.err = 'failed', 'nincs jelenet' return m end
  m.holder = holder
  local files, dir = R.modelFiles(carID)
  local function try(k)
    if R.models[i] ~= m then return end -- replaced or cleared meanwhile
    local f = files[k]
    if not f then
      m.state, m.err = 'failed', m.err or 'nem található'
      if R.onFail then pcall(R.onFail, { car = carID, err = m.err, tried = #files }) end
      return
    end
    m.tried = k
    local function done(err, ref)
      if R.models[i] ~= m then if ref then pcall(ref.dispose, ref) end return end
      if err or not ref then m.err = tostring(err or 'hiba') try(k + 1) return end
      m.ref, m.state, m.file = ref, 'ok', f
      if skin and skin ~= '' and callable(ref.applySkin) then pcall(ref.applySkin, ref, dir .. '/skins/' .. skin) end
      R.placeModels()
    end
    if callable(holder.loadKN5Async) then
      local ok, err = pcall(holder.loadKN5Async, holder, f, done)
      if not ok then done(err, nil) end
    elseif callable(holder.loadKN5) then
      local ok, ref = pcall(holder.loadKN5, holder, f)
      done((not ok or not ref) and (ok and 'hiba' or ref) or nil, ok and ref or nil)
    else
      m.state, m.err = 'failed', 'a CSP nem tud modellt betölteni'
    end
  end
  try(1)
  return m
end

function R.disposeModels()
  for _, m in pairs(R.models or {}) do
    if m.ref then pcall(m.ref.dispose, m.ref) end
    if m.holder then pcall(m.holder.dispose, m.holder) end
  end
  R.models = {}
end

-- the road under a point (nil if there is no track there)
local hitV = nil
local function groundY(x, y, z)
  if not physics or not callable(physics.raycastTrack) then return nil end
  hitV = hitV or vec3()
  local ok, d = pcall(physics.raycastTrack, vec3(x, y + 2, z), vec3(0, -1, 0), 6, hitV)
  if ok and type(d) == 'number' and d >= 0 then return hitV.y end
  return nil
end

-- every loaded model to where its car is now (also while paused / scrubbing)
function R.placeModels()
  if not R.tracks then return end
  for i, tr in ipairs(R.tracks) do
    local m = R.models[i]
    if m and m.state == 'ok' and m.holder then
      local p = R.sampleAt(tr, R.t)
      if p then
        local y = p.y or 0
        local gy = groundY(p.x, y, p.z)
        if gy and tr.bottom then y = gy - tr.bottom end
        pcall(m.holder.setPosition, m.holder, vec3(p.x, y, p.z))
        pcall(m.holder.setOrientation, m.holder, vec3(p.hx or 1, 0, p.hz or 0), vec3(0, 1, 0))
      end
    end
  end
end

-- what the replay shows for a track: 'model' | 'loading' | 'box'
function R.modelState(i)
  local m = R.models[i]
  if not m then return 'box' end
  if m.state == 'ok' then return 'model' end
  if m.state == 'loading' then return 'loading' end
  return 'box'
end
function R.active() return R.tracks ~= nil end
function R.play() if R.tracks then if R.t >= R.dur then R.t = 0 end R.playing = true end end
function R.pause() R.playing = false end
function R.toggle() if R.playing then R.pause() else R.play() end end
function R.setSpeed(s) R.speed = math.max(0.05, math.min(8, tonumber(s) or 1)) end
function R.seek(t) R.t = math.max(0, math.min(R.dur, tonumber(t) or 0)) end

function R.update(dt)
  if not R.tracks then return end
  if R.playing and dt and dt > 0 then
    R.t = R.t + dt * R.speed
    if R.t >= R.dur then R.t, R.playing = R.dur, false end
  end
  R.placeModels()
end

-- the position at time t (interpolated): { x, y, z, hx, hz, a, v } or nil (before the start / after the end
-- the first / last point – the car waits there)
function R.sampleAt(tr, t)
  local pts = tr and tr.pts
  if not pts or #pts == 0 then return nil end
  if t <= pts[1].t then return pts[1], true end
  if t >= pts[#pts].t then return pts[#pts], true end
  local lo, hi = 1, #pts
  while hi - lo > 1 do
    local mid = math.floor((lo + hi) / 2)
    if pts[mid].t <= t then lo = mid else hi = mid end
  end
  local a, b = pts[lo], pts[hi]
  local f = (b.t > a.t) and (t - a.t) / (b.t - a.t) or 0
  local hx, hz = norm(geom.lerp(a.hx or 0, b.hx or 0, f), geom.lerp(a.hz or 0, b.hz or 0, f))
  return { x = geom.lerp(a.x, b.x, f), y = geom.lerp(a.y or 0, b.y or 0, f), z = geom.lerp(a.z, b.z, f),
    hx = hx or a.hx, hz = hz or a.hz, a = geom.lerp(a.a or 0, b.a or 0, f), v = geom.lerp(a.v or 0, b.v or 0, f), t = t }, false
end

-- the four corners of the car's outline at p: front-left, front-right, rear-right, rear-left
function R.corners(p, len, wid)
  len, wid = (len or R.carLength) / 2, (wid or R.carWidth) / 2
  local hx, hz = p.hx or 1, p.hz or 0
  local sx, sz = -hz, hx -- to the side
  return {
    { x = p.x + hx * len + sx * wid, z = p.z + hz * len + sz * wid },
    { x = p.x + hx * len - sx * wid, z = p.z + hz * len - sz * wid },
    { x = p.x - hx * len - sx * wid, z = p.z - hz * len - sz * wid },
    { x = p.x - hx * len + sx * wid, z = p.z - hz * len + sz * wid },
  }
end

-- the trail behind the car: the points between t - trail and t
function R.trailOf(tr, t)
  local out = {}
  for _, p in ipairs(tr.pts) do
    if p.t > t then break end
    if p.t >= t - R.trail then out[#out + 1] = p end
  end
  return out
end

function R.timeText(t) return string.format('%d:%05.2f', math.floor(t / 60), t % 60) end

-- F42: the zone points beside the car. When the car is in a zone: from the point of the line nearest to the
-- zone's first point to the one nearest to its last point (an IC point: ±0.5 s). layoutZones = the layout's
-- zones (points), results = the result's zones ({ index, name, points, maxPoints }).
function R.zoneSpans(pts, layoutZones, results)
  local spans = {}
  if not pts or #pts < 2 then return spans end
  local function nearest(p)
    local best, bd = nil, math.huge
    for i, q in ipairs(pts) do
      local d = geom.dist(p.x, p.z, q.x, q.z)
      if d < bd then best, bd = i, d end
    end
    return best, bd
  end
  for _, zr in ipairs(results or {}) do
    local z = zr.index and layoutZones and layoutZones[zr.index]
    local zp = z and z.points
    if zp and #zp >= 1 then
      local i0, d0 = nearest(zp[1])
      local i1, d1 = nearest(zp[#zp])
      if i0 and i1 and d0 < 15 and d1 < 15 then
        local t0, t1 = pts[math.min(i0, i1)].t, pts[math.max(i0, i1)].t
        if t1 - t0 < 0.3 then t0, t1 = t0 - 0.5, t1 + 0.5 end
        spans[#spans + 1] = { t0 = t0, t1 = t1, name = tostring(zr.name or z.name or '?'), points = tonumber(zr.points) or 0, max = tonumber(zr.maxPoints) or 0 }
      end
    end
  end
  table.sort(spans, function(a, b) return a.t0 < b.t0 end)
  return spans
end

-- the zone the car is in at t (or nil)
function R.zoneAt(tr, t)
  for _, s in ipairs(tr and tr.zones or {}) do
    if t >= s.t0 and t <= s.t1 then return s end
  end
  return nil
end
function R.zoneText(z)
  if not z then return '' end
  return string.format('%s: %.2f / %.2f', z.name, z.points, z.max)
end

-- 3D: every car's trail (by angle) and outline, its name, angle and speed above it.
function R.draw3D(draw3d, angleTarget)
  if not R.tracks then return end
  for i, tr in ipairs(R.tracks) do
    local p = R.sampleAt(tr, R.t)
    if p then
      local trail = R.trailOf(tr, R.t)
      trail[#trail + 1] = p
      draw3d.drawPath(trail, nil, angleTarget or 72, 1)
      local z = R.zoneAt(tr, R.t)
      local label = string.format('%s  %.0f°  %.0f km/h', tostring(tr.name or ''), p.a or 0, p.v or 0) .. (z and ('  ·  ' .. R.zoneText(z)) or '')
      if R.modelState(i) == 'model' then
        -- the real car is there (0.5.2): only the label above it
        if draw3d.label then draw3d.label(p.x, (p.y or 0) + 1.9, p.z, label, tr.color) end
      else
        draw3d.carBox(R.corners(p, tr.len, tr.wid), p.y or 0, tr.color, label)
      end
    end
  end
end

return R
