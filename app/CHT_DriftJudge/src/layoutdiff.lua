-- CHT Drift Judge – comparing two versions of a layout (F52, 0.5.1). Pure Lua.
-- Pálya fül → 1. Pályaterv → Összevetés: another layout of this track (saved here) or an earlier version
-- of the shared one (the data sheet keeps every upload) against the one loaded now. The list says what
-- changed (gates moved, zones added / removed, a zone's line moved by how much, its type / side / weight /
-- scoring settings), and the other version is drawn on the track over this one (orange; the changed and
-- removed zones brighter, with their names).

local geom = require('src/geom')

local D = {}
D.moveTol = 0.3            -- m: a line / gate moved less than this counts as the same

local function dist3(a, b) return geom.dist(a.x, a.z, b.x, b.z) end

-- how far a gate moved: its two ends (in either order)
local function gateMove(g1, g2)
  if not (g1 and g1.a and g1.b and g2 and g2.a and g2.b) then return nil end
  local same = math.max(dist3(g1.a, g2.a), dist3(g1.b, g2.b))
  local swapped = math.max(dist3(g1.a, g2.b), dist3(g1.b, g2.a))
  return math.min(same, swapped)
end

-- the largest distance of a line's points from the other line (both ways)
local function lineMove(p1, p2)
  if #p1 == 0 or #p2 == 0 then return nil end
  local function oneWay(a, b)
    if #b == 1 then
      local m = 0
      for _, p in ipairs(a) do m = math.max(m, dist3(p, b[1])) end
      return m
    end
    local pl = geom.polyline(b)
    local m = 0
    for _, p in ipairs(a) do
      local s, lat, inside = geom.project(pl, p.x, p.z)
      local d = math.abs(lat)
      -- beyond the other line's ends: the distance from its end point
      if not inside then d = math.min(dist3(p, b[1]), dist3(p, b[#b])) end
      m = math.max(m, d)
    end
    return m
  end
  return math.max(oneWay(p1, p2), oneWay(p2, p1))
end

local function lengthOf(pts)
  local l = 0
  for i = 2, #pts do l = l + dist3(pts[i - 1], pts[i]) end
  return l
end

local gateNames = { start = 'START', judging = 'JUDGING', finish = 'FINISH' }
local typeShort = { OZ = 'OZ', IZ = 'IZ', WALL = 'FAL', TNG = 'TNG', IC = 'IC', LIMIT = 'HATÁR' }
-- the zone settings that change the scoring (name, label, format)
local fields = {
  { 'fullDist', 'teljes pont távolsága', '%.2f m' }, { 'zeroDist', 'nulla pont távolsága', '%.2f m' },
  { 'angleTarget', 'célszög', '%.0f°' }, { 'angleMin', 'minimális szög', '%.0f°' }, { 'offTol', 'pályaelhagyás tűrése', '%.2f m' },
  { 'tngMode', 'TNG mód', '%s' }, { 'weightLock', 'rögzített súly', '%s' },
}

local function fmt(f, v)
  if v == nil then return 'alap' end
  if type(v) == 'boolean' then return v and 'igen' or 'nem' end
  local ok, s = pcall(string.format, f, v)
  return ok and s or tostring(v)
end

-- cur = the layout loaded now, other = the one compared with. Returns
-- { items = { { kind = 'gate' | 'zone' | 'layout', name, change = 'added' | 'removed' | 'changed', text, move } },
--   marks = { [zone name of `other`] = 'removed' | 'changed' }, same = true when nothing differs }
function D.diff(cur, other)
  local items, marks = {}, {}
  local function add(kind, name, change, text, move) items[#items + 1] = { kind = kind, name = name, change = change, text = text, move = move } end
  cur, other = cur or {}, other or {}
  -- gates
  for _, key in ipairs({ 'start', 'judging', 'finish' }) do
    local g1, g2 = cur.gates and cur.gates[key], other.gates and other.gates[key]
    if g1 and not g2 then add('gate', gateNames[key], 'added', gateNames[key] .. ' vonal: új')
    elseif g2 and not g1 then add('gate', gateNames[key], 'removed', gateNames[key] .. ' vonal: nincs ebben a változatban')
    elseif g1 and g2 then
      local m = gateMove(g1, g2)
      if m and m > D.moveTol then add('gate', gateNames[key], 'changed', string.format('%s vonal: %.1f m-rel arrébb', gateNames[key], m), m) end
    end
  end
  -- zones by name
  local byName = {}
  for _, z in ipairs(other.zones or {}) do if z.name then byName[z.name] = z end end
  local seen = {}
  for _, z in ipairs(cur.zones or {}) do
    local o = z.name and byName[z.name]
    seen[z.name or ''] = true
    if not o then
      add('zone', z.name, 'added', string.format('%s (%s): új zóna', tostring(z.name), typeShort[z.type] or tostring(z.type)))
    else
      local parts = {}
      local move = nil
      if z.type ~= o.type then parts[#parts + 1] = string.format('típus %s → %s', typeShort[o.type] or tostring(o.type), typeShort[z.type] or tostring(z.type)) end
      if (z.side or 1) ~= (o.side or 1) then parts[#parts + 1] = 'a másik oldalra került' end
      local m = lineMove(z.points or {}, o.points or {})
      if m and m > D.moveTol then
        move = m
        parts[#parts + 1] = string.format('a vonal arrébb került (legfeljebb %.1f m)', m)
      end
      local l1, l2 = lengthOf(z.points or {}), lengthOf(o.points or {})
      if math.abs(l1 - l2) > 1 then parts[#parts + 1] = string.format('hossza %.0f → %.0f m', l2, l1) end
      if (z.maxPoints or 0) ~= (o.maxPoints or 0) and (z.weightLock or o.weightLock or cur.weighting ~= 'auto') then
        parts[#parts + 1] = string.format('súly %s → %s', fmt('%g', o.maxPoints), fmt('%g', z.maxPoints))
      end
      for _, f in ipairs(fields) do
        local a, b = z[f[1]], o[f[1]]
        if a ~= b and not (type(a) == 'number' and type(b) == 'number' and math.abs(a - b) < 1e-6) then
          parts[#parts + 1] = string.format('%s %s → %s', f[2], fmt(f[3], b), fmt(f[3], a))
        end
      end
      local t1, t2 = z.tiers, o.tiers
      if type(t1) == 'table' or type(t2) == 'table' then
        local s1 = type(t1) == 'table' and table.concat(t1, '/') or 'alap'
        local s2 = type(t2) == 'table' and table.concat(t2, '/') or 'alap'
        if s1 ~= s2 then parts[#parts + 1] = string.format('fokozatok %s → %s', s2, s1) end
      end
      local n1, n2 = #(z.nogo or {}), #(o.nogo or {})
      if n1 ~= n2 then parts[#parts + 1] = string.format('tiltott terület %d → %d', n2, n1) end
      if #parts > 0 then
        add('zone', z.name, 'changed', string.format('%s: %s', tostring(z.name), table.concat(parts, ', ')), move)
        marks[z.name] = 'changed'
      end
    end
  end
  for _, o in ipairs(other.zones or {}) do
    if o.name and not seen[o.name] then
      add('zone', o.name, 'removed', string.format('%s (%s): ebben a változatban nincs (törölve)', tostring(o.name), typeShort[o.type] or tostring(o.type)))
      marks[o.name] = 'removed'
    end
  end
  -- the layout's own settings
  if (cur.weighting or 'manual') ~= (other.weighting or 'manual') then
    add('layout', 'súlyozás', 'changed', string.format('Súlyozás: %s → %s', other.weighting == 'auto' and 'automatikus' or 'kézi', cur.weighting == 'auto' and 'automatikus' or 'kézi'))
  end
  if cur.tempoMin ~= other.tempoMin or cur.tempoFull ~= other.tempoFull then
    local function tt(l) return l.tempoMin and string.format('%.0f / %.0f km/h', l.tempoMin, l.tempoFull or l.tempoMin + 10) or 'nincs' end
    add('layout', 'tempó', 'changed', string.format('Minimális tempó: %s → %s', tt(other), tt(cur)))
  end
  local d1, d2 = cur.decelMap and cur.decelMap.path and #cur.decelMap.path > 1, other.decelMap and other.decelMap.path and #other.decelMap.path > 1
  if (d1 and true or false) ~= (d2 and true or false) then
    add('layout', 'térkép', 'changed', 'Gyorsítási / lassítási térkép: ' .. (d1 and 'új' or 'nincs ebben a változatban'))
  end
  return { items = items, marks = marks, same = #items == 0 }
end

-- one line summary: „3 eltérés · új zóna: 1 · törölt zóna: 1 · módosult zóna: 1” (' · ' between the parts:
-- the English interface translates them one by one)
function D.summary(d)
  if not d then return '' end
  if d.same then return 'A két változat zónái és kapui egyformák.' end
  local n = { added = 0, removed = 0, changed = 0 }
  local gates = 0
  for _, it in ipairs(d.items) do
    if it.kind == 'gate' then gates = gates + 1 end
    if it.kind == 'zone' then n[it.change] = n[it.change] + 1 end
  end
  local parts = { string.format('%d eltérés', #d.items) }
  if n.added > 0 then parts[#parts + 1] = string.format('új zóna: %d', n.added) end
  if n.removed > 0 then parts[#parts + 1] = string.format('törölt zóna: %d', n.removed) end
  if n.changed > 0 then parts[#parts + 1] = string.format('módosult zóna: %d', n.changed) end
  if gates > 0 then parts[#parts + 1] = string.format('áthelyezett kapu: %d', gates) end
  return table.concat(parts, ' · ')
end

return D
