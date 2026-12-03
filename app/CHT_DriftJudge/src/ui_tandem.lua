-- CHT Drift Judge – tandem panel (0.5.2), after the client's tandem video („O drift em dupla não é corrida”):
--   left:   the two cars from above – the lead (white) on top, the chase (green) below –, each turned by its
--           own drift angle, the angle beside it; the dashed blue line through them is the line; the chase's
--           icon slides sideways when it is off the lead's line and down as the gap grows (the bracket between
--           the two shows the gap);
--   middle: the gap in big – green up to 2 m, orange 2–5 m, red above 5 m (src/tandem.lua T.near / T.weak);
--           ① ② ③ light up while they are met (① the nose at the lead's door, ② the same angle and line,
--           ③ within 2 m); a big X and a red frame when the chase straightened (the pair broke up);
--   right:  the chase's pedal: throttle green, brake red (the video: „the distance is set with the foot”).
-- One drawing for every place: the tandem practice (Élő fül, HUD), the pilots' own HUD in a battle, the
-- judges' Csata view and the broadcaster HUD. Also the marks on the track (draw3d.tandemMarks).

local U = require('src/ui_common')
local geom = require('src/geom')
local tandem = require('src/tandem')

local TP = {}

TP.w, TP.h = 460, 176           -- base size (k = 1)
TP.col = {
  bg = rgbm(0.035, 0.04, 0.045, 0.9),
  frame = rgbm(1, 1, 1, 0.22),
  lead = rgbm(0.95, 0.95, 0.97, 1),
  chase = rgbm(0.80, 0.93, 0.22, 1),
  near = rgbm(0.80, 0.93, 0.22, 1),
  weak = rgbm(1.0, 0.62, 0.22, 1),
  far = rgbm(1.0, 0.38, 0.30, 1),
  line = rgbm(0.35, 0.62, 1.0, 0.85),
  dim = rgbm(1, 1, 1, 0.35),
  dark = rgbm(0.03, 0.03, 0.03, 1),
}

local function bandColor(band)
  return TP.col[band or ''] or TP.col.dim
end
TP.bandColor = bandColor

-- „0,8 m” in Hungarian, „0.8 m” in English; 10 m and more without decimals (the video: „14 m”)
function TP.gapText(d)
  if d == nil then return '– m' end
  local s = d >= 9.95 and string.format('%.0f', d) or string.format('%.1f', d)
  local okL, lang = pcall(require, 'src/lang')
  if not (okL and type(lang) == 'table' and lang.current == 'en') then s = s:gsub('%.', ',') end
  return s .. ' m'
end

-- a car from above, turned by `rot` radians (0 = nose up), centre c, w × h pixels
local function carIcon(c, rot, w, h, col, th)
  local cs, sn = math.cos(rot), math.sin(rot)
  local function p(x, y) return vec2(c.x + x * cs - y * sn, c.y + x * sn + y * cs) end
  local hw, hh = w / 2, h / 2
  local q = { p(-hw * 0.8, -hh), p(hw * 0.8, -hh), p(hw, -hh * 0.75), p(hw, hh * 0.9), p(hw * 0.85, hh), p(-hw * 0.85, hh), p(-hw, hh * 0.9), p(-hw, -hh * 0.75) }
  for i = 1, #q do ui.drawLine(q[i], q[i % #q + 1], col, th) end
  -- windscreen and rear window
  ui.drawLine(p(-hw * 0.72, -hh * 0.42), p(hw * 0.72, -hh * 0.42), col, th)
  ui.drawLine(p(-hw * 0.62, -hh * 0.1), p(hw * 0.62, -hh * 0.1), col, th * 0.8)
  ui.drawLine(p(-hw * 0.62, hh * 0.5), p(hw * 0.62, hh * 0.5), col, th * 0.8)
  ui.drawLine(p(-hw * 0.62, -hh * 0.42), p(-hw * 0.62, -hh * 0.1), col, th * 0.8)
  ui.drawLine(p(hw * 0.62, -hh * 0.42), p(hw * 0.62, -hh * 0.1), col, th * 0.8)
end

local function dashedV(x, y0, y1, col, th, dash)
  local y = y0
  while y < y1 do
    ui.drawLine(vec2(x, y), vec2(x, math.min(y1, y + dash)), col, th)
    y = y + dash * 1.9
  end
end

local function numberCircle(c, r, n, on, col, k)
  if on then
    ui.drawCircleFilled(c, r, col, 20)
    local m = U.measure(tostring(n), 15 * k, true)
    U.drawText(tostring(n), 15 * k, vec2(c.x - m.x / 2, c.y - m.y / 2), TP.col.dark, true)
  else
    ui.drawCircle(c, r, TP.col.dim, 20, 1.5 * k)
    local m = U.measure(tostring(n), 15 * k, true)
    U.drawText(tostring(n), 15 * k, vec2(c.x - m.x / 2, c.y - m.y / 2), TP.col.dim, true)
  end
end

-- The live data the panel needs from a tandem tracker (src/tandem.lua T:live()), with the gap from somewhere
-- else if given (the broadcaster: the chase pilot's own PC, F19).
function TP.data(tr, gap)
  local lv = tr and tr.live and tr:live() or nil
  if not lv then return nil end
  if gap ~= nil then
    lv.prox, lv.band = gap, tandem.band(gap)
    lv.dist, lv.far = gap <= tandem.near, gap > tandem.weak
  end
  return lv
end

-- Draws the panel. o = top-left corner in window coordinates (nil: at the cursor, and the space is reserved),
-- k = scale. lv = TP.data(…) (nil: an empty panel with „–”). opts: { title = small text in the top-left corner }.
function TP.draw(lv, o, k, opts)
  k = k or 1
  opts = opts or {}
  local reserve = o == nil
  o = o or ui.getCursor()
  local W, H = TP.w * k, TP.h * k
  lv = lv or {}
  local d = lv.prox
  local band = lv.band or tandem.band(d)
  local straight = lv.straight == true
  local armed = lv.state == 'armed'
  local bc = straight and TP.col.far or bandColor(band)
  ui.drawRectFilled(o, o + vec2(W, H), TP.col.bg, 12 * k)
  ui.drawRect(o, o + vec2(W, H), straight and TP.col.far or TP.col.frame, 12 * k, nil, (straight and 2.5 or 1.5) * k)
  if opts.title then U.drawText(opts.title, 11 * k, o + vec2(14 * k, 6 * k), TP.col.dim, true) end
  -- left: the line, the two cars, the gap bracket
  local lx = o.x + 70 * k
  local top, bottom = o.y + 14 * k, o.y + H - 14 * k
  dashedV(lx, top, bottom, TP.col.line, 1.5 * k, 5 * k)
  local iw, ih = 22 * k, 40 * k
  local leadC = vec2(lx, o.y + 42 * k)
  local gapPx = geom.clamp((d or 0) / 6, 0, 1) * 52 * k
  local side = geom.clamp((lv.lineSigned or 0) / 3, -1, 1) * 18 * k
  local chaseC = vec2(lx + side, leadC.y + ih + 6 * k + gapPx)
  local function rot(a, dir) return math.rad(geom.clamp(a or 0, 0, 90)) * ((dir or 1) >= 0 and 1 or -1) end
  carIcon(leadC, rot(lv.leadAngle, lv.leadDir), iw, ih, TP.col.lead, 2 * k)
  carIcon(chaseC, rot(lv.chaseAngle, lv.chaseDir), iw, ih, TP.col.chase, 2 * k)
  -- the gap bracket („I”) left of the cars: from the lead's tail to the chase's nose
  local bx = o.x + 36 * k
  local y0, y1 = leadC.y + ih / 2, chaseC.y - ih / 2
  if y1 - y0 < 4 * k then
    ui.drawLine(vec2(bx - 7 * k, y0), vec2(bx + 7 * k, y0), bc, 2.5 * k)
    ui.drawLine(vec2(bx - 7 * k, y0 + 5 * k), vec2(bx + 7 * k, y0 + 5 * k), bc, 2.5 * k)
  else
    ui.drawLine(vec2(bx, y0), vec2(bx, y1), bc, 2.5 * k)
    ui.drawLine(vec2(bx - 7 * k, y0), vec2(bx + 7 * k, y0), bc, 2.5 * k)
    ui.drawLine(vec2(bx - 7 * k, y1), vec2(bx + 7 * k, y1), bc, 2.5 * k)
  end
  -- the angles beside the cars (the chase's: green when it matches the lead, orange when less, red when straight)
  local la, ca = lv.leadAngle, lv.chaseAngle
  U.drawText(la and string.format('%.0f°', la) or '–°', 21 * k, vec2(lx + 26 * k, leadC.y - 14 * k), TP.col.lead, true)
  local ccol = straight and TP.col.far or ((la and ca and math.abs(ca - la) <= tandem.mirrorAngle) and TP.col.chase or ((la and ca and ca < la) and TP.col.weak or TP.col.chase))
  U.drawText(ca and string.format('%.0f°', ca) or '–°', 21 * k, vec2(lx + 26 * k + side, chaseC.y - 4 * k), ccol, true)
  -- middle: the gap in big, the X, ① ② ③
  local mx = o.x + 250 * k
  local gs = 50 * k
  local txt = TP.gapText(d)
  local m = U.measure(txt, gs, true)
  U.drawText(txt, gs, vec2(mx - m.x / 2, o.y + 22 * k), armed and TP.col.dim or bc, true)
  if straight then
    local xc, xr = vec2(mx, o.y + 104 * k), 15 * k
    ui.drawLine(xc + vec2(-xr, -xr), xc + vec2(xr, xr), TP.col.far, 4 * k)
    ui.drawLine(xc + vec2(-xr, xr), xc + vec2(xr, -xr), TP.col.far, 4 * k)
  else
    local cy = o.y + 106 * k
    local on = { lv.door == true, lv.mirror == true, lv.dist == true }
    for i = 1, 3 do numberCircle(vec2(mx + (i - 2) * 34 * k, cy), 13 * k, i, on[i] and not armed, TP.col.chase, k) end
  end
  local legend = 'ajtó · tükör · táv'
  local lm = U.measure(legend, 11 * k, false)
  U.drawText(legend, 11 * k, vec2(mx - lm.x / 2, o.y + H - 30 * k), TP.col.dim, false)
  if armed then
    local wt = 'vár a lead START-áthaladására'
    local wm = U.measure(wt, 11 * k, false)
    U.drawText(wt, 11 * k, vec2(mx - wm.x / 2, o.y + 6 * k), TP.col.dim, false)
  elseif (lv.contacts or 0) > 0 then
    local ct = string.format('KONTAKTUS: %d', lv.contacts)
    local cm = U.measure(ct, 12 * k, true)
    U.drawText(ct, 12 * k, vec2(mx - cm.x / 2, o.y + 6 * k), TP.col.far, true)
  end
  -- right: the chase's pedal (throttle green, brake red when it brakes) and a pedal symbol
  local px, pw = o.x + W - 92 * k, 30 * k
  local py0, py1 = o.y + 16 * k, o.y + H - 16 * k
  local gas, brake = geom.clamp(lv.gas or 0, 0, 1), geom.clamp(lv.brake or 0, 0, 1)
  local braking = brake > 0.05 and brake >= gas
  local f = braking and brake or gas
  local pc = braking and TP.col.far or TP.col.chase
  if f > 0.01 then
    local fy = py1 - (py1 - py0 - 6 * k) * f - 3 * k
    ui.drawRectFilled(vec2(px + 4 * k, fy), vec2(px + pw - 4 * k, py1 - 3 * k), pc, 4 * k)
  end
  ui.drawRect(vec2(px, py0), vec2(px + pw, py1), TP.col.lead, 7 * k, nil, 2 * k)
  -- pedal symbol: a tilted plate
  local sx, sy = o.x + W - 40 * k, py1 - 6 * k
  local a = vec2(sx, sy) local b = vec2(sx + 12 * k, sy - 4 * k)
  local c = vec2(sx + 2 * k, sy - 52 * k) local e = vec2(sx - 10 * k, sy - 48 * k)
  ui.drawLine(a, b, pc, 2 * k) ui.drawLine(b, c, pc, 2 * k) ui.drawLine(c, e, pc, 2 * k) ui.drawLine(e, a, pc, 2 * k)
  if reserve then ui.dummy(vec2(W, H)) end
  return W, H
end

-- 3D: the marks of a running tandem on the track (draw3d.tandemMarks): which car leads, the chase's line of
-- sight to the lead's door, the two outlines and the lead's line in front of the chase.
function TP.marks(tr, draw3d)
  if not tr or not tr.last or not draw3d or not draw3d.tandemMarks then return false end
  local L, C = tr.last.lead, tr.last.chase
  if not L or not C or not L.px or not C.px then return false end
  local function corners(s)
    if not (s.flx and s.frx and s.rrx and s.rlx) then return nil end
    return { { x = s.flx, z = s.flz }, { x = s.frx, z = s.frz }, { x = s.rrx, z = s.rrz }, { x = s.rlx, z = s.rlz } }
  end
  local path = {}
  local p = tr.path or {}
  for i = math.max(1, #p - 80), #p do path[#path + 1] = p[i] end
  draw3d.tandemMarks({
    lead = { corners = corners(L), y = L.py or 0, x = L.px, z = L.pz, label = 'LEAD' },
    chase = { corners = corners(C), y = C.py or 0, x = C.px, z = C.pz, label = 'CHASE' },
    door = tr.door, broken = tr.flags and tr.flags.straight == true, path = path,
  })
  return true
end

return TP
