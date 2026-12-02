-- CHT Drift Judge – qualifying table, Top 32 / 16 / 8 bracket and battle decisions (phase 2). Pure Lua.
--
-- Rules (archived answers):
--   qualifying: 2 runs, the better counts, two zero runs = out, a 3rd chance only by hand (A02, B01);
--   ranking: best run → second run → best run's Line, Angle, Style → the second's (DM 1.8 / C13);
--   bracket: Top 32 with byes (A11, B06 Challonge), standard seeding (1–32, 16–17, …), DM 1.10;
--   battle: 2 runs, everyone leads once; lead 60 / chase 40 (A05, DM 1.11); 2 judges, the 1st watches
--   the lead, the 2nd the chase; if they disagree: One More Time, at most once per battle, after it a
--   decision is a must (A03, A04, A13, DM 1.11, 1.14).

local B = {}

local function num(v) return tonumber(v) or 0 end

-- Qualifying table ----------------------------------------------------------------------------------
-- drivers: { { name, runs = { { final, zero, line, angle, style, time, source, zeroReason }, ... } }, ... }
-- manual: { [name] = { third = true (3rd chance), out = true (removed), back = true (counts despite 2 zeros) } }
-- Only the first 2 (3 with a 3rd chance) runs count, oldest first. Returns a ranked list:
-- { name, place, best, second, counted = {runs}, all, zeros, status = 'ok' | 'out' | 'norun' | 'removed', why }
function B.qualiTable(drivers, manual, opts)
  manual = manual or {}
  opts = opts or {}
  local list = {}
  for _, d in ipairs(drivers or {}) do
    local m = manual[d.name] or {}
    local runs, pos = {}, {}
    for i, r in ipairs(d.runs or {}) do runs[#runs + 1] = r; pos[r] = i end
    -- oldest first (runs in the same second: newest first in the list, as the Versenyzők tab keeps them)
    table.sort(runs, function(a, b)
      local ta, tb = tostring(a.time or ''), tostring(b.time or '')
      if ta ~= tb then return ta < tb end
      return pos[a] > pos[b]
    end)
    local limit = m.third and 3 or 2
    local counted = {}
    for i = 1, math.min(limit, #runs) do counted[#counted + 1] = runs[i] end
    local zeros = 0
    for _, r in ipairs(counted) do if r.zero then zeros = zeros + 1 end end
    local scored = {}
    for _, r in ipairs(counted) do scored[#scored + 1] = r end
    table.sort(scored, function(a, b)
      local fa, fb = a.zero and 0 or num(a.effective or a.final), b.zero and 0 or num(b.effective or b.final)
      if fa ~= fb then return fa > fb end
      if num(a.line) ~= num(b.line) then return num(a.line) > num(b.line) end
      if num(a.angle) ~= num(b.angle) then return num(a.angle) > num(b.angle) end
      return num(a.style) > num(b.style)
    end)
    local e = { name = d.name, counted = counted, all = #runs, zeros = zeros, best = scored[1], second = scored[2],
      connected = d.connected, carIndex = d.carIndex, third = m.third == true }
    if m.out then e.status, e.why = 'removed', 'kivéve (bírói döntés)'
    elseif #counted == 0 then e.status, e.why = 'norun', 'még nem futott'
    elseif zeros >= 2 and zeros == #counted and not m.back then e.status, e.why = 'out', 'két nullás kör – kiesett'
    else e.status = 'ok' end
    list[#list + 1] = e
  end
  local function val(r, f)
    if not r then return -1 end
    if f == 'final' then return r.zero and 0 or num(r.effective or r.final) end
    return r.zero and 0 or num(r[f])
  end
  table.sort(list, function(a, b)
    local ra, rb = a.status == 'ok' and 0 or (a.status == 'out' and 1 or (a.status == 'norun' and 2 or 3)),
      b.status == 'ok' and 0 or (b.status == 'out' and 1 or (b.status == 'norun' and 2 or 3))
    if ra ~= rb then return ra < rb end
    for _, part in ipairs({ { 'best', 'final' }, { 'second', 'final' }, { 'best', 'line' }, { 'best', 'angle' }, { 'best', 'style' },
      { 'second', 'line' }, { 'second', 'angle' }, { 'second', 'style' } }) do
      local x, y = val(a[part[1]], part[2]), val(b[part[1]], part[2])
      if x ~= y then return x > y end
    end
    return tostring(a.name):lower() < tostring(b.name):lower()
  end)
  local place = 0
  for _, e in ipairs(list) do
    if e.status == 'ok' then place = place + 1; e.place = place end
  end
  return list
end

-- Bracket -------------------------------------------------------------------------------------------
-- Standard seeding order: 1 and 2 meet only in the final, 1–4 only in the semi-finals, …
function B.seedOrder(size)
  local seeds = { 1, 2 }
  while #seeds < size do
    local n = #seeds * 2
    local nxt = {}
    for _, s in ipairs(seeds) do
      nxt[#nxt + 1] = s
      nxt[#nxt + 1] = n + 1 - s
    end
    seeds = nxt
  end
  return seeds
end

-- Bracket size for n qualified drivers: 4, 8, 16 or 32 (Top 32 at most).
function B.sizeFor(n)
  for _, s in ipairs({ 4, 8, 16, 32 }) do if n <= s then return s end end
  return 32
end

B.roundNames = { [32] = 'Top 32', [16] = 'Top 16', [8] = 'Top 8', [4] = 'Elődöntő', [2] = 'Döntő' }

-- seeds: list of names in qualifying order (1st = seed 1). Returns bracket:
-- { size, rounds = { { name, battles = { battle, ... } }, ... } }
-- battle = { id = 'r1b3', round, slot, a, b, seedA, seedB, runs = {}, votes = {}, omt = false, winner, bye }
function B.build(seeds, size)
  size = size or B.sizeFor(#seeds)
  local order = B.seedOrder(size)
  local br = { size = size, rounds = {} }
  local r = 1
  local count = size
  while count >= 2 do
    local round = { name = B.roundNames[count] or ('Top ' .. count), battles = {} }
    for i = 1, count / 2 do
      round.battles[i] = { id = string.format('r%db%d', r, i), round = r, slot = i, runs = {}, votes = {}, omt = false }
    end
    br.rounds[r] = round
    r = r + 1
    count = count / 2
  end
  local first = br.rounds[1].battles
  for i = 1, #first do
    local sa, sb = order[2 * i - 1], order[2 * i]
    local b = first[i]
    b.seedA, b.seedB = sa, sb
    b.a, b.b = seeds[sa], seeds[sb]
  end
  -- byes: the lone driver goes through without a battle (DM: a Bye Run is not judged)
  for _, b in ipairs(first) do
    if b.a and not b.b then b.winner, b.bye = 'a', true
    elseif b.b and not b.a then b.winner, b.bye = 'b', true end
  end
  B.propagate(br)
  return br
end

function B.battle(br, id)
  for _, round in ipairs(br and br.rounds or {}) do
    for _, b in ipairs(round.battles) do if b.id == id then return b end end
  end
  return nil
end

function B.winnerName(b)
  if not b or not b.winner then return nil end
  return b.winner == 'a' and b.a or b.b
end
function B.loserName(b)
  if not b or not b.winner then return nil end
  return b.winner == 'a' and b.b or b.a
end

-- Winners move to the next round (slot i of round r feeds slot ceil(i/2) of round r+1).
function B.propagate(br)
  for r = 1, #br.rounds - 1 do
    for i, b in ipairs(br.rounds[r].battles) do
      local nb = br.rounds[r + 1].battles[math.ceil(i / 2)]
      local w = B.winnerName(b)
      local seed = b.winner == 'a' and b.seedA or (b.winner == 'b' and b.seedB or nil)
      if i % 2 == 1 then
        if nb.a ~= w then nb.a, nb.seedA = w, seed; if not nb.done then nb.winner = nil end end
      else
        if nb.b ~= w then nb.b, nb.seedB = w, seed; if not nb.done then nb.winner = nil end end
      end
    end
  end
end

-- The next battle to run: round by round, the first with two drivers and no winner.
function B.nextBattle(br)
  for _, round in ipairs(br and br.rounds or {}) do
    for _, b in ipairs(round.battles) do
      if b.a and b.b and not b.winner then return b end
    end
  end
  return nil
end

function B.champion(br)
  local last = br and br.rounds[#br.rounds]
  return last and B.winnerName(last.battles[1]) or nil
end

-- Decision from the judges' votes (A03, A13, DM 1.11): votes = { [judge] = 'a' | 'b' | 'omt' }.
-- needed = number of judges. Returns 'a' | 'b' | 'omt' | 'pending' | 'deadlock', and a text.
function B.decide(votes, needed, omtUsed)
  needed = math.max(1, needed or 2)
  local n, ca, cb, co = 0, 0, 0, 0
  for _, v in pairs(votes or {}) do
    n = n + 1
    if v == 'a' then ca = ca + 1 elseif v == 'b' then cb = cb + 1 else co = co + 1 end
  end
  if n < needed then return 'pending', string.format('%d / %d bíró szavazott', n, needed) end
  local half = n / 2
  if ca > half then return 'a', 'többség' end
  if cb > half then return 'b', 'többség' end
  if not omtUsed then return 'omt', 'nincs egyértelmű győztes: One More Time' end
  -- after the OMT a winner must be named (DM 1.11): the judges have to agree, or the race director decides
  return 'deadlock', 'az OMT után dönteni kell: egyezzetek meg, vagy a versenyigazgató dönt'
end

-- F47 (0.5.1): how the judges voted. For every decided pair of runs the outcome is 'omt' (the first pair of a
-- battle that went to One More Time) or the winner's side; a judge's vote agrees when it is the outcome.
-- Returns { judges = { { name, votes, agree, omt, manual }, … } (most votes first), pairs = n, manual = n }.
-- manual = the decisions the race director made by hand (no majority after the OMT, or typed in).
function B.judgeStats(br)
  local by, order = {}, {}
  local pairs_, manual = 0, 0
  for _, r in ipairs(br and br.rounds or {}) do
    for _, b in ipairs(r.battles or {}) do
      if b.a and b.b and b.votes then
        -- decided by the votes: how = 'szavazás (…)'; anything else (the director's button) is by hand
        local how = b.decision and b.decision.how
        local isManual = how ~= nil and not tostring(how):find('^szavazás')
        if b.winner and isManual then manual = manual + 1 end
        for p = 1, 2 do
          local votes = b.votes['p' .. p]
          local outcome = nil
          if p == 1 and b.omt then outcome = 'omt' elseif (p == 2 or not b.omt) and b.winner then outcome = b.winner end
          if votes and outcome and next(votes) ~= nil then
            pairs_ = pairs_ + 1
            for judge, v in pairs(votes) do
              local s = by[judge]
              if not s then s = { name = judge, votes = 0, agree = 0, omt = 0, manual = 0 }; by[judge] = s; order[#order + 1] = judge end
              s.votes = s.votes + 1
              if v == outcome then s.agree = s.agree + 1 end
              if v == 'omt' then s.omt = s.omt + 1 end
              if isManual and p == (b.omt and 2 or 1) then s.manual = s.manual + 1 end
            end
          end
        end
      end
    end
  end
  local out = {}
  for _, n in ipairs(order) do out[#out + 1] = by[n] end
  table.sort(out, function(x, y) if x.votes ~= y.votes then return x.votes > y.votes end return x.name < y.name end)
  return { judges = out, pairs = pairs_, manual = manual }
end

-- Informational tandem score of a battle for each driver: lead part (max 60) from the run where the
-- driver led, chase part (max 40) from the run where the driver chased (DM 1.11 example: 55 + 30 = 85).
-- runs = { { lead = name, chase = name, leadPts = 0..60, chasePts = 0..40 }, ... } – the last pair counts
-- (after an OMT the OMT runs).
function B.suggestion(battle)
  local out = {}
  local runs = battle and battle.runs or {}
  local from = 1
  if #runs >= 4 then from = #runs - 1 end
  for i = from, #runs do
    local r = runs[i]
    if r and r.summary then
      local L, C = r.lead, r.chase
      out[L] = out[L] or { lead = nil, chase = nil }
      out[C] = out[C] or { lead = nil, chase = nil }
      out[L].lead = r.summary.leadPts
      out[C].chase = r.summary.chasePts
    end
  end
  for _, v in pairs(out) do
    if v.lead or v.chase then v.total = (v.lead or 0) + (v.chase or 0) end
  end
  return out
end

-- Rows for Challonge (seeded participant list) and for a results table.
function B.challongeText(seeds)
  local lines = {}
  for i, name in ipairs(seeds or {}) do lines[#lines + 1] = name end
  return table.concat(lines, '\n')
end

-- Classification (0.4.3, B05: „ki nyerte és ki hányadik volt”) ------------------------------------------
-- Winner 1., final loser 2., then the losers of each earlier round, among themselves by qualifying
-- place (DM: drivers out in the same round are classified by qualifying); while a round is not over,
-- its losers so far get the range (e.g. 5–8.). Qualified drivers left out of the bracket follow by
-- qualifying place, then those out of the qualifying (two zero runs, no place).
-- Without a bracket: the qualifying order. Returns
-- { { place = n | nil, range = '5–8' | nil, name, stage = 'Győztes' | 'Döntő' | 'Elődöntő' | 'Top 8' | … | 'Kvalifikáció', quali = n, out = bool }, … }
function B.standings(br, quali)
  local qplace, out, placed = {}, {}, {}
  for _, q in ipairs(quali or {}) do if q.place then qplace[q.name] = q.place end end
  local function qp(name) return qplace[name] or 999 end
  local inBracket = 0
  if br and br.rounds and #br.rounds > 0 then
    local R = #br.rounds
    local champ = B.champion(br)
    if champ then
      out[#out + 1] = { place = 1, name = champ, stage = 'Győztes', quali = qplace[champ] }
      placed[champ] = true
    end
    for r = R, 1, -1 do
      local round = br.rounds[r]
      local losers, done, real = {}, true, 0
      for _, b in ipairs(round.battles) do
        if not b.bye and (b.a or b.b) then
          if b.a and b.b then real = real + 1 end
          if b.winner and b.a and b.b then
            losers[#losers + 1] = B.loserName(b)
          else
            done = false
          end
        elseif not b.bye and not b.a and not b.b then
          done = false
        end
      end
      table.sort(losers, function(x, y)
        if qp(x) ~= qp(y) then return qp(x) < qp(y) end
        return tostring(x):lower() < tostring(y):lower()
      end)
      local first = #round.battles + 1
      local stage = r == R and 'Döntő' or (round.name or ('Top ' .. (#round.battles * 2)))
      local last = first + math.max(real, #losers) - 1
      for i, name in ipairs(losers) do
        local e = { name = name, stage = stage, quali = qplace[name] }
        if done or first == last then e.place = first + i - 1 else e.range = string.format('%d–%d', first, last) end
        out[#out + 1] = e
        placed[name] = true
      end
    end
    for _, round in ipairs(br.rounds) do
      for _, b in ipairs(round.battles) do
        if b.a then placed[b.a] = placed[b.a] or false end
        if b.b then placed[b.b] = placed[b.b] or false end
      end
    end
    for _, v in pairs(placed) do inBracket = inBracket + 1 end
  end
  -- qualified, but not in the bracket (or no bracket yet): by qualifying place
  local rest = {}
  for _, q in ipairs(quali or {}) do
    if q.place and placed[q.name] == nil then rest[#rest + 1] = q end
  end
  table.sort(rest, function(x, y) return x.place < y.place end)
  for i, q in ipairs(rest) do
    out[#out + 1] = { place = inBracket + i, name = q.name, stage = 'Kvalifikáció', quali = q.place,
      best = q.best and (q.best.zero and 0 or tonumber(q.best.final)) or nil }
  end
  for _, q in ipairs(quali or {}) do
    if q.status == 'out' and placed[q.name] == nil then
      out[#out + 1] = { name = q.name, stage = 'Kvalifikáció', out = true, why = q.why }
    end
  end
  return out
end

-- Still in the bracket (not out yet), in seed order.
function B.alive(br)
  local out, lost = {}, {}
  if not br or not br.rounds then return out end
  for _, round in ipairs(br.rounds) do
    for _, b in ipairs(round.battles) do
      if b.winner and b.a and b.b then lost[B.loserName(b)] = true end
    end
  end
  local seen = {}
  for _, round in ipairs(br.rounds) do
    for _, b in ipairs(round.battles) do
      for _, n in ipairs({ b.a or false, b.b or false }) do
        if n and not lost[n] and not seen[n] then seen[n] = true; out[#out + 1] = n end
      end
    end
  end
  return out
end

-- The classification as text (Discord / Facebook), one line per driver.
function B.standingsText(title, list)
  local lines = { title }
  local medal = { '🥇', '🥈', '🥉' }
  for _, e in ipairs(list or {}) do
    if e.out then
      lines[#lines + 1] = string.format('– %s (%s)', e.name, e.why or 'kiesett a kvalifikációban')
    else
      local pos = e.place and (medal[e.place] and (medal[e.place] .. ' ' .. e.place .. '.') or (e.place .. '.')) or ((e.range or '?') .. '.')
      lines[#lines + 1] = string.format('%s %s – %s%s', pos, e.name, e.stage,
        (e.quali and e.stage ~= 'Kvalifikáció') and string.format(' (kvali %d.)', e.quali) or (e.best and string.format(' (%.2f)', e.best) or ''))
    end
  end
  return table.concat(lines, '\n')
end

function B.resultsText(br)
  local lines = { 'Kör\tCsata\tA (kiemelés)\tB (kiemelés)\tGyőztes\tOMT\tMegjegyzés' }
  for r, round in ipairs(br and br.rounds or {}) do
    for i, b in ipairs(round.battles) do
      lines[#lines + 1] = table.concat({ round.name, tostring(i), (b.a or '–') .. (b.seedA and (' (' .. b.seedA .. ')') or ''),
        (b.b or '–') .. (b.seedB and (' (' .. b.seedB .. ')') or ''), B.winnerName(b) or '', b.omt and 'igen' or '',
        b.bye and 'továbbjutás ellenfél nélkül' or (b.note or '') }, '\t')
    end
  end
  return table.concat(lines, '\n')
end

return B
