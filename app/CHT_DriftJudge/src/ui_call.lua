-- CHT Drift Judge – big texts on the pilot's own screen (0.5.0), drawn over the game:
--   F04 / F05  the race director's call: „TE JÖSSZ” (qualifying) / „TE JÖSSZ – LEAD / CHASE” (battle),
--              „KÉSZÜLJ – te következel”, and the 3-2-1 countdown with „RAJT!”;
--   F08        after the own run: „ÉRVÉNYES FUTÁS” or „NULLÁS KÖR – reason” – also when the points are hidden
--              from the pilots (pilotScores = 0: no number, only valid / zero);
--   F29        „ÚJ EGYÉNI CSÚCS!” when the run beats the pilot's own best on this track / layout (only where the
--              points can be seen);
--   F65        „RÉGI PROGRAM – FRISSÍTS” when someone on the server runs a newer version (0.5.2, src/versions.lua).
-- Online: a transparent window over the whole screen (no inputs); installed app: ui.onUIFinale (or the HUD
-- window with a full-screen clip rect).

local U = require('src/ui_common')
local platform = require('src/platform')

local C = {}
C.bannerSeconds = 8
C.verdictSeconds = 6
C.clockFn = nil
local function clock() return (C.clockFn or os.clock)() end

C.verdict = nil      -- { zero, reason, final, at, pb, prevBest }

-- The own run finished (app: onEvent runFinished for car 0).
function C.noteOwnRun(app, res)
  if type(res) ~= 'table' then return end
  local v = { zero = res.zeroRun == true, reason = table.concat(res.zeroReasons or {}, ', '), final = res.final or 0, at = clock() }
  -- F29: personal best on this track / layout (kept in the settings)
  local ui_ = app.settings.ui
  if type(ui_.personalBest) ~= 'table' then ui_.personalBest = {} end
  local key = tostring(app.trackKey and app.trackKey() or '') .. '|' .. tostring(app.layout and app.layout.name or '')
  local pb = ui_.personalBest[key]
  if not v.zero and (res.final or 0) > 0 then
    if type(pb) == 'table' and (tonumber(pb.final) or 0) > 0 then
      if res.final > (tonumber(pb.final) or 0) + 1e-6 then
        v.pb, v.prevBest = true, tonumber(pb.final)
      end
    end
    if type(pb) ~= 'table' or res.final > (tonumber(pb.final) or 0) then
      ui_.personalBest[key] = { final = res.final, time = app.nowText and app.nowText() or '' }
      if app.saveSoon then app.saveSoon() end
    end
  end
  C.verdict = v
end

function C.personalBest(app)
  local ui_ = app.settings.ui
  local key = tostring(app.trackKey and app.trackKey() or '') .. '|' .. tostring(app.layout and app.layout.name or '')
  local pb = type(ui_.personalBest) == 'table' and ui_.personalBest[key] or nil
  return type(pb) == 'table' and tonumber(pb.final) or nil
end

-- What to show now: list of { text, size, color, sub } from the top centre, or nil.
function C.lines(app)
  local E = app.event
  local out = {}
  local t = clock()
  local Ecl = E and (E.clockFn or os.clock)() or t
  local c = E and E.call
  local me = E and E.callForMe and E.callForMe() or nil
  -- countdown (both pilots of the battle, or the one called in the qualifying)
  if c and c.countdownAt and me and me ~= 'next' then
    local left = c.countdownAt - Ecl
    if left > 0 then
      out[#out + 1] = { text = tostring(math.ceil(left)), size = 120, color = U.col.yellow, center = true }
      return out
    elseif left > -1.5 then
      out[#out + 1] = { text = 'RAJT!', size = 96, color = U.col.green, center = true }
      return out
    end
  end
  if me then
    local fresh = c.at and (Ecl - c.at) < C.bannerSeconds
    local big = fresh and 64 or 24
    if me == 'now' then
      out[#out + 1] = { text = 'TE JÖSSZ!', size = big, color = U.col.green, sub = fresh and 'Kvalifikáció – a versenyigazgató hív a rajthoz' or 'kvalifikáció' }
    elseif me == 'lead' then
      out[#out + 1] = { text = 'TE JÖSSZ – LEAD', size = big, color = rgbm(0.3, 0.85, 1.0, 1), sub = fresh and ('Chase: ' .. tostring(c.chaseName or '?')) or nil }
    elseif me == 'chase' then
      out[#out + 1] = { text = 'TE JÖSSZ – CHASE', size = big, color = rgbm(0.75, 0.5, 1.0, 1), sub = fresh and ('Lead: ' .. tostring(c.leadName or '?')) or nil }
    elseif me == 'next' then
      out[#out + 1] = { text = 'KÉSZÜLJ – te következel', size = fresh and 40 or 20, color = U.col.yellow, sub = fresh and ('Most: ' .. tostring(c.nowName or '?')) or nil }
    end
  end
  -- the own run's verdict
  local v = C.verdict
  if v and t - v.at < C.verdictSeconds then
    local scores = platform.canSeeScores()
    if v.zero then
      out[#out + 1] = { text = 'NULLÁS KÖR', size = 52, color = U.col.red, sub = v.reason ~= '' and v.reason or nil }
    elseif v.pb and scores then
      out[#out + 1] = { text = 'ÚJ EGYÉNI CSÚCS!', size = 52, color = U.col.green,
        sub = string.format('%s pont (eddigi legjobb: %s)', U.t1(v.final), U.t1(v.prevBest)) }
    elseif not scores then
      out[#out + 1] = { text = 'ÉRVÉNYES FUTÁS', size = 44, color = U.col.green, sub = 'a pontot a bírók látják' }
    end
  end
  -- 0.5.2 (F65): this PC runs an older program than others on the server
  local vb = app.versions and app.versions.banner and app.versions.banner() or nil
  if vb then
    out[#out + 1] = { text = vb.text, size = vb.big and 44 or 26, color = U.col.orange, sub = vb.sub }
  end
  if #out == 0 then return nil end
  return out
end

local function draw(app, o, sw, sh)
  local lines = C.lines(app)
  if not lines then return end
  local k = math.min(sw / 1920, sh / 1080)
  local y = sh * 0.16
  for _, l in ipairs(lines) do
    local size = l.size * k
    local m = U.measure(l.text, size, true)
    if l.center then y = sh * 0.36 end
    local x = o.x + (sw - m.x) / 2
    local padX, padY = 24 * k, 10 * k
    local subM = l.sub and U.measure(l.sub, 20 * k, false) or nil
    local w = math.max(m.x, subM and subM.x or 0) + padX * 2
    local h = m.y + padY * 2 + (subM and (subM.y + 4 * k) or 0)
    local bx = o.x + (sw - w) / 2
    ui.drawRectFilled(vec2(bx, o.y + y), vec2(bx + w, o.y + y + h), rgbm(0.03, 0.035, 0.05, 0.78), 10 * k)
    ui.drawRect(vec2(bx, o.y + y), vec2(bx + w, o.y + y + h), l.color, 10 * k, nil, 2)
    U.drawText(l.text, size, vec2(x, o.y + y + padY), l.color, true)
    if subM then U.drawText(l.sub, 20 * k, vec2(o.x + (sw - subM.x) / 2, o.y + y + padY + m.y + 4 * k), U.col.text, false) end
    y = y + h + 12 * k
  end
end
C.draw = draw

function C.active(app) return C.lines(app) ~= nil end

-- Online: a window over the whole screen without inputs (clicks go to the game).
function C.drawOnline(app, sw, sh)
  if not C.active(app) then return end
  ui.transparentWindow('chtCallOverlay', vec2(0, 0), vec2(sw, sh), false, false, function()
    draw(app, vec2(0, 0), sw, sh)
  end)
end

-- Installed app: inside a window (the HUD), drawn over the whole screen.
function C.drawInWindow(app, sw, sh)
  if not C.active(app) then return end
  local wp = ui.windowPos()
  local pushed = pcall(ui.pushClipRectFullScreen)
  draw(app, vec2(-(wp and wp.x or 0), -(wp and wp.y or 0)), sw, sh)
  if pushed then pcall(ui.popClipRect) end
end

return C
