-- Interface language (0.5.0, F41): Magyar (default) or English.
--
-- The program keeps building its texts in Hungarian (data, saved runs, the shared sheet, Discord and the
-- tests stay Hungarian). With English selected, the text-drawing ui.* functions are wrapped, and every text
-- is swapped for its English version right before it is drawn or measured:
--   1. exact text (the part before '##' of an ImGui label; the '##id' / '###id' suffix stays, so ids are stable)
--   2. a string.format template ("%d futás · %d nullás") → pattern → the English template with the same values
--   3. lines, ' · ' / ' – ' separated parts, one by one
--   4. fragments joined with `..` ("Futás kész: " .. score .. " pont") replaced inside the text
--   5. "Label: value" → the label translated
-- Results are cached (bounded). With Magyar selected the original ui functions are back: no cost at all.
local L = {}

local find, sub, byte, match, gsub, format = string.find, string.sub, string.byte, string.match, string.gsub, string.format

L.current = 'hu'
L.wrappedNames = {}
local active = false
local EX, TPL, FRAG, TFMT = nil, nil, nil, nil
local cache, cacheN = {}, 0
local CACHE_MAX = 6000
local originals = nil

L.languages = { { 'hu', 'Magyar' }, { 'en', 'English' } }

-- Template → Lua pattern. Specifiers become captures; the rest is literal.
local SPEC = '%%[%-%+ #0]*%d*%.?%d*[dsfgxXqi]'
local compileTemplate
compileTemplate = function(hu, en)
  local pat, kinds, lits, pos = { '^' }, {}, {}, 1
  local longest = ''
  while true do
    local a = find(hu, '%', pos, true)
    local lit
    if not a then lit = sub(hu, pos) else lit = sub(hu, pos, a - 1) end
    local litText = lit
    if a and sub(hu, a, a + 1) == '%%' then
      litText = lit .. '%'
      pat[#pat + 1] = (gsub(litText, '[%^%$%(%)%%%.%[%]%*%+%-%?]', '%%%0'))
      if #litText > #longest then longest = litText end
      pos = a + 2
    else
      pat[#pat + 1] = (gsub(litText, '[%^%$%(%)%%%.%[%]%*%+%-%?]', '%%%0'))
      if #litText > #longest then longest = litText end
      if not a then break end
      local s1, s2 = find(hu, SPEC, a)
      if s1 ~= a then return nil end
      local spec = sub(hu, s1, s2)
      local k = sub(spec, -1)
      if k == 's' or k == 'q' then
        pat[#pat + 1] = '(.-)'; kinds[#kinds + 1] = 's'
      elseif k == 'd' or k == 'i' then
        pat[#pat + 1] = '([%+%-]?%d+)'; kinds[#kinds + 1] = 'n'
      elseif k == 'x' or k == 'X' then
        pat[#pat + 1] = '(%x+)'; kinds[#kinds + 1] = 'n'
      else
        pat[#pat + 1] = '([%+%-]?[%d%.,]+[eE]?[%+%-]?%d*)'; kinds[#kinds + 1] = 'n'
      end
      pos = s2 + 1
    end
  end
  pat[#pat + 1] = '$'
  return { pat = table.concat(pat), en = en, kinds = kinds, anchor = #longest >= 3 and longest or nil, n = #kinds }
end

local function load()
  if EX then return true end
  local ok, d = pcall(require, 'src/lang_en')
  if not ok or type(d) ~= 'table' then
    ac.warn('CHT Drift Judge: no English texts (' .. tostring(d) .. ')')
    return false
  end
  EX, TPL, FRAG, TFMT = d.exact or {}, {}, d.fragments or {}, {}
  for _, t in ipairs(d.templates or {}) do
    local c = compileTemplate(t[1], t[2])
    if c then TPL[#TPL + 1] = c end
    TFMT[t[1]] = t[2]
  end
  return true
end

-- Is the UTF-8 character at / before byte i a letter? (ASCII letters and the Latin-1 / Latin Extended-A
-- letters, which cover the Hungarian ones; ×, ÷, punctuation, digits and spaces are not.)
local function letterAt(s, i)
  local c = byte(s, i)
  if not c then return false end
  if (c >= 65 and c <= 90) or (c >= 97 and c <= 122) then return true end
  if c >= 0x80 and c < 0xC0 then -- continuation byte: find the lead byte
    local j = i - 1
    while j > 0 do
      local d = byte(s, j)
      if d < 0x80 or d >= 0xC0 then c = d; i = j; break end
      j = j - 1
    end
  end
  if c >= 0xC3 and c <= 0xC9 then
    if c == 0xC3 then
      local c2 = byte(s, i + 1)
      if c2 == 0x97 or c2 == 0xB7 then return false end
    end
    return true
  end
  return false
end

local translate

-- English plural after a number 1 ("1 runs" → "1 run").
local SINGULAR = {
  errors = 'error', warnings = 'warning', runs = 'run', points = 'point', pilots = 'pilot', zones = 'zone',
  events = 'event', matches = 'match', ['to-dos'] = 'to-do', deviations = 'deviation', areas = 'area', items = 'item',
  rounds = 'round', judges = 'judge', settings = 'setting', sections = 'section', samples = 'sample', pixels = 'pixel',
  PCs = 'PC', wheels = 'wheel', restarts = 'restart', days = 'day', layouts = 'layout', seconds = 'second',
  corrections = 'correction', WARNINGS = 'WARNING', ['TO-DOS'] = 'TO-DO', pcs = 'pc', laps = 'lap', votes = 'vote',
  battles = 'battle', cars = 'car', minutes = 'minute', characters = 'character', metres = 'metre',
}
local function singular(chunk)
  return (gsub(chunk, '^( +)([%a%-]+)', function(sp, w) return sp .. (SINGULAR[w] or w) end, 1))
end

local function fillTemplate(t, caps, depth)
  local en, out, pos, k, one = t.en, {}, 1, 0, false
  local function lit(chunk)
    if one then chunk = singular(chunk); one = false end
    out[#out + 1] = chunk
  end
  while true do
    local a = find(en, '%', pos, true)
    if not a then lit(sub(en, pos)); break end
    lit(sub(en, pos, a - 1))
    if sub(en, a + 1, a + 1) == '%' then
      out[#out + 1] = '%'; pos = a + 2
    else
      local s1, s2 = find(en, SPEC, a)
      if s1 ~= a then
        out[#out + 1] = '%'; pos = a + 1
      else
        k = k + 1
        local v = caps[k] or ''
        if t.kinds[k] == 's' and depth < 3 then v = translate(v, depth + 1) end
        out[#out + 1] = v; pos = s2 + 1
        one = t.kinds[k] == 'n' and v == '1'
      end
    end
  end
  return table.concat(out)
end

local function splitOn(s, sep, depth)
  if not find(s, sep, 1, true) then return nil end
  local parts, pos, changed = {}, 1, false
  while true do
    local a, b = find(s, sep, pos, true)
    local part = a and sub(s, pos, a - 1) or sub(s, pos)
    local tr = part
    if part ~= '' then
      tr = translate(part, depth + 1)
      if tr == part and pos > 1 then
        -- the part may be known only with the separator in front (" · %d. változat")
        local t2 = translate(sep .. part, depth + 1)
        if t2 ~= sep .. part and sub(t2, 1, #sep) == sep then tr = sub(t2, #sep + 1) end
      end
    end
    if tr ~= part then changed = true end
    parts[#parts + 1] = tr
    if not a then break end
    pos = b + 1
  end
  if not changed then return nil end
  return table.concat(parts, sep)
end

-- Fragment boundary: a fragment that starts / ends with a letter must not continue a word.
local function boundaryOK(s, hu, a, b)
  if letterAt(hu, 1) and a > 1 and letterAt(s, a - 1) then return false end
  if letterAt(hu, #hu) and b < #s and letterAt(s, b + 1) then return false end
  return true
end

-- A fragment ("Futás kész: ", " pont") inside the text: the text around it is translated on its own.
-- mode 'edge': only a fragment at the start or the end; 'any': the longest one anywhere.
local function fragSplit(s, depth, mode)
  for i = 1, #FRAG do
    local f = FRAG[i]
    local hu = f[1]
    if #hu < #s then
      local a, b
      if mode == 'edge' then
        if sub(s, 1, #hu) == hu then a, b = 1, #hu
        elseif sub(s, -#hu) == hu then a, b = #s - #hu + 1, #s end
        if a and not boundaryOK(s, hu, a, b) then a = nil end
      else
        local init = 1
        while true do
          local x, y = find(s, hu, init, true)
          if not x then break end
          if boundaryOK(s, hu, x, y) then a, b = x, y; break end
          init = x + 1
        end
      end
      if a then
        local left, right = sub(s, 1, a - 1), sub(s, b + 1)
        if left ~= '' then left = translate(left, depth + 1) end
        if right ~= '' then right = translate(right, depth + 1) end
        return left .. f[2] .. right
      end
    end
  end
  return nil
end

-- Sentences joined together: the longest known first part ("…számít. " + "A „Saját” pipával …").
local function sentenceSplit(s, depth)
  local cuts, init = {}, 1
  while true do
    local a = find(s, '. ', init, true)
    if not a then break end
    cuts[#cuts + 1] = a + 1
    init = a + 2
  end
  for i = #cuts, 1, -1 do
    local p = cuts[i]
    local head, rest = sub(s, 1, p), sub(s, p + 1)
    if rest ~= '' then
      local th = EX[head] or EX[sub(head, 1, -2)]
      if th and not EX[head] then th = th .. ' ' end
      if not th then
        local t = translate(head, depth + 1)
        if t ~= head then th = t end
      end
      if th then return th .. translate(rest, depth + 1) end
    end
  end
  return nil
end

local PREFIXES = { '● ', '○ ', '▾ ', '▸ ', '▶ ', '◉ ', '✓ ', '✗ ', '• ', '★ ', '⚠ ', '→ ', '· ', '– ', '+ ', '− ', '* ' }

translate = function(s, depth)
  local e = EX[s]
  if e then return e end
  local k = find(s, '##', 1, true)
  if k then
    if k == 1 then return s end
    return translate(sub(s, 1, k - 1), depth) .. sub(s, k)
  end
  if not find(s, '[%a\128-\255]') then return s end
  local lead, core, trail = match(s, '^(%s*)(.-)(%s*)$')
  if core ~= s and core ~= '' then
    e = EX[core]
    if e then return lead .. e .. trail end
  end
  -- wrapped in brackets / quotes, or with closing punctuation: "(nincs ilyen pályaterv)", "betöltés)"
  lead, core, trail = match(s, '^([%s%(%[„\"]*)(.-)([%s%)%]%.,;:!%?”\"]*)$')
  if core and core ~= s and core ~= '' then
    e = EX[core]
    if e then return lead .. e .. trail end
  end
  for i = 1, #TPL do
    local t = TPL[i]
    if not t.anchor or find(s, t.anchor, 1, true) then
      if t.n == 0 then
        if match(s, t.pat) then return fillTemplate(t, {}, depth) end
      else
        local caps = { match(s, t.pat) }
        if caps[1] ~= nil then return fillTemplate(t, caps, depth) end
      end
    end
  end
  if depth >= 8 then return s end
  -- "12. Name", "● Name": the rest on its own
  local num, rest = match(s, '^(%d+%.%s+)(.+)$')
  if num then
    local r = translate(rest, depth + 1)
    if r ~= rest then return num .. r end
  end
  for i = 1, #PREFIXES do
    local p = PREFIXES[i]
    if sub(s, 1, #p) == p and #s > #p then
      local r = translate(sub(s, #p + 1), depth + 1)
      if r ~= sub(s, #p + 1) then return p .. r end
      break
    end
  end
  local r = fragSplit(s, depth, 'edge') or splitOn(s, '\n', depth) or splitOn(s, ' · ', depth)
  if r then return r end
  -- "Text (detail)": the two parts one by one
  if sub(s, -1) == ')' then
    local p
    local init = 1
    while true do
      local q = find(s, ' (', init, true)
      if not q then break end
      p = q; init = q + 1
    end
    if p and p > 1 then
      local head, tail = sub(s, 1, p - 1), sub(s, p)
      local th, tt = translate(head, depth + 1), translate(tail, depth + 1)
      if th ~= head or tt ~= tail then return th .. tt end
    end
  end
  r = sentenceSplit(s, depth) or fragSplit(s, depth, 'any') or splitOn(s, ' – ', depth)
  if r then return r end
  -- "Label: value"
  local a = find(s, ': ', 1, true)
  if a and a > 1 then
    local left, right = sub(s, 1, a - 1), sub(s, a + 2)
    local lt = EX[left .. ': '] or EX[left .. ':']
    if lt then
      if sub(lt, -1) ~= ' ' then lt = lt .. ' ' end
    else
      local tl = translate(left, depth + 1)
      if tl ~= left then lt = tl .. ': ' end
    end
    local rt = right ~= '' and translate(right, depth + 1) or right
    if lt or rt ~= right then return (lt or (left .. ': ')) .. rt end
  end
  return s
end

-- Translates one display text (identity with Magyar selected, or for anything that is not text).
function L.tr(s)
  if not active or type(s) ~= 'string' or s == '' then return s end
  local c = cache[s]
  if c then return c end
  local ok, r = pcall(translate, s, 0)
  if not ok or type(r) ~= 'string' then r = s end
  if cacheN >= CACHE_MAX then cache, cacheN = {}, 0 end
  cache[s] = r
  cacheN = cacheN + 1
  return r
end

-- A slider / format string (e.g. 'Kapu szélesség: %.0f m'): exact lookup only.
function L.fmt(s)
  if not active or type(s) ~= 'string' then return s end
  return EX[s] or TFMT[s] or s
end

function L.active() return active end
L._compile = function(hu, en) return compileTemplate(hu, en) end

-- Text-drawing ui functions: argument positions that carry text.
local WRAP = {
  text = { 1 }, textColored = { 1 }, textWrapped = { 1 }, textDisabled = { 1 }, bulletText = { 1 }, labelText = { 1, 2 },
  setTooltip = { 1 }, button = { 1 }, smallButton = { 1 }, checkbox = { 1 }, radioButton = { 1 }, selectable = { 1 },
  tabItem = { 1 }, inputText = { 1 }, combo = { 1, 2 }, menuItem = { 1 }, header = { 1 }, treeNode = { 1 },
  dwriteText = { 1 }, dwriteDrawText = { 1 }, dwriteTextWrapped = { 1 }, dwriteTextAligned = { 1 },
  dwriteDrawTextClipped = { 1 }, measureDWriteText = { 1 }, textAligned = { 1 }, drawText = { 1 }, drawTextClipped = { 1 },
  toast = { 2 },
}

local function wrapper(f, pos)
  local tr = L.tr
  if #pos == 1 and pos[1] == 1 then
    return function(a, ...) return f(tr(a), ...) end
  elseif #pos == 1 and pos[1] == 2 then
    return function(a, b, ...) return f(a, tr(b), ...) end
  end
  return function(a, b, ...) return f(tr(a), tr(b), ...) end
end

local function install()
  if originals or type(ui) ~= 'table' then return end
  originals = {}
  for name, pos in pairs(WRAP) do
    local f = ui[name]
    if type(f) == 'function' then
      originals[name] = f
      ui[name] = wrapper(f, pos)
      L.wrappedNames[#L.wrappedNames + 1] = name
    end
  end
  local slider = ui.slider
  if type(slider) == 'function' then
    originals.slider = slider
    ui.slider = function(label, v, mn, mx, fmt, ...) return slider(L.tr(label), v, mn, mx, L.fmt(fmt), ...) end
  end
end

local function uninstall()
  if not originals then return end
  for name, f in pairs(originals) do ui[name] = f end
  originals = nil
  L.wrappedNames = {}
end

-- Switches the interface language ('hu' | 'en'). Unknown values mean Magyar.
function L.set(lang)
  lang = lang == 'en' and 'en' or 'hu'
  if lang == L.current and (lang == 'hu' or active) then return end
  cache, cacheN = {}, 0
  if lang == 'en' and load() then
    install()
    active = true
    L.current = 'en'
  else
    uninstall()
    active = false
    L.current = 'hu'
  end
end

function L.cacheSize() return cacheN end

-- For the tests: how many texts are in the dictionary.
function L.stats()
  if not EX then return 0, 0, 0 end
  local n = 0
  for _ in pairs(EX) do n = n + 1 end
  return n, #TPL, #FRAG
end

return L
