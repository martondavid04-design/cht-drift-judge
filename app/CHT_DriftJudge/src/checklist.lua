-- CHT Drift Judge – before the competition (0.5.0, F01): what is ready and what is missing, at a glance,
-- on top of the Verseny tab (for the race director). Each item: { ok = true | false | nil (= just a note),
-- text, tip }. Nothing here changes anything – the buttons next to the items only jump to the place where it
-- can be done.

local platform = require('src/platform')

local C = {}

local function connected(idx)
  local ok, c = pcall(ac.getCar, idx)
  return ok and c ~= nil and c.isConnected ~= false
end

local function nameOf(idx)
  local ok, n = pcall(ac.getDriverName, idx)
  return ok and n and tostring(n) or '?'
end

-- REQUIRED in the server's [SCRIPT_…] section (online only): 1 = the program is a must (B12), nil = unknown.
function C.required()
  if not platform.online or not ac.configValues then return nil end
  local ok, vals = pcall(ac.configValues, { REQUIRED = -1 })
  if not ok or type(vals) ~= 'table' then return nil end
  local v = tonumber(vals.REQUIRED)
  if v == nil or v < 0 then return nil end
  return v == 1
end

function C.items(app)
  local E = app.event
  local ev = E and E.ev
  local N = app.netsync
  local out = {}
  local function add(ok, text, tip) out[#out + 1] = { ok = ok, text = text, tip = tip } end

  -- messages between the PCs (AssettoServer)
  local okS, sim = pcall(ac.getSim)
  local msgs = okS and sim and sim.directMessagingAvailable == true
  add(msgs, msgs and 'Üzenetek a gépek között: rendben' or 'Üzenetek a gépek között: NEM elérhetők',
    'A szavazatok, a pilóták eredményei és a hívások üzenetben mennek (AssettoServer, EnableClientMessages). Enélkül a verseny nem működik rendesen.')

  -- the competition's layout is loaded here
  if ev then
    local same = app.layout and (ev.layout == '' or app.layout.name == ev.layout)
    add(same, same and ('Pályaterv: ' .. tostring(ev.layout)) or string.format('Pályaterv: most „%s” van betöltve, a versenyé „%s”', tostring(app.layout and app.layout.name), tostring(ev.layout)),
      'A kvalifikáció és a tandem mérés a betöltött pályatervvel számol (Pálya fül 1. lépés).')
  end

  -- everyone scores with the same layout and program (F02)
  local okN, n = pcall(function() return sim.carsCount end)
  local others, diffLayout, diffVersion, noProgram = 0, {}, {}, {}
  for i = 1, (okN and n or 1) - 1 do
    if connected(i) then
      local okC, c = pcall(ac.getCar, i)
      if not (okC and c and c.isAIControlled == true) then
        others = others + 1
        local p = N and N.peer and N.peer(i)
        if not p then
          noProgram[#noProgram + 1] = nameOf(i)
        else
          if p.appVersion ~= '' and p.appVersion ~= app.version then diffVersion[#diffVersion + 1] = string.format('%s (%s)', nameOf(i), p.appVersion) end
          local mm = N.layoutMismatch and N.layoutMismatch(i)
          if mm then diffLayout[#diffLayout + 1] = string.format('%s (%s)', nameOf(i), mm.name ~= '' and mm.name or '?') end
        end
      end
    end
  end
  add(#noProgram == 0, #noProgram == 0 and string.format('A program mindenkinél fut (%d gép)', others + 1)
    or ('Nem jelzett a programja: ' .. table.concat(noProgram, ', ')),
    'Minden gép, amin fut a program, belépéskor jelez. Akinél nem jelzett, ott nem fut (vagy épp most lépett be): a versenyen REQUIRED = 1 kell.')
  add(#diffVersion == 0, #diffVersion == 0 and ('Programverzió mindenkinél: ' .. app.version) or ('Más programverzió: ' .. table.concat(diffVersion, ', ')),
    'Régi telepített app fut nála: frissítse a mappát (vagy nevezze át, és a szerverről kapott változat fut).')
  add(#diffLayout == 0, #diffLayout == 0 and 'Pályaterv mindenkinél ugyanaz' or ('Más pályaterv: ' .. table.concat(diffLayout, ', ')),
    'Más zónákkal más pont jön ki. Nála: Pálya fül → a verseny pályatervének betöltése, vagy „Frissítés a szerverről”.')

  -- judges and the broadcaster on the server
  if ev then
    local needed = E.judgeNeeded()
    local on = {}
    for _, j in ipairs(ev.judges or {}) do
      local idx = E.carOf(j)
      if idx ~= nil and connected(idx) then on[#on + 1] = j end
    end
    add(#on >= needed, string.format('Bírók fent: %d / %d%s', #on, needed, #on > 0 and (' (' .. table.concat(on, ', ') .. ')') or ''),
      'A verseny bírói (Verseny fül → Beállítások → Kijelölt bírók): legalább annyi legyen fent, ahány szavazat kell a döntéshez.')
  end
  local streamer = nil
  for idx, p in pairs(N and N.peers or {}) do
    local r = app.roles and app.roles.roleOf and app.roles.roleOf(p.steamId)
    if (r == 'streamer' or p.role == 'streamer') and N.peer(idx) then streamer = p.name end
  end
  if platform.serverRole() == 'streamer' then streamer = nameOf(0) end
  add(streamer ~= nil and true or nil, streamer and ('Közvetítő gép fent: ' .. streamer) or 'Közvetítő gép: nincs fent (ha lesz közvetítés)',
    'A közvetítő szerepet a szerveradmin adja a Versenyzők fülön; a közvetítői HUD a Verseny fülön kapcsolható.')

  -- server settings (B12): the points hidden from the pilots, the program required
  if platform.online then
    local hidden = not platform.flag('pilotScores')
    add(hidden, hidden and 'A pontok rejtve a pilóták elől (pilotScores = 0)' or 'A pilóták látják a pontokat (pilotScores = 1)',
      'Versenyen a pontokat csak a bírók és a közvetítő látják: a szerver CSP Extra Options [SCRIPT_1] részében pilotScores = 0.')
    local req = C.required()
    add(req == true and true or (req == false and false or nil), req == true and 'A program kötelező (REQUIRED = 1)'
      or (req == false and 'A program nem kötelező (REQUIRED = 0)' or 'REQUIRED: nem olvasható ki ezen a gépen'),
      'Versenyen REQUIRED = 1 (B12): akinél nem töltődik be a program, nem léphet be.')
  end

  -- Discord, championship
  if ev then
    add(nil, ev.discord ~= false and 'Discord: az állás a csatornára megy' or 'Discord: kikapcsolva ennél a versenynél',
      'Verseny fül → Beállítások. A webhookot a táblázat scriptjében kell beállítani.')
    add(nil, (ev.season or '') ~= '' and string.format('Bajnokság: %s%s', ev.season, (ev.round or '') ~= '' and (' · ' .. ev.round) or '') or 'Nem bajnoki verseny',
      'Verseny fül → Beállítások → Bajnokság: azonos nevű versenyek pontjai összeadódnak (a táblázat számolja).')
  end
  return out
end

-- 'ok' | 'warn' | 'error' and the number of problems
function C.summary(items)
  local bad, notes = 0, 0
  for _, it in ipairs(items) do
    if it.ok == false then bad = bad + 1 elseif it.ok == nil then notes = notes + 1 end
  end
  return bad == 0 and 'ok' or 'error', bad
end

return C
