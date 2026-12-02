-- CHT Drift Judge – TOP 5 (0.4.2, D40: „egy TOP5 lista, ami megmaradna szerver restart után is”).
--
-- The Versenyzők tab only knows the runs of this session (what the pilots' programs sent since this PC
-- joined), so a server restart empties it. This list comes from the shared data sheet instead
-- (tools/gsheet_collector.gs, ?action=top): every pilot's best run on this track's layout, as the pilot's
-- own PC measured it (not a spectator's), zero runs left out, only runs driven on a server. A judge's
-- deduction is not in it (that stays on the judges' PCs).

local storage = require('src/storage')

local T = {}

T.clockFn = os.clock
T.refreshEvery = 60          -- s: while the Versenyzők tab is open
T.n = 5
T.days = 0                   -- 0 = all, 1 = today, 7 / 30 = the last days
T.car = ''                   -- 0.5.0 (F34): only this car ('' = every car)
T.cars = {}                  -- the cars that have a run on this track (from the data sheet)
T.periods = { { 0, 'Összes' }, { 30, '30 nap' }, { 7, '7 nap' }, { 1, 'Ma' } }

T.state = 'idle'             -- 'idle' | 'loading' | 'ok' | 'error' | 'off'
T.list = nil                 -- { { name, final, line, angle, style, time, car, runs, version }, … }
T.error = nil
T.drivers, T.runs, T.updated = 0, 0, nil
T.key = nil                  -- what the list is for: track|layout|days
T.at = -1e9                  -- when it was asked last (clock)

local app = nil
function T.init(a) app = a end

local function target()
  local up = app and app.upload
  local ok, t = pcall(function() return up and up.target and up.target() end)
  return ok and type(t) == 'string' and t or ''
end

function T.available() return target():find('^https://') ~= nil end

local function enc(v)
  return (tostring(v):gsub('[^%w%-_%.~]', function(c) return string.format('%%%02X', c:byte()) end))
end

-- The track as the data sheet's Futások lap has it (the runs carry ac.getTrackFullID('/')).
function T.track()
  local ok, id = pcall(ac.getTrackFullID, '/')
  return ok and id and tostring(id) or ''
end

function T.url(track, layout, days, n, car)
  return target() .. '?action=top&track=' .. enc(track) .. '&layout=' .. enc(layout or '') .. '&days=' .. tostring(days or 0)
    .. '&n=' .. tostring(n or T.n) .. ((car and car ~= '') and ('&car=' .. enc(car)) or '')
end

-- Asks the list for the layout (nil / '' = every layout of the track). Again only after refreshEvery,
-- unless force (the „Frissítés” button) or the layout / period changed.
function T.fetch(layout, force)
  if not T.available() then T.state = 'off'; return false end
  local track = T.track()
  if track == '' then T.state = 'off'; return false end
  local key = track .. '|' .. tostring(layout or '') .. '|' .. tostring(T.days) .. '|' .. tostring(T.car or '')
  local now = T.clockFn()
  if T.state == 'loading' and T.key == key then return false end
  if not force and T.key == key and now - T.at < T.refreshEvery then return false end
  if T.key ~= key then T.list = nil end
  T.key, T.at, T.state = key, now, 'loading'
  storage.fetchJSON(T.url(track, layout, T.days, T.n, T.car), function(err, data)
    if T.key ~= key then return end -- an older question (the layout / period changed since)
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.top) ~= 'table' then
      T.state = 'error'
      T.error = tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz')
      return
    end
    local list = {}
    for _, e in ipairs(data.top) do
      if type(e) == 'table' and e.name then
        list[#list + 1] = {
          name = tostring(e.name), final = tonumber(e.final) or 0, line = tonumber(e.line) or 0, angle = tonumber(e.angle) or 0,
          style = tonumber(e.style) or 0, time = tostring(e.time or ''), car = tostring(e.car or ''), runs = tonumber(e.runs) or 0,
          version = tostring(e.version or ''), layout = tostring(e.layout or ''),
        }
      end
    end
    T.list, T.state, T.error = list, 'ok', nil
    if type(data.cars) == 'table' then
      local cars = {}
      for _, c in ipairs(data.cars) do if type(c) == 'string' and c ~= '' then cars[#cars + 1] = c end end
      T.cars = cars
    end
    T.drivers, T.runs, T.updated = tonumber(data.drivers) or #list, tonumber(data.runs) or 0, data.updated
  end)
  return true
end

function T.setDays(d)
  if d ~= T.days then T.days = d; T.at = -1e9 end
end

function T.setCar(c)
  c = c or ''
  if c ~= T.car then T.car = c; T.at = -1e9 end
end

function T.periodName(d)
  for _, p in ipairs(T.periods) do if p[1] == d then return p[2] end end
  return tostring(d)
end

-- „1. Név – 91.4 (Line 58.5 / Angle 15.5 / Stílus 17.4) – 2026.11.26. 18:26 – autó”, one per line.
function T.text(layout)
  local out = { string.format('TOP %d – %s%s (%s%s)', T.n, T.track(), (layout and layout ~= '') and (' / ' .. layout) or '', T.periodName(T.days),
    (T.car or '') ~= '' and (', ' .. T.car) or '') }
  for i, e in ipairs(T.list or {}) do
    out[#out + 1] = string.format('%d. %s – %.2f (Line %.2f / Angle %.2f / Stílus %.2f) – %s%s', i, e.name, e.final, e.line, e.angle,
      e.style, e.time, e.car ~= '' and (' – ' .. e.car) or '')
  end
  return table.concat(out, '\n')
end

function T._reset()
  T.state, T.list, T.error, T.key, T.at, T.days = 'idle', nil, nil, nil, -1e9, 0
  T.car, T.cars = '', {}
  T.drivers, T.runs, T.updated = 0, 0, nil
end

return T
