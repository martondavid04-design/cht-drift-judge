-- CHT Drift Judge – old program warning (0.5.2, F65: „akinél régebbi verzió fut, annak a képernyőjén (és a
-- chatben) szól a program, hogy frissítsen”). Every PC sends its program version in its hello
-- (cht.driftjudge.hello.v1, src/netsync.lua), so:
--   * a PC that sees a newer version on someone else's PC knows it is behind → a banner on its own screen
--     (big for 20 s, then again every 10 minutes for 10 s; a line on the HUD all the time) – the online
--     version gets the new program by leaving and rejoining the server, the installed app needs the new zip;
--   * one PC writes into the server chat, once for every old program it sees (also for a 0.5.1 PC, which has no
--     banner yet): the server admin or race director with the newest version, the one on the lowest server slot
--     when there are several – so the chat is not flooded. Beállítások → „Régi program: üzenet a chatben”.

local platform = require('src/platform')
local callable = require('src/fn').callable

local V = {}
V.clockFn = nil
local function clock() return (V.clockFn or os.clock)() end
V.bigFor, V.repeatEvery, V.smallFor = 20, 600, 10
V.chatGap = 3
V.outdated = nil      -- { mine, newest, by (name), at, shownAt }
V.notified = {}       -- [steamId or name .. '|' .. version] = true: already told in the chat
V.sent = {}           -- chat messages sent (tests)
local app = nil
local nextCheck, lastChat = 0, -100

function V.init(a) app = a end

local function N() return app and app.netsync end
local function E() return app and app.event end

-- the connected peers with a version: { idx, name, version, role, steamId }
local function peers()
  local out = {}
  local ns = N()
  if not ns or not ns.peers then return out end
  for idx, p in pairs(ns.peers) do
    if ns.peer and ns.peer(idx) and type(p.appVersion) == 'string' and p.appVersion ~= '' then
      out[#out + 1] = { idx = idx, name = p.name or '?', version = p.appVersion, role = p.role or '', steamId = p.steamId }
    end
  end
  table.sort(out, function(a, b) return a.idx < b.idx end)
  return out
end
V.peers = peers

local function slotOf(i)
  local ev = E()
  if ev and ev.sessionOf then return ev.sessionOf(i) or i end
  return i
end

-- Is this PC the one that writes into the chat? (admin or race director, newest version, lowest slot among them)
function V.isAnnouncer()
  if not app or not platform.online then return false end
  if app.settings and app.settings.ui and app.settings.ui.versionChat == false then return false end
  local ev = E()
  local director = ev and ev.isDirector and ev.isDirector() or false
  local role = platform.serverRole and platform.serverRole() or nil
  if not (director or role == 'admin') then return false end
  local mySlot = slotOf(0)
  for _, p in ipairs(peers()) do
    if (p.role == 'admin' or p.role == 'judge') and not platform.versionLess(p.version, app.version) then
      local s = slotOf(p.idx)
      if s and mySlot and s < mySlot then return false end
    end
  end
  return true
end

-- Every frame (checks once a second).
function V.update()
  if not app then return end
  local t = clock()
  if t < nextCheck then return end
  nextCheck = t + 1
  local mine = app.version or ''
  local newest, by = mine, nil
  local list = peers()
  for _, p in ipairs(list) do
    if platform.versionLess(newest, p.version) then newest, by = p.version, p.name end
  end
  if newest ~= mine and platform.versionLess(mine, newest) then
    if not V.outdated or V.outdated.newest ~= newest then
      V.outdated = { mine = mine, newest = newest, by = by, at = t, shownAt = t }
      if app.status then app.status(string.format('Régebbi program fut nálad (%s) – a szerveren már %s van. Lépj ki és vissza a szerverre (a telepített appnál: az új zip).', mine, newest), rgbm(1, 0.62, 0.22, 1), 20) end
    end
  else
    V.outdated = nil
  end
  -- the chat: one PC tells everyone who runs an older program (once per pilot and version)
  if V.outdated or not callable(ac.sendChatMessage) or t - lastChat < V.chatGap then return end
  if not V.isAnnouncer() then return end
  for _, p in ipairs(list) do
    if platform.versionLess(p.version, mine) then
      local key = tostring(p.steamId or p.name) .. '|' .. p.version
      if not V.notified[key] then
        V.notified[key] = true
        lastChat = t
        local msg = string.format('CHT Drift Judge: %s – régebbi program fut nálad (%s, a szerveren %s). Lépj ki és vissza a szerverre, vagy frissítsd a telepített appot.', p.name, p.version, mine)
        if #msg > 190 then
          local cut = 190
          while cut > 1 and msg:byte(cut + 1) and msg:byte(cut + 1) >= 128 and msg:byte(cut + 1) < 192 do cut = cut - 1 end
          msg = msg:sub(1, cut)
        end
        V.sent[#V.sent + 1] = msg
        pcall(ac.sendChatMessage, msg)
        return
      end
    end
  end
end

-- The banner for the full-screen overlay (src/ui_call.lua): big at first, then every 10 minutes, or nil.
function V.banner()
  local o = V.outdated
  if not o then return nil end
  local t = clock()
  local since = t - o.at
  local show = since < V.bigFor or (since % V.repeatEvery) < V.smallFor
  if not show then return nil end
  return {
    text = 'RÉGI PROGRAM – FRISSÍTS',
    sub = string.format('Nálad %s fut, a szerveren már %s. Lépj ki és vissza a szerverre (telepített app: az új zip).', o.mine, o.newest),
    big = since < V.bigFor,
  }
end

-- One line for the HUD while this PC is behind.
function V.hudText()
  local o = V.outdated
  if not o then return nil end
  return string.format('Régi program (%s) – a szerveren %s: lépj ki és vissza', o.mine, o.newest)
end

function V._reset() V.outdated, V.notified, V.sent = nil, {}, {}; nextCheck, lastChat = 0, -100 end

return V
