-- CHT Drift Judge – one result for everyone (0.5.0).
--
-- The official score of a run is the one the pilot's own PC measured (every frame, the real wheel contact
-- points) and sent to everyone on the server (src/netsync.lua). A judge's / spectator's PC scores the
-- followed car too (it needs the live data for the HUD), but as soon as the pilot's result arrives – a few
-- seconds after the run – that is what this PC shows everywhere: HUD, Eredmény tab, Versenyzők tab,
-- broadcast. Until then the score of this PC is shown, marked „vár a pilóta eredményére”; if nothing comes
-- within O.window seconds (the pilot's program does not send, or messaging is off), this PC's score stays,
-- marked „a pilóta gépéről nem jött eredmény”.
--
-- Pairing: same car (the sender's index on this PC = the followed car's index), finished within O.window
-- seconds of each other, either order (the pilot's PC usually finishes a little earlier).

local O = {}
O.window = 20
O.clockFn = nil
local function clock() return (O.clockFn or os.clock)() end

local byRes = setmetatable({}, { __mode = 'k' })   -- result table of this PC → pending entry
O.pending = {}                                       -- newest last
O.recent = {}                                        -- pilot results received: { e, at, used }
O.onPaired = nil                                     -- set by the app: function(p, why) – 'pair' | 'file'

local function trim(t, n) while #t > n do table.remove(t, 1) end end
local function num(v) return tonumber(v) or 0 end

local function sameCar(p, e)
  if p.carIndex ~= nil and e.carIndex ~= nil and p.carIndex == e.carIndex then return true end
  return p.driver ~= nil and p.driver ~= '' and p.driver == e.driver
end

local function pair(p, r)
  p.official = r.e
  r.used = true
  if O.onPaired then pcall(O.onPaired, p, 'pair') end
end

-- A run of the followed (remote) car finished on this PC.
function O.noteLocal(res, carIndex, driver)
  if type(res) ~= 'table' or (carIndex or 0) == 0 then return nil end
  local p = { res = res, carIndex = carIndex, driver = driver, at = clock() }
  local best, bd = nil, O.window + 1
  for _, r in ipairs(O.recent) do
    if not r.used and sameCar(p, r.e) and math.abs(r.at - p.at) < bd then best, bd = r, math.abs(r.at - p.at) end
  end
  if best then pair(p, best) end
  O.pending[#O.pending + 1] = p
  trim(O.pending, 40)
  byRes[res] = p
  return p
end

-- A pilot's result arrived (netsync).
function O.onPilot(e)
  if type(e) ~= 'table' or e.carIndex == 0 then return end
  local r = { e = e, at = clock() }
  O.recent[#O.recent + 1] = r
  trim(O.recent, 60)
  local best, bd = nil, O.window + 1
  for _, p in ipairs(O.pending) do
    if not p.official and sameCar(p, e) and math.abs(r.at - p.at) < bd then best, bd = p, math.abs(r.at - p.at) end
  end
  if best then pair(best, r) end
end

-- The saved file of a pending result (the run index can keep the official score).
function O.setFile(res, file)
  local p = res and byRes[res]
  if not p then return end
  p.file = file
  if p.official and O.onPaired then pcall(O.onPaired, p, 'file') end
end

function O.entryOf(res) return res and byRes[res] or nil end

-- The official part of a pilot's message as a plain table (for the run index).
function O.compact(e)
  if not e then return nil end
  return { final = num(e.final), line = num(e.line), angle = num(e.angle), style = num(e.style), zero = e.zero == true,
    zeroReason = e.zeroReason ~= '' and e.zeroReason or nil, oneWheel = num(e.oneWheel), twoWheel = num(e.twoWheel),
    corrections = num(e.corrections), wallSaves = num(e.wallSaves), overRot = num(e.overRot) }
end

-- What to show for a result of this PC:
--   { final, zero, reason, line, angle, style, faults = {oneWheel, twoWheel, corrections, wallSaves, overRot},
--     source = 'own' | 'official' | 'waiting' | 'missing', localFinal, localZero, diff }
-- `stored` (optional): the official part saved in the run index (a run opened from its file later).
function O.view(res, stored)
  if type(res) ~= 'table' then return nil end
  local sp = res.split or {}
  local f = res.faults or {}
  local v = {
    final = res.final or 0, zero = res.zeroRun == true, reason = table.concat(res.zeroReasons or {}, ', '),
    line = sp.line, angle = sp.angle, style = sp.style,
    faults = { oneWheel = f.oneWheel or 0, twoWheel = f.twoWheel or 0, corrections = f.corrections or 0, wallSaves = f.wallSaves or 0, overRot = f.overRotations or 0 },
    source = 'own', localFinal = res.final or 0, localZero = res.zeroRun == true,
  }
  local p = byRes[res]
  local off = (p and p.official) and O.compact(p.official) or stored
  if not p and not stored then return v end
  if off then
    v.source = 'official'
    v.final, v.zero, v.reason = num(off.final), off.zero == true, tostring(off.zeroReason or '')
    v.line, v.angle, v.style = off.line, off.angle, off.style
    v.faults = { oneWheel = num(off.oneWheel), twoWheel = num(off.twoWheel), corrections = num(off.corrections), wallSaves = num(off.wallSaves), overRot = num(off.overRot) }
    v.diff = (v.localZero and 0 or v.localFinal) - (v.zero and 0 or v.final)
    return v
  end
  if p then v.source = (clock() - p.at <= O.window) and 'waiting' or 'missing' end
  return v
end

-- One short line about where the shown score comes from (nil for the PC's own runs).
function O.note(v)
  if not v or v.source == 'own' then return nil end
  if v.source == 'official' then
    if math.abs(v.diff or 0) < 0.005 and v.localZero == v.zero then return 'hivatalos (a pilóta gépe) – ez a gép ugyanígy mérte' end
    if v.localZero ~= v.zero then return string.format('hivatalos (a pilóta gépe) – ez a gép %s mérte', v.localZero and 'nullásnak' or ('nem nullásnak: ' .. string.format('%.2f', v.localFinal))) end
    return string.format('hivatalos (a pilóta gépe) – ez a gép: %.2f (%+.2f)', v.localFinal, v.diff or 0)
  end
  if v.source == 'waiting' then return 'ez a gép mérte – vár a pilóta gépének eredményére' end
  return 'ez a gép mérte – a pilóta gépéről nem jött eredmény'
end

function O.reset()
  O.pending, O.recent = {}, {}
  byRes = setmetatable({}, { __mode = 'k' })
end

return O
