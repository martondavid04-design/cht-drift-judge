-- CHT Drift Judge – practice tools for the pilot (0.5.0):
--   F30  ghost line: the pilot's best run on this track / layout, on the road (red → green by the angle),
--        kept in the settings (also online: ac.storage), so it is there next time too;
--   F31  zone statistics: the last 10 own runs zone by zone (average, best, how much was lost on average) –
--        which zone to practise;
--   F32  two runs side by side: the angle and the speed along the track (the current run against the own
--        best, or against the track's TOP 1 from the shared data sheet).

local storage = require('src/storage')
local geom = require('src/geom')

local T = {}
T.ghostMax = 30            -- tracks / layouts kept
T.ghostStep = 1.0          -- m between the stored points
T.statsRuns = 10

local function key(app)
  return tostring(storage.trackKey()) .. '|' .. tostring(app.layout and app.layout.name or '')
end
T.key = key

-- trace rows of a result: { px, pz, angle, speed, rx, rz, py } (10 Hz) → { x, y, z, a, v, d } every `step` m
function T.series(trace, step)
  step = step or T.ghostStep
  local out = {}
  if type(trace) ~= 'table' then return out end
  local d, last = 0, nil
  for _, r in ipairs(trace) do
    local x, z = tonumber(r[1]), tonumber(r[2])
    if x and z then
      if last then d = d + geom.dist(last.x, last.z, x, z) end
      if not last or d - (out[#out] and out[#out].d or -1e9) >= step then
        out[#out + 1] = { x = x, y = tonumber(r[7]) or 0, z = z, a = tonumber(r[3]) or 0, v = tonumber(r[4]) or 0, d = d }
      end
      last = { x = x, z = z }
    end
  end
  return out
end

-- compact form for the settings: { x, y, z, a, v } rounded
local function pack(pts)
  local out = {}
  for i, p in ipairs(pts) do
    out[i] = { math.floor(p.x * 100 + 0.5) / 100, math.floor(p.y * 100 + 0.5) / 100, math.floor(p.z * 100 + 0.5) / 100,
      math.floor(p.a * 10 + 0.5) / 10, math.floor(p.v * 10 + 0.5) / 10 }
  end
  return out
end
local function unpack(rows)
  local out, d, last = {}, 0, nil
  for i, r in ipairs(rows or {}) do
    local p = { x = r[1], y = r[2], z = r[3], a = r[4], v = r[5] }
    if last then d = d + geom.dist(last.x, last.z, p.x, p.z) end
    p.d = d
    out[i] = p
    last = p
  end
  return out
end
T.unpack = unpack

local cache = { key = nil, pts = nil, final = nil }

-- The own run finished (not a followed car): the best one becomes the ghost.
function T.noteOwnRun(app, res)
  if type(res) ~= 'table' or res.zeroRun or (res.final or 0) <= 0 then return false end
  local ui_ = app.settings.ui
  if type(ui_.ghosts) ~= 'table' then ui_.ghosts = {} end
  local k = key(app)
  local g = ui_.ghosts[k]
  if type(g) == 'table' and (tonumber(g.final) or 0) >= res.final then return false end
  local pts = T.series(res.trace)
  if #pts < 5 then return false end
  ui_.ghosts[k] = { final = res.final, time = storage.timestampHuman(), pts = pack(pts) }
  -- keep the newest ones only
  local n, oldest, oldestK = 0, nil, nil
  for kk, gg in pairs(ui_.ghosts) do
    n = n + 1
    if type(gg) == 'table' and (not oldest or tostring(gg.time) < oldest) then oldest, oldestK = tostring(gg.time), kk end
  end
  if n > T.ghostMax and oldestK then ui_.ghosts[oldestK] = nil end
  cache.key = nil
  if app.saveSoon then app.saveSoon() end
  return true
end

-- The ghost of this track / layout: points { x, y, z, a, v, d }, its score, its time (or nil).
function T.ghost(app)
  local k = key(app)
  local g = type(app.settings.ui.ghosts) == 'table' and app.settings.ui.ghosts[k] or nil
  if type(g) ~= 'table' or type(g.pts) ~= 'table' then return nil end
  if cache.key ~= k or cache.final ~= g.final then cache = { key = k, pts = unpack(g.pts), final = g.final } end
  return cache.pts, g.final, g.time
end

function T.clearGhost(app)
  if type(app.settings.ui.ghosts) == 'table' then app.settings.ui.ghosts[key(app)] = nil end
  cache.key = nil
  if app.saveSoon then app.saveSoon() end
end

-- 3D: the ghost line (Beállítások / Élő fül: on by default; not while a competition is directed / judged here).
function T.draw3D(app, draw3d)
  if app.settings.ui.ghostLine == false then return end
  local pts = T.ghost(app)
  if not pts then return end
  draw3d.drawPath(pts, nil, app.cfg and app.cfg.angleTarget or 72, 1)
end

-- F31: the last n own runs of this layout, zone by zone. → { runs = n, zones = { { name, count, avg, best, max, lost }, … } }
function T.zoneStats(entries, layoutName, n)
  n = n or T.statsRuns
  local runs = {}
  for _, e in ipairs(entries or {}) do
    if e.tag == nil and not e.spectated and e.layout == layoutName and type(e.zones) == 'table' and #e.zones > 0 then
      runs[#runs + 1] = e
    end
  end
  table.sort(runs, function(a, b) return tostring(a.time or a.file or '') > tostring(b.time or b.file or '') end)
  while #runs > n do table.remove(runs) end
  local byName, order = {}, {}
  for _, e in ipairs(runs) do
    for _, z in ipairs(e.zones) do
      local nm = tostring(z.n or z.name or '?')
      local s = byName[nm]
      if not s then s = { name = nm, count = 0, sum = 0, best = 0, max = 0 }; byName[nm] = s; order[#order + 1] = nm end
      local p = tonumber(z.p) or 0
      if e.zero then p = 0 end
      s.count, s.sum = s.count + 1, s.sum + p
      s.best = math.max(s.best, p)
      s.max = math.max(s.max, tonumber(z.m) or 0)
    end
  end
  local out = {}
  for _, nm in ipairs(order) do
    local s = byName[nm]
    s.avg = s.count > 0 and s.sum / s.count or 0
    s.lost = math.max(0, s.max - s.avg)
    out[#out + 1] = s
  end
  return { runs = #runs, zones = out }
end

-- The zone summary kept in the run index (for the statistics).
function T.zoneSummary(res)
  local out = {}
  for _, z in ipairs(res and res.zones or {}) do
    out[#out + 1] = { n = z.name, p = math.floor((z.points or 0) * 1000 + 0.5) / 1000, m = math.floor((z.maxPoints or 0) * 1000 + 0.5) / 1000 }
  end
  return out
end

-- F32: the reference for the comparison ('best' = own best, 'top' = the track's TOP 1 from the data sheet).
T.top1 = { state = 'none' }
function T.fetchTop1(app, cb)
  local up = app.upload
  local okT, target = pcall(function() return up and up.target and up.target() or '' end)
  if not okT or not tostring(target):find('^https://') then T.top1 = { state = 'off' } return end
  local okI, track = pcall(ac.getTrackFullID, '/')
  local layoutName = app.layout and app.layout.name or ''
  local k = tostring(track) .. '|' .. layoutName
  if T.top1.key == k and (T.top1.state == 'loading' or T.top1.state == 'ok') then return end
  T.top1 = { state = 'loading', key = k }
  local function enc(v) return (tostring(v):gsub('[^%w%-_%.~]', function(c) return string.format('%%%02X', c:byte()) end)) end
  local url = target .. '?action=besttrace&track=' .. enc(okI and track or '') .. '&layout=' .. enc(layoutName)
  storage.fetchJSON(url, function(err, data)
    if T.top1.key ~= k then return end
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.pts) ~= 'table' then
      T.top1 = { state = 'error', key = k, error = tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz') }
    else
      local rows = {}
      for i, r in ipairs(data.pts) do rows[i] = { tonumber(r[1]) or 0, tonumber(r[2]) or 0, tonumber(r[3]) or 0, tonumber(r[4]) or 0, tonumber(r[5]) or 0 } end
      T.top1 = { state = 'ok', key = k, pts = unpack(rows), name = tostring(data.name or '?'), final = tonumber(data.final) or 0, time = tostring(data.time or '') }
    end
    if cb then pcall(cb, T.top1.state == 'ok') end
  end)
end

-- Two series along the track: the reference's d is matched to the run by position (the nearest point of
-- the reference to each point of the run), so a different start does not shift the curves.
function T.align(run, ref)
  local out = {}
  if not run or not ref or #run == 0 or #ref == 0 then return out end
  local j = 1
  for i, p in ipairs(run) do
    -- search around the last match (the lines go the same way)
    local best, bd = j, math.huge
    for q = math.max(1, j - 20), math.min(#ref, j + 60) do
      local dd = geom.dist(p.x, p.z, ref[q].x, ref[q].z)
      if dd < bd then best, bd = q, dd end
    end
    if bd > 15 then
      for q = 1, #ref do
        local dd = geom.dist(p.x, p.z, ref[q].x, ref[q].z)
        if dd < bd then best, bd = q, dd end
      end
    end
    j = best
    out[i] = { d = p.d, a = p.a, v = p.v, ra = ref[best].a, rv = ref[best].v, gap = bd }
  end
  return out
end

return T
