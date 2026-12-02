"""Smoke tests for 0.5.1 – part 2: the new features, each checked for what it should do.
  no website (F28 removed): no „Weboldal” button, no website function; the data comes into the game instead
  F42  3D replay of a run (this run, + own best / TOP 1, the last tandem run): play, pause, speed, scrubbing
  F43  the judges' decision on the broadcast: the winner with every judge's vote, ONE MORE TIME, voting
  F45  the competition's moments in the game chat (director's PC only, spaced, can be switched off)
  F46  pilot card on the Versenyzők fül (runs, progress graph, best per track, podiums, battles)
  F47  the judges' agreement with the decisions (this competition + every competition)
  F48  „Következő csata” card on the broadcast (auto before the first run, or chosen by the director)
  F49  head-to-head: the data sheet's earlier battles + this competition's, without counting one twice
  F52  layout versions compared (another layout here / an earlier upload): the list and the 3D overlay
  F53  run conditions (tyres, pressures, temperatures, time of day, weather, grip): result, sheet column
  F55  the live standing for the Discord message: the uploaded competition has who is on now
  + the tandem lines carry the cars' heading (for the replay)
The data sheet script's 0.5.1 parts: node tests/gs_051.js (run from here too).

Run: python3 tests/smoke_051b.py   (after python3 tools/build.py)
"""
import functools
import json
import math
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import errors  # noqa: E402
from smoke_038 import req, lua_list, online_base  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first, posts_of, sent_with, drive_pair, ME  # noqa: E402
from smoke_042 import drive_biased  # noqa: E402
from smoke_051 import COLLECT, drawn  # noqa: E402
from smoke_050 import COLLECT_UI, drawn_texts, left_hungarian  # noqa: E402

FAILS = []
OKS = []
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'app', 'CHT_DriftJudge')


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


FAKE = """
STUB.chat = {}
ac.sendChatMessage = function(m) STUB.chat[#STUB.chat + 1] = m end
STUB.lines, STUB.texts3d = 0, {}
render.debugLine = function() STUB.lines = STUB.lines + 1 end
render.debugText = function(p, t) STUB.texts3d[#STUB.texts3d + 1] = tostring(t) end
-- the data sheet's answers come later (as in the game): STUB.deferWeb(true) holds them, (false) lets them go
function STUB.deferWeb(on)
  if on then
    STUB._get = STUB._get or web.get
    STUB.deferred = {}
    web.get = function(url, h, cb)
      if type(h) == 'function' then cb = h end
      STUB.webRequests[#STUB.webRequests + 1] = url
      STUB.deferred[#STUB.deferred + 1] = { url = url, cb = cb }
    end
  else
    if STUB._get then web.get = STUB._get end
    local d = STUB.deferred or {}
    STUB.deferred = nil
    for _, r in ipairs(d) do
      local body = STUB.webResponses[r.url]
      r.cb(nil, body and { status = 200, body = body, headers = {} } or { status = 404, body = '', headers = {} })
    end
  end
end
-- two runs of the battle's current pair (the director then decides by the votes)
function STUB.fakeRuns(b)
  local pair = b.omt and 2 or 1
  b.runs = b.runs or {}
  for i = 1, 2 do
    b.runs[#b.runs + 1] = { n = #b.runs + 1, pair = pair, lead = i == 1 and b.a or b.b, chase = i == 1 and b.b or b.a, deductions = {} }
  end
end
"""


def director(cars=4, judges=('Bíró A', 'Bíró B')):
    """Director's PC with a competition, three qualified pilots and two judges (assigned by name)."""
    L, g, stub, app = app_base(cars=cars)
    fake_clock(L)
    L.execute(FAKE)
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    E.create('CHT próba')
    E.ev.judges = L.table_from(list(judges))
    for i in range(1, cars + 1):
        receive_run(L, N, i, 10 + i, 90 - i * 5, 50, 15, 15)
    advance(stub, 3)
    return L, g, stub, app, E, N


def chat_list(stub):
    return [str(stub.chat[i]) for i in range(1, len(stub.chat) + 1)]


def decide(L, stub, E, b, votes):
    """Two runs of the battle's pair, then the votes (judge → 'a' | 'b' | 'omt')."""
    stub.fakeRuns(b)
    for j, v in votes.items():
        E.addVote(b.id, E.pairOf(b), j, v)


# ---------------------------------------------------------------------------------------------------
def website_gone():
    print('Nincs weboldal (F28 kivéve): nincs „Weboldal” gomb, nincs weboldal-függvény:')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT)
    check(E.openWebsite is None, 'E.openWebsite nincs többé')
    V = req(L, 'src/ui_event')
    D = req(L, 'src/ui_drivers')
    first(E.buildBracket(4))

    def all_views():
        for v in ('quali', 'bracket', 'battle', 'standings', 'log'):
            V.setView(v)
            V.drawTab(app)
        D.drawTab(app)
    texts = drawn(L, g, all_views)
    web = [t for t in texts if 'eboldal' in t or '?page=' in t]
    check(len(texts) > 50 and not web, 'a Verseny fül minden nézete és a Versenyzők fül: sehol „Weboldal” (%d szöveg)' % len(texts))
    src_hits = []
    for root, _, files in os.walk(os.path.join(SRC, 'src')):
        for f in files:
            if f.endswith('.lua') and f != 'lang_en.lua':
                t = open(os.path.join(root, f), encoding='utf-8').read()
                # (the help says „Weboldal nincs: …”, and a search for „weboldal” finds it – that one is meant)
                if '?page=' in t or 'openWebsite' in t or ('eboldal' in t and f != 'help.lua'):
                    src_hits.append(f)
    check(not src_hits, 'a forrásban sincs (?page=, openWebsite, weboldal-gomb): %s' % (src_hits or 'sehol'))
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def chat_messages():
    print('Chat-üzenetek a játékban (F45):')
    L, g, stub, app, E, N = director()
    seq = iter([0.0, 0.0, 0.0])
    first(E.drawOrder(L.eval('function(f) return f end')(lambda: next(seq, 0.0))))
    advance(stub, 2)
    msgs = chat_list(stub)
    now, nxt = E.orderNow()
    check(msgs and msgs[0] == '[CHT] Kvalifikáció: most %s, készül: %s' % (now, nxt), 'kvali-hívás: „%s”' % (msgs[0] if msgs else '–'))
    first(E.buildBracket(4))
    b, cur = E.current()
    stub.chat = L.table()
    # a burst: arm + call + decision in the same moment → one by one, 1.5 s apart
    E.chat('egy')
    E.chat('kettő')
    E.chat('három')
    stub.frameStep(1 / 60)
    n1 = len(stub.chat)
    advance(stub, 1.0)
    n2 = len(stub.chat)
    advance(stub, 3.5)
    n3 = len(stub.chat)
    check(n1 == 1 and n2 == 1 and n3 == 3, 'sorban, legfeljebb 1,5 mp-enként egy (%d → %d → %d)' % (n1, n2, n3))
    stub.chat = L.table()
    decide(L, stub, E, b, {'Bíró A': 'a', 'Bíró B': 'a'})
    advance(stub, 2)
    msgs = chat_list(stub)
    check(msgs and msgs[-1] == '[CHT] %s továbbjut (%s ellen, 2–0)' % (b.a, b.b), 'döntés: „%s”' % (msgs[-1] if msgs else '–'))
    # OMT
    b2 = first(E.ev.bracket.rounds[1].battles[2])
    E.select(b2.id)
    stub.chat = L.table()
    decide(L, stub, E, b2, {'Bíró A': 'omt', 'Bíró B': 'b'})
    advance(stub, 2)
    msgs = chat_list(stub)
    check(b2.omt is True and msgs and msgs[-1] == '[CHT] One More Time: %s – %s' % (b2.a, b2.b), 'OMT: „%s”' % (msgs[-1] if msgs else '–'))
    decide(L, stub, E, b2, {'Bíró A': 'b', 'Bíró B': 'b'})
    advance(stub, 2)
    # the final → the result
    fin = E.ev.bracket.rounds[2].battles[1]
    E.select(fin.id)
    stub.chat = L.table()
    decide(L, stub, E, fin, {'Bíró A': 'b', 'Bíró B': 'a'})   # no majority → OMT
    decide(L, stub, E, fin, {'Bíró A': 'a', 'Bíró B': 'a'})
    advance(stub, 6)
    msgs = chat_list(stub)
    res = [m for m in msgs if m.startswith('[CHT] Végeredmény: ')]
    check(E.ev.phase == 'done' and res and res[0].startswith('[CHT] Végeredmény: 1. %s, 2. %s' % (fin.a, fin.b)), 'végeredmény: „%s”' % (res[0] if res else msgs))
    # switched off: nothing; a long name is cut at a character boundary
    E.setChat(False)
    stub.chat = L.table()
    E.chat('nem megy ki')
    advance(stub, 2)
    check(len(stub.chat) == 0 and E.ev.chat is False, '„Chat-üzenetek” kikapcsolva: nem megy ki semmi')
    E.setChat(True)
    E.chat('ő' * 200)
    advance(stub, 2)
    m = str(stub.chat[len(stub.chat)])
    check(len(m.encode('utf-8')) <= 194 and m.endswith('…') and '�' not in m, 'hosszú üzenet levágva, ép karakterhatáron (%d bájt)' % len(m.encode('utf-8')))
    # a follower PC (not the director) sends nothing
    L2, g2, stub2, app2 = online_base({'layout': 'Teszt'}, steam_id=ME)
    L2.execute(FAKE)
    E2 = req(L2, 'src/event')
    E2.ev = L2.table_from({'id': 'v1', 'director': L2.table_from({'name': 'Valaki más'}), 'name': 'x'})
    check(E2.chat('x') is False, 'követő gépen nem küld chatet')
    check(not errors(g) and not errors(g2), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def broadcast_banner():
    print('Közvetítés: a bírók döntése a képen – győztes a szavazatokkal, ONE MORE TIME, szavazás (F43):')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT)
    B = req(L, 'src/ui_broadcast')
    app.settings.ui.broadcastScreen = 'battle'
    first(E.buildBracket(4))
    b, cur = E.current()

    def draw():
        B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080)
    # voting: how many voted, never who for whom
    stub.fakeRuns(b)
    E.ev.current.state = 'voting'
    E.addVote(b.id, 1, 'Bíró A', 'a')
    t = drawn(L, g, draw)
    check(B.lastPanels.banner == 'voting' and 'A BÍRÓK DÖNTENEK…' in t and '1 / 2 szavazat' in t and not any('Bíró A' in x for x in t),
          'szavazás alatt: „A BÍRÓK DÖNTENEK…”, 1 / 2 szavazat – a szavazat maga nem látszik')
    # One More Time: the first pair's votes
    E.addVote(b.id, 1, 'Bíró B', 'omt')          # 1 – OMT: no majority → One More Time
    E.ev.current.state = 'idle'
    t = drawn(L, g, draw)
    check(b.omt is True and B.lastPanels.banner == 'omt' and 'ONE MORE TIME' in t and any(('Bíró A: %s' % b.a) in x and 'Bíró B: One More Time' in x for x in t),
          'OMT: „ONE MORE TIME” és az első pár szavazatai (Bíró A: %s · Bíró B: One More Time)' % b.a)
    # the deciding pair: the winner with every vote and the score
    stub.fakeRuns(b)
    E.addVote(b.id, 2, 'Bíró A', 'b')
    E.addVote(b.id, 2, 'Bíró B', 'b')
    t = drawn(L, g, draw)
    want = 'TOVÁBBJUT: %s  (2–0)' % b.b
    check(b.winner == 'b' and B.lastPanels.banner == 'winner' and want in t, 'döntés: „%s”' % want)
    check(any(('Bíró A: %s' % b.b) in x and ('Bíró B: %s' % b.b) in x for x in t), 'alatta minden bíró szavazata')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def next_battle():
    print('Közvetítés: „Következő csata” kártya (F48) az egymás elleni mérleggel (F49):')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT)
    B = req(L, 'src/ui_broadcast')
    H = req(L, 'src/history')
    first(E.buildBracket(4))
    b, cur = E.current()
    url = H.url('h2h', L.table_from({'a': min(b.a, b.b), 'b': max(b.a, b.b)}))
    stub.webResponses[url] = json.dumps({'ok': True, 'a': min(b.a, b.b), 'b': max(b.a, b.b), 'wa': 1, 'wb': 2,
                                         'list': [{'event': 'Régi', 'date': '2026-11-01', 'round': 'Top 4', 'winner': min(b.a, b.b), 'omt': False},
                                          {'event': 'Régi 2', 'date': '2026-11-08', 'round': 'Top 4', 'winner': max(b.a, b.b), 'omt': False},
                                          {'event': 'Régi 3', 'date': '2026-11-15', 'round': 'Döntő', 'winner': max(b.a, b.b), 'omt': True}]})
    check(B.screen(app) == 'next', 'automatikus: a kiválasztott csata első futása előtt a kártya')
    stub.deferWeb(True)
    first_draw = drawn(L, g, lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    stub.deferWeb(False)
    t = drawn(L, g, lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    check('KÖVETKEZŐ CSATA' in t and b.a in t and b.b in t and 'VS' in t, 'a kártya: „KÖVETKEZŐ CSATA”, a két név, VS')
    qa = next(e for e in lua_list(E.qualiTable()) if e.name == b.a)
    check(any(x.startswith('kvali %d.' % qa.place) for x in t), 'kvalifikációs hely és pont (kvali %d.)' % qa.place)
    wa = 1 if b.a == min(b.a, b.b) else 2
    wb = 3 - wa
    check(('Egymás elleni mérleg: betöltés…' in first_draw) and ('Egymás ellen: %s %d – %d %s' % (b.a, wa, wb, b.b)) in t,
          'egymás ellen (a táblázatból): „%s %d – %d %s” (előtte „betöltés…”)' % (b.a, wa, wb, b.b))
    check('HAMAROSAN' in t, 'még nincs élesítve: „HAMAROSAN”')
    # armed → the battle screen
    E.ev.current.state = 'armed'
    check(B.screen(app) == 'battle', 'élesítéskor: a csata képe')
    E.ev.current.state = 'idle'
    # decided → after the bracket the next battle again, with how they got here
    decide(L, stub, E, b, {'Bíró A': 'a', 'Bíró B': 'a'})
    b2 = E.ev.bracket.rounds[1].battles[2]
    decide(L, stub, E, b2, {'Bíró A': 'b', 'Bíró B': 'b'})
    fin = E.ev.bracket.rounds[2].battles[1]
    E.select(fin.id)
    E.setScreen('next')
    check(E.requestedScreen() == 'next', 'a versenyigazgató a „Következő csata” képet választja')
    t = drawn(L, g, lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    rn = E.ev.bracket.rounds[1].name
    check(B.lastScreen == 'next' and ('%s: %s ellen' % (rn, b.b)) in t, 'a döntő kártyáján: hogyan jutott ide („%s: %s ellen”)' % (rn, b.b))
    msg = sent_with(stub, 'cht.driftjudge.evt.v1')[-1]
    check(msg.screen == 5, 'az élő üzenetben a kép kódja 5 (a közvetítő gépe is ezt mutatja)')
    # a follower (the broadcaster's PC) with the director's message
    L2, g2, stub2, app2 = online_base({'layout': 'Teszt'}, steam_id=ME)
    E2 = req(L2, 'src/event')
    stub2.deliverFrom(1, 'cht.driftjudge.evt.v1', L2.table_from({'eventId': 'v1', 'rev': 1, 'director': 1, 'battle': '', 'carA': 255, 'carB': 255,
                                                                'lead': 0, 'phase': 0, 'run': 0, 'pair': 1, 'winner': 0, 'screen': 5}))
    check(E2.live.screen == 'next', 'a követő gépen: „next” képernyő')
    check(not errors(g) and not errors(g2), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def head_to_head():
    print('Egymás elleni mérleg (F49): a táblázat + ez a verseny, egy csata nem számít kétszer:')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT)
    H = req(L, 'src/history')
    V = req(L, 'src/ui_event')
    first(E.buildBracket(4))
    b, cur = E.current()
    a_, b_ = b.a, b.b
    key_a, key_b = min(a_, b_), max(a_, b_)
    url = H.url('h2h', L.table_from({'a': key_a, 'b': key_b}))
    check('action=h2h&a=' in url and url.index('&a=') < url.index('&b='), 'kérés: ?action=h2h&a=…&b=… (név szerint rendezve: ugyanaz a kérés mindkét sorrendben)')
    stub.deferWeb(True)
    wa, wb, n, fromSheet, st = H.record(a_, b_, E.ev)
    check(n == 0 and st == 'loading', 'első kérés: betöltés…')
    stub.webResponses[url] = json.dumps({'ok': True, 'a': key_a, 'b': key_b, 'wa': 0, 'wb': 0,
                                         'list': [{'event': 'Régi', 'date': '2026-11-01', 'round': 'Top 4', 'winner': a_, 'omt': False}]})
    stub.deferWeb(False)
    wa, wb, n, fromSheet, st = H.record(a_, b_, E.ev)
    check((wa, wb, n, fromSheet) == (1, 0, 1, True), 'a táblázatból: %s 1 – 0 %s' % (a_, b_))
    # this competition's battle (not in the sheet yet) is added
    decide(L, stub, E, b, {'Bíró A': 'b', 'Bíró B': 'b'})
    wa, wb, n, _, _ = H.record(a_, b_, E.ev)
    check((wa, wb, n) == (1, 1, 2), 'ez a verseny is számít: 1 – 1')
    # once the sheet has it (same competition id, same round) it is not counted twice
    rn = E.ev.bracket.rounds[1].name
    stub.webResponses[url] = json.dumps({'ok': True, 'a': key_a, 'b': key_b, 'wa': 0, 'wb': 0,
                                         'list': [{'id': E.ev.id, 'event': 'CHT próba', 'date': '2026-12-02', 'round': rn, 'winner': b_, 'omt': False},
                                                  {'id': 'v0', 'event': 'Régi', 'date': '2026-11-01', 'round': 'Top 4', 'winner': a_, 'omt': False}]})
    H.h2h(a_, b_, True)
    advance(stub, 0.5)
    wa, wb, n, _, _ = H.record(a_, b_, E.ev)
    check((wa, wb, n) == (1, 1, 2), 'amikor a táblázat már tudja ezt a csatát: nem számolja kétszer (1 – 1)')
    # another competition with the same (default) name and the same round is a different battle
    stub.webResponses[url] = json.dumps({'ok': True, 'a': key_a, 'b': key_b, 'wa': 0, 'wb': 0,
                                         'list': [{'id': 'v-older', 'event': 'CHT próba', 'date': '2026-11-02', 'round': rn, 'winner': b_, 'omt': False},
                                                  {'id': 'v0', 'event': 'Régi', 'date': '2026-11-01', 'round': 'Top 4', 'winner': a_, 'omt': False}]})
    H.h2h(a_, b_, True)
    advance(stub, 0.5)
    wa, wb, n, _, _ = H.record(a_, b_, E.ev)
    check((wa, wb, n) == (1, 2, 3), 'egy régebbi, azonos nevű verseny ugyanazon köre: másik csata, az is számít (1 – 2)')
    check(H.recordText(b_, a_, E.ev) == '%s 2 – 1 %s' % (b_, a_), 'szövegként (a másik pilóta felől): „%s”' % H.recordText(b_, a_, E.ev))
    # the battle view shows it
    E.ev.bracket.rounds[1].battles[1].winner = None
    V.setView('battle')
    t = drawn(L, g, lambda: V.drawTab(app))
    check(any(x.startswith('Egymás ellen: %s 1 – 1 %s' % (a_, b_)) for x in t), 'a Csata nézetben: „Egymás ellen: %s 1 – 1 %s”' % (a_, b_))
    # without the data sheet: only this competition
    L2, g2, stub2, app2 = app_base(cars=2)
    L2.execute("(__CHT_REQUIRE__ or require)('src/upload').target = function() return '' end")
    H2 = req(L2, 'src/history')
    ev = L2.eval('function(j) return JSON.parse(j) end')(json.dumps({'name': 'x', 'bracket': {'rounds': [{'name': 'Döntő', 'battles': [
        {'id': 'r1b1', 'a': 'A', 'b': 'B', 'winner': 'a'}]}]}}))
    wa, wb, n, fromSheet, st = H2.record('A', 'B', ev)
    check((wa, wb, n, fromSheet, st) == (1, 0, 1, False, 'off'), 'táblázat nélkül: csak ez a verseny (A 1 – 0 B)')
    check(not errors(g) and not errors(g2), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def judges_agreement():
    print('Bírói egyetértés (F47): ebben a versenyben és minden versenyben:')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT)
    Bk = req(L, 'src/bracket')
    V = req(L, 'src/ui_event')
    H = req(L, 'src/history')
    first(E.buildBracket(4))
    b, cur = E.current()
    decide(L, stub, E, b, {'Bíró A': 'a', 'Bíró B': 'a'})
    b2 = E.ev.bracket.rounds[1].battles[2]
    E.select(b2.id)
    decide(L, stub, E, b2, {'Bíró A': 'omt', 'Bíró B': 'a'})
    decide(L, stub, E, b2, {'Bíró A': 'b', 'Bíró B': 'a'})    # no majority after the OMT
    E.setWinner(b2, 'b', 'versenyigazgató döntése')
    st = Bk.judgeStats(E.ev.bracket)
    js = {j.name: (j.votes, j.agree, j.omt, j.manual) for j in lua_list(st.judges)}
    check(js.get('Bíró A') == (3, 3, 1, 1) and js.get('Bíró B') == (3, 1, 0, 1),
          'Bíró A 3/3 (az OMT-re is jól szavazott), Bíró B 3/1 – %s' % js)
    check(st.pairs == 3 and st.manual == 1, '3 eldöntött futáspár, 1 kézi döntés')
    V.setView('standings')
    t = drawn(L, g, lambda: V.drawTab(app))
    check('Bírói egyetértés ebben a versenyben' in t and '3 / 3 egyezett (100%) · 1× OMT' in t and '1 / 3 egyezett (33%)' in t,
          'a Végeredmény / Állás nézet alján: Bíró A 3/3 (100%), Bíró B 1/3 (33%)')
    check('1 csatában a versenyigazgató döntött kézzel.' in t, 'és a kézi döntések száma')
    # every competition: from the data sheet
    url = H.url('judges')
    stub.webResponses[url] = json.dumps({'ok': True, 'judges': [{'name': 'Bíró A', 'votes': 40, 'agree': 34, 'omt': 3, 'events': 5}]})
    stub.uiPress['##evJAll2'] = True
    drawn(L, g, lambda: V.drawTab(app))
    advance(stub, 0.5)
    t = drawn(L, g, lambda: V.drawTab(app))
    check('34 / 40 egyezett (85%) · 5 verseny · 3× OMT' in t, '„Minden verseny”: Bíró A 34 / 40 (85%), 5 verseny')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def pilot_card():
    print('Pilóta-lap a Versenyzők fülön (F46, F49):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT)
    L.execute(FAKE)
    H = req(L, 'src/history')
    D = req(L, 'src/ui_drivers')
    track = str(L.eval("ac.getTrackFullID('/')"))
    url = H.url('pilot', L.table_from({'name': 'Pilóta 1'}))
    stub.webResponses[url] = json.dumps({'ok': True, 'name': 'Pilóta 1', 'runs': 14, 'zeros': 2, 'wins': 5, 'losses': 2,
        'tracks': [{'track': track, 'layout': app.layout.name, 'name': 'Tesztpálya', 'runs': 10, 'best': {'final': 91.25, 'car': 'BMW E36'},
                    'days': [{'day': '2026-11-20', 'best': 80, 'runs': 3}, {'day': '2026-11-22', 'best': 84.5, 'runs': 4},
                             {'day': '2026-11-29', 'best': 91.25, 'runs': 3}]},
                   {'track': 'vdc_brno_2022', 'layout': 'Alap', 'name': 'Brno', 'runs': 4, 'best': {'final': 60, 'car': 'S13'}, 'days': []}],
        'podiums': [{'event': 'K1', 'date': '2026-11-15', 'place': 1}, {'event': 'K2', 'date': '2026-11-22', 'place': 1},
                    {'event': 'K3', 'date': '2026-11-29', 'place': 3}],
        'h2h': [{'name': 'Pilóta 2', 'w': 2, 'l': 1}, {'name': 'Cili', 'w': 1, 'l': 0}],
        'battles': [{'event': 'K3', 'date': '2026-11-29', 'round': 'Elődöntő', 'opp': 'Pilóta 2', 'won': False, 'omt': True}]})
    stub.deferWeb(True)
    t0 = drawn(L, g, lambda: D.pilotCard(app, 'Pilóta 1'))
    check('betöltés…' in t0, 'először: betöltés…')
    stub.deferWeb(False)
    L.execute("STUB.lineCalls = 0; local o = ui.drawLine; rawset(ui, 'drawLine', function(...) STUB.lineCalls = STUB.lineCalls + 1 end)")
    t = drawn(L, g, lambda: D.pilotCard(app, 'Pilóta 1'))
    check('14 futás · 2 nullás · csaták: 5 győzelem, 2 vereség · dobogó: 1.×2, 3.×1' in t, 'összegzés: futások, nullások, csaták, dobogók')
    prog = [x for x in t if x.startswith('Fejlődés – Tesztpálya')]
    check(prog and '(+11.25 pont az első naphoz képest)' in prog[0], 'fejlődés ezen a pályán: +11.25 pont (%s)' % (prog[0] if prog else '–'))
    check(stub.lineCalls == 2, 'a grafikon: 3 nap → 2 vonalszakasz (%d)' % stub.lineCalls)
    check('Tesztpálya · %s: 91.25' % app.layout.name in t and 'Brno · Alap: 60.00' in t, 'pályánként a legjobb (91.25, Brno 60.00)')
    check(any(x.startswith('Egymás ellen: Pilóta 2 2–1 · Cili 1–0') for x in t), 'egymás ellen: Pilóta 2 2–1 · Cili 1–0')
    check(any('Elődöntő: Pilóta 2 ellen – kikapott (OMT)' in x for x in t), 'a legutóbbi csaták (OMT jelölve)')
    tr = first(H.trend(L.eval('function(j) return JSON.parse(j) end')(json.dumps([{'best': 0}, {'best': 70}, {'best': 75.5}]))))
    check(abs(tr - 5.5) < 1e-9, 'trend: a nullás napot kihagyja (70 → 75.5 = +5.5)')
    # the card is under an opened pilot on the tab
    stub.uiPress['##drv_Pilóta 1'] = True
    D.drawTab(app)
    t = drawn(L, g, lambda: D.drawTab(app))
    check(any('Pilóta-lap' in x for x in t), 'a Versenyzők fülön a pilótát kinyitva ott a pilóta-lap')
    # an error answer
    url2 = H.url('pilot', L.table_from({'name': 'Senki'}))
    stub.webResponses[url2] = json.dumps({'ok': False, 'error': 'name'})
    D.pilotCard(app, 'Senki')
    advance(stub, 0.5)
    t = drawn(L, g, lambda: D.pilotCard(app, 'Senki'))
    check('Nem sikerült lekérni: name' in t, 'hibás válasz: „Nem sikerült lekérni: name”')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def replay_3d():
    print('3D visszajátszás (F42):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT)
    L.execute(FAKE)
    R = req(L, 'src/replay3d')
    Res = req(L, 'src/ui_result')
    # the trace → points with the heading from the rear axle to the centre
    tr = L.eval('function(j) return JSON.parse(j) end')(json.dumps([[0, i * 2.0, 30, 70, 0.5, i * 2.0 - 1.3, 0] for i in range(11)]))
    pts = lua_list(R.fromTrace(tr))
    p5 = pts[5]
    hl = math.hypot(p5.hx, p5.hz)
    check(len(pts) == 11 and abs(p5.t - 0.5) < 1e-9 and abs(hl - 1) < 1e-6 and p5.hz > 0.9 and p5.hx < 0, 'a nyomvonalból: 10 Hz, az irány a hátsó tengelytől a középre (%.2f, %.2f)' % (p5.hx, p5.hz))
    ok = R.load(L.table_from([L.table_from({'name': 'Teszt', 'pts': R.fromTrace(tr)})]), 'próba')
    check(ok is True and R.active() and R.playing and abs(R.dur - 1.0) < 1e-9, 'betöltve: 1.0 s, lejátszás indul')
    R.update(0.25)
    s = first(R.sampleAt(R.tracks[1], R.t))
    check(abs(R.t - 0.25) < 1e-9 and abs(s.z - 5.0) < 1e-6, '0.25 s után: z = 5.0 m (interpolálva)')
    R.setSpeed(2)
    R.update(0.25)
    check(abs(R.t - 0.75) < 1e-9, '2× sebesség: +0.5 s')
    R.update(1)
    check(R.t == R.dur and R.playing is False, 'a végén megáll')
    R.play()
    check(R.t == 0 and R.playing, 'újra lejátszás: az elejéről')
    R.pause()
    R.seek(0.6)
    check(abs(R.t - 0.6) < 1e-9 and R.playing is False, 'csúszka: 0.6 s, szünet')
    c = lua_list(R.corners(L.table_from({'x': 0, 'z': 0, 'hx': 0, 'hz': 1}), 4.4, 1.8))
    check(abs(c[0].z - 2.2) < 1e-9 and abs(abs(c[0].x) - 0.9) < 1e-9 and abs(c[2].z + 2.2) < 1e-9, 'az autó körvonala: 4.4 × 1.8 m a menetirányban')
    # the series of the ghost / TOP 1: time from the speed (72 km/h = 20 m/s → 10 m = 0.5 s)
    ser = L.eval('function(j) return JSON.parse(j) end')(json.dumps([{'x': 0, 'y': 0, 'z': i * 10, 'a': 30, 'v': 72, 'd': i * 10} for i in range(5)]))
    sp = lua_list(R.fromSeries(ser))
    check(abs(sp[1].t - 0.5) < 1e-9 and abs(sp[4].t - 2.0) < 1e-9, 'szellem / TOP 1: az idő a sebességből (10 m 72 km/h-val = 0.5 s)')
    # a real run: this run, + own best, + TOP 1
    drive_biased(stub, 0, angle=32)
    res = app.lastResult
    check(res is not None and res.trace is not None, 'egy saját futás (van nyomvonala)')
    ok, err = Res.replayThis(res, app.resultMeta, None, app)
    check(ok is True and len(R.tracks) == 1 and R.tracks[1].len == 4.4, 'Eredmény fül → „Ez a futás”: 1 autó, a felvétel méretével (4.4 m)')
    spans = lua_list(R.tracks[1].zones)
    nz = len(lua_list(res.zones))
    check(len(spans) == nz and nz > 0 and all(sp.t1 > sp.t0 for sp in spans), 'a zónák a futás idejében: %d / %d zóna' % (len(spans), nz))
    mid = (spans[0].t0 + spans[0].t1) / 2
    z = R.zoneAt(R.tracks[1], mid)
    zr = lua_list(res.zones)[0]
    check(z is not None and str(R.zoneText(z)) == '%s: %.2f / %.2f' % (zr.name, zr.points, zr.maxPoints), 'a zónapont az autó mellett: „%s”' % (R.zoneText(z) if z else '–'))
    R.pause()
    R.seek(mid)
    stub.texts3d = L.table()
    stub.frameStep(1 / 60)
    lbl = [str(stub.texts3d[i]) for i in range(1, len(stub.texts3d) + 1)]
    check(any(('·  %s: ' % zr.name) in x for x in lbl), 'a pályán a felirat a zónaponttal: %s' % [x for x in lbl if 'km/h' in x][:1])
    ok, err = Res.replayThis(res, app.resultMeta, 'best', app)
    check(ok is True and len(R.tracks) == 2 and 'saját legjobb' in str(R.title), '„+ saját legjobb”: 2 autó (szellemautó)')
    T = req(L, 'src/training')
    T.top1 = L.table_from({'state': 'ok', 'name': 'Béla', 'final': 93.5, 'pts': T.series(res.trace)})
    ok, err = Res.replayThis(res, app.resultMeta, 'top', app)
    check(ok is True and 'TOP 1: Béla' in str(R.tracks[2].name), '„+ TOP 1”: a pálya TOP 1 futásával')
    # drawn on the track every frame: lines (box + trail), the label with the angle and speed
    R.play()
    stub.lines = 0
    stub.texts3d = L.table()
    stub.frameStep(1 / 60)
    labels = [str(stub.texts3d[i]) for i in range(1, len(stub.texts3d) + 1)]
    check(stub.lines >= 24 and any(x.startswith(str(R.tracks[1].name) + '  ') and x.endswith('km/h') for x in labels),
          'a pályán kirajzolva: körvonal + nyom (%d vonal), felirat szöggel és sebességgel' % stub.lines)
    t0 = R.t
    stub.frameStep(1 / 60)
    check(R.t > t0, 'minden képkockán halad (%.3f → %.3f s)' % (t0, R.t))
    # the tandem: the lead and the chase on one clock; the paths carry the heading
    L2, g2, stub2, app2 = app_base(cars=3)
    fake_clock(L2)
    L2.execute(FAKE)
    E2 = req(L2, 'src/event')
    N2 = req(L2, 'src/netsync')
    E2.create('CHT próba')
    for i in range(1, 4):
        receive_run(L2, N2, i, 10 + i, 90 - i * 5, 50, 15, 15)
    advance(stub2, 3)
    first(E2.buildBracket(4))
    b, cur = E2.current()
    ok = first(E2.arm())
    lead = E2.tracker.cars.lead
    chase = E2.tracker.cars.chase
    drive_pair(L2, g2, lead, chase)
    lp = E2.lastPaths
    check(lp is not None and lp.lead[1].hx is not None and abs(math.hypot(lp.lead[5].hx, lp.lead[5].hz) - 1) < 0.01 and lp.chase[3].a is not None,
          'a tandem nyomvonalakban az autó iránya (és a chase szöge) is benne van')
    R2 = req(L2, 'src/replay3d')
    Res2 = req(L2, 'src/ui_result')
    ok, err = Res2.replayTandem(app2)
    check(ok is True and len(R2.tracks) == 2 and str(R2.tracks[1].name).startswith('LEAD') and R2.tracks[1].pts[1].t == 0,
          '„Legutóbbi tandem futás”: lead + chase, közös időben')
    s1, s2 = first(R2.sampleAt(R2.tracks[1], 2.0)), first(R2.sampleAt(R2.tracks[2], 2.0))
    gap = math.hypot(s1.x - s2.x, s1.z - s2.z)
    check(4.5 < gap < 7.5, 'ugyanabban a pillanatban a két autó távolsága a mért (≈6 m): %.1f m' % gap)
    # the result tab's section: the buttons work
    stub.uiPress['##rpClose'] = True
    t = drawn(L, g, lambda: Res.replaySection(res, app.resultMeta, app))
    check(not R.active(), '„Bezárás”: eltűnik')
    stub.uiPress['##rpThis'] = True
    t = drawn(L, g, lambda: Res.replaySection(res, app.resultMeta, app))
    check(R.active() and len(R.tracks) == 1, '„Ez a futás” gomb')
    stub.uiPress['##rpSp0.5'] = True
    drawn(L, g, lambda: Res.replaySection(res, app.resultMeta, app))
    check(R.speed == 0.5, '½× gomb')
    check(not errors(g) and not errors(g2), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def layout_compare():
    print('Pályaterv-változatok összevetése (F52):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT)
    L.execute(FAKE)
    Dm = req(L, 'src/layoutdiff')
    C = req(L, 'src/ui_compare')
    J = L.eval('function(j) return JSON.parse(j) end')
    base = {'name': 'Alap', 'weighting': 'auto', 'gates': {'start': {'a': {'x': 0, 'y': 0, 'z': 0}, 'b': {'x': 10, 'y': 0, 'z': 0}},
                                                           'finish': {'a': {'x': 0, 'y': 0, 'z': 100}, 'b': {'x': 10, 'y': 0, 'z': 100}}},
            'zones': [{'name': 'OZ 1', 'type': 'OZ', 'side': 1, 'maxPoints': 30, 'points': [{'x': 0, 'y': 0, 'z': 10}, {'x': 0, 'y': 0, 'z': 40}]},
                      {'name': 'IZ 1', 'type': 'IZ', 'side': -1, 'maxPoints': 20, 'points': [{'x': 10, 'y': 0, 'z': 50}, {'x': 10, 'y': 0, 'z': 70}]},
                      {'name': 'TNG 1', 'type': 'TNG', 'side': 1, 'maxPoints': 10, 'points': [{'x': 5, 'y': 0, 'z': 80}, {'x': 5, 'y': 0, 'z': 85}]}]}
    same = Dm.diff(J(json.dumps(base)), J(json.dumps(base)))
    check(same.same is True and Dm.summary(same) == 'A két változat zónái és kapui egyformák.', 'ugyanaz: „egyformák”')
    new = json.loads(json.dumps(base))
    new['gates']['start']['a']['z'] = 2.0
    new['gates']['start']['b']['z'] = 2.0
    new['zones'][0]['points'][1]['x'] = 1.5          # OZ 1's end moved 1.5 m
    new['zones'][1]['type'] = 'WALL'
    new['zones'][1]['angleTarget'] = 70
    del new['zones'][2]                              # TNG 1 removed
    new['zones'].append({'name': 'OZ 2', 'type': 'OZ', 'side': 1, 'points': [{'x': 0, 'y': 0, 'z': 88}, {'x': 0, 'y': 0, 'z': 95}]})
    new['tempoMin'] = 50
    d = Dm.diff(J(json.dumps(new)), J(json.dumps(base)))
    items = {(it.kind, str(it.name), it.change): str(it.text) for it in lua_list(d['items'])}
    check(('gate', 'START', 'changed') in items and '2.0 m-rel arrébb' in items[('gate', 'START', 'changed')], 'START vonal: 2.0 m-rel arrébb')
    oz = items.get(('zone', 'OZ 1', 'changed'), '')
    check('a vonal arrébb került (legfeljebb 1.5 m)' in oz, 'OZ 1: a vonal arrébb került (legfeljebb 1.5 m) – „%s”' % oz)
    iz = items.get(('zone', 'IZ 1', 'changed'), '')
    check('típus IZ → FAL' in iz and 'célszög alap → 70°' in iz, 'IZ 1: típus IZ → FAL, célszög alap → 70° – „%s”' % iz)
    check(('zone', 'TNG 1', 'removed') in items and ('zone', 'OZ 2', 'added') in items, 'TNG 1 törölve, OZ 2 új')
    check(('layout', 'tempó', 'changed') in items, 'a minimális tempó is')
    check(d.marks['TNG 1'] == 'removed' and d.marks['OZ 1'] == 'changed' and d.marks['OZ 2'] is None, 'a pályán kiemelve: a törölt és a módosult zónák')
    check(Dm.summary(d) == '6 eltérés · új zóna: 1 · törölt zóna: 1 · módosult zóna: 2 · áthelyezett kapu: 1', 'összegzés: „%s”' % Dm.summary(d))
    # a small move (0.2 m) is the same
    tiny = json.loads(json.dumps(base))
    tiny['zones'][0]['points'][0]['x'] = 0.2
    check(Dm.diff(J(json.dumps(tiny)), J(json.dumps(base))).same is True, '0.2 m eltolás: nem eltérés (tűrés 0.3 m)')
    # in the editor: another layout saved here
    st = req(L, 'src/storage')
    other = json.loads(L.eval('function() return JSON.stringify(__CHT_APP.layout) end')())
    other['name'] = 'Régi'
    other['zones'] = other['zones'][:-1] if other.get('zones') else []
    st.writeText(st.layoutPath('Régi'), json.dumps(other))
    ok = first(C.compareLocal('Régi'))
    check(ok is True and C.cmp.name == 'Régi' and C.cmp.show is True, 'egy másik terv ezen a gépen: összevetve, a pályán mutatja')
    t = drawn(L, g, C.panel)
    head = [x for x in t if x.startswith('Összevetve: Régi')]
    summ = [x for x in t if 'eltérés' in x or 'egyformák' in x]
    check(head and summ, 'a panelen: „%s” – „%s”' % (head[0] if head else '–', summ[0] if summ else '–'))
    stub.lines = 0
    stub.frameStep(1 / 60)
    check(stub.lines > 0, 'a másik változat kirajzolva a pályán (%d vonal)' % stub.lines)
    stub.uiPress['##cmpShow'] = True
    drawn(L, g, C.panel)
    stub.lines = 0
    C.draw3D(req(L, 'src/draw3d'))
    check(C.cmp.show is False and stub.lines == 0, '„A pályán” kikapcsolva: nem rajzolja')
    # an earlier upload from the data sheet
    url = str(L.eval("(__CHT_REQUIRE__ or require)('src/upload').target()")) + '?action=layoutversions&track=' + \
        str(st.trackKey()) + '&name=' + str(app.layout.name)
    old = json.loads(json.dumps(other))
    old['name'] = app.layout.name
    stub.webResponses[url] = json.dumps({'ok': True, 'versions': [{'time': '2026-11-10 10:00:00', 'author': 'Ati', 'version': '0.5.0', 'text': json.dumps(old)}]})
    C.fetchVersions()
    advance(stub, 0.5)
    check(C.versions.state == 'ok' and len(C.versions.list) == 1, 'korábbi feltöltések lekérve (1 változat)')
    stub.uiPress['##cmpV1'] = True
    drawn(L, g, C.panel)
    check(C.cmp is not None and C.cmp['from'] == '2026-11-10 10:00:00', 'a feltöltésre kattintva azzal veti össze')
    stub.uiPress['##cmpClose'] = True
    drawn(L, g, C.panel)
    check(C.cmp is None, '„Bezárás”')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def run_conditions():
    print('Futás körülményei (F53):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT)
    L.execute("""
      ac.WeatherType = { Clear = 15, LightRain = 6 }
      ac.getTyresName = function(i, c) return c == 1 and 'Semislicks' or 'Street' end
      local car = STUB.cars[0]
      car.compoundIndex = 1
      car.brakeBias = 0.62
      car.fuel = 20
      local p, t = { 26, 26.4, 28, 28.2 }, { 82, 84, 90, 91 }
      for i = 0, 3 do car.wheels[i].tyrePressure = p[i + 1]; car.wheels[i].tyreCoreTemperature = t[i + 1] end
      STUB.sim.timeHours, STUB.sim.timeMinutes = 14, 20
      STUB.sim.weatherType = 15
      STUB.sim.ambientTemperature, STUB.sim.roadTemperature, STUB.sim.roadGrip = 22.4, 30.1, 0.985
    """)
    Tm = req(L, 'src/telemetry')
    c = Tm.conditions(stub.cars[0])
    check(c.tyre == 'Semislicks' and lua_list(c.psi) == [26, 26.4, 28, 28.2] and lua_list(c.temp) == [82, 84, 90, 91] and c.time == '14:20'
          and c.weather == 'tiszta' and c.air == 22 and c.road == 30 and abs(c.grip - 0.985) < 1e-9 and abs(c.brakeBias - 0.62) < 1e-9,
          'gumi, nyomás, hőmérséklet, fékerő, napszak, időjárás (tiszta), levegő / aszfalt, tapadás')
    txt = str(Tm.conditionsText(c))
    check(txt == 'Gumi: Semislicks · 26.0/26.4/28.0/28.2 psi · gumi 82–91 °C · fék 62% elöl · 20 l üzemanyag · 14:20 · tiszta · levegő 22 °C · aszfalt 30 °C · tapadás 98.5%',
          'egy sorban: „%s”' % txt)
    rows = {str(r[1]): str(r[2]) for r in lua_list(Tm.conditionRows(c))}
    check(rows.get('Guminyomás (BE / JE / BH / JH)') == '26.0 / 26.4 / 28.0 / 28.2 psi' and rows.get('Fékerő-elosztás') == '62.0% elöl', 'az Eredmény fül sorai')
    # a remote car without tyre data: left out, no error
    c2 = Tm.conditions(stub.cars[1])
    check(c2.psi is None and c2.temp is None and c2.time == '14:20', 'másik gép autója gumiadat nélkül: kimarad, a többi megvan')
    # a run: in the header, in the upload (the data sheet's Körülmények column), on the result tab
    app.settings.ui.upload = True
    drive_biased(stub, 0, angle=32)
    h = app.resultMeta.header
    check(h.conditions is not None and h.conditions.tyre == 'Semislicks', 'a futás fejlécében (a futás elején mérve)')
    advance(stub, 3)
    runs = posts_of(stub, 'run')
    check(runs and str(runs[-1].get('conditions', '')).startswith('Gumi: Semislicks · 26.0/26.4'), 'a táblázatba is megy (conditions)')
    Res = req(L, 'src/ui_result')
    t = drawn(L, g, lambda: Res.draw(app.lastResult, app.resultMeta, app.layout, app.compiled, app))
    check(any(x.startswith('Gumi: Semislicks · 26.0/26.4/28.0/28.2 psi · gumi 82–91 °C · 14:20') for x in t), 'az Eredmény fül fejlécében egy sorban')
    check('Fékerő-elosztás' in t and '62.0% elöl' in t, 'a „Körülmények” szakaszban soronként')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def discord_live():
    print('Élő állás Discordra (F55): a feltöltött versenyben benne van, ki fut most:')
    L, g, stub, app, E, N = director()
    seq = iter([0.0, 0.0, 0.0])
    first(E.drawOrder(L.eval('function(f) return f end')(lambda: next(seq, 0.0))))
    advance(stub, 4)
    ev = json.loads(posts_of(stub, 'event')[-1]['eventText'])
    q = ev['quali']
    check(q.get('order') and q.get('pos') == 1, 'kvalifikáció: a sorrend és a mostani hely a táblázatban (a script ebből írja: Most / Készül)')
    first(E.buildBracket(4))
    ok = first(E.arm())
    advance(stub, 4)
    ev = json.loads(posts_of(stub, 'event')[-1]['eventText'])
    check(ok and ev['current']['state'] == 'armed' and ev['current']['run'] == 1 and ev['current']['leadSide'] in ('a', 'b'),
          'élesítéskor: current = armed, 1. futás, ki vezet')
    E.disarm()
    advance(stub, 4)
    ev = json.loads(posts_of(stub, 'event')[-1]['eventText'])
    check(ev['current']['state'] == 'idle', 'visszavonva: idle (a Discord-üzenet is frissül)')
    r = subprocess.run(['node', os.path.join(HERE, 'gs_051.js')], capture_output=True, text=True)
    last = (r.stdout.strip().splitlines() or ['?'])[-1]
    check(r.returncode == 0, 'a script 0.5.1 részei (node tests/gs_051.js): %s' % last)
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def english_new_parts():
    print('Angol felület (F41) az új részeken: pilóta-lap, bírók, csata, közvetítés, visszajátszás, összevetés, körülmények:')
    L, g, stub, app, E, N = director()
    L.execute(COLLECT_UI)
    L.execute('''
      ac.WeatherType = { Clear = 15 }
      local car = STUB.cars[0]
      for i = 0, 3 do car.wheels[i].tyrePressure = 27; car.wheels[i].tyreCoreTemperature = 80 end
      STUB.sim.timeHours, STUB.sim.timeMinutes, STUB.sim.weatherType, STUB.sim.ambientTemperature = 15, 5, 15, 20
    ''')
    H = req(L, 'src/history')
    app.settings.ui.language = 'en'
    stub.frameStep(1 / 60)
    lang = req(L, 'src/lang')
    track = str(L.eval("ac.getTrackFullID('/')"))
    stub.webResponses[H.url('pilot', L.table_from({'name': 'Pilóta 1'}))] = json.dumps({'ok': True, 'name': 'Pilóta 1', 'runs': 5, 'zeros': 1, 'wins': 2, 'losses': 1,
        'tracks': [{'track': track, 'layout': app.layout.name, 'name': 'Teszt', 'runs': 5, 'best': {'final': 88, 'car': 'E36'},
                    'days': [{'day': '2026-11-20', 'best': 80, 'runs': 2}, {'day': '2026-11-22', 'best': 88, 'runs': 3}]}],
        'podiums': [{'event': 'K1', 'date': '2026-11-15', 'place': 2}], 'h2h': [{'name': 'Pilóta 2', 'w': 1, 'l': 1}],
        'battles': [{'event': 'K1', 'date': '2026-11-15', 'round': 'Döntő', 'opp': 'Pilóta 2', 'won': True, 'omt': False}]})
    stub.webResponses[H.url('judges')] = json.dumps({'ok': True, 'judges': [{'name': 'Bíró A', 'votes': 4, 'agree': 3, 'omt': 1, 'events': 1}]})
    drive_biased(stub, 0, angle=32)
    first(E.buildBracket(4))
    b, cur = E.current()
    texts = []

    def grab(fn):
        g.STUB.drawn = L.table()
        fn()
        texts.extend(drawn_texts(g))
    D = req(L, 'src/ui_drivers')
    V = req(L, 'src/ui_event')
    B = req(L, 'src/ui_broadcast')
    Res = req(L, 'src/ui_result')
    C = req(L, 'src/ui_compare')
    for _ in range(2):
        grab(lambda: D.pilotCard(app, 'Pilóta 1'))
    # the next battle card, the battle view with the head-to-head, the vote banner, the judges
    grab(lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    V.setView('battle')
    grab(lambda: V.drawTab(app))
    decide(L, stub, E, b, {'Bíró A': 'a', 'Bíró B': 'omt'})
    app.settings.ui.broadcastScreen = 'battle'
    grab(lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    decide(L, stub, E, b, {'Bíró A': 'a', 'Bíró B': 'a'})
    grab(lambda: B.draw(app, L.eval('vec2(0, 0)'), 1920, 1080))
    V.setView('standings')
    stub.uiPress['##evJAll2'] = True
    grab(lambda: V.drawTab(app))
    grab(lambda: V.drawTab(app))
    stub.uiPress['##evSet'] = True
    grab(lambda: V.drawTab(app))
    grab(lambda: V.drawTab(app))
    # the result tab with the replay and the conditions, the layout comparison
    app.settings.ui.resultMods = None
    L.execute("(__CHT_REQUIRE__ or require)('src/ui_common').isOpen = function() return true end")
    stub.uiPress['##rpThis'] = True
    grab(lambda: Res.draw(app.lastResult, app.resultMeta, app.layout, app.compiled, app))
    grab(lambda: Res.draw(app.lastResult, app.resultMeta, app.layout, app.compiled, app))
    other = json.loads(L.eval('function() return JSON.stringify(__CHT_APP.layout) end')())
    other['zones'] = other['zones'][:-1]
    C.compareText(json.dumps(other), 'Régi', 'ezen a gépen')
    grab(C.panel)
    names = ['Bíró A', 'Bíró B', 'Régi']    # test data (judge names, a layout's name)
    bad = left_hungarian([functools.reduce(lambda v, n: v.replace(n, ''), names, str(t)) for t in texts])
    check(lang.current == 'en' and len(texts) > 150 and not bad, '%d kirajzolt szöveg angolul, magyar maradt: %d %s' % (len(set(texts)), len(bad), bad[:10]))
    want = ['Pilot card (shared data sheet, every track and competition):', 'NEXT BATTLE', 'ONE MORE TIME', '3D replay', 'Conditions', 'Compare with another version:']
    missing = [w for w in want if not any(w in str(t) for t in texts)]
    check(not missing, 'az új részek angolul megjelentek (%s)' % (missing or 'mind'))
    check(not errors(g), 'nincs hiba')


SECTIONS = [website_gone, chat_messages, broadcast_banner, next_battle, head_to_head, judges_agreement, pilot_card,
            replay_3d, layout_compare, run_conditions, discord_live, english_new_parts]


def main():
    for fn in SECTIONS:
        fn()
        print()
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    sys.exit(1 if FAILS else 0)


if __name__ == '__main__':
    main()
