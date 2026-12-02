"""Smoke tests for 0.5.1 – part 1: a feature-by-feature check of everything new in 0.5.0 that the 0.5.0 tests
did not cover (tests/smoke_050.py stays as it is): the checklist rows, the pilot's screen with hidden points,
the next pilot's „KÉSZÜLJ”, the judges' reason buttons and vote reminder on a follower PC, the tandem lines in
3D, the replay in the online version, the broadcast TOP 5 during a competition, the chase PC's live
proximity, the ghost line, the zone statistics with zero runs, TOP per car, the tandem practice.

Part 2 (the 0.5.1 features) is tests/smoke_051b.py.
Run: python3 tests/smoke_051.py   (after python3 tools/build.py)
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import errors  # noqa: E402
from smoke_038 import req, lua_list, online_base  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first, sent_with, drive_pair, ME  # noqa: E402
from smoke_042 import drive_biased  # noqa: E402

FAILS = []
OKS = []


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


COLLECT = """
STUB.drawn = {}
for _, n in ipairs({ 'text', 'textColored', 'button', 'dwriteText', 'dwriteDrawText', 'dwriteTextWrapped', 'setTooltip', 'selectable', 'checkbox' }) do
  local prev = ui[n]
  rawset(ui, n, function(a, ...)
    if type(a) == 'string' then STUB.drawn[#STUB.drawn + 1] = a end
    return prev(a, ...)
  end)
end
local U = (__CHT_REQUIRE__ or require)('src/ui_common')
U.isOpen = function() return true end
"""


def drawn(L, g, fn):
    g.STUB.drawn = L.table()
    fn()
    d = g.STUB.drawn
    return [str(d[i]) for i in range(1, len(d) + 1)]


def hello(L, stub, idx, steam, role='', version=None):
    stub.deliverFrom(idx, 'cht.driftjudge.hello.v1', L.table_from({'steamId': steam, 'role': role, 'appVersion': version or '0.5.1'}))


# ---------------------------------------------------------------------------------------------------
def checklist_rows():
    print('Ellenőrzés a verseny előtt – minden sor (F01, F02):')
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 1, 'REQUIRED': 1}, steam_id=ME)
    stub.addCar(2)
    stub.addCar(3)
    fake_clock(L)
    L.execute(COLLECT)
    stub.sim.isAdmin = True   # online: the server admin directs
    E = req(L, 'src/event')
    C = req(L, 'src/checklist')
    N = req(L, 'src/netsync')
    E.create('CHT próba', L.table_from({'season': 'CHT 2026', 'round': '1. forduló'}))
    hello(L, stub, 1, '76561198000000001', version=app.version)
    hello(L, stub, 2, '76561198000000002', version='0.4.3')
    hello(L, stub, 3, '76561198000000003', role='streamer', version=app.version)
    own_name, own_hash = N.ownLayout()
    stub.deliverFrom(1, 'cht.driftjudge.lay.v1', L.table_from({'hash': own_hash, 'name': own_name}))
    stub.deliverFrom(2, 'cht.driftjudge.lay.v1', L.table_from({'hash': (own_hash + 7) % 4294967296, 'name': 'Régi terv'}))

    def items():
        return {str(it.text): it.ok for it in lua_list(C['items'](app))}
    it = items()
    texts = list(it)
    check(it.get('Üzenetek a gépek között: rendben') is True, 'üzenetek: rendben (AssettoServer)')
    check(any(t.startswith('Más programverzió: Pilóta 2 (0.4.3)') for t in texts), 'régi program jelezve: Pilóta 2 (0.4.3)')
    check(any(t.startswith('Más pályaterv: Pilóta 2 (Régi terv)') for t in texts), 'más pályaterv jelezve: Pilóta 2')
    check(any(t.startswith('Közvetítő gép fent: Pilóta 3') for t in texts), 'a közvetítő gép fent: Pilóta 3')
    check(it.get('A pilóták látják a pontokat (pilotScores = 1)') is False, 'pilotScores = 1 → piros (versenyen 0 kell)')
    check(it.get('A program kötelező (REQUIRED = 1)') is True, 'REQUIRED = 1 kiolvasva → zöld')
    check(it.get('Discord: az állás a csatornára megy') is None and it.get('Bajnokság: CHT 2026 · 1. forduló') is None, 'Discord és bajnokság: tájékoztató sor')
    check(any(t.startswith('Pályaterv: Teszt') for t in texts), 'a verseny pályaterve be van töltve')
    stub.sim.directMessagingAvailable = False
    check(items().get('Üzenetek a gépek között: NEM elérhetők') is False, 'üzenetek nélkül: piros')
    stub.sim.directMessagingAvailable = True
    E.setDiscord(False)
    check('Discord: kikapcsolva ennél a versenynél' in items(), 'Discord kikapcsolva: a sor mutatja')
    # an unknown REQUIRED (old server config) is a note, not an error
    stub.serverConfig.REQUIRED = None
    check(items().get('REQUIRED: nem olvasható ki ezen a gépen', 'x') is None, 'REQUIRED hiányzik: tájékoztató (nem hiba)')
    # the Versenyzők tab: the pills next to the names
    D = req(L, 'src/ui_drivers')
    texts = drawn(L, g, lambda: D.drawTab(app))
    joined = ' | '.join(texts)
    check('más pályaterv' in joined and 'régi program' in joined, 'Versenyzők fül: „más pályaterv” és „régi program” jelzés a nevek mellett')
    check(not errors(g), 'nincs hiba')


def quali_calls_more():
    print('Kvali-sorrend és hívás – a bírók kimaradnak, a következő pilóta „KÉSZÜLJ”-t lát (F04, F05):')
    L, g, stub, app = app_base(cars=4)
    fake_clock(L)
    E = req(L, 'src/event')
    E.create('CHT próba')
    E.ev.judges = L.table_from(['Pilóta 3'])
    hello(L, stub, 4, '76561198000000004', role='streamer')
    cand = lua_list(E.qualiCandidates())
    check('Pilóta 3' not in cand and 'Pilóta 4' not in cand and 'Teszt Pilóta' not in cand and set(cand) == {'Pilóta 1', 'Pilóta 2'},
          'a sorsolásból kimarad a bíró, a közvetítő és a versenyigazgató (%s)' % cand)
    # the next pilot's PC (online): KÉSZÜLJ, no countdown for it
    L2, g2, stub2, app2 = online_base({'layout': 'Teszt', 'pilotScores': 0}, steam_id=ME)
    stub2.addCar(2)
    fake_clock(L2)
    E2 = req(L2, 'src/event')
    C2 = req(L2, 'src/ui_call')
    C2.clockFn = L2.eval('function() return STUB.T end')
    for idx, sid in ((0, 6), (1, 3), (2, 8)):
        stub2.cars[idx].sessionID = sid
    stub2.deliverFrom(1, 'cht.driftjudge.call.v1', L2.table_from({'eventId': 'v1', 'seq': 4, 'kind': 1, 'nowCar': 8, 'nextCar': 6,
                                                                  'leadCar': 255, 'chaseCar': 255, 'countdown': 3}))
    check(E2.callForMe() == 'next', 'a következő pilóta gépén: „next”')
    lines = lua_list(C2.lines(app2))
    check(lines and lines[0].text == 'KÉSZÜLJ – te következel' and 'Pilóta 2' in str(lines[0].sub), 'felirat: KÉSZÜLJ – te következel (Most: Pilóta 2)')
    check(all(l.text not in ('3', '2', '1', 'RAJT!') for l in lines), 'a visszaszámlálás csak annak szól, aki most jön')
    stub2.deliverFrom(1, 'cht.driftjudge.call.v1', L2.table_from({'eventId': 'v1', 'seq': 5, 'kind': 0, 'nowCar': 255, 'nextCar': 255,
                                                                  'leadCar': 255, 'chaseCar': 255, 'countdown': 0}))
    check(E2.callForMe() is None and C2.lines(app2) is None, 'a sorrend törlése után nincs felirat')
    for _ in range(3):
        g2.script.drawUI()
    check(not errors(g) and not errors(g2), 'nincs hiba')


def pilot_hidden_points():
    print('A pilóta képernyője rejtett pontoknál: nullás oka, nincs pontszám, nincs csúcs-felirat (F08, F29):')
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 0}, steam_id=ME)
    C = req(L, 'src/ui_call')
    C.clockFn = L.eval('function() return os.clock() end')
    drive_biased(stub, 0, angle=118, wobble=0)
    res = app.lastResult
    check(res is not None and res.zeroRun is True, 'beforgás: nullás kör')
    lines = lua_list(C.lines(app)) if res is not None else []
    check(lines and lines[0].text == 'NULLÁS KÖR' and str(lines[0].sub) != '', 'felirat: NULLÁS KÖR – %s' % (lines[0].sub if lines else '–'))
    msg = str(app.statusMessage)
    check('%.2f' % (res.final or 0) not in msg or res.final == 0, 'az állapotsorban nincs pontszám: „%s”' % msg[:60])
    # a personal best is kept, but with hidden points no number shows
    C.noteOwnRun(app, L.table_from({'final': 70, 'zeroReasons': L.table_from([])}))
    C.noteOwnRun(app, L.table_from({'final': 80, 'zeroReasons': L.table_from([])}))
    lines = lua_list(C.lines(app))
    check(C.verdict.pb is True and lines and lines[0].text == 'ÉRVÉNYES FUTÁS' and '80' not in ' '.join(str(l.sub) for l in lines),
          'jobb futás rejtett pontoknál: csak „ÉRVÉNYES FUTÁS”, szám nélkül')
    check(not errors(g), 'nincs hiba')


def judges_more():
    print('Bírók: levonás-ok gombok, emlékeztető a bíró gépén, nyomvonalak 3D-ben, visszajátszás online (F10–F13):')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    V = req(L, 'src/ui_event')
    # the reason buttons: a press adds the word to the note
    stub.uiPress['##rsn_x2'] = True
    r = V.reasonButtons('x', 'kontakt')
    check(r == 'kontakt, vonal', 'gomb („vonal”) → megjegyzés: „kontakt, vonal” (%s)' % r)
    check(V.reasonButtons('x', 'kontakt') is None, 'gombnyomás nélkül nincs változás')
    # a judge's PC that follows the director: voting starts → after 20 s it is overdue there too
    L2, g2, stub2, app2 = online_base({'layout': 'Teszt', 'pilotScores': 0}, steam_id=ME)
    stub2.addCar(2)
    fake_clock(L2)
    app2.settings.ui.role = 'judge'
    E2 = req(L2, 'src/event')
    for idx, sid in ((0, 6), (1, 3), (2, 8)):
        stub2.cars[idx].sessionID = sid
    msg = {'eventId': 'v20261202-100000', 'rev': 9, 'director': 1, 'battle': 'r1b1', 'carA': 3, 'carB': 8,
           'lead': 1, 'phase': 4, 'run': 2, 'pair': 1, 'winner': 0, 'screen': 0}
    stub2.deliverFrom(1, 'cht.driftjudge.evt.v1', L2.table_from(msg))
    b = L2.table_from({'id': 'r1b1', 'a': 'Pilóta 1', 'b': 'Pilóta 2'})
    check(E2.live.phase == 'voting' and E2.voteOverdue(b, 1) is False, 'a bíró gépén: szavazás indult, még nem késő')
    advance(stub2, 21)
    stub2.deliverFrom(1, 'cht.driftjudge.evt.v1', L2.table_from(msg))
    check(E2.voteOverdue(b, 1) is True, '20 mp után a bíró gépén is „késő” (villog a gombja)')
    # the tandem lines in 3D: drawn for the judges, not when switched off
    D3 = req(L, 'src/draw3d')
    L.execute("""
      local D3 = (__CHT_REQUIRE__ or require)('src/draw3d')
      local orig = D3.drawPath
      STUB.pathDraws = 0
      D3.drawPath = function(...) STUB.pathDraws = STUB.pathDraws + 1 return orig(...) end
    """)
    E = req(L, 'src/event')
    E.lastPaths = L.table_from({'lead': L.table_from([L.table_from({'x': 0, 'y': 0, 'z': i, 'a': 30}) for i in range(5)]),
                                'chase': L.table_from([L.table_from({'x': 1, 'y': 0, 'z': i, 'a': 30}) for i in range(5)])})
    stub.frameStep(1 / 60)
    n_on = stub.pathDraws
    app.settings.ui.battleLines = False
    stub.pathDraws = 0
    stub.frameStep(1 / 60)
    check(n_on >= 2 and stub.pathDraws == 0, 'nyomvonalak: bekapcsolva kirajzolva (%d), kikapcsolva nem' % n_on)
    # judges by role (nobody assigned): the checklist and the vote reminder count them (0.5.1 fix)
    E.create('CHT próba')
    hello(L, stub, 1, '76561198000000001', role='judge')
    hello(L, stub, 2, '76561198000000002', role='judge')
    jl = lua_list(E.judgeList())
    check(set(jl) == {'Pilóta 1', 'Pilóta 2'}, 'kijelölés nélkül a szerep szerinti bírók számítanak (%s)' % jl)
    b0 = L.table_from({'id': 'x', 'votes': L.table_from({'p1': L.table_from({'Pilóta 1': 'a'})})})
    check(lua_list(E.voteMissing(b0, 1)) == ['Pilóta 2'], 'az emlékeztető a szerep szerinti bírót is mutatja (hiányzik: Pilóta 2)')
    C = req(L, 'src/checklist')
    rows = [str(it.text) for it in lua_list(C['items'](app)) if str(it.text).startswith('Bírók fent')]
    check(rows and rows[0].startswith('Bírók fent: 2 / 2'), 'ellenőrzőlista: %s' % (rows[0] if rows else '–'))
    # the replay in the online version: not available, the button is greyed with the reason
    L3, g3, stub3, app3 = online_base({'layout': 'Teszt'}, steam_id=ME)
    L3.execute("ac.tryToToggleReplay = function() return true end")
    ok, err = app3.replayRun('x#1')
    check(app3.replayAvailable() is False and ok is False and 'telepített' in str(err), 'online: a visszajátszás nem érhető el („%s”)' % err)
    check(not errors(g) and not errors(g2) and not errors(g3), 'nincs hiba')


def broadcast_more():
    print('Közvetítés: TOP 5 verseny közben, a chase gépe futás közben küldi a közelséget (F19, F20):')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    B = req(L, 'src/ui_broadcast')
    E = req(L, 'src/event')
    T = req(L, 'src/top')
    app.settings.ui.role = 'streamer'
    app.settings.ui.broadcastHud = True
    url = T.url(T.track(), app.layout.name, 0, 5)
    stub.webResponses[url] = json.dumps({'ok': True, 'top': [{'name': 'Béla', 'final': 91.2, 'line': 58, 'angle': 16, 'style': 17.2, 'time': 't', 'car': 'E36'}], 'cars': ['E36']})
    stub.sim.focusedCar = 1
    draw = g.script.windowBroadcast
    for _ in range(3):
        stub.frameStep(1 / 60)
        draw(0.016)
    advance(stub, 1)
    draw(0.016)
    check(B.lastPanels.top is True, 'verseny nélkül: TOP 5 (automatikus)')
    app.settings.ui.role = None
    E.create('CHT próba')
    app.settings.ui.role = 'streamer'
    draw(0.016)
    check(B.lastPanels.top is None, 'verseny közben automatikusan rejtve (a kvali-táblázat a fontosabb)')
    app.settings.ui.broadcastTopMode = 'on'
    draw(0.016)
    check(B.lastPanels.top is True, '„Mindig”: verseny közben is')
    app.settings.ui.broadcastTopMode = 'off'
    E._reset()
    draw(0.016)
    check(B.lastPanels.top is None, '„Soha”: verseny nélkül sem')
    # the chase pilot's PC sends its proximity while the run goes
    L2, g2, stub2, app2 = online_base(server_config={'layout': 'Teszt', 'pilotScores': 0}, steam_id=ME)
    stub2.addCar(2)
    fake_clock(L2)
    E2 = req(L2, 'src/event')
    for idx, sid in ((0, 6), (1, 3), (2, 8)):
        stub2.cars[idx].sessionID = sid
    L2.execute("STUB.hashName = (__CHT_REQUIRE__ or require)('src/event').nameHash('Pilóta 1')")
    msg = {'eventId': 'v20261127-100000', 'rev': 3, 'director': stub2.hashName, 'battle': 'r1b1', 'carA': 8, 'carB': 6,
           'lead': 1, 'phase': 1, 'run': 1, 'pair': 1, 'winner': 0, 'screen': 0}
    stub2.deliverFrom(1, 'cht.driftjudge.evt.v1', L2.table_from(msg))
    drive_pair(L2, g2, 2, 0)
    pm = sent_with(stub2, 'cht.driftjudge.prox.v1')
    check(len(pm) >= 5 and all(m.battle == 'r1b1' and m.run == 1 for m in pm) and 0 < min(m.d for m in pm) < 5,
          'a chase gépe futás közben küldte a közelséget (%d üzenet, %.1f–%.1f m)' % (len(pm), min([m.d for m in pm] or [0]), max([m.d for m in pm] or [0])))
    check(not errors(g) and not errors(g2), 'nincs hiba')


def training_more():
    print('Edzés: szellemvonal rajza és törlése, zónastatisztika nullással, TOP autónként, tandem edzés vége (F30, F31, F34, F35):')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    Tr = req(L, 'src/training')
    drive_biased(stub, 0, angle=32)
    check(Tr.ghost(app) is not None, 'a futás után van szellemvonal')
    L.execute("""
      local D3 = (__CHT_REQUIRE__ or require)('src/draw3d')
      local orig = D3.drawPath
      STUB.pathDraws = 0
      D3.drawPath = function(...) STUB.pathDraws = STUB.pathDraws + 1 return orig(...) end
    """)
    stub.frameStep(1 / 60)
    check(stub.pathDraws >= 1, 'a szellemvonal kirajzolva (%d)' % stub.pathDraws)
    app.settings.ui.ghostLine = False
    stub.pathDraws = 0
    stub.frameStep(1 / 60)
    check(stub.pathDraws == 0, 'kikapcsolva nem rajzolja')
    Tr.clearGhost(app)
    check(Tr.ghost(app) is None, '„Törlés”: a szellemvonal törölve')
    # zone statistics: a zero run counts 0 in every zone
    e1 = {'layout': 'Teszt', 'zero': False, 'zones': [{'n': 'OZ 1', 'p': 20, 'm': 30}, {'n': 'IZ 1', 'p': 10, 'm': 20}]}
    e2 = {'layout': 'Teszt', 'zero': True, 'zones': [{'n': 'OZ 1', 'p': 25, 'm': 30}, {'n': 'IZ 1', 'p': 15, 'm': 20}]}
    st = Tr.zoneStats(L.eval('function(j) return JSON.parse(j) end')(json.dumps([e1, e2])), 'Teszt', 10)
    rows = lua_list(st.zones) if st and st.zones else []
    oz = next((r for r in rows if r.name == 'OZ 1'), None)
    check(st is not None and st.runs == 2 and oz is not None and abs(oz.avg - 10) < 1e-6 and abs(oz.best - 20) < 1e-6,
          'zónastatisztika: a nullás kör 0 (OZ 1 átlag %.1f, legjobb %.1f)' % (oz.avg if oz else -1, oz.best if oz else -1))
    # TOP per car: a new car → a new request, the old list is not shown for it
    T = req(L, 'src/top')
    T.list = L.table_from([L.table_from({'name': 'x', 'final': 1})])
    T.setCar('E36')
    T.fetch('Teszt')
    check(T.car == 'E36' and T.list is None and T.state in ('loading', 'error') and '&car=E36' in str(T.url(T.track(), 'Teszt', 0, 5, 'E36')), 'TOP autóra szűrve: új kérés (&car=E36), a régi lista eltűnik')
    T.setCar('')
    check(T.car == '' and 'car=' not in str(T.url(T.track(), 'Teszt', 0, 5, '')), '„Minden autó”: szűrés nélkül')
    # tandem practice: the other car leaves → stops with a message
    P = req(L, 'src/practice')
    cand = lua_list(P.candidates())
    check(len(cand) == 2 and all(c.index != 0 for c in cand), 'tandem edzés: a választható autók a többiek (%s)' % [c.name for c in cand])
    P.start(1, 'chase')
    stub.cars[1].isConnected = False
    stub.frameStep(1 / 60)
    check(P.on is False and 'lement' in str(app.statusMessage), 'a másik autó lement: leállt, és szól („%s”)' % str(app.statusMessage)[:50])
    check(not errors(g), 'nincs hiba')


SECTIONS = [checklist_rows, quali_calls_more, pilot_hidden_points, judges_more, broadcast_more, training_more]


def main():
    for fn in SECTIONS:
        fn()
        print()
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    sys.exit(1 if FAILS else 0)


if __name__ == '__main__':
    main()
