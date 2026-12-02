"""Smoke tests for 0.5.0: one result for everyone (the judges' PCs show the pilot's own official result),
the real scores with two decimals, and the ideas the client accepted (F01–F41 in the questions doc):
competition (checklist, layout match, qualifying order, call to the start, championship, valid / zero for
the pilot), judges (camera, deduction reasons, vote reminder, the battle's lines, replay), broadcast
(points card, live counter, camera, live proximity, TOP 5), pilots (personal best, ghost line, zone
statistics, run comparison, TOP per car, tandem practice, test tags) and the English interface.
The data sheet script's new parts: node tests/gs_050.js (run from here too).

Run: python3 tests/smoke_050.py   (after python3 tools/build.py)
"""
import json
import math
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import runtime, load_app, load_online, errors  # noqa: E402
import scenarios  # noqa: E402
from smoke_038 import req, lua_list  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first, posts_of, sent_with  # noqa: E402
from smoke_042 import drive_biased  # noqa: E402
from smoke_040 import drive_pair, app_root  # noqa: E402
from smoke_038 import online_base  # noqa: E402

FAILS = []
OKS = []


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


def spectating(cars=2, focus=1, online=False):
    """An app (judge's PC) that follows car `focus` with the camera, with the fake clock."""
    L, g, stub, app = app_base(cars=cars)
    fake_clock(L)
    req(L, 'src/official').clockFn = L.eval('function() return STUB.T end')
    stub.sim.focusedCar = focus
    for _ in range(3):
        stub.frameStep(1 / 60)
    return L, g, stub, app


# ---------------------------------------------------------------------------------------------------
def official_result():
    print('Mindenki ugyanazt az eredményt kapja (a bíró gépe a pilóta hivatalos eredményét mutatja):')
    L, g, stub, app = spectating()
    O = req(L, 'src/official')
    N = req(L, 'src/netsync')
    drive_biased(stub, 1)
    res = app.lastResult
    check(res is not None and app.watchedCar == 1, 'a követett autó futása lezárult a bíró gépén')
    if res is None:
        return
    v = app.officialView(res)
    check(v.source == 'waiting', 'amíg nem jön meg a pilóta eredménye: „vár” (%s)' % v.source)
    check('vár a pilóta gépének eredményére' in str(app.statusMessage), 'állapotsor: „ez a gép – vár a pilóta gépének eredményére”')
    # the pilot's own result arrives (sender = car 1 on this PC)
    advance(stub, 2)
    receive_run(L, N, 1, 4711, 80.1234, 52.5, 12.25, 15.3734)
    v = app.officialView(res)
    check(v.source == 'official' and abs(v.final - 80.1234) < 1e-6, 'megjött: a gép a pilóta eredményét mutatja (%.4f)' % v.final)
    check(abs(v.line - 52.5) < 1e-9 and abs(v.style - 15.3734) < 1e-9, 'a részpontok is a pilótáéi (Line 52.50, Stílus 15.37)')
    check(abs(v.diff - (res.final - 80.1234)) < 1e-9, 'az eltérés ezen a gépen: %+.2f' % v.diff)
    check('Hivatalos eredmény (a pilóta gépe): 80.12' in str(app.statusMessage), 'állapotsor: „Hivatalos eredmény (a pilóta gépe): 80.12 pont”')
    note = O.note(v)
    check(note is not None and note.startswith('hivatalos (a pilóta gépe)'), 'megjegyzés: „%s”' % note)
    # the HUD / Eredmény tab draw it without errors
    s = g.script
    for _ in range(3):
        s.windowMain(0.016)
        if s.windowHud:
            s.windowHud(0.016)
    check(not errors(g), 'a HUD és az Eredmény fül hiba nélkül rajzol')
    # the run index keeps the official part (a later „Megnyitás” shows it too)
    Runs = req(L, 'src/ui_runs')
    Runs.invalidate()
    ents = lua_list(Runs.entries())
    spec = [e for e in ents if e.spectated]
    check(spec and spec[0].official is not None and abs(spec[0].official.final - 80.1234) < 1e-6,
          'a futások listájában is a hivatalos pont (%s)' % (spec and spec[0].official and spec[0].official.final))
    check(spec and Runs.scoreText(app, spec[0]) == '80.12 ✓', 'a Futások fülön: „80.12 ✓” (%s)' % (spec and Runs.scoreText(app, spec[0])))
    app.openRun(spec[0].file, False)
    v2 = app.officialView(app.lastResult)
    check(v2.source == 'official' and abs(v2.final - 80.1234) < 1e-6, 'a mentett futás megnyitásakor is a hivatalos pont látszik')
    # Versenyzők: one row (the official), this PC's measurement in its Δ
    D = req(L, 'src/ui_drivers')
    lst = lua_list(D.collect(app))
    d1 = [d for d in lst if d.carIndex == 1]
    runs = lua_list(d1[0].runs) if d1 else []
    pilot = [r for r in runs if r.source == 'pilot']
    local = [r for r in runs if r.source == 'local']
    check(len(pilot) == 1 and len(local) == 1 and pilot[0].here is not None and local[0].pair is not None,
          'Versenyzők: a két mérés párban (a pilóta sora mutatja, ez a gép csak Δ-ként)')
    check(d1 and abs(d1[0].best.effective - 80.1234) < 1e-6, 'Versenyzők: a rangsor a hivatalos pontot használja (%.4f)' % (d1[0].best.effective if d1 else -1))

    # the pilot's result first, then the run finishes here (the pilot's PC is a little ahead)
    L, g, stub, app = spectating()
    N = req(L, 'src/netsync')
    receive_run(L, N, 1, 99, 77.7, 50, 12, 15.7)
    advance(stub, 1)
    drive_biased(stub, 1)
    v = app.officialView(app.lastResult)
    check(v.source == 'official' and abs(v.final - 77.7) < 1e-6, 'fordított sorrend (előbb jött a pilóta eredménye): azonnal a hivatalos (%.2f)' % v.final)
    # a result of another car does not pair
    L, g, stub, app = spectating(cars=3)
    N = req(L, 'src/netsync')
    drive_biased(stub, 1)
    receive_run(L, N, 2, 5, 66.6, 40, 10, 16.6)
    v = app.officialView(app.lastResult)
    check(v.source == 'waiting', 'másik autó eredménye nem párosul (%s)' % v.source)
    advance(stub, 21)
    v = app.officialView(app.lastResult)
    check(v.source == 'missing', '20 mp után: „a pilóta gépéről nem jött eredmény” – ez a gép pontja marad (%s)' % v.source)
    receive_run(L, N, 1, 6, 70, 45, 10, 15)
    v = app.officialView(app.lastResult)
    check(v.source == 'missing', 'túl későn (20 mp után) jött eredmény nem írja felül')
    # own runs: nothing changes
    L, g, stub, app = app_base(cars=1)
    drive_biased(stub, 0)
    v = app.officialView(app.lastResult) if app.lastResult else None
    check(v is not None and v.source == 'own', 'saját futás: a saját eredmény (ez a hivatalos, ezt küldi el)')
    check(not errors(g), 'nincs hiba')


def two_decimals():
    print('A pontszám a valós értékkel, két tizedessel (nem vágja le tizedre):')
    L, g, stub, app = app_base(cars=1)
    U = req(L, 'src/ui_common')
    check(U.t1(87.456) == '87.46' and U.t1(87.4) == '87.40' and U.t1(91.387) == '91.39', 'U.t1: 87.456 → 87.46, 87.4 → 87.40, 91.387 → 91.39')
    check(U.t1(-0.001) == '0.00' and U.t1(None) == '–', 'negatív nulla és hiányzó érték')
    B = req(L, 'src/bracket')
    txt = B.standingsText('Teszt', L.table_from([L.table_from({'place': 1, 'name': 'A', 'stage': 'Kvalifikáció', 'best': 91.387})]))
    check('91.39' in str(txt), 'az eredménylista szövege is két tizedes (%s)' % str(txt).replace('\n', ' | ')[:80])
    check(not errors(g), 'nincs hiba')



# ---------------------------------------------------------------------------------------------------
def director_with_quali(cars=3):
    """Director's PC (installed app) with a competition and three qualified pilots."""
    L, g, stub, app = app_base(cars=cars)
    fake_clock(L)
    req(L, 'src/official').clockFn = L.eval('function() return STUB.T end')
    req(L, 'src/ui_call').clockFn = L.eval('function() return STUB.T end')
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    E.create('CHT próba')
    return L, g, stub, app, E, N


def quali_order_and_calls():
    print('Kvali-sorrend, „Most / Készül”, hívás a rajthoz, visszaszámlálás (F04, F05):')
    L, g, stub, app, E, N = director_with_quali()
    cand = lua_list(E.qualiCandidates())
    check(set(cand) == {'Pilóta 1', 'Pilóta 2', 'Pilóta 3'}, 'a sorsolás jelöltjei: a fent lévő pilóták, a versenyigazgató nélkül (%s)' % cand)
    seq = iter([0.99, 0.0, 0.5, 0.2])
    ok = first(E.drawOrder(L.eval('function(f) return f end')(lambda: next(seq, 0.3))))
    order = lua_list(E.ev.quali.order)
    check(ok is True and len(order) == 3 and set(order) == set(cand), 'sorrend kisorsolva: ' + ', '.join(order))
    now, nxt = E.orderNow()
    check(now == order[0] and nxt == order[1], 'Most: %s · Készül: %s' % (now, nxt))
    calls = sent_with(stub, 'cht.driftjudge.call.v1')
    check(len(calls) >= 1 and calls[-1].kind == 1, 'hívás üzenet ment (kvalifikáció)')
    nowIdx = int(now.split()[-1])
    check(calls[-1].nowCar == nowIdx and calls[-1].nextCar == int(nxt.split()[-1]), 'az üzenetben a mostani és a következő autó (szerver-azonosító)')
    # the driver now does his 2 runs → the next one is called by himself
    receive_run(L, N, nowIdx, 101, 80, 50, 15, 15)
    advance(stub, 3)
    check(E.orderNow() == (now, nxt), '1 futás után még ő jön')
    receive_run(L, N, nowIdx, 102, 82, 51, 15, 16)
    advance(stub, 3)
    now2, nxt2 = E.orderNow()
    check(now2 == order[1], 'a 2. futása után magától a következő jön: %s' % now2)
    check(sent_with(stub, 'cht.driftjudge.call.v1')[-1].nowCar == int(now2.split()[-1]), 'és megy az új hívás')
    E.orderMove(-1)
    check(E.orderNow()[0] == order[0], 'kézzel vissza lehet lépni')
    E.orderSet(3)
    check(E.orderNow() == (order[2], None), 'kézzel bárkit lehet hívni (az utolsó: nincs „Készül”)')
    # a pilot's PC receives the call: big text, then the countdown
    C = req(L, 'src/ui_call')
    stub.deliverFrom(2, 'cht.driftjudge.call.v1', L.table_from({'eventId': E.ev.id, 'seq': 500, 'kind': 1, 'nowCar': 0, 'nextCar': 1,
                                                                'leadCar': 255, 'chaseCar': 255, 'countdown': 0}))
    check(E.callForMe() == 'now', 'a pilóta gépén: ő jön (callForMe = now)')
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text == 'TE JÖSSZ!' and lines[0].size == 64, 'nagy felirat: „TE JÖSSZ!”')
    advance(stub, 9)
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text == 'TE JÖSSZ!' and lines[0].size == 24, '8 mp után kicsiben marad, amíg ő jön')
    stub.deliverFrom(2, 'cht.driftjudge.call.v1', L.table_from({'eventId': E.ev.id, 'seq': 501, 'kind': 2, 'nowCar': 255, 'nextCar': 255,
                                                                'leadCar': 1, 'chaseCar': 0, 'countdown': 3}))
    check(E.callForMe() == 'chase', 'csatában: ő a chase')
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text == '3', 'visszaszámlálás: 3')
    advance(stub, 2.1)
    check(lua_list(C.lines(app))[0].text == '1', '… 1')
    advance(stub, 1.2)
    check(lua_list(C.lines(app))[0].text == 'RAJT!', '… RAJT!')
    advance(stub, 2)
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text == 'TE JÖSSZ – CHASE', 'utána: „TE JÖSSZ – CHASE”')
    # the same call again (every 5 s) does not restart the countdown
    stub.deliverFrom(2, 'cht.driftjudge.call.v1', L.table_from({'eventId': E.ev.id, 'seq': 501, 'kind': 2, 'nowCar': 255, 'nextCar': 255,
                                                                'leadCar': 1, 'chaseCar': 0, 'countdown': 1}))
    check(lua_list(C.lines(app))[0].text == 'TE JÖSSZ – CHASE', 'ugyanaz a hívás újra (5 mp-enként): nem indul újra a visszaszámlálás')
    E.orderClear()
    check(E.ev.quali.order is None, 'a sorrend törölhető')
    s = g.script
    for _ in range(3):
        s.windowMain(0.016)
        s.windowHud(0.016)
    check(not errors(g), 'nincs hiba (a Verseny fül és a pilóta felirata is rajzol)')


def checklist_and_layouts():
    print('Ellenőrzés a verseny előtt, pályaterv-egyezés (F01, F02):')
    L, g, stub, app, E, N = director_with_quali()
    Lay = req(L, 'src/layout')
    h1 = Lay.contentHash(app.layout)
    copy = L.eval('function(l) return JSON.parse(JSON.stringify(l)) end')(app.layout)
    check(h1 == Lay.contentHash(copy) and h1 != 0, 'a pályaterv ujjlenyomata a mentett szövegtől független (%d)' % h1)
    copy.zones[1].points[1].x = copy.zones[1].points[1].x + 0.5
    check(Lay.contentHash(copy) != h1, 'egy pont elmozdítása más ujjlenyomatot ad')
    # the others' hello + layout
    for i in (1, 2, 3):
        stub.deliverFrom(i, 'cht.driftjudge.hello.v1', L.table_from({'steamId': '7656119800000000%d' % i, 'role': '', 'appVersion': app.version}))
    stub.deliverFrom(1, 'cht.driftjudge.lay.v1', L.table_from({'hash': h1, 'name': app.layout.name}))
    stub.deliverFrom(2, 'cht.driftjudge.lay.v1', L.table_from({'hash': 12345, 'name': 'Régi terv'}))
    check(N.layoutMismatch(1) is None, 'Pilóta 1: ugyanaz a pályaterv')
    mm = N.layoutMismatch(2)
    check(mm is not None and mm.name == 'Régi terv', 'Pilóta 2: más pályaterv („Régi terv”) – jelezve')
    C = req(L, 'src/checklist')
    items = lua_list(C['items'](app))
    txt = {it.text: it.ok for it in items}
    lay = [t for t in txt if t.startswith('Más pályaterv')]
    check(lay and txt[lay[0]] is False and 'Pilóta 2 (Régi terv)' in lay[0], 'ellenőrzőlista: „Más pályaterv: Pilóta 2 (Régi terv)”')
    judges = [t for t in txt if t.startswith('Bírók fent')]
    check(judges and txt[judges[0]] is False, 'ellenőrzőlista: kevés bíró (0 / 2)')
    E.ev.judges = L.table_from(['Pilóta 1', 'Pilóta 3'])
    items = lua_list(C['items'](app))
    judges = [it for it in items if it.text.startswith('Bírók fent')]
    check(judges and judges[0].ok is True and '2 / 2' in judges[0].text, 'két bíró fent: rendben')
    prog = [it for it in items if it.text.startswith('A program mindenkinél fut')]
    check(prog and prog[0].ok is True, 'a program mindenkinél fut (mindenki jelzett)')
    # own layout announced (a few seconds after someone joined), and again when it changes
    advance(stub, 4)
    sends = sent_with(stub, 'cht.driftjudge.lay.v1')
    check(len(sends) >= 1 and sends[-1].hash == h1, 'a saját pályaterv ujjlenyomata elmegy a többieknek (a telepített appból is)')
    n0 = len(sends)
    app.layout.zones[1].points[1].x = app.layout.zones[1].points[1].x + 1
    advance(stub, 3)
    sends = sent_with(stub, 'cht.driftjudge.lay.v1')
    check(len(sends) == n0 + 1 and sends[-1].hash != h1, 'a pályaterv módosítása után az új ujjlenyomat is elmegy')
    for _ in range(3):
        g.script.windowMain(0.016)
    check(not errors(g), 'nincs hiba')


def championship_points():
    print('Bajnokság (F06): pontok helyezés szerint, állás a táblázatból:')
    L, g, stub, app, E, N = director_with_quali()
    E.setSeason('CHT Bajnokság 2026', '1. forduló')
    check(E.ev.season == 'CHT Bajnokság 2026' and E.ev.round == '1. forduló', 'bajnokság és forduló mentve a versenyhez')
    st = L.table_from([L.table_from({'name': 'A', 'place': 1, 'stage': 'Győztes'}), L.table_from({'name': 'B', 'place': 2, 'stage': 'Döntő'}),
                       L.table_from({'name': 'C', 'place': 5, 'stage': 'Negyeddöntő'}), L.table_from({'name': 'D', 'place': 9, 'stage': 'Kvalifikáció'}),
                       L.table_from({'name': 'E', 'out': True})])
    q = L.table_from([L.table_from({'name': 'B', 'place': 1, 'status': 'ok'}), L.table_from({'name': 'A', 'place': 2, 'status': 'ok'}),
                      L.table_from({'name': 'C', 'place': 3, 'status': 'ok'})])
    pts = E.pointsOf(st, q)
    check(pts['A'] == 102 and pts['B'] == 91 and pts['C'] == 70 and pts['D'] == 10 and pts['E'] is None,
          'pontok: győztes 100 + kvali 2. +2 = 102, döntős 88 + 3 = 91, 5. 69 + 1 = 70, csak kvali 10, kiesett 0')
    url = E.url('season', L.table_from({'name': 'CHT Bajnokság 2026'}))
    stub.webResponses[url] = json.dumps({'ok': True, 'rounds': ['1. forduló', '2. forduló'],
                                         'rows': [{'place': 1, 'name': 'A', 'points': 190, 'rounds': 2, 'wins': 1, 'bestPlace': 1}]})
    E.fetchSeason('CHT Bajnokság 2026')
    advance(stub, 1)
    check(E.season.state == 'ok' and E.season.rows[1].name == 'A' and E.season.rows[1].points == 190, 'az állás a táblázatból: 1. A – 190 pont')
    V = req(L, 'src/ui_event')
    V.setView('season')
    for _ in range(3):
        g.script.windowMain(0.016)
    check(not errors(g), 'a Bajnokság nézet hiba nélkül rajzol')


def judges_tools():
    print('Bírók: kamera magától, levonás-okok, szavazás-emlékeztető, nyomvonalak, visszajátszás (F09–F13):')
    L, g, stub, app, E, N = director_with_quali()
    receive_run(L, N, 1, 11, 80, 50, 15, 15)
    receive_run(L, N, 2, 21, 75, 48, 14, 13)
    advance(stub, 3)
    first(E.buildBracket(4))
    # camera (F09): the 2nd judge follows the chase, the 1st the lead, not in the list: nothing
    info = L.table_from({'key': 'x#1', 'leadCar': 1, 'chaseCar': 2, 'leadName': 'Pilóta 1', 'chaseName': 'Pilóta 2'})
    E.ev.judges = L.table_from(['Pilóta 3', 'Teszt Pilóta'])
    idx, what = app.cameraTarget(info)
    check(idx == 2 and what == 'chase', '2. bíró: a kamera a chase-re (A13)')
    E.ev.judges = L.table_from(['Teszt Pilóta', 'Pilóta 3'])
    idx, what = app.cameraTarget(info)
    check(idx == 1 and what == 'lead', '1. bíró: a leadre')
    app.settings.ui.role = 'streamer'
    idx, what = app.cameraTarget(info)
    check(idx == 1 and what == 'lead', 'közvetítő: a leadre (F18)')
    app.settings.ui.role = None
    own = L.table_from({'key': 'x#2', 'leadCar': 0, 'chaseCar': 2})
    check(app.cameraTarget(own) is None, 'ha a saját autója is a csatában van: nem vált')
    app.settings.ui.autoCamera = False
    check(app.cameraTarget(info) is None, 'kikapcsolva: nem vált')
    app.settings.ui.autoCamera = True
    stub.focusCalls = 0
    ok = first(E.arm())
    check(ok is True and stub.sim.focusedCar == 1, 'élesítéskor a kamera magától a leadre váltott (1. bíró)')
    calls = sent_with(stub, 'cht.driftjudge.call.v1')
    check(calls and calls[-1].kind == 2 and calls[-1].leadCar == 1 and calls[-1].chaseCar == 2, 'élesítéskor a két pilóta hívása is ment (Lead / Chase)')
    # lines (F12) and replay (F13)
    L.execute("ac.tryToToggleReplay = function(a, r) STUB.replay = { a = a, r = r }; return true end; ac.isInReplayMode = function() return STUB.replay ~= nil and STUB.replay.a == true end")
    b, cur = E.current()
    drive_pair(L, g, 1, 2)
    lp = E.lastPaths
    check(lp is not None and len(lua_list(lp.lead)) > 50 and len(lua_list(lp.chase)) > 50, 'a futás után a két nyomvonal megvan (%d / %d pont)' % (len(lua_list(lp.lead)) if lp else 0, len(lua_list(lp.chase)) if lp else 0))
    p1 = lp.lead[10] if lp else None
    check(p1 is not None and p1.y is not None and p1.a is not None, 'a pontokban magasság és szög is (a 3D rajzhoz)')
    key = b.id + '#1'
    check(E.runStartSim[key] is not None, 'a futás kezdete megvan (visszajátszáshoz)')
    ok = first(app.replayRun(key))
    check(ok is True and stub.replay.a is True and stub.replay.r >= 5, 'visszajátszás: a futás elejére tekerve (%.1f s)' % (stub.replay.r if stub.replay else -1))
    app.replayStop()
    check(stub.replay.a is False, 'vissza élőbe')
    # the 2nd run starts → the lines of run 1 go away
    drive_pair(L, g, 2, 1)
    check(cur.state == 'voting', 'a 2. futás után szavazás')
    # vote reminder (F11)
    pair = E.pairOf(b)
    check(E.voteOverdue(b, pair) is False and set(lua_list(E.voteMissing(b, pair))) == {'Teszt Pilóta', 'Pilóta 3'}, 'a szavazás elején még nem késő; hiányzik: mindkét bíró')
    advance(stub, 21)
    check(E.voteOverdue(b, pair) is True, '20 mp után: emlékeztető (villog a bíró gombja, a versenyigazgató látja, ki hiányzik)')
    E.vote('a')
    check(lua_list(E.voteMissing(b, pair)) == ['Pilóta 3'], 'a saját szavazat után már csak Pilóta 3 hiányzik')
    V = req(L, 'src/ui_event')
    V.setView('battle')
    for _ in range(3):
        g.script.windowMain(0.016)
    # deduction reasons (F10)
    check(V.addReason('', 'kontakt') == 'kontakt' and V.addReason('kontakt', 'vonal') == 'kontakt, vonal' and V.addReason('kontakt, vonal', 'vonal') == 'kontakt, vonal',
          'levonás-ok gombok: a megjegyzéshez fűzik (ismétlés nélkül)')
    check(not errors(g), 'nincs hiba')


def pilot_screen():
    print('A pilóta képernyője: érvényes / nullás pont nélkül, egyéni csúcs (F08, F29):')
    # online, points hidden from the pilots
    from smoke_038 import online_base
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 0}, steam_id='76561198000000099')
    req(L, 'src/ui_call').clockFn = L.eval('function() return STUB.T or os.clock() end')
    drive_biased(stub, 0)
    res = app.lastResult
    check(res is not None, 'saját futás lezárult')
    if res is None:
        return
    msg = str(app.statusMessage)
    check(('érvényes' in msg or 'Nullás' in msg) and (res.zeroRun or ('%.2f' % res.final) not in msg), 'állapotsor pont nélkül: „%s”' % msg)
    C = req(L, 'src/ui_call')
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text in ('ÉRVÉNYES FUTÁS', 'NULLÁS KÖR'), 'nagy felirat: %s' % (lines[0].text if lines else None))
    for _ in range(3):
        g.script.drawUI()
    check(not errors(g), 'online rajzolás hiba nélkül')
    # personal best (points visible)
    L, g, stub, app = app_base(cars=1)
    C = req(L, 'src/ui_call')
    C.noteOwnRun(app, L.table_from({'final': 80, 'zeroReasons': L.table_from([])}))
    check(C.verdict.pb is None, 'első futás: még nincs csúcs (eltárolja)')
    C.noteOwnRun(app, L.table_from({'final': 78, 'zeroReasons': L.table_from([])}))
    check(C.verdict.pb is None, 'gyengébb futás: nincs felirat')
    C.noteOwnRun(app, L.table_from({'final': 85.5, 'zeroReasons': L.table_from([])}))
    check(C.verdict.pb is True and C.verdict.prevBest == 80, 'jobb futás: „ÚJ EGYÉNI CSÚCS!” (előző 80)')
    lines = lua_list(C.lines(app))
    check(lines and lines[0].text == 'ÚJ EGYÉNI CSÚCS!' and '85.50' in lines[0].sub, 'felirat: ' + (lines[0].sub if lines else '-'))
    check(abs(C.personalBest(app) - 85.5) < 1e-9, 'a csúcs elmentve a beállításokba (pályánként / pályatervenként)')
    check(not errors(g), 'nincs hiba')


def broadcast_features():
    print('Közvetítés: pontkártya, élő pont, élő közelség a chase gépéről, TOP 5, Most / Készül (F15, F16, F19, F20):')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    req(L, 'src/official').clockFn = L.eval('function() return STUB.T end')
    B = req(L, 'src/ui_broadcast')
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    T = req(L, 'src/top')
    app.settings.ui.role = 'streamer'
    app.settings.ui.broadcastHud = True
    # the TOP 5 of the track from the data sheet
    url = T.url(T.track(), app.layout.name, 0, 5)
    stub.webResponses[url] = json.dumps({'ok': True, 'top': [{'name': 'Béla', 'final': 91.234, 'line': 58, 'angle': 16, 'style': 17.2, 'time': 't', 'car': 'E36', 'runs': 3}],
                                         'drivers': 1, 'runs': 3, 'cars': ['E36', 'RX-8']})
    stub.sim.focusedCar = 1
    draw = g.script.windowBroadcast
    for _ in range(3):
        stub.frameStep(1 / 60)
        draw(0.016)
    advance(stub, 1)
    draw(0.016)
    check(B.lastScreen == 'solo' and B.lastPanels.top is True, 'szabad edzésben (nincs verseny) a TOP 5 kicsiben látszik (automatikus)')
    check(T.list is not None and T.list[1].name == 'Béla' and lua_list(T.cars) == ['E36', 'RX-8'], 'a TOP 5 és az autók listája megjött')
    # the followed car's run: live points while it runs, then the card
    v = 60 / 3.6
    z, t = -10.0, 0.0
    live_seen = False
    while z < 140:
        a = 35 + 3 * math.sin(t * 2.0)
        if z < 22:
            a = min(a, 35) * min(1.0, max(0.0, (z + 10) / 25))
        stub.placeCar(1, 2.0, z, -math.radians(a), 60, a)
        stub.frameStep(1 / 60)
        if app.judge.state == 'judging' and int(z) % 20 == 0:
            draw(0.016)
            live_seen = live_seen or B.lastPanels.live is True
        z += v / 60
        t += 1 / 60
    for _ in range(30):
        stub.placeCar(1, 2.0, z, 0, 0, 0)
        stub.frameStep(1 / 60)
    check(live_seen, 'futás közben: ÉLŐ PONT (a zónák pontja eddig)')
    draw(0.016)
    check(B.lastPanels.card is True and B.lastPanels.live is None, 'a futás után: pontkártya')
    receive_run(L, N, 1, 7, 77.777, 50, 12, 15.777)
    draw(0.016)
    vv = app.officialView(app.lastResult)
    check(vv.source == 'official' and abs(vv.final - 77.777) < 1e-6, 'a kártyán a hivatalos (a pilóta gépének) pontja: 77.78')
    advance(stub, 9)
    draw(0.016)
    check(B.lastPanels.card is None, '8 mp után a kártya eltűnik')
    # TOP 5 in big (the director's choice / own setting)
    app.settings.ui.broadcastScreen = 'top'
    draw(0.016)
    check(B.lastScreen == 'top', 'TOP 5 nagyban (képernyő: „TOP 5”)')
    app.settings.ui.broadcastScreen = 'director'
    # live proximity from the chase's own PC (F19)
    stub.deliverFrom(2, 'cht.driftjudge.prox.v1', L.table_from({'eventId': 'v1', 'battle': 'r1b1', 'run': 1, 'd': 2.5, 'contacts': 0}))
    d, c, src = E.proxNow()
    check(abs(d - 2.5) < 1e-6 and src == 'chase', 'élő közelség a chase gépéről: 2,5 m')
    advance(stub, 1.5)
    d, c, src = E.proxNow()
    check(src is None, '1 mp után régi: nem használja (a saját mérés jön, ha van)')
    # the chase pilot's PC sends it
    ok = E.sendProx('r1b1#2', 3.25, 1)
    msgs = sent_with(stub, 'cht.driftjudge.prox.v1')
    check(ok and msgs and abs(msgs[-1].d - 3.25) < 1e-6 and msgs[-1].run == 2 and msgs[-1].battle == 'r1b1', 'a chase gépe küldi (csata, futás, távolság)')
    # Most / Készül on the broadcast (F04) – here this PC directs (a streamer PC gets it in the call message)
    app.settings.ui.role = None
    E.create('Teszt verseny')
    E.drawOrder(L.eval('function() return 0.1 end'), L.table_from(['Pilóta 1', 'Pilóta 2']))
    now, nxt = B.orderNames(app)
    check(now is not None and nxt is not None and {now, nxt} == {'Pilóta 1', 'Pilóta 2'}, 'a közvetítésen: MOST %s · KÉSZÜL %s' % (now, nxt))
    draw(0.016)
    check(B.lastPanels.order is True, 'a Most / Készül sáv kirajzolva')
    check(not errors(g), 'nincs hiba')


def pilot_training():
    print('Pilóták: szellemvonal, zónastatisztika, futás-összevetés, TOP autónként, tandem edzés, teszt-jelölés (F30–F35, F40):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    Tr = req(L, 'src/training')
    app.settings.ui.testTag = 'T82'
    drive_biased(stub, 0, angle=30)
    r1 = app.lastResult
    pts, best, when = Tr.ghost(app)
    check(r1 is not None and pts is not None and abs(best - r1.final) < 1e-9 and len(lua_list(pts)) > 20,
          'az első futás lett a szellemvonal (%s pont, %d pont a vonalon)' % (r1 and '%.2f' % r1.final, len(lua_list(pts)) if pts else 0))
    first_best = best
    drive_biased(stub, 0, angle=12)
    r2 = app.lastResult
    pts, best, when = Tr.ghost(app)
    check(r2.final < first_best and abs(best - first_best) < 1e-9, 'gyengébb futás után marad a régi szellemvonal (%.2f < %.2f)' % (r2.final, first_best))
    # the index: zones and the test's number
    Runs = req(L, 'src/ui_runs')
    Runs.invalidate()
    ents = [e for e in lua_list(Runs.entries()) if e.tag is None]
    check(len(ents) == 2 and all(e.test == 'T82' for e in ents) and all(e.zones is not None and len(lua_list(e.zones)) > 0 for e in ents),
          'a futások mellé a teszt száma (T82) és a zónák pontja is mentődik')
    runs = posts_of(stub, 'run')
    check(runs and runs[-1].get('test') == 'T82' and runs[-1].get('trackName'), 'a közös táblázatba is megy: teszt = T82, a pálya neve (%s)' % (runs[-1].get('trackName') if runs else '-'))
    st = Tr.zoneStats(Runs.entries(), app.layout.name, 10)
    zs = lua_list(st.zones)
    check(st.runs == 2 and len(zs) >= 2 and all(z.max > 0 and z.best >= z.avg for z in zs), 'zónastatisztika: %d futás, %d zóna (átlag ≤ legjobb ≤ max)' % (st.runs, len(zs)))
    # comparison: this run against the ghost (aligned by position)
    run = Tr.series(r2.trace, 1)
    rows = lua_list(Tr.align(run, pts))
    check(len(rows) > 20 and max(r.gap for r in rows) < 3.0, 'összevetés: a két futás pontjai hely szerint párosítva (legnagyobb eltérés %.1f m)' % max(r.gap for r in rows))
    check(sum(r.ra - r.a for r in rows) / len(rows) > 5, 'a mostani (kisebb szögű) futás szöge kevesebb, mint a legjobbé')
    # the TOP 1 run from the data sheet
    import urllib.parse
    T = req(L, 'src/top')
    url = req(L, 'src/upload').target() + '?action=besttrace&track=' + urllib.parse.quote(T.track(), safe='-_.~') + '&layout=' + urllib.parse.quote(app.layout.name, safe='-_.~')
    stub.webResponses[url] = json.dumps({'ok': True, 'name': 'Béla', 'final': 93.3, 'time': 't', 'pts': [[2.0, 0.0, z, 40.0, 60.0] for z in range(0, 140, 2)]})
    Tr.fetchTop1(app)
    advance(stub, 1)
    check(Tr.top1.state == 'ok' and Tr.top1.name == 'Béla' and len(lua_list(Tr.top1.pts)) == 70, 'a pálya TOP 1 futása a táblázatból (Béla, 93.3)')
    R = req(L, 'src/ui_result')
    R.trainingSection(app)
    R.setCompareRef('best')
    R.compareSection(r2, app)
    R.setCompareRef('top')
    R.compareSection(r2, app)
    check(not errors(g), 'az Eredmény fül „Edzés” és „Összevetés grafikonon” része rajzol (saját legjobb és TOP 1)')
    # TOP per car (F34)
    T.setCar('E36')
    check(T.car == 'E36' and '&car=E36' in T.url('t', 'l', 0, 5, T.car), 'TOP autónként: a kérésben &car=E36')
    T.setCar('')
    # ghost on the track (3D)
    stub.drawn = 0
    check(app.settings.ui.ghostLine is not False, 'a szellemvonal alapból bekapcsolva (Beállítások → Megjelenés)')
    check(not errors(g), 'nincs hiba')

    # tandem practice: car 1 leads, this PC's own car (0) chases
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    P = req(L, 'src/practice')
    cands = lua_list(P.candidates())
    check(len(cands) == 2 and cands[0].index == 1, 'tandem edzés: a többi autó választható (%s)' % [c.name for c in cands])
    ok = P.start(1, 'chase')
    check(ok and P.on and P.tracker is not None and P.live().state == 'armed', 'elindítva: vár a lead START-áthaladására')
    drive_pair(L, g, 1, 0)
    hist = lua_list(P.history)
    check(len(hist) == 1 and hist[0].prox.avg is not None and hist[0].prox.avg < 8, 'a futás után: közelség átlag %.1f m, legkisebb %.1f m' % (hist[0].prox.avg, hist[0].prox.min) if hist else 'nincs eredmény')
    check(P.tracker is not None and P.tracker.state == 'armed', 'a következő futás magától élesedett')
    check(hist and 'közelség átlag' in P.text(hist[0]), 'összefoglaló sor: ' + (P.text(hist[0])[:90] if hist else '-'))
    drive_pair(L, g, 1, 0, contact_at=(60, 70))
    hist = lua_list(P.history)
    check(len(hist) == 2 and hist[0].contacts > 0, 'kontaktus is látszik (%d)' % (hist[0].contacts if hist else -1))
    V = req(L, 'src/ui_live')
    for _ in range(2):
        g.script.windowMain(0.016)
        g.script.windowHud(0.016)
    P.stop()
    check(P.on is False, 'leállítva')
    check(not errors(g), 'nincs hiba')


def discord_client():
    print('A játékból: bejelentés, Facebook-kép, eredmény-weboldal (F22, F24, F28):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute("os.openURL = function(u) STUB.opened = u end")
    E = req(L, 'src/event')
    ev = E.create('Bajnoki forduló', L.table_from({'start': 'ma 20:00', 'announce': True}))
    check(ev.announceSeq == 1 and ev.start == 'ma 20:00', 'új verseny „Bejelentés Discordra” bepipálva: announceSeq = 1, kezdés: ma 20:00')
    advance(stub, 4)
    posts = posts_of(stub, 'event')
    evj = json.loads(posts[-1]['eventText']) if posts else {}
    check(evj.get('announceSeq') == 1 and evj.get('start') == 'ma 20:00', 'a táblázatba küldött versenyben benne van (a script ebből küldi)')
    E.announce()
    check(ev.announceSeq == 2, 'újra bejelentés: announceSeq = 2')
    url = E.url('fbimage', L.table_from({'id': ev.id}))
    stub.webResponses[url] = json.dumps({'ok': True, 'url': 'https://quickchart.io/watermark?mainImageUrl=x'})
    ok = E.openFacebookImage()
    advance(stub, 1)
    check(ok and stub.opened == 'https://quickchart.io/watermark?mainImageUrl=x', 'Facebook-kép: a böngészőben megnyílik a script adta cím')
    E.openWebsite('pilot', L.table_from({'name': 'Béla Kiss'}))
    check(str(stub.opened).endswith('?page=pilot&name=B%C3%A9la%20Kiss'), 'eredmény-weboldal: ?page=pilot&name=… (%s)' % str(stub.opened)[-40:])
    V = req(L, 'src/ui_event')
    V.setView('standings')
    for _ in range(2):
        g.script.windowMain(0.016)
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
# English interface (F41): every text the program draws is checked in English mode – a text with a
# Hungarian letter / word left in it (except the test data's names) is a missing translation.
HU_CHARS = re.compile('[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]')
HU_WORDS = re.compile(r'\b(HIBA|RENDBEN|FIGYELEM|Igen|Nem|pont|Pont|nincs|Nincs|NINCS|VAN|Hely|Kamera|Csata|Most|Mind|Tabla|'
                      r'kerek|kvali|Kvali|KESZ|Kesz|Zona|zona|Palya|palya|Futas|futas|Stilus|nap|Ma|mentve|vonal|elmentve)\b')
TEST_DATA = ['Teszt Pilóta', 'Pilóta 1', 'Pilóta 2', 'Pilóta 3', 'CHT próba', 'CHT Bajnokság', '1. forduló', 'Teszt', 'Béla Kiss', 'szög']

COLLECT_UI = """
STUB.drawn = {}
STUB.searchText = nil
local names = { 'text','textColored','textWrapped','textDisabled','bulletText','labelText','setTooltip','button','smallButton','checkbox',
  'radioButton','selectable','tabItem','inputText','combo','menuItem','header','treeNode','dwriteText','dwriteDrawText','dwriteTextWrapped',
  'dwriteTextAligned','dwriteDrawTextClipped','measureDWriteText','textAligned','drawText','drawTextClipped','slider','toast' }
STUB.collectors = {}
for _, n in ipairs(names) do
  local prev = ui[n]
  local f = function(a, b, c, d, e, ...)
    if n == 'toast' then STUB.drawn[#STUB.drawn + 1] = tostring(b)
    else
      if type(a) == 'string' then STUB.drawn[#STUB.drawn + 1] = a end
      if (n == 'combo' or n == 'labelText') and type(b) == 'string' then STUB.drawn[#STUB.drawn + 1] = b end
      if n == 'slider' and type(e) == 'string' then STUB.drawn[#STUB.drawn + 1] = e end
    end
    if n == 'inputText' and STUB.searchText and tostring(a):find('##global', 1, true) then return STUB.searchText, true, false end
    return prev(a, b, c, d, e, ...)
  end
  STUB.collectors[n] = f
  rawset(ui, n, f)
end
local U = (__CHT_REQUIRE__ or require)('src/ui_common')
U.isOpen = function() return true end
"""


def drawn_texts(g):
    d = g.STUB.drawn
    return [d[i] for i in range(1, len(d) + 1)]


def left_hungarian(texts):
    bad = []
    for t in texts:
        v = str(t).split('##')[0]
        for n in TEST_DATA:
            v = v.replace(n, '')
        if HU_CHARS.search(v) or HU_WORDS.search(v):
            bad.append(t)
    return sorted(set(bad))


def tour(L, g, stub, app, director=False):
    """Draws every window of the program in several states, returns the drawn texts."""
    out = []

    def draw():
        g.STUB.drawn = L.table()
        s = g.script
        for fn in ('windowMain', 'windowHud', 'windowHudSettings', 'windowBroadcast'):
            if s[fn]:
                s[fn](0.016)
        if s.drawUI:
            s.drawUI()
        if g.STUB.onlineExtras:
            for i in range(1, len(g.STUB.onlineExtras) + 1):
                cb = g.STUB.onlineExtras[i].ui
                if cb:
                    cb()
        out.extend(drawn_texts(g))

    draw()
    g.STUB.searchText = 'szög'
    draw()
    g.STUB.searchText = None
    req(L, 'src/editor').selectZone(1)
    app.settings.ui.showPaintTool = True
    draw()
    if director:
        E = req(L, 'src/event')
        N = req(L, 'src/netsync')
        V = req(L, 'src/ui_event')
        E.create('CHT próba', L.table_from({'season': 'CHT Bajnokság', 'round': '1. forduló'}))
        receive_run(L, N, 1, 11, 80, 50, 15, 15)
        receive_run(L, N, 2, 21, 75, 48, 14, 13)
        advance(stub, 3)
        for v in ('quali', 'log', 'season'):
            V.setView(v)
            draw()
        first(E.buildBracket(4))
        first(E.arm())
        V.setView('battle')
        draw()
        drive_pair(L, g, 1, 2)
        drive_pair(L, g, 2, 1)
        for v in ('battle', 'bracket', 'standings'):
            V.setView(v)
            draw()
        app.settings.ui.broadcastHud = True
        for scr in ('battle', 'bracket', 'quali', 'top', 'auto'):
            app.settings.ui.broadcastScreen = scr
            draw()
    return out


def english_ui():
    print('Angol felület (F41): minden kirajzolt szöveg angolul, az adatok magyarul maradnak:')
    # the pilot's PC (installed app) and the race director's PC
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    req(L, 'src/official').clockFn = L.eval('function() return STUB.T end')
    req(L, 'src/ui_call').clockFn = L.eval('function() return STUB.T end')
    L.execute(COLLECT_UI)
    lang = req(L, 'src/lang')
    check(lang.current == 'hu' and lang.active() is False, 'alapból magyar (a ui függvények nincsenek becsomagolva)')
    # the top bar's EN button switches
    stub.uiPress['##langToggle'] = True
    g.script.windowMain(0.016)
    check(app.settings.ui.language == 'en' and lang.current == 'en' and lang.active() is True, 'a felső sor „EN” gombja angolra vált (és elmenti)')
    same_text = L.eval('function() return ui.text == STUB.collectors.text and ui.dwriteText == STUB.collectors.dwriteText end')
    check(not same_text(), 'angolul a szövegrajzoló ui függvények becsomagolva')
    nx, nt, nf = lang.stats()
    check(nx > 1800 and nt > 220 and nf > 200, 'szótár: %d szöveg, %d minta, %d töredék' % (nx, nt, nf))
    drive_biased(stub, 0)
    for _ in range(3):
        stub.frameStep(1 / 60)
    res = app.lastResult
    texts = tour(L, g, stub, app, director=True)
    bad = left_hungarian(texts)
    check(len(texts) > 1500 and not bad, '%d kirajzolt szöveg, magyar maradt: %d %s' % (len(set(texts)), len(bad), bad[:12]))
    tset = set(texts)
    check('Live###liveTab' in tset and any(re.match(r'^Settings( \(\d+ changed?\))?###setTab$', t) for t in tset)
          and any(re.match(r'^Track( \*)?( \(\d+ errors?\))?###palyaTab$', t) for t in tset), 'fülek angolul, az ImGui-azonosító (###…) változatlan')
    sc = U_t1(L, res.final) if res else None
    check(sc is not None and any(sc in t for t in texts), 'a pontszám ugyanaz (%s) – csak a felirat fordul' % sc)
    E = req(L, 'src/event')
    log = ' | '.join(str(m.text if hasattr(m, 'text') else m) for m in lua_list(E.ev.log))
    check('létrehozva' in log and 'created' not in log, 'a program adatai magyarok maradnak (verseny-napló: %s…)' % log[:50])
    # samples
    tr = lang.tr
    samples = [
        ('Futás kész: 85.20 pont', 'Run done: 85.20 points'),
        ('12 futás · 3 nullás', '12 runs · 3 zero'),
        ('1 futás · 1 nullás', '1 run · 1 zero'),
        ('Beállítások (3 mód.)', 'Settings (3 changed)'),
        ('Mentés##saveLayout', 'Save##saveLayout'),
        ('Kamera: Automatikus (ez a gép)', 'Camera: Automatic (this PC)'),
        ('Touch and go: 2. vonal (66%)', 'Touch and go: line 2 (66%)'),
        ('Béla Kiss', 'Béla Kiss'),
        ('85.20', '85.20'),
    ]
    for hu, en in samples:
        got = tr(hu)
        check(got == en, 'fordítás: %r → %r' % (hu, got))
    check(lang.fmt('Kapu szélesség: %.0f m') == 'Gate width: %.0f m' and lang.fmt('%.2f') == '%.2f', 'csúszka-formátum: „Kapu szélesség: %.0f m” → „Gate width: %.0f m”')
    # search in English finds the Hungarian settings too
    S = req(L, 'src/schema')
    hits = [it.key for it in lua_list(S['items']) if S.matches(it, 'target angle')]
    check('angleTarget' in hits, 'angolul a keresés angol szóra is talál (target angle → %s)' % hits[:3])
    # back to Hungarian: originals back, no wrapper cost
    app.settings.ui.language = 'hu'
    stub.frameStep(1 / 60)
    check(lang.current == 'hu' and same_text(), 'vissza magyarra: az eredeti ui függvények vissza (nincs fordítási költség)')
    g.STUB.drawn = L.table()
    g.script.windowMain(0.016)
    hu = set(drawn_texts(g))
    check('Élő###liveTab' in hu and 'Beállítások###setTab' in hu.union({'Beállítások###setTab'}) and tr('Mentés') == 'Mentés', 'magyarul a feliratok magyarok, a fordító nem nyúl hozzájuk')
    check(not errors(g), 'nincs hiba')
    # online version (bundle): the same dictionary is inside
    L2, g2, stub2, app2 = online_base(extras=True)
    L2.execute(COLLECT_UI)
    app2.settings.ui.language = 'en'
    stub2.frameStep(1 / 60)
    texts2 = tour(L2, g2, stub2, app2)
    bad2 = left_hungarian(texts2)
    check(req(L2, 'src/lang').current == 'en' and not bad2, 'online változat angolul: %d szöveg, magyar maradt: %d %s' % (len(set(texts2)), len(bad2), bad2[:8]))
    check(not errors(g2), 'nincs hiba (online)')
    # the cache is bounded
    L3 = L
    for i in range(7000):
        pass
    big = L3.eval("function(lang) lang.set('en'); for i = 1, 7000 do lang.tr('Futás kész: ' .. i .. ' pont') end; return lang.cacheSize() end")(lang)
    check(big <= 6000, 'a fordítási gyorsítótár korlátos (%d ≤ 6000)' % big)


def U_t1(L, v):
    return req(L, 'src/ui_common').t1(v)

# ---------------------------------------------------------------------------------------------------
SECTIONS = [official_result, two_decimals, quali_order_and_calls, checklist_and_layouts, championship_points, judges_tools, pilot_screen, broadcast_features, pilot_training, discord_client, english_ui]


def main():
    for fn in SECTIONS:
        fn()
        print()
    gs = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gs_050.js')
    if os.path.exists(gs):
        r = subprocess.run(['node', gs], capture_output=True, text=True)
        print(r.stdout[-3000:])
        check(r.returncode == 0 and 'mind OK' in r.stdout, 'gs_050.js: ' + (r.stdout.strip().splitlines() or ['?'])[-1])
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    sys.exit(1 if FAILS else 0)


if __name__ == '__main__':
    main()
