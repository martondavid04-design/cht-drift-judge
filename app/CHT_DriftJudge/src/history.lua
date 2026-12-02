-- CHT Drift Judge – history from the shared data sheet (0.5.1; there is no website, so the game shows it):
--   F46  pilot card: runs, best per track with the daily best (the progress graph), podiums;
--   F49  head-to-head: two pilots' earlier battles (all competitions) + this competition's;
--   F47  the judges' agreement with the decisions in every competition.
-- Everything is asked from the data sheet script (?action=pilot / h2h / judges, no key needed) and kept for
-- H.ttl seconds; the answer arrives later (the UI draws „betöltés…” meanwhile).

local storage = require('src/storage')

local H = {}
H.clockFn = os.clock
H.ttl = 120                  -- s: an answer is reused this long
H.maxEntries = 40

H.pilots = {}                -- name → { state = 'loading' | 'ok' | 'error', at, data, error }
H.pairs = {}                 -- 'a|b' (sorted) → { … }
H.misc = {}                  -- 'judges' → { … }

local app = nil
function H.init(a) app = a end

local function target()
  local up = app and app.upload
  local ok, t = pcall(function() return up and up.target and up.target() end)
  return ok and type(t) == 'string' and t or ''
end
function H.available() return target():find('^https://') ~= nil end

local function enc(v)
  return (tostring(v):gsub('[^%w%-_%.~]', function(c) return string.format('%%%02X', c:byte()) end))
end
function H.url(action, params)
  local u = target() .. '?action=' .. action
  local keys = {}
  for k in pairs(params or {}) do keys[#keys + 1] = k end
  table.sort(keys)
  for _, k in ipairs(keys) do u = u .. '&' .. k .. '=' .. enc(params[k]) end
  return u
end

local function trim(store)
  local n, oldestK, oldest = 0, nil, math.huge
  for k, e in pairs(store) do
    n = n + 1
    if (e.at or 0) < oldest then oldest, oldestK = e.at or 0, k end
  end
  if n > H.maxEntries and oldestK then store[oldestK] = nil end
end

-- asks once per ttl; returns the entry (its state tells whether the data is there)
local function ask(store, key, url, check, force)
  local e = store[key]
  local now = H.clockFn()
  if not H.available() then
    if not e then e = { state = 'off', at = now }; store[key] = e end
    return e
  end
  if e and not force and (e.state == 'loading' or now - (e.at or -1e9) < H.ttl) then return e end
  local entry = { state = 'loading', at = now, data = e and e.data or nil }
  store[key] = entry
  trim(store)
  storage.fetchJSON(url, function(err, data)
    if store[key] ~= entry then return end
    if err or type(data) ~= 'table' or data.ok ~= true or (check and not check(data)) then
      entry.state = 'error'
      entry.error = tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz')
    else
      entry.state, entry.data, entry.error = 'ok', data, nil
    end
  end)
  return entry
end

-- F46 / F49: the pilot card of a pilot.
function H.pilot(name, force)
  if not name or name == '' then return { state = 'none' } end
  return ask(H.pilots, name, H.url('pilot', { name = name }), function(d) return type(d.tracks) == 'table' end, force)
end

local function pairKey(a, b)
  if tostring(a) > tostring(b) then a, b = b, a end
  return tostring(a) .. '|' .. tostring(b), a, b
end

-- F49: the earlier battles of two pilots (data sheet). Entry data: { a, b, wa, wb, list = { { event, date, round, winner, omt } } }
function H.h2h(a, b, force)
  if not a or not b or a == '' or b == '' then return { state = 'none' } end
  local key, x, y = pairKey(a, b)
  return ask(H.pairs, key, H.url('h2h', { a = x, b = y }), function(d) return type(d.list) == 'table' end, force)
end

-- F47: every competition's judges.
function H.judges(force)
  return ask(H.misc, 'judges', H.url('judges'), function(d) return type(d.judges) == 'table' end, force)
end

-- The battles of this competition between the two (decided), as { winner, round, omt } – the sheet only has
-- them after the next save, and a competition that is not saved there (no sheet) still counts.
function H.localBattles(ev, a, b)
  local out = {}
  for _, r in ipairs(ev and ev.bracket and ev.bracket.rounds or {}) do
    for _, x in ipairs(r.battles or {}) do
      if x.winner and ((x.a == a and x.b == b) or (x.a == b and x.b == a)) then
        out[#out + 1] = { winner = x.winner == 'a' and x.a or x.b, round = r.name, omt = x.omt == true, id = x.id }
      end
    end
  end
  return out
end

-- The record of a against b: wins of a, wins of b, number of battles, and whether the sheet's data is in it.
-- The current competition's battles are counted from the sheet once it has them (the same competition – by its
-- id, or by name and round for an answer without ids – and the same round), else from the event here.
function H.record(a, b, ev)
  local wa, wb = 0, 0
  local e = H.h2h(a, b)
  local seen = {}
  local fromSheet = e.state == 'ok' and e.data and type(e.data.list) == 'table'
  if fromSheet then
    for _, it in ipairs(e.data.list) do
      if it.winner == a then wa = wa + 1 elseif it.winner == b then wb = wb + 1 end
      seen[(it.id and tostring(it.id) or tostring(it.event)) .. '|' .. tostring(it.round)] = true
      if it.id then seen[tostring(it.event) .. '|' .. tostring(it.round) .. '|id'] = true end
    end
  end
  for _, it in ipairs(H.localBattles(ev, a, b)) do
    local byId = ev and ev.id and seen[tostring(ev.id) .. '|' .. tostring(it.round)]
    local byName = not (ev and ev.id) and seen[tostring(ev and ev.name) .. '|' .. tostring(it.round)]
    -- an answer without ids (older script): by the competition's name
    local legacy = seen[tostring(ev and ev.name) .. '|' .. tostring(it.round)] and not seen[tostring(ev and ev.name) .. '|' .. tostring(it.round) .. '|id']
    if not (byId or byName or legacy) then
      if it.winner == a then wa = wa + 1 elseif it.winner == b then wb = wb + 1 end
    end
  end
  return wa, wb, wa + wb, fromSheet, e.state
end

-- „Anna 2 – 1 Béla” (nil when they have not met).
function H.recordText(a, b, ev)
  local wa, wb, n = H.record(a, b, ev)
  if n == 0 then return nil end
  return string.format('%s %d – %d %s', tostring(a), wa, wb, tostring(b))
end

-- F46: the daily best of a pilot on a track / layout from the pilot card: { { day, best, runs, zeros } }.
function H.progress(data, track, layout)
  for _, t in ipairs(data and data.tracks or {}) do
    if t.track == track and (layout == nil or t.layout == layout) then return t.days or {}, t end
  end
  return {}, nil
end

-- the trend of a progress series: the last day's best minus the first day's best (nil with fewer than 2 days)
function H.trend(days)
  local first, last = nil, nil
  for _, d in ipairs(days or {}) do
    if (tonumber(d.best) or 0) > 0 then
      if not first then first = d end
      last = d
    end
  end
  if not first or first == last then return nil end
  return (tonumber(last.best) or 0) - (tonumber(first.best) or 0), first, last
end

return H
