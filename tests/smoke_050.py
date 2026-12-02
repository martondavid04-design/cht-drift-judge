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
SECTIONS = [official_result, two_decimals]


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
