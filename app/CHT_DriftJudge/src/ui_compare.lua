-- CHT Drift Judge – Pálya fül: comparing the loaded layout with another version (F52, 0.5.1).
-- What to compare with: another layout of this track saved on this PC, or an earlier upload of the shared
-- layout of the same name (the data sheet keeps every version: ?action=layoutversions). The differences are
-- listed (src/layoutdiff.lua) and the other version is drawn over the track (orange) until it is closed.

local U = require('src/ui_common')
local storage = require('src/storage')
local layoutMod = require('src/layout')
local diffMod = require('src/layoutdiff')

local C = {}
C.cmp = nil          -- { name, from, layout, diff, show }
C.versions = { state = 'idle' }   -- the shared layout's uploads: { state, name, list = { { time, author, version, text } }, error }

local app = nil
function C.init(a) app = a end

local function target()
  local ok, t = pcall(function() return app and app.upload and app.upload.target and app.upload.target() end)
  return ok and type(t) == 'string' and t or ''
end
local function enc(v) return (tostring(v):gsub('[^%w%-_%.~]', function(c) return string.format('%%%02X', c:byte()) end)) end

-- compare with a layout given as JSON text (from: where it came from, for the title)
function C.compareText(text, name, from)
  local okJ, data = pcall(JSON.parse, text or '')
  if not okJ or type(data) ~= 'table' then return false, 'hibás pályaterv' end
  local other = layoutMod.sanitize(data)
  C.cmp = { name = tostring(name or other.name or '?'), from = tostring(from or ''), layout = other, diff = diffMod.diff(app.layout, other), show = true }
  return true
end

function C.compareLocal(name)
  local text = storage.readText(storage.layoutPath(name))
  if not text or text == '' then return false, 'nincs ilyen pályaterv ezen a gépen' end
  return C.compareText(text, name, 'ezen a gépen')
end

-- the earlier uploads of the shared layout with the loaded layout's name
function C.fetchVersions(cb)
  local t = target()
  if not t:find('^https://') then C.versions = { state = 'off' } return false end
  local name = app.layout and app.layout.name or ''
  C.versions = { state = 'loading', name = name }
  local v = C.versions
  storage.fetchJSON(t .. '?action=layoutversions&track=' .. enc(storage.trackKey()) .. '&name=' .. enc(name), function(err, data)
    if C.versions ~= v then return end
    if err or type(data) ~= 'table' or data.ok ~= true or type(data.versions) ~= 'table' then
      C.versions = { state = 'error', name = name, error = tostring(err or (type(data) == 'table' and data.error) or 'rossz válasz') }
    else
      C.versions = { state = 'ok', name = name, list = data.versions }
    end
    if cb then pcall(cb, C.versions.state == 'ok') end
  end)
  return true
end

function C.close() C.cmp = nil end

-- the diff again (the loaded layout was edited meanwhile)
function C.refresh()
  if C.cmp then C.cmp.diff = diffMod.diff(app.layout, C.cmp.layout) end
end

-- 3D (main drawTrack): the other version over this one
function C.draw3D(draw3d)
  local c = C.cmp
  if c and c.show and c.layout then draw3d.drawCompare(c.layout, c.diff and c.diff.marks) end
end

local changeCol = { added = U.col.green, removed = U.col.red, changed = U.col.orange }
local changeMark = { added = '+ ', removed = '− ', changed = '~ ' }

function C.panel()
  U.text('Összevetés egy másik változattal:', 12, U.col.dim)
  U.tip('Mi változott a pályatervben: a betöltött terv egy másik tervvel (ezen a gépen) vagy a közös terv egy korábbi feltöltésével összevetve. A másik változat narancssárgán a pályán is látszik.')
  ui.sameLine(0, 8)
  local names = storage.listLayouts()
  ui.setNextItemWidth(200)
  ui.combo('##cmpLocal', 'Másik pályaterv…', ui.ComboFlags.None, function()
    for _, n in ipairs(names) do
      if n ~= app.layout.name and ui.selectable(n, C.cmp and C.cmp.name == n) then
        local ok, err = C.compareLocal(n)
        if not ok and app.status then app.status('Nem vethető össze: ' .. tostring(err), U.col.orange) end
      end
    end
  end)
  ui.sameLine(0, 8)
  local v = C.versions
  local loading = v.state == 'loading'
  if U.button('Korábbi feltöltések##cmpVer', 0, loading or target() == '',
    'A „' .. tostring(app.layout.name) .. '” közös terv korábbi feltöltései a közös adattáblázatból (a legutóbbi 10). Válassz egyet, és látod, mi változott azóta.') then
    C.fetchVersions()
  end
  if v.state == 'loading' then ui.sameLine(0, 6); U.text('betöltés…', 12, U.col.dim)
  elseif v.state == 'error' then ui.sameLine(0, 6); U.text('nem sikerült: ' .. tostring(v.error), 12, U.col.orange)
  elseif v.state == 'off' then ui.sameLine(0, 6); U.text('a közös adattáblázat nem érhető el', 12, U.col.dim) end
  if v.state == 'ok' and v.name == app.layout.name then
    if #v.list == 0 then U.text('Ennek a tervnek nincs feltöltött változata (csak ezen a gépen van, vagy a GitHubról jön).', 12, U.col.dim) end
    for i, it in ipairs(v.list) do
      if i > 10 then break end
      if i > 1 then ui.sameLine(0, 6) end
      local label = string.format('%s%s##cmpV%d', (C.cmp and C.cmp.from == it.time) and '● ' or '', tostring(it.time):sub(1, 16), i)
      if U.button(label, 0, false, string.format('Feltöltötte: %s (program %s)', tostring(it.author), tostring(it.version))) then
        C.compareText(it.text, app.layout.name, it.time)
      end
    end
  end
  local c = C.cmp
  if not c then return end
  ui.offsetCursorY(2)
  U.text(string.format('Összevetve: %s%s', c.name, c.from ~= '' and (' (' .. c.from .. ')') or ''), 13, U.col.text, true)
  ui.sameLine(0, 10)
  U.text(diffMod.summary(c.diff), 13, c.diff.same and U.col.green or U.col.orange, true)
  ui.sameLine(0, 10)
  if U.button((c.show and '● ' or '○ ') .. 'A pályán##cmpShow', 0, false, 'A másik változat zónái és kapui narancssárgán a pályán (a módosult / törölt zónák élénkebben, a nevükkel).') then c.show = not c.show end
  ui.sameLine(0, 6)
  if U.button('Újra##cmpRe', 0, false, 'Újra összeveti (ha közben szerkesztetted a betöltött tervet).') then C.refresh() end
  ui.sameLine(0, 6)
  if U.button('Bezárás##cmpClose', 0, false, 'Az összevetés bezárása (a pályáról is eltűnik).') then C.close() return end
  for _, it in ipairs(c.diff.items) do
    U.text((changeMark[it.change] or '') .. it.text, 12, changeCol[it.change] or U.col.text)
  end
end

return C
