-- CHT Drift Judge – Versenyzők tab: every competitor's points on their own (for the judges).
--
-- Sources, per driver:
--   „pilóta gépe”  the result the pilot's own program sent to everyone on the server (src/netsync.lua):
--                  measured with every frame on that PC, so this is the one the ranking uses;
--   „ez a gép”     runs scored on this PC: your own driving, or the car you follow with the camera as a
--                  spectator / judge (remote cars come with fewer updates, so these are for checking).
-- Ranking (qualifying, A04 / C07 / C13): best run, then the second best, then the best run's Line, Angle,
-- Stílus, then the second's. A judge's deduction (A16) is taken off first; a zero run counts as 0.

local callable = require('src/fn').callable
local U = require('src/ui_common')
local platform = require('src/platform')
local Runs = require('src/ui_runs')
local Top = require('src/top')
local History = require('src/history')

local D = {}

local allLayouts = false
local onlyConnected = false
local filter = ''
local openDriver = {}
local topOpen = true

local function num(v) return tonumber(v) or 0 end

local function deductionKey(r)
  if r.source == 'local' then return r.file end
  return 'srv:' .. tostring(r.driver or '?') .. ':' .. tostring(r.runId or '') .. ':' .. tostring(r.time or '')
end

local function finalOf(app, r)
  if r.zero then return 0 end
  local d = app.getDeduction and app.getDeduction(deductionKey(r))
  return math.max(0, num(r.final) - (d and num(d.amount) or 0)), d and num(d.amount) or 0
end

-- '2026.12.01. 19:53:01' → seconds (only for comparing two times of this PC), or nil
local function secs(t)
  local y, mo, d, h, mi, se = tostring(t or ''):match('^(%d+)%.(%d+)%.(%d+)%.%s+(%d+):(%d+):(%d+)')
  if not y then return nil end
  return ((((tonumber(y) * 12 + tonumber(mo)) * 31 + tonumber(d)) * 24 + tonumber(h)) * 60 + tonumber(mi)) * 60 + tonumber(se)
end
D.secs = secs

-- 0.4.3 (D51): a run scored on this PC while following the car (spectator / judge) next to the same run
-- as the pilot's own PC measured it (arrived within 20 s): the difference by part (Line / Angle / Style)
-- and in the faults – so a judge sees at once where the two measurements differ.
function D.pairRuns(d)
  local pilots = {}
  for _, r in ipairs(d.runs) do if r.source == 'pilot' then pilots[#pilots + 1] = r end end
  local used = {}
  for _, r in ipairs(d.runs) do
    if r.source == 'local' and r.spectated then
      local ts, best, bd = secs(r.time), nil, 21
      if ts then
        for _, q in ipairs(pilots) do
          local tq = secs(q.time)
          if tq and not used[q] and math.abs(tq - ts) < bd then best, bd = q, math.abs(tq - ts) end
        end
      end
      if best then
        used[best] = true
        r.pair = best
        best.here = r
        r.diff = {
          final = (r.zero and 0 or num(r.final)) - (best.zero and 0 or num(best.final)),
          line = num(r.line) - num(best.line), angle = num(r.angle) - num(best.angle), style = num(r.style) - num(best.style),
          oneWheel = num(r.oneWheel) - num(best.oneWheel), twoWheel = num(r.twoWheel) - num(best.twoWheel),
          zero = (r.zero == true) ~= (best.zero == true),
        }
      end
    end
  end
end

-- All drivers with their runs for the current layout (or all layouts), ranked.
-- opts (0.4.0, the Verseny tab): { layout = name, allLayouts = bool } instead of the tab's own filters.
function D.collect(app, opts)
  local layoutName = app.layout and app.layout.name
  local allLayouts = allLayouts
  if opts then
    allLayouts = opts.allLayouts == true
    if opts.layout and opts.layout ~= '' then layoutName = opts.layout end
  end
  local map, list = {}, {}
  local function get(name, carIndex)
    local k = tostring(name or '?')
    if k == '' then k = '?' end
    local d = map[k]
    if not d then
      d = { name = k, carIndex = nil, runs = {}, connected = false }
      map[k] = d
      list[#list + 1] = d
    end
    if carIndex and carIndex >= 0 then d.carIndex = carIndex end
    return d
  end
  -- everyone on the server now (also those without a run yet)
  local okS, sim = pcall(ac.getSim)
  local n = okS and sim and sim.carsCount or 1
  for i = 0, n - 1 do
    local okC, car = pcall(ac.getCar, i)
    if okC and car and car.isConnected ~= false and car.isAIControlled ~= true then
      local okN, name = pcall(ac.getDriverName, i)
      if okN and name and name ~= '' then get(name, i).connected = true end
    end
  end
  -- results sent by the pilots' programs
  for _, e in ipairs(app.netsync and app.netsync.runs or {}) do
    if allLayouts or e.layout == '' or e.layout == layoutName then
      local d = get(e.driver, e.carIndex)
      d.runs[#d.runs + 1] = {
        source = 'pilot', driver = e.driver, runId = e.runId, time = e.time, final = e.final, zero = e.zero, zeroReason = e.zeroReason,
        line = e.line, angle = e.angle, style = e.style, layout = e.layout, avgSpeed = e.avgSpeed, duration = e.duration,
        oneWheel = e.oneWheel, twoWheel = e.twoWheel, corrections = e.corrections, wallSaves = e.wallSaves, overRot = e.overRot,
        appVersion = e.appVersion,
      }
    end
  end
  -- runs scored on this PC (own or followed car); free recordings and aborted runs are not results.
  -- Your own run may also come back from the server as a „pilot” result: listed once.
  local ownSent = {}
  for _, e in ipairs(app.netsync and app.netsync.runs or {}) do
    if e.carIndex == 0 then ownSent[string.format('%s|%.3f|%s', tostring(e.driver), num(e.final), tostring(e.zero == true))] = true end
  end
  for _, e in ipairs(Runs.entries() or {}) do
    local dup = not e.spectated and ownSent[string.format('%s|%.3f|%s', tostring(e.driver), num(e.final), tostring(e.zero == true))]
    if e.tag == nil and e.final ~= nil and not dup and (allLayouts or e.layout == layoutName) then
      local d = get(e.driver, e.carIndex)
      d.runs[#d.runs + 1] = {
        source = 'local', file = e.file, driver = e.driver, time = e.time, final = e.final, zero = e.zero, zeroReason = e.zeroReason,
        line = e.line, angle = e.angle, style = e.style, layout = e.layout, spectated = e.spectated,
        oneWheel = e.oneWheel, twoWheel = e.twoWheel, corrections = e.corrections, wallSaves = e.wallSaves, overRot = e.overRot,
      }
    end
  end
  for _, d in ipairs(list) do
    table.sort(d.runs, function(a, b) return tostring(a.time or '') > tostring(b.time or '') end)
    D.pairRuns(d)
    local pilot = {}
    for _, r in ipairs(d.runs) do if r.source == 'pilot' then pilot[#pilot + 1] = r end end
    -- the ranking uses the pilot's own results when there are any, else the ones scored here
    local ranked = #pilot > 0 and pilot or d.runs
    d.rankSource = #pilot > 0 and 'pilot' or (#d.runs > 0 and 'local' or nil)
    local scored = {}
    for _, r in ipairs(ranked) do
      r.effective = finalOf(app, r)
      scored[#scored + 1] = r
    end
    table.sort(scored, function(a, b)
      if a.effective ~= b.effective then return a.effective > b.effective end
      if num(a.line) ~= num(b.line) then return num(a.line) > num(b.line) end
      if num(a.angle) ~= num(b.angle) then return num(a.angle) > num(b.angle) end
      return num(a.style) > num(b.style)
    end)
    d.best, d.second = scored[1], scored[2]
    d.count = #ranked
    d.zeros = 0
    for _, r in ipairs(ranked) do if r.zero then d.zeros = d.zeros + 1 end end
    d.last = ranked[1]
  end
  local function key(r, field) if not r then return -1 end if field == 'final' then return r.effective or 0 end return num(r[field]) end
  table.sort(list, function(a, b)
    if (a.best ~= nil) ~= (b.best ~= nil) then return a.best ~= nil end
    for _, part in ipairs({ { 'best', 'final' }, { 'second', 'final' }, { 'best', 'line' }, { 'best', 'angle' }, { 'best', 'style' },
      { 'second', 'line' }, { 'second', 'angle' }, { 'second', 'style' } }) do
      local x, y = key(a[part[1]], part[2]), key(b[part[1]], part[2])
      if x ~= y then return x > y end
    end
    return a.name:lower() < b.name:lower()
  end)
  return list
end

local function scoreStr(app, r)
  if not r then return '–' end
  if r.zero then return 'NULLÁS' end
  local v, ded = finalOf(app, r)
  if ded and ded > 0 then return string.format('%s (−%s)', U.t1(v), U.t1(ded)) end
  return U.t1(v)
end

local function faults(r)
  return string.format('1k %d · 2k %d · korr. %d · fal %d · túld. %d', num(r.oneWheel), num(r.twoWheel), num(r.corrections), num(r.wallSaves), num(r.overRot))
end

local function copyTable(app, list)
  local lines = { 'Hely\tPilóta\tLegjobb\t2. legjobb\tFutás\tNullás\tLine\tAngle\tStílus\tForrás' }
  local place = 0
  for _, d in ipairs(list) do
    if d.best then
      place = place + 1
      lines[#lines + 1] = table.concat({ tostring(place), d.name, scoreStr(app, d.best), scoreStr(app, d.second), tostring(d.count), tostring(d.zeros),
        U.t1(d.best.line), U.t1(d.best.angle), U.t1(d.best.style), d.rankSource == 'pilot' and 'pilóta gépe' or 'ez a gép' }, '\t')
    end
  end
  local text = table.concat(lines, '\n')
  if callable(ac.setClipboardText) then pcall(ac.setClipboardText, text) end
  if app.status then app.status(string.format('Rangsor a vágólapon (%d pilóta).', place), U.col.green) end
end

-- Roles (0.3.15): who is a judge / broadcaster, and buttons for the server admin -----------------------
local roleNames = { judge = 'Bíró', streamer = 'Közvetítő', admin = 'Szerveradmin' }

local function steamOf(app, d)
  if d.carIndex == 0 then return platform.steamID() end
  local N = app.netsync
  local p = N and N.peer and d.carIndex and N.peer(d.carIndex)
  return p and p.steamId or nil
end

local function roleOf(app, d)
  if d.carIndex == 0 then return platform.serverRole() end
  local id = steamOf(app, d)
  return id and app.roles and app.roles.roleOf(id) or nil
end

local function roleButtons(app, d)
  local R = app.roles
  if not (R and R.canAssign() and d.connected and d.carIndex ~= nil) then return end
  local id = steamOf(app, d)
  ui.sameLine(890)
  if not id then
    U.text('nem jelzett', 12, U.col.dim)
    U.tip('Ettől a géptől még nem jött Steam ID: a program nem fut nála (vagy épp most lépett be – pár másodperc). Szerepet csak annak lehet adni, akinél fut a program.')
    return
  end
  local cur = R.roleOf(id) or 'pilot'
  for _, r in ipairs({ { 'pilot', 'Pilóta' }, { 'judge', 'Bíró' }, { 'streamer', 'Közvetítő' } }) do
    local active = cur == r[1]
    if U.button((active and '● ' or '') .. r[2] .. '##role_' .. r[1] .. '_' .. d.name, 0, active,
      r[1] == 'pilot' and 'Pilóta: csak akkor látja a pontokat, ha a szerver engedi (pilotScores = 1).'
      or (r[1] == 'judge' and 'Bíró: látja a pontokat és a Versenyzők fület, minden CHT szerveren, a következő belépéseknél is. A változás pár másodperc alatt megérkezik a gépére.'
      or 'Közvetítő gép: látja a pontokat (a közvetítői HUD-hoz), minden CHT szerveren, a következő belépéseknél is.')) then
      R.assign(d.carIndex, r[1], function(ok, err)
        if app.status then
          if ok then app.status(string.format('%s: %s – elmentve, a gépére is megy.', d.name, r[2]), U.col.green)
          else app.status('A szerep nem ment el: ' .. tostring(err), U.col.orange) end
        end
      end)
    end
    ui.sameLine(0, 4)
  end
  ui.dummy(vec2(0, 0))
end

local function driverRuns(app, d)
  if #d.runs == 0 then
    U.text('Még nincs futása ezen a pályaterven.', 12, U.col.dim)
    return
  end
  -- 0.5.0: one result for everyone – a run scored here that the pilot's own PC also sent is shown once, as
  -- the official (pilot's PC) row; this PC's own measurement is in that row's Δ / tooltip
  local shownRuns = {}
  for _, r in ipairs(d.runs) do if not (r.source == 'local' and r.pair) then shownRuns[#shownRuns + 1] = r end end
  for i, r in ipairs(shownRuns) do
    if i > 40 then U.text(string.format('… és még %d', #shownRuns - 40), 12, U.col.dim) break end
    local id = d.name .. '_' .. i
    ui.textColored(string.format('%-19s', tostring(r.time or '')), U.col.dim)
    ui.sameLine(160)
    if r.source == 'pilot' then ui.textColored('pilóta gépe', U.col.green) else ui.textColored(r.spectated and 'ez a gép (néző)' or 'ez a gép', U.col.purple) end
    U.tip(r.source == 'pilot' and 'A pilóta saját programja számolta és küldte el (minden képkockával mérve) – a rangsor ezt használja.'
      or 'Ezen a gépen számolva (saját vezetés, vagy a kamerával követett autó). Távoli autónál kevesebb az adat, ezért tájékoztató.')
    ui.sameLine(280)
    ui.textColored(scoreStr(app, r), r.zero and U.col.red or U.col.green)
    if r.zero then U.tip('Nullás kör: ' .. tostring(r.zeroReason or '')) end
    ui.sameLine(390)
    U.text(r.zero and tostring(r.zeroReason or '') or string.format('Line %s · Angle %s · Stílus %s', U.t1(r.line), U.t1(r.angle), U.t1(r.style)), 12, U.col.dim)
    ui.sameLine(640)
    U.text(faults(r), 12, U.col.dim)
    local here = r.here
    if here and here.diff then
      local df = here.diff
      local big = math.abs(df.final) >= 1 or df.zero
      ui.sameLine(760)
      U.text(df.zero and 'Δ nullás csak az egyiken' or string.format('Δ %+.2f', df.final), 12, big and U.col.orange or U.col.dim, big)
      if ui.itemHovered() then
        local lines = { string.format('Ezen a gépen mérve (a kamerával követve): %s', here.zero and 'NULLÁS' or U.t1(num(here.final))),
          string.format('Eltérés ezen a gépen: Line %+.2f · Angle %+.2f · Stílus %+.2f', df.line, df.angle, df.style) }
        if df.oneWheel ~= 0 or df.twoWheel ~= 0 then lines[#lines + 1] = string.format('Pályaelhagyás: egykerekes %+d, kétkerekes %+d', df.oneWheel, df.twoWheel) end
        lines[#lines + 1] = 'Mindenki ugyanazt az eredményt kapja: a hivatalos a pilóta gépéé (a rangsor, a HUD és a közvetítés is azt mutatja). Távoli autónál a kerekek helye és a felület becsült, ezért kis eltérés várható; nagyobbnál a futás felvétele a táblázatban van.'
        ui.setTooltip(table.concat(lines, '\n'))
      end
    end
    -- the judge's deduction (A16), also for the results sent by the pilots
    local key = deductionKey(r)
    local ded = app.getDeduction and app.getDeduction(key) or {}
    ui.sameLine(900)
    local v, ch = U.numberBox('dd_' .. id, num(ded.amount), 0, 100, '%.1f', 56, 'Bírói levonás pontban erre a futásra (0–100).', 0, 100)
    if ch and app.setDeduction then app.setDeduction(key, v, ded.note) end
    local file = (r.source == 'local' and r.file) or (here and here.file)
    if file then
      ui.sameLine()
      if U.button('Megnyitás##do_' .. id, 90, false, 'A futás részletei az Eredmény fülön (zónák, pályatérkép, stílus – ezen a gépen mérve).') then app.openRun(file, false) end
    end
  end
end

-- TOP 5 (0.4.2, D40): from the shared data sheet, so it is there after a server restart too ------------
local function topPanel(app, list)
  local layoutName = (not allLayouts) and app.layout and app.layout.name or ''
  if topOpen then Top.fetch(layoutName) end
  local title = string.format('%s TOP %d – %s##drvTop', topOpen and '▾' or '▸', Top.n, layoutName ~= '' and layoutName or 'minden pályaterv')
  if U.button(title, 0, false, 'A pálya legjobb pilótái a közös adattáblázatból: a szerver újraindítása után is megvan. Kattintás: kinyit / becsuk.') then
    topOpen = not topOpen
  end
  if not topOpen then return end
  for _, pr in ipairs(Top.periods) do
    ui.sameLine(0, 6)
    if U.button((Top.days == pr[1] and '● ' or '') .. pr[2] .. '##drvTopP' .. pr[1], 0, false,
      pr[1] == 0 and 'Az összes eddigi futásból.' or (pr[1] == 1 and 'Csak a mai futásokból.' or string.format('Az utolsó %d nap futásaiból.', pr[1]))) then
      Top.setDays(pr[1])
    end
  end
  -- F34: only one car
  if #(Top.cars or {}) > 1 then
    ui.sameLine(0, 12)
    if U.button(((Top.car or '') == '' and '● ' or '') .. 'Minden autó##drvTopCarAll', 0, false, 'Minden autó futása.') then Top.setCar('') end
    for i, c in ipairs(Top.cars) do
      if i > 8 then break end
      ui.sameLine(0, 4)
      if U.button((Top.car == c and '● ' or '') .. c .. '##drvTopCar' .. i, 0, false, 'Csak ' .. c .. ' futásai.') then Top.setCar(c) end
    end
  end
  ui.sameLine(0, 12)
  if U.button('Frissítés##drvTopR', 0, Top.state == 'loading', 'Újra lekéri a listát (magától percenként frissül, amíg ez a fül nyitva van).') then Top.fetch(layoutName, true) end
  ui.sameLine(0, 6)
  if U.button('Másolás##drvTopC', 0, not (Top.list and #Top.list > 0), 'A TOP lista a vágólapra kerül (Discordra, Facebookra).') then
    if callable(ac.setClipboardText) then pcall(ac.setClipboardText, Top.text(layoutName)) end
    if app.status then app.status('A TOP lista a vágólapon.', U.col.green) end
  end
  U.text('Pilótánként a legjobb futás a közös adattáblázatból – a pilóta saját gépének eredménye, szerveren, nullás és bírói levonás nélkül. A szerver újraindítása után is megmarad.', 12, U.col.dim)
  local connected = {}
  for _, d in ipairs(list or {}) do if d.connected then connected[d.name] = true end end
  if Top.list and #Top.list > 0 then
    for i, e in ipairs(Top.list) do
      ui.offsetCursorX(8)
      U.text(string.format('%d.', i), 14, i == 1 and U.col.orange or U.col.text, true)
      ui.sameLine(40)
      ui.text(e.name)
      if connected[e.name] then ui.sameLine(); ui.textColored('●', U.col.green); U.tip('Most fent van a szerveren.') end
      ui.sameLine(250)
      ui.textColored(U.t1(e.final), U.col.green)
      ui.sameLine(310)
      U.text(string.format('Line %s · Angle %s · Stílus %s', U.t1(e.line), U.t1(e.angle), U.t1(e.style)), 12, U.col.dim)
      ui.sameLine(530)
      U.text(e.time .. (e.car ~= '' and ('  ·  ' .. e.car) or ''), 12, U.col.dim)
      if ui.itemHovered() then
        ui.setTooltip(string.format('%d futás ebben az időszakban%s%s', e.runs, e.version ~= '' and (' · program ' .. e.version) or '',
          (layoutName == '' and e.layout ~= '') and (' · ' .. e.layout) or ''))
      end
    end
    U.text(string.format('%d pilóta, %d értékelhető futás (%s)%s', Top.drivers or 0, Top.runs or 0, Top.periodName(Top.days),
      Top.state == 'loading' and ' · frissítés…' or ''), 11, U.col.dim)
  elseif Top.state == 'loading' or Top.state == 'idle' then
    U.text('Betöltés…', 12, U.col.dim)
  elseif Top.state == 'error' then
    U.text('Nem sikerült lekérni: ' .. tostring(Top.error), 12, U.col.orange)
  elseif Top.state == 'off' then
    U.text('A közös adattáblázat nem érhető el ezen a gépen.', 12, U.col.dim)
  else
    U.text('Még nincs értékelhető futás ' .. (Top.days == 0 and 'ezen a pályán.' or 'ebben az időszakban.'), 12, U.col.dim)
  end
end

-- F46 / F49 (0.5.1): the pilot card from the shared data sheet (there is no website): runs, the progress on
-- this track (the daily best as a graph), the best per track, podiums, battles and the record against others.
local function progressGraph(days, w, h)
  local p0 = ui.getCursor()
  ui.drawRectFilled(p0, p0 + vec2(w, h), rgbm(1, 1, 1, 0.04), 4)
  local vals = {}
  local lo, hi = math.huge, -math.huge
  for _, d in ipairs(days) do
    local v = tonumber(d.best) or 0
    if v > 0 then vals[#vals + 1] = { v = v, day = tostring(d.day or ''), runs = d.runs or 0 }; lo, hi = math.min(lo, v), math.max(hi, v) end
  end
  if #vals == 0 then ui.dummy(vec2(w, h)) return end
  lo, hi = math.floor(lo / 5) * 5, math.ceil(hi / 5) * 5
  if hi - lo < 10 then lo = math.max(0, hi - 10) end
  local n = #vals
  local function pt(i, v) return p0 + vec2(30 + (n > 1 and (i - 1) / (n - 1) or 0.5) * (w - 44), h - 16 - (v - lo) / math.max(1, hi - lo) * (h - 30)) end
  for i = 2, n do ui.drawLine(pt(i - 1, vals[i - 1].v), pt(i, vals[i].v), U.col.green, 2) end
  for i = 1, n do ui.drawCircleFilled(pt(i, vals[i].v), 3, U.col.green) end
  U.drawText(tostring(hi), 10, p0 + vec2(4, 6), U.col.dim)
  U.drawText(tostring(lo), 10, p0 + vec2(4, h - 26), U.col.dim)
  U.drawText(vals[1].day:sub(6), 10, p0 + vec2(30, h - 14), U.col.dim)
  if n > 1 then U.drawText(vals[n].day:sub(6), 10, p0 + vec2(w - 44, h - 14), U.col.dim) end
  ui.dummy(vec2(w, h + 2))
  if ui.itemHovered() then
    local lines = {}
    for i = math.max(1, n - 12), n do lines[#lines + 1] = string.format('%s: %s (%d futás)', vals[i].day, U.t1(vals[i].v), vals[i].runs) end
    ui.setTooltip(table.concat(lines, '\n'))
  end
end

function D.pilotCard(app, name)
  local e = History.pilot(name)
  U.text('Pilóta-lap (közös adattáblázat, minden pálya és verseny):', 12, U.col.dim, true)
  ui.sameLine(0, 8)
  if U.button('Frissítés##pc_' .. name, 0, e.state == 'loading', 'Újra lekéri a pilóta adatait (magától 2 percenként).') then e = History.pilot(name, true) end
  local d = e.data
  if not d then
    if e.state == 'loading' then U.text('betöltés…', 12, U.col.dim)
    elseif e.state == 'off' then U.text('A közös adattáblázat nem érhető el ezen a gépen.', 12, U.col.dim)
    else U.text('Nem sikerült lekérni: ' .. tostring(e.error), 12, U.col.orange) end
    return
  end
  local podium = {}
  for _, p in ipairs(d.podiums or {}) do podium[p.place] = (podium[p.place] or 0) + 1 end
  local pod = {}
  for pl = 1, 3 do if podium[pl] then pod[#pod + 1] = string.format('%d.×%d', pl, podium[pl]) end end
  U.text(string.format('%d futás · %d nullás · csaták: %d győzelem, %d vereség%s', d.runs or 0, d.zeros or 0, d.wins or 0, d.losses or 0,
    #pod > 0 and (' · dobogó: ' .. table.concat(pod, ', ')) or ''), 13, U.col.text)
  -- F46: the progress on this track (or the one with the most runs)
  local okT, track = pcall(ac.getTrackFullID, '/')
  local layoutName = app.layout and app.layout.name or ''
  local days, t = History.progress(d, okT and track or '', layoutName)
  if not t then days, t = History.progress(d, okT and track or '') end
  if not t and d.tracks and d.tracks[1] then t = d.tracks[1]; days = t.days or {} end
  if t then
    local diff = History.trend(days)
    U.text(string.format('Fejlődés – %s%s: napi legjobb%s', tostring(t.name or t.track), (t.layout or '') ~= '' and (' · ' .. t.layout) or '',
      diff and string.format(' (%s%s pont az első naphoz képest)', diff >= 0 and '+' or '', U.t1(diff)) or ''), 12, diff and diff > 0 and U.col.green or U.col.dim)
    progressGraph(days, math.min(520, math.max(260, ui.availableSpaceX() - 20)), 90)
  end
  for i, tr in ipairs(d.tracks or {}) do
    if i > 5 then break end
    if tr.best then
      U.text(string.format('%s%s: %s', tostring(tr.name or tr.track), (tr.layout or '') ~= '' and (' · ' .. tr.layout) or '', U.t1(tr.best.final)), 12, U.col.text)
      ui.sameLine(0, 8)
      U.text(string.format('%s · %d futás', tostring(tr.best.car or ''), tr.runs or 0), 12, U.col.dim)
    end
  end
  -- F49: against whom
  if d.h2h and #d.h2h > 0 then
    local parts = {}
    for i, o in ipairs(d.h2h) do
      if i > 8 then break end
      parts[#parts + 1] = string.format('%s %d–%d', tostring(o.name), o.w or 0, o.l or 0)
    end
    U.wrapped('Egymás ellen: ' .. table.concat(parts, ' · '), 12, U.col.yellow)
  end
  for i, b in ipairs(d.battles or {}) do
    if i > 4 then break end
    U.text(string.format('%s · %s · %s: %s ellen – %s%s', tostring(b.date or ''), tostring(b.event or ''), tostring(b.round or ''), tostring(b.opp or ''),
      b.won and 'nyert' or 'kikapott', b.omt and ' (OMT)' or ''), 11, b.won and U.col.green or U.col.dim)
  end
end

function D.drawTab(app)
  if not platform.canSeeScores() then
    U.wrapped('A pontokat ezen a szerveren csak a bírók és a közvetítő látják.', 13, U.col.dim)
    return
  end
  local list = D.collect(app)
  local withRuns = 0
  for _, d in ipairs(list) do if d.best then withRuns = withRuns + 1 end end
  U.sectionTitle('Versenyzők – ' .. tostring(app.layout and app.layout.name or ''), string.format('%d pilóta, %d futással', #list, withRuns))
  U.text('Pilótánként az összes futás és pont. A rangsor: legjobb futás, aztán a második legjobb, aztán a legjobb Line / Angle / Stílus pontja (C13). A bírói levonás már le van vonva.', 12, U.col.dim)
  if ui.checkbox('Minden pályaterv##drvAll', allLayouts) then allLayouts = not allLayouts end
  ui.sameLine(0, 16)
  if ui.checkbox('Csak akik most fent vannak##drvConn', onlyConnected) then onlyConnected = not onlyConnected end
  ui.sameLine(0, 16)
  if U.button('Másolás táblázatként##drvCopy', 0, withRuns == 0, 'A rangsor a vágólapra kerül (tabulátorral elválasztva): beilleszthető táblázatba, Challonge-ba, Discordra.') then copyTable(app, list) end
  filter = U.searchBox('drvFlt', 'Keresés: pilóta neve…', filter, 260)
  -- 0.5.2: back from following someone (also when the camera got stuck)
  if app.camera and (app.watchedCar or 0) ~= 0 then
    ui.sameLine(0, 12)
    if U.button('Kamera: vissza a saját autómhoz##drvOwn', 0, false, 'A kamera vissza a saját autódra (Ctrl+Shift+V).') then app.camera.own() end
  end
  if app.roles and app.roles.canAssign() then
    U.wrapped('Szerveradminként itt jelölheted ki a bírókat és a közvetítő gépet (Pilóta / Bíró / Közvetítő): a program a Steam ID-t magától kezeli, és a választás minden CHT szerveren, a későbbi belépéseknél is megmarad. Szerepek: ' .. app.roles.stateText() .. '.', 12, U.col.dim)
  end
  ui.separator()
  topPanel(app, list)
  local judged = app.watchedCar
  local live = app.judge and app.judge.state ~= 'idle'
  ui.separator()
  ui.childWindow('##drivers', vec2(ui.availableSpaceX(), ui.availableSpaceY()), false, ui.WindowFlags.None, function()
    local place = 0
    for _, d in ipairs(list) do
      if d.best then place = place + 1 end
      local show = (not onlyConnected or d.connected) and (filter == '' or d.name:lower():find(filter:lower(), 1, true))
      if show then
        local open = openDriver[d.name] == true
        local label = string.format('%s %s##drv_%s', open and '▾' or '▸', d.best and (tostring(place) .. '.') or '–', d.name)
        if U.button(label, 46, false, 'Futások megnyitása / bezárása') then openDriver[d.name] = not open end
        ui.sameLine(56)
        ui.text(d.name)
        if d.connected then ui.sameLine(); ui.textColored('●', U.col.green); U.tip('Most fent van a szerveren.') end
        local role = roleOf(app, d)
        if role then ui.sameLine(); U.pill(roleNames[role] or role, role == 'judge' and U.col.purple or U.col.cyan) end
        -- 0.5.0 (F02): another layout (or another version of it) on that PC → other points
        local N = app.netsync
        local mm = d.carIndex and d.carIndex ~= 0 and N and N.layoutMismatch and N.layoutMismatch(d.carIndex)
        if mm then
          ui.sameLine(); U.pill('más pályaterv', U.col.orange)
          U.tip(string.format('Ennél a pilótánál „%s” pályaterv van betöltve (vagy annak más változata), itt „%s”. Más zónákkal más pont jön ki: nála Pálya fül → a jó pályaterv betöltése, vagy „Frissítés a szerverről”.', mm.name ~= '' and mm.name or '?', tostring(mm.own)))
        end
        local peer = d.carIndex and d.carIndex ~= 0 and N and N.peer and N.peer(d.carIndex)
        if peer and peer.appVersion ~= '' and platform.versionLess(peer.appVersion, app.version) then
          ui.sameLine(); U.pill('régi program ' .. peer.appVersion, U.col.orange)
          U.tip('Nála régebbi program fut (valószínűleg a telepített app): frissítse a mappát, vagy nevezze át, és a szerverről kapott változat fut.')
        end
        if judged ~= nil and d.carIndex == judged then
          ui.sameLine()
          ui.textColored(live and ' ▶ most fut (ezt pontozza ez a gép)' or ' ◉ ezt követi a kamera', U.col.purple)
        end
        ui.sameLine(330)
        U.text('Legjobb', 12, U.col.dim)
        ui.sameLine(390)
        ui.textColored(scoreStr(app, d.best), d.best and (d.best.zero and U.col.red or U.col.green) or U.col.dim)
        ui.sameLine(500)
        U.text('2.', 12, U.col.dim)
        ui.sameLine(520)
        ui.textColored(scoreStr(app, d.second), U.col.dim)
        ui.sameLine(620)
        U.text(string.format('%d futás · %d nullás', d.count, d.zeros), 12, U.col.dim)
        if d.rankSource == 'local' then ui.sameLine(); U.text('(ez a gép)', 12, U.col.purple); U.tip('Ettől a pilótától nem jött eredmény a saját gépéről, ezért az itt számoltak szerint áll a rangsorban.') end
        if d.carIndex ~= nil and d.connected and callable(ac.focusCar) then
          ui.sameLine(800)
          if U.button('Követés##fc_' .. d.name, 80, false, 'A kamera erre az autóra vált (nézőként / bíróként): a program ezt az autót pontozza és mutatja a HUD-on.') then
            if app.camera then app.camera.focus(d.carIndex) else pcall(ac.focusCar, d.carIndex) end
          end
        end
        roleButtons(app, d)
        if open then
          ui.offsetCursorX(20)
          ui.beginGroup()
          driverRuns(app, d)
          ui.offsetCursorY(4)
          D.pilotCard(app, d.name)
          ui.endGroup()
          ui.offsetCursorY(6)
        end
      end
    end
    if #list == 0 then U.text('Nincs pilóta a szerveren, és még nem érkezett futás.', 12, U.col.dim) end
  end)
end

return D
