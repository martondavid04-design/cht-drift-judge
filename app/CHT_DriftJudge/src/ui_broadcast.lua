-- CHT Drift Judge – broadcaster HUD (B03, B04, 0.4.0): a full-screen overlay for the stream (Streamlabs,
-- designed for 1920×1080, scaled to the screen).
--   tandem battle: pairing bar (round, seeds, who leads), the two cars side by side (angle, speed, RPM,
--                  gear, pedals, drive indicator), proximity meter, contact flag, the winner when decided;
--   qualifying / solo: the followed car's data, its last result, the qualifying table;
--   0.4.1: the whole bracket (Top 32 … final, the winners in green, the current battle marked) and the
--   qualifying standings in big – the race director chooses (Verseny tab → Közvetítői kép), or the
--   broadcaster's own setting; Automatikus = the bracket 10 s after a decision, until the next battle.
-- Online: Beállítások → Közvetítői HUD (or the Verseny tab); installed app: the „CHT Közvetítő HUD”
-- window (it draws over the whole screen wherever the window is).

local U = require('src/ui_common')
local geom = require('src/geom')
local Live = require('src/ui_live')
local bracket = require('src/bracket')
local telemetry = require('src/telemetry')
local Top = require('src/top')
local History = require('src/history')

local B = {}

local panelBg = rgbm(0.03, 0.035, 0.05, 0.82)
local panelLine = rgbm(1, 1, 1, 0.14)
local leadCol = rgbm(0.3, 0.85, 1.0, 1)
local chaseCol = rgbm(0.75, 0.5, 1.0, 1)

local function car(i)
  if i == nil then return nil end
  local ok, c = pcall(ac.getCar, i)
  if ok and c and c.isConnected ~= false then return c end
  return nil
end

local function nameOf(i)
  local ok, n = pcall(ac.getDriverName, i)
  return ok and n and tostring(n) or '?'
end

-- (0.4.2: remote cars' angle from their positions – the network velocity shows ~12° too much)
local velState = {}
local function angleOf(c, cfg)
  if not c or (c.speedKmh or 0) < (cfg and cfg.minSpeed or 15) then return 0, 0 end
  if not c.localVelocity then return 0, 0 end
  local st = velState[c.index or 0]
  if not st then st = {}; velState[c.index or 0] = st end
  local okT, simT = pcall(function() return ac.getSim().time end)
  local t = (okT and type(simT) == 'number') and simT / 1000 or os.clock()
  local x, z = telemetry.localVelocity(c, t, st)
  return geom.driftAngle(x or 0, z or 0)
end

-- Panel helpers (o = origin of the 1920×1080 canvas on this window, k = scale)
local function rect(o, k, x, y, w, h, col, r)
  ui.drawRectFilled(o + vec2(x * k, y * k), o + vec2((x + w) * k, (y + h) * k), col or panelBg, (r or 8) * k)
end
local function frame(o, k, x, y, w, h, col)
  ui.drawRect(o + vec2(x * k, y * k), o + vec2((x + w) * k, (y + h) * k), col or panelLine, 8 * k, nil, 1.5)
end
local function text(o, k, s, size, x, y, col, bold)
  U.drawText(tostring(s), size * k, o + vec2(x * k, y * k), col or U.col.text, bold)
end
local function textC(o, k, s, size, cx, y, col, bold)
  local m = U.measure(tostring(s), size * k, bold)
  U.drawText(tostring(s), size * k, o + vec2(cx * k - m.x / 2, y * k), col or U.col.text, bold)
end
local function textR(o, k, s, size, rx, y, col, bold)
  local m = U.measure(tostring(s), size * k, bold)
  U.drawText(tostring(s), size * k, o + vec2(rx * k - m.x, y * k), col or U.col.text, bold)
end
local function hbar(o, k, x, y, w, h, f, col)
  rect(o, k, x, y, w, h, rgbm(1, 1, 1, 0.08), h / 2)
  f = geom.clamp(f or 0, 0, 1)
  if f > 0 then rect(o, k, x, y, w * f, h, col, h / 2) end
end

local gearNames = { [-1] = 'R', [0] = 'N' }

-- One car: name, role badge, angle gauge, speed, gear / RPM, pedals, drive indicator.
local function carPanel(app, o, k, x, y, idx, role)
  local c = car(idx)
  local w, h = 330, 470
  rect(o, k, x, y, w, h)
  local rc = role == 'LEAD' and leadCol or (role == 'CHASE' and chaseCol or U.col.accent)
  frame(o, k, x, y, w, h, rc)
  text(o, k, idx and nameOf(idx) or '–', 26, x + 16, y + 12, U.col.text, true)
  if role then
    local m = U.measure(role, 16 * k, true)
    rect(o, k, x + w - 16 - m.x / k - 16, y + 16, m.x / k + 16, 26, rc, 6)
    text(o, k, role, 16, x + w - 16 - m.x / k - 8, y + 19, rgbm(0, 0, 0, 1), true)
  end
  if not c then
    text(o, k, 'nincs a szerveren', 16, x + 16, y + 60, U.col.dim)
    return
  end
  local cfg = app.cfg
  local a, dir = angleOf(c, cfg)
  -- gauge (uses the layout cursor: put it where the panel is)
  local gsize = 240
  ui.setCursorX(o.x + (x + (w - gsize) / 2) * k)
  ui.setCursorY(o.y + (y + 52) * k)
  Live.angleGauge(a, dir, gsize * k, cfg, app.settings.ui.hudFlipDir == true)
  local yy = y + 52 + gsize * 0.86 + 4
  text(o, k, string.format('%.0f', c.speedKmh or 0), 44, x + 16, yy, U.col.text, true)
  text(o, k, 'km/h', 16, x + 110, yy + 22, U.col.dim)
  local g = c.gear or 0
  textR(o, k, gearNames[g] or tostring(g), 44, x + w - 16, yy, U.col.yellow, true)
  yy = yy + 58
  local lim = (c.rpmLimiter and c.rpmLimiter > 0) and c.rpmLimiter or 8000
  local f = (c.rpm or 0) / lim
  hbar(o, k, x + 16, yy, w - 32, 10, f, f > 0.95 and U.col.red or U.col.purple)
  textR(o, k, string.format('%.0f rpm', c.rpm or 0), 13, x + w - 16, yy + 12, U.col.dim)
  yy = yy + 30
  local pressed = Live.clutchPressed(c)
  local bars = { { 'GÁZ', c.gas, U.col.green }, { 'FÉK', c.brake, U.col.red }, { 'KÉZIFÉK', c.handbrake, U.col.orange }, { 'KUPLUNG', pressed, U.col.yellow } }
  for i, bdef in ipairs(bars) do
    local by = yy + (i - 1) * 20
    text(o, k, bdef[1], 12, x + 16, by - 2, U.col.dim, true)
    hbar(o, k, x + 100, by, w - 116, 10, bdef[2], bdef[3])
  end
  yy = yy + 4 * 20 + 2
  local engaged = (c.gear or 0) ~= 0 and pressed < 0.5 and (c.gas or 0) > 0.05
  text(o, k, 'HAJTÁS', 12, x + 16, yy, U.col.dim, true)
  text(o, k, engaged and 'VAN' or 'NINCS', 15, x + 100, yy - 2, engaged and U.col.green or U.col.orange, true)
end

-- Proximity meter (0–8 m: green up to 3 m, yellow 3–4 m, orange above – A14 / A17).
local function proximity(o, k, d, contacts, pass, source)
  local x, y, w, h = 660, 960, 600, 92
  rect(o, k, x, y, w, h)
  textC(o, k, 'KÖZELSÉG', 13, x + w / 2, y + 8, U.col.dim, true)
  -- F19: measured on the chase's own PC (exact) – else on this PC
  if source == 'chase' then textR(o, k, 'a chase gépéről', 11, x + w - 12, y + 8, U.col.dim) end
  local col = d == nil and U.col.dim or (d <= 3 and U.col.green or (d <= 4 and U.col.yellow or U.col.orange))
  textC(o, k, d and string.format('%.1f m', d) or '–', 30, x + w / 2, y + 24, col, true)
  local bx, by, bw, bh = x + 20, y + 66, w - 40, 10
  rect(o, k, bx, by, bw * 3 / 8, bh, rgbm(0.35, 0.88, 0.55, 0.35), 3)
  rect(o, k, bx + bw * 3 / 8, by, bw / 8, bh, rgbm(1, 0.86, 0.3, 0.35), 3)
  rect(o, k, bx + bw * 4 / 8, by, bw / 2, bh, rgbm(1, 0.62, 0.22, 0.25), 3)
  if d then
    local px = bx + bw * geom.clamp(d / 8, 0, 1)
    ui.drawLine(o + vec2(px * k, (by - 4) * k), o + vec2(px * k, (by + bh + 4) * k), rgbm(1, 1, 1, 1), 3 * k)
  end
  if contacts and contacts > 0 then textR(o, k, 'KONTAKTUS', 18, x + w - 16, y + 30, U.col.red, true) end
  if pass then text(o, k, 'ELŐZÉS', 18, x + 16, y + 30, U.col.orange, true) end
end

-- Current battle as this PC knows it: { b (battle or nil), names, cars, leadSide, phase, run, pair, winner }
local function battleState(app)
  local E = app.event
  if not E or not E.ev then return nil end
  if E.isDirector() then
    local b, cur = E.current()
    if not b then return nil end
    return { b = b, a = b.a, bName = b.b, carA = E.carOf(b.a), carB = E.carOf(b.b), leadSide = cur and cur.leadSide or E.nextLead(b),
      phase = cur and cur.state or 'idle', run = cur and cur.run or 0, pair = E.pairOf(b), winner = b.winner,
      round = E.ev.bracket.rounds[b.round] and E.ev.bracket.rounds[b.round].name }
  end
  local lv = E.live
  if not lv or lv.battle == '' or lv.eventId ~= E.ev.id then return nil end
  local b = E.battle(lv.battle)
  return { b = b, a = lv.a ~= '' and lv.a or (b and b.a), bName = lv.b ~= '' and lv.b or (b and b.b), carA = lv.carA, carB = lv.carB,
    leadSide = lv.leadSide, phase = lv.phase, run = lv.run, pair = lv.pair, winner = lv.winner or (b and b.winner),
    round = b and E.ev.bracket and E.ev.bracket.rounds[b.round] and E.ev.bracket.rounds[b.round].name or nil }
end

local function pairingBar(o, k, st)
  local x, y, w, h = 510, 18, 900, 96
  rect(o, k, x, y, w, h)
  frame(o, k, x, y, w, h, U.col.accent)
  textC(o, k, (st.round or 'Csata') .. (st.pair == 2 and ' · ONE MORE TIME' or '') .. (st.run and st.run > 0 and string.format(' · %d. futás', st.run) or ''), 15, x + w / 2, y + 8, U.col.dim, true)
  local b = st.b
  local sa, sb = b and b.seedA, b and b.seedB
  local la = st.leadSide == 'a' and 'LEAD' or (st.leadSide == 'b' and 'CHASE' or nil)
  local lb = st.leadSide == 'b' and 'LEAD' or (st.leadSide == 'a' and 'CHASE' or nil)
  local wa, wb = st.winner == 'a', st.winner == 'b'
  textR(o, k, (sa and ('(' .. sa .. ') ') or '') .. tostring(st.a or '–'), 30, x + w / 2 - 50, y + 34, wa and U.col.green or (st.winner and U.col.dim or U.col.text), true)
  textC(o, k, 'VS', 22, x + w / 2, y + 40, U.col.accent, true)
  text(o, k, tostring(st.bName or '–') .. (sb and (' (' .. sb .. ')') or ''), 30, x + w / 2 + 50, y + 34, wb and U.col.green or (st.winner and U.col.dim or U.col.text), true)
  if la then textR(o, k, la, 13, x + w / 2 - 50, y + 72, la == 'LEAD' and leadCol or chaseCol, true) end
  if lb then text(o, k, lb, 13, x + w / 2 + 50, y + 72, lb == 'LEAD' and leadCol or chaseCol, true) end
end

local function qualiPanel(app, o, k, x, y, maxRows)
  local E = app.event
  local rows = {}
  if E and E.ev then
    for _, e in ipairs(E.qualiTable()) do
      if e.status == 'ok' then rows[#rows + 1] = { place = e.place, name = e.name, best = e.best and (e.best.zero and 0 or e.best.final), zero = e.best and e.best.zero } end
    end
  elseif app.drivers then
    local place = 0
    for _, d in ipairs(app.drivers.collect(app)) do
      if d.best then
        place = place + 1
        rows[#rows + 1] = { place = place, name = d.name, best = d.best.zero and 0 or d.best.effective, zero = d.best.zero }
      end
    end
  end
  local n = math.min(#rows, maxRows or 16)
  local w, h = 420, 56 + n * 30
  rect(o, k, x, y, w, h)
  text(o, k, 'KVALIFIKÁCIÓ', 18, x + 16, y + 12, U.col.accent, true)
  for i = 1, n do
    local r = rows[i]
    local ry = y + 44 + (i - 1) * 30
    if i % 2 == 0 then rect(o, k, x + 6, ry - 3, w - 12, 28, rgbm(1, 1, 1, 0.04), 4) end
    text(o, k, tostring(r.place) .. '.', 17, x + 16, ry, U.col.dim, true)
    text(o, k, r.name, 17, x + 60, ry, U.col.text, i <= 3)
    textR(o, k, r.zero and '0' or U.t1(r.best), 17, x + w - 16, ry, i == 1 and U.col.green or U.col.text, true)
  end
  if n == 0 then text(o, k, 'még nincs futás', 15, x + 16, y + 44, U.col.dim) end
end

-- Last result of a driver (the pilot's own, sent to everyone; else scored here).
local function lastResultOf(app, name)
  for _, e in ipairs(app.netsync and app.netsync.runs or {}) do
    if e.driver == name then return { final = e.final, zero = e.zero, reason = e.zeroReason, line = e.line, angle = e.angle, style = e.style } end
  end
  return nil
end

-- The whole bracket: one column per round (Top 32 … Döntő) and the winner, the current battle marked.
function B.drawBracket(app, o, k)
  local E = app.event
  local ev = E and E.ev
  local br = ev and ev.bracket
  if not br then return false end
  local champ = bracket.champion(br)
  rect(o, k, 40, 18, 1840, 70)
  frame(o, k, 40, 18, 1840, 70, U.col.accent)
  text(o, k, tostring(ev.name or 'Verseny'), 30, 64, 34, U.col.text, true)
  textR(o, k, champ and ('GYŐZTES: ' .. champ) or 'ÁGRAJZ', 26, 1856, 38, champ and U.col.green or U.col.dim, true)
  local cur = nil
  local st = battleState(app)
  if st and st.b then cur = st.b.id end
  local R = #br.rounds
  local cols = R + 1
  local colW = math.min(380, 1840 / cols)
  local left = 40 + (1840 - colW * cols) / 2
  local boxW = colW - 36
  local top, avail = 150, 900
  local n1 = #br.rounds[1].battles
  local boxH = math.max(34, math.min(84, avail / n1 - 10))
  local fs = math.max(12, math.min(20, boxH * 0.34))
  local function slotY(r, i)
    local n = #br.rounds[r].battles
    local h = avail / n
    return top + (i - 1) * h + (h - boxH) / 2
  end
  for r, round in ipairs(br.rounds) do
    local x = left + (r - 1) * colW
    textC(o, k, round.name, 16, x + boxW / 2, top - 30, U.col.dim, true)
    for i, b in ipairs(round.battles) do
      local y = slotY(r, i)
      local isCur = b.id == cur and not b.winner
      rect(o, k, x, y, boxW, boxH, rgbm(0.03, 0.035, 0.05, 0.86), 6)
      frame(o, k, x, y, boxW, boxH, isCur and U.col.accent or (b.winner and rgbm(0.35, 0.88, 0.55, 0.35) or panelLine))
      for kk, side in ipairs({ 'a', 'b' }) do
        local name = b[side]
        local seed = side == 'a' and b.seedA or b.seedB
        local won = b.winner == side
        local col = name and (b.winner and (won and U.col.green or U.col.dim) or U.col.text) or U.col.dim
        local label = name and string.format('%s%s', seed and (seed .. '. ') or '', name) or (b.bye and '–' or '')
        text(o, k, label, fs, x + 10, y + (kk == 1 and boxH * 0.08 or boxH * 0.52), col, won)
      end
      if b.omt then textR(o, k, 'OMT', 11, x + boxW - 6, y + 4, U.col.yellow, true) end
      -- connector to the next round (or to the winner box)
      local ny
      if r < R then
        ny = slotY(r + 1, math.ceil(i / 2)) + boxH / 2
      else
        ny = top + avail / 2
      end
      local mx = x + boxW + (colW - boxW) / 2
      local yMid = y + boxH / 2
      local lc = b.winner and rgbm(0.35, 0.88, 0.55, 0.55) or rgbm(1, 1, 1, 0.18)
      ui.drawLine(o + vec2((x + boxW) * k, yMid * k), o + vec2(mx * k, yMid * k), lc, 2 * k)
      ui.drawLine(o + vec2(mx * k, yMid * k), o + vec2(mx * k, ny * k), lc, 2 * k)
      ui.drawLine(o + vec2(mx * k, ny * k), o + vec2((x + colW) * k, ny * k), lc, 2 * k)
    end
  end
  -- the winner
  local x = left + R * colW
  local y = top + avail / 2 - boxH * 0.7
  rect(o, k, x, y, boxW, boxH * 1.4, rgbm(0.03, 0.035, 0.05, 0.9), 8)
  frame(o, k, x, y, boxW, boxH * 1.4, champ and U.col.green or panelLine)
  textC(o, k, 'GYŐZTES', 14, x + boxW / 2, y + 8, U.col.dim, true)
  textC(o, k, champ or '?', math.max(16, fs * 1.2), x + boxW / 2, y + boxH * 0.55, champ and U.col.green or U.col.dim, true)
  return true
end

-- The qualifying standings in big (up to 32 rows, two columns).
function B.drawQualiBig(app, o, k)
  local E = app.event
  local ev = E and E.ev
  if not ev then return false end
  local rows = {}
  for _, e in ipairs(E.qualiTable()) do if e.status == 'ok' then rows[#rows + 1] = e end end
  rect(o, k, 40, 18, 1840, 70)
  frame(o, k, 40, 18, 1840, 70, U.col.accent)
  text(o, k, tostring(ev.name or 'Verseny'), 30, 64, 34, U.col.text, true)
  textR(o, k, 'KVALIFIKÁCIÓ', 26, 1856, 38, U.col.dim, true)
  local perCol = 16
  local rowH = 54
  for i = 1, math.min(32, #rows) do
    local e = rows[i]
    local col = math.floor((i - 1) / perCol)
    local x = 60 + col * 920
    local y = 120 + ((i - 1) % perCol) * rowH
    rect(o, k, x, y, 880, rowH - 8, i % 2 == 0 and rgbm(0.03, 0.035, 0.05, 0.82) or rgbm(0.06, 0.065, 0.085, 0.86), 6)
    if i <= 3 then frame(o, k, x, y, 880, rowH - 8, i == 1 and U.col.green or rgbm(1, 1, 1, 0.25)) end
    text(o, k, tostring(e.place or i) .. '.', 22, x + 16, y + 10, U.col.dim, true)
    text(o, k, e.name, 22, x + 80, y + 10, U.col.text, i <= 8)
    local function sc(r) if not r then return '–' end if r.zero then return '0' end return U.t1(r.final) end
    textR(o, k, sc(e.second), 18, x + 740, y + 13, U.col.dim)
    textR(o, k, sc(e.best), 24, x + 864, y + 9, i == 1 and U.col.green or U.col.text, true)
  end
  if #rows == 0 then text(o, k, 'még nincs futás', 22, 80, 140, U.col.dim) end
  return true
end

-- 0.5.0 -----------------------------------------------------------------------------------------------------
local function clockNow(app) local E = app.event return ((E and E.clockFn) or os.clock)() end

-- F04: „MOST / KÉSZÜL” of the qualifying order (the director's call, or the order of the competition).
function B.orderNames(app)
  local E = app.event
  if not E or not E.ev then return nil, nil end
  local c = E.call
  if c and c.kind == 'quali' and not E.isDirector() then return c.nowName, c.nextName end
  if E.orderNow then return E.orderNow() end
  return nil, nil
end

local function orderStrip(app, o, k)
  local now, nxt = B.orderNames(app)
  if not now then return end
  local x, y, w, h = 660, 74, 600, 44
  rect(o, k, x, y, w, h)
  frame(o, k, x, y, w, h, U.col.green)
  text(o, k, 'MOST', 13, x + 16, y + 6, U.col.dim, true)
  text(o, k, now, 22, x + 16, y + 16, U.col.green, true)
  if nxt then
    textR(o, k, 'KÉSZÜL', 13, x + w - 16, y + 6, U.col.dim, true)
    textR(o, k, nxt, 18, x + w - 16, y + 20, U.col.yellow, true)
  end
end

-- F16: the followed car's points while it runs (zones so far).
local function liveCounter(app, o, k)
  local J = app.judge
  if not J or J.state ~= 'judging' or not app.livePartial then return false end
  local lp = app.livePartial
  local x, y, w = 560, 940, 800
  local zones = lp.zones or {}
  rect(o, k, x, y, w, 112)
  frame(o, k, x, y, w, 112, U.col.accent)
  text(o, k, 'ÉLŐ PONT', 13, x + 16, y + 8, U.col.dim, true)
  text(o, k, U.t1(lp.sum or 0), 44, x + 16, y + 26, U.col.green, true)
  local n = #zones
  if n > 0 then
    local cw = math.min(120, (w - 220) / n)
    for i, z in ipairs(zones) do
      local zx = x + 200 + (i - 1) * cw
      local frac = (z.maxPoints or 0) > 0 and (z.points or 0) / z.maxPoints or 0
      local col = (z.points or 0) <= 0 and rgbm(1, 1, 1, 0.12) or U.scoreColor(frac * 100)
      rect(o, k, zx, y + 30, cw - 8, 40, col, 6)
      textC(o, k, U.t1(z.points or 0), 15, zx + (cw - 8) / 2, y + 40, (z.points or 0) > 0 and rgbm(0, 0, 0, 1) or U.col.dim, true)
      textC(o, k, tostring(z.name or i), 11, zx + (cw - 8) / 2, y + 76, U.col.dim)
    end
  end
  return true
end

-- F15: the result card after a run of the followed car (8 s): points, Line / Angle / Stílus, the zones, the
-- place in the qualifying. The points are the official ones (the pilot's own PC) as soon as they arrive.
B.cardSeconds = 8
local card = { res = nil, at = -100, idx = nil, name = nil }
local seenRes = nil
local function noteCard(app, idx, name)
  local lr = app.lastResult
  if lr and lr ~= seenRes then
    seenRes = lr
    local h = app.resultMeta and app.resultMeta.header or {}
    local own = (h.carIndex == nil or h.carIndex == 0) and (app.watchedCar or 0) == 0
    if app.watchedCar == idx or (own and idx == 0) then
      card = { res = lr, at = clockNow(app), idx = idx, name = name }
    end
  end
end

local function qualiPlace(app, name)
  local E = app.event
  if not E or not E.ev then return nil end
  for _, e in ipairs(E.qualiTable()) do if e.name == name and e.status == 'ok' then return e.place end end
  return nil
end

local function resultCard(app, o, k)
  if not card.res or clockNow(app) - card.at > B.cardSeconds then return false end
  local res = card.res
  local v = app.officialView and app.officialView(res) or { final = res.final, zero = res.zeroRun, reason = table.concat(res.zeroReasons or {}, ', ') }
  local sp = res.split or {}
  local x, y, w, h = 560, 700, 800, 352
  rect(o, k, x, y, w, h, rgbm(0.03, 0.035, 0.05, 0.9))
  frame(o, k, x, y, w, h, v.zero and U.col.red or U.col.green)
  text(o, k, tostring(card.name or '?'), 30, x + 24, y + 18, U.col.text, true)
  local place = qualiPlace(app, card.name)
  if place then textR(o, k, string.format('KVALI %d.', place), 22, x + w - 24, y + 24, U.col.accent, true) end
  if v.zero then
    text(o, k, 'NULLÁS KÖR', 56, x + 24, y + 70, U.col.red, true)
    text(o, k, tostring(v.reason or ''), 18, x + 24, y + 140, U.col.dim)
    return true
  end
  text(o, k, U.t1(v.final), 64, x + 24, y + 64, U.col.green, true)
  text(o, k, v.source == 'official' and 'hivatalos pont' or 'pont', 14, x + 30, y + 140, U.col.dim)
  local parts = { { 'LINE', v.line or sp.line, sp.lineMax or 60 }, { 'ANGLE', v.angle or sp.angle, sp.angleMax or 20 }, { 'STÍLUS', v.style or sp.style, sp.styleMax or 20 } }
  for i, pdef in ipairs(parts) do
    local py = y + 66 + (i - 1) * 32
    text(o, k, pdef[1], 14, x + 330, py, U.col.dim, true)
    hbar(o, k, x + 420, py + 4, 220, 12, (pdef[3] or 0) > 0 and (pdef[2] or 0) / pdef[3] or 0, U.col.accent)
    textR(o, k, string.format('%s / %s', U.t1(pdef[2] or 0), U.t1(pdef[3] or 0)), 15, x + w - 24, py, U.col.text, true)
  end
  -- the zones (as this PC measured them)
  local zones = res.zones or {}
  local n = #zones
  if n > 0 then
    local cw = math.min(110, (w - 48) / n)
    for i, z in ipairs(zones) do
      local zx = x + 24 + (i - 1) * cw
      local frac = (z.maxPoints or 0) > 0 and (z.points or 0) / z.maxPoints or 0
      rect(o, k, zx, y + 200, cw - 8, 54, U.scoreColor(frac * 100), 6)
      textC(o, k, U.t1(z.points or 0), 16, zx + (cw - 8) / 2, y + 210, rgbm(0, 0, 0, 1), true)
      textC(o, k, tostring(z.name or i), 11, zx + (cw - 8) / 2, y + 232, rgbm(0, 0, 0, 0.8))
    end
  end
  return true
end

-- F20: the track's TOP 5 from the shared data sheet (small on the solo screen, big as its own screen).
local function topRows(app)
  local layoutName = app.layout and app.layout.name or ''
  pcall(Top.fetch, layoutName)
  return Top.list or {}, Top.state
end

local function topPanel(app, o, k, x, y)
  local rows, state = topRows(app)
  local n = math.min(5, #rows)
  local w, h = 330, 56 + math.max(1, n) * 30
  rect(o, k, x, y, w, h)
  text(o, k, 'TOP 5 – PÁLYACSÚCSOK', 15, x + 16, y + 12, U.col.accent, true)
  for i = 1, n do
    local r = rows[i]
    local ry = y + 44 + (i - 1) * 30
    text(o, k, i .. '.', 16, x + 16, ry, i == 1 and U.col.orange or U.col.dim, true)
    text(o, k, r.name, 16, x + 52, ry, U.col.text, i == 1)
    textR(o, k, U.t1(r.final), 16, x + w - 16, ry, i == 1 and U.col.green or U.col.text, true)
  end
  if n == 0 then text(o, k, state == 'loading' and 'betöltés…' or 'még nincs futás', 14, x + 16, y + 44, U.col.dim) end
end

function B.drawTopBig(app, o, k)
  local rows = topRows(app)
  rect(o, k, 40, 18, 1840, 70)
  frame(o, k, 40, 18, 1840, 70, U.col.accent)
  local trackName = ''
  local okT, tn = pcall(ac.getTrackName)
  if okT and tn then trackName = tostring(tn) end
  text(o, k, 'TOP 5 – ' .. (trackName ~= '' and trackName or Top.track()), 30, 64, 34, U.col.text, true)
  textR(o, k, tostring(app.layout and app.layout.name or ''), 24, 1856, 38, U.col.dim, true)
  for i = 1, math.min(5, #rows) do
    local r = rows[i]
    local y = 150 + (i - 1) * 150
    rect(o, k, 360, y, 1200, 130, i == 1 and rgbm(0.06, 0.065, 0.085, 0.92) or rgbm(0.03, 0.035, 0.05, 0.86), 10)
    if i <= 3 then frame(o, k, 360, y, 1200, 130, ({ rgbm(0.91, 0.73, 0.14, 1), rgbm(0.72, 0.76, 0.8, 1), rgbm(0.77, 0.48, 0.24, 1) })[i]) end
    text(o, k, i .. '.', 54, 390, y + 30, i == 1 and U.col.orange or U.col.dim, true)
    text(o, k, r.name, 44, 500, y + 22, U.col.text, true)
    text(o, k, string.format('Line %s · Angle %s · Stílus %s%s', U.t1(r.line), U.t1(r.angle), U.t1(r.style), r.car ~= '' and ('  ·  ' .. r.car) or ''), 20, 500, y + 84, U.col.dim)
    textR(o, k, U.t1(r.final), 60, 1530, y + 30, i == 1 and U.col.green or U.col.text, true)
  end
  if #rows == 0 then text(o, k, 'még nincs futás ezen a pályán', 26, 400, 160, U.col.dim) end
  return true
end

-- 0.5.1 ----------------------------------------------------------------------------------------------------------
-- F48: the next battle: the selected one before its first run, else the next one of the bracket.
function B.nextBattle(app)
  local E = app.event
  local ev = E and E.ev
  if not ev or not ev.bracket then return nil end
  local st = battleState(app)
  local b = st and st.b
  if not b or b.winner or #(b.runs or {}) > 0 then b = bracket.nextBattle(ev.bracket) end
  if not b or not b.a or not b.b then return nil end
  return b, ev.bracket.rounds[b.round] and ev.bracket.rounds[b.round].name or ''
end

-- how a pilot got to this battle in this competition: „Top 16: legyőzte Cilit (OMT)”
local function pathOf(ev, name, beforeRound)
  local out = {}
  for ri, r in ipairs(ev.bracket and ev.bracket.rounds or {}) do
    if ri >= (beforeRound or 99) then break end
    for _, x in ipairs(r.battles or {}) do
      if x.winner and bracket.winnerName(x) == name then
        out[#out + 1] = string.format('%s: %s ellen%s', r.name, tostring(bracket.loserName(x) or '?'), x.omt and ' (OMT)' or '')
      end
    end
  end
  return out
end

local function qualiOf(app, name)
  local E = app.event
  for _, e in ipairs(E and E.ev and E.qualiTable() or {}) do
    if e.name == name and e.status == 'ok' then return e end
  end
  return nil
end

function B.drawNext(app, o, k)
  local b, roundName = B.nextBattle(app)
  if not b then return false end
  local E = app.event
  local ev = E.ev
  rect(o, k, 40, 18, 1840, 70)
  frame(o, k, 40, 18, 1840, 70, U.col.accent)
  text(o, k, tostring(ev.name or 'Verseny'), 30, 64, 34, U.col.text, true)
  textR(o, k, 'KÖVETKEZŐ CSATA', 26, 1856, 38, U.col.dim, true)
  local x, y, w, h = 260, 170, 1400, 620
  rect(o, k, x, y, w, h, rgbm(0.03, 0.035, 0.05, 0.9), 14)
  frame(o, k, x, y, w, h, U.col.accent)
  textC(o, k, tostring(roundName or ''), 30, 960, y + 26, U.col.accent, true)
  textC(o, k, 'VS', 56, 960, y + 170, U.col.accent, true)
  for i, side in ipairs({ 'a', 'b' }) do
    local name = b[side]
    local cx = i == 1 and 600 or 1320
    local seed = side == 'a' and b.seedA or b.seedB
    textC(o, k, tostring(name), 52, cx, y + 110, U.col.text, true)
    local q = qualiOf(app, name)
    local qt = q and string.format('kvali %d.%s', q.place or 0, q.best and (q.best.zero and ' · nullás' or (' · ' .. U.t1(q.best.final))) or '') or (seed and ('kiemelés ' .. seed) or '')
    textC(o, k, qt, 24, cx, y + 184, U.col.dim, true)
    local path = pathOf(ev, name, b.round)
    for j = math.max(1, #path - 2), #path do textC(o, k, path[j], 20, cx, y + 230 + (j - math.max(1, #path - 2)) * 30, U.col.green) end
  end
  -- F49: their earlier battles (every competition in the data sheet + this one)
  local wa, wb, n, fromSheet, state = History.record(b.a, b.b, ev)
  local h2h
  if n > 0 then h2h = string.format('Egymás ellen: %s %d – %d %s', tostring(b.a), wa, wb, tostring(b.b))
  elseif state == 'loading' then h2h = 'Egymás elleni mérleg: betöltés…'
  else h2h = 'Még nem találkoztak csatában' end
  textC(o, k, h2h, 30, 960, y + 380, n > 0 and U.col.yellow or U.col.dim, true)
  if n > 0 and not fromSheet then textC(o, k, '(ebben a versenyben)', 18, 960, y + 420, U.col.dim) end
  -- how it stands now: the battle is called / the pilots are ready
  local st = battleState(app)
  local now = st and st.b == b and st.phase
  if now == 'armed' then textC(o, k, 'RAJTRA KÉSZ', 34, 960, y + 520, U.col.green, true)
  else textC(o, k, 'HAMAROSAN', 30, 960, y + 520, U.col.dim, true) end
  return true
end

-- F43: the judges' decision on the screen: the winner with every judge's vote, or ONE MORE TIME.
-- Votes are only shown once the battle (or the first pair) is decided – never while the voting is open.
function B.voteBanner(app, o, k, st)
  local b = st and st.b
  local function votesOf(pair) return b and b.votes and b.votes['p' .. pair] or nil end
  local function voteList(votes)
    local names = {}
    for j in pairs(votes or {}) do names[#names + 1] = j end
    table.sort(names)
    local out = {}
    for _, j in ipairs(names) do
      local v = votes[j]
      out[#out + 1] = { judge = j, text = v == 'omt' and 'One More Time' or tostring(v == 'a' and st.a or st.bName), v = v }
    end
    return out
  end
  if st.winner then
    local wname = st.winner == 'a' and st.a or st.bName
    local list = voteList(votesOf(st.pair or 1))
    local w, l = 0, 0
    for _, it in ipairs(list) do if it.v == st.winner then w = w + 1 elseif it.v == 'a' or it.v == 'b' then l = l + 1 end end
    local hh = 80 + (#list > 0 and 40 or 0)
    rect(o, k, 560, 126, 800, hh, rgbm(0.03, 0.035, 0.05, 0.92))
    frame(o, k, 560, 126, 800, hh, U.col.green)
    textC(o, k, 'TOVÁBBJUT: ' .. tostring(wname) .. ((w + l) > 0 and string.format('  (%d–%d)', w, l) or ''), 30, 960, 140, U.col.green, true)
    if #list > 0 then
      local parts = {}
      for _, it in ipairs(list) do parts[#parts + 1] = it.judge .. ': ' .. it.text end
      textC(o, k, table.concat(parts, '   ·   '), 18, 960, 186, U.col.text)
    end
    return 'winner'
  end
  local E = app.event
  if b and b.omt and (st.pair or 1) == 2 and #E.pairRuns(b, 2) == 0 and st.phase ~= 'armed' and st.phase ~= 'running' then
    local list = voteList(votesOf(1))
    rect(o, k, 560, 126, 800, 120, rgbm(0.03, 0.035, 0.05, 0.92))
    frame(o, k, 560, 126, 800, 120, U.col.yellow)
    textC(o, k, 'ONE MORE TIME', 40, 960, 136, U.col.yellow, true)
    if #list > 0 then
      local parts = {}
      for _, it in ipairs(list) do parts[#parts + 1] = it.judge .. ': ' .. it.text end
      textC(o, k, table.concat(parts, '   ·   '), 18, 960, 196, U.col.text)
    end
    return 'omt'
  end
  if st.phase == 'voting' then
    local votes = votesOf(st.pair or 1)
    local n = 0
    for _ in pairs(votes or {}) do n = n + 1 end
    local need = E.judgeNeeded and E.judgeNeeded() or 2
    rect(o, k, 710, 130, 500, 64)
    textC(o, k, 'A BÍRÓK DÖNTENEK…', 24, 960, 136, U.col.yellow, true)
    textC(o, k, string.format('%d / %d szavazat', math.min(n, need), need), 15, 960, 168, U.col.dim)
    return 'voting'
  end
  return nil
end

-- Which screen to show now: 'battle' | 'next' | 'bracket' | 'quali' | 'top' | 'solo'.
function B.screen(app)
  local E = app.event
  local ev = E and E.ev
  local mode = app.settings.ui.broadcastScreen or 'director'
  if mode == 'director' then mode = E and E.requestedScreen and E.requestedScreen() or 'auto' end
  local st = battleState(app)
  local hasBracket = ev and ev.bracket ~= nil
  if mode == 'bracket' then return hasBracket and 'bracket' or (ev and 'quali' or 'solo') end
  if mode == 'quali' then return ev and 'quali' or 'solo' end
  if mode == 'top' then return 'top' end
  if mode == 'battle' then return st and 'battle' or (hasBracket and 'bracket' or 'solo') end
  if mode == 'next' then return B.nextBattle(app) and 'next' or (hasBracket and 'bracket' or (ev and 'quali' or 'solo')) end
  -- automatic
  if st then
    local decided = st.winner and st.b and E.decidedAt and E.decidedAt[st.b.id]
    local clk = (E.clockFn or os.clock)()
    if decided and clk - decided > 10 then return 'bracket' end
    if st.winner and not decided and hasBracket then return 'bracket' end
    -- F48: before the battle's first run (not armed yet): the „next battle” card
    if not st.winner and (st.phase == 'idle' or st.phase == nil) and (st.run or 0) == 0 and st.b and #(st.b.runs or {}) == 0 then return 'next' end
    return 'battle'
  end
  if hasBracket then return 'bracket' end
  return 'solo'
end

-- Draws the whole overlay. o = where the 1920×1080 canvas starts in this window's coordinates, sw / sh =
-- the screen size in pixels.
function B.draw(app, o, sw, sh)
  local k = math.min(sw / 1920, sh / 1080)
  o = o + vec2((sw - 1920 * k) / 2, (sh - 1080 * k) / 2)
  local scr = B.screen(app)
  B.lastScreen = scr
  B.lastPanels = {}
  if scr == 'bracket' and B.drawBracket(app, o, k) then return end
  if scr == 'quali' and B.drawQualiBig(app, o, k) then return end
  if scr == 'top' and B.drawTopBig(app, o, k) then return end
  if scr == 'next' and B.drawNext(app, o, k) then return end
  local st = scr == 'battle' and battleState(app) or nil
  if st then
    pairingBar(o, k, st)
    carPanel(app, o, k, 30, 160, st.carA, st.leadSide == 'a' and 'LEAD' or (st.leadSide == 'b' and 'CHASE' or nil))
    carPanel(app, o, k, 1920 - 360, 160, st.carB, st.leadSide == 'b' and 'LEAD' or (st.leadSide == 'a' and 'CHASE' or nil))
    local E = app.event
    local lv = E.tracker and E.tracker:live() or nil
    local d, contacts, source = nil, nil, nil
    if E.proxNow then d, contacts, source = E.proxNow() end
    if st.phase == 'armed' or st.phase == 'running' or lv or source then
      proximity(o, k, d, contacts or (lv and lv.contacts), lv and lv.pass, source)
    end
    B.lastPanels.banner = B.voteBanner(app, o, k, st)
    if app.settings.ui.broadcastQuali == true then qualiPanel(app, o, k, 750, 330, 10) end
    return
  end
  -- qualifying / solo: the followed car + its last result + the table
  local idx = app.carIndex and app.carIndex() or 0
  carPanel(app, o, k, 30, 160, idx, nil)
  local name = nameOf(idx)
  noteCard(app, idx, name)
  local r = lastResultOf(app, name)
  if not r and app.lastResult and app.watchedCar == idx then
    local lr = app.lastResult
    r = { final = lr.final, zero = lr.zeroRun, reason = table.concat(lr.zeroReasons or {}, ', '), line = lr.split and lr.split.line, angle = lr.split and lr.split.angle, style = lr.split and lr.split.style }
  end
  if r then
    rect(o, k, 30, 645, 330, 96)
    text(o, k, 'UTOLSÓ FUTÁS', 13, 46, 655, U.col.dim, true)
    text(o, k, r.zero and 'NULLÁS' or U.t1(r.final), 36, 46, 672, r.zero and U.col.red or U.col.green, true)
    text(o, k, r.zero and tostring(r.reason or '') or string.format('Line %s · Angle %s · Stílus %s', U.t1(r.line), U.t1(r.angle), U.t1(r.style)), 13, 46, 716, U.col.dim)
  end
  if app.settings.ui.broadcastQuali ~= false then qualiPanel(app, o, k, 1920 - 450, 160, 16) end
  local E = app.event
  if E and E.ev then
    rect(o, k, 660, 18, 600, 50)
    textC(o, k, tostring(E.ev.name) .. ' · KVALIFIKÁCIÓ', 22, 960, 30, U.col.text, true)
    orderStrip(app, o, k)
  end
  -- F20: the track's TOP 5 (Beállítások → Közvetítői HUD: TOP 5; by default when there is no competition)
  local tm = app.settings.ui.broadcastTopMode or 'auto'
  local showTop = tm == 'on' or (tm == 'auto' and not (E and E.ev))
  if showTop then topPanel(app, o, k, 30, 760); B.lastPanels.top = true end
  if B.orderNames(app) then B.lastPanels.order = true end
  -- F15 / F16: the result card after the run, the live points during it
  if resultCard(app, o, k) then B.lastPanels.card = true
  elseif liveCounter(app, o, k) then B.lastPanels.live = true end
end

-- Online: a transparent window over the whole screen (no inputs: clicks go to the game).
function B.drawOnline(app, sw, sh)
  ui.transparentWindow('chtBroadcastHud', vec2(0, 0), vec2(sw, sh), false, false, function()
    B.draw(app, vec2(0, 0), sw, sh)
  end)
end

-- Installed app: inside its own window, but drawn over the whole screen.
function B.drawInWindow(app, sw, sh)
  local wp = ui.windowPos()
  local pushed = pcall(ui.pushClipRectFullScreen)
  B.draw(app, vec2(-(wp and wp.x or 0), -(wp and wp.y or 0)), sw, sh)
  if pushed then pcall(ui.popClipRect) end
end

return B
