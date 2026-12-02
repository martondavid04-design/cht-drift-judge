"""Smoke tests for 0.4.2: the remote cars' drift angle from their positions (D18: the spectator PC gave
about 4 points more than the pilot's own PC), half-size editor points (D41: the old 0.5× is the new
largest), the CHT minimum tempo quick buttons (D25), no error when the race director withdraws an armed run,
the TOP 5 list from the shared data sheet (D40: it is there after a server restart too).

Run: python3 tests/smoke_042.py   (after python3 tools/build.py)
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import runtime, load_app, errors  # noqa: E402
import scenarios  # noqa: E402
from smoke_038 import req, lua_list  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first, NEW_URL  # noqa: E402
from smoke_038 import online_base  # noqa: E402
import subprocess  # noqa: E402

FAILS = []
OKS = []


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


def angle_of(x, z):
    return math.degrees(math.atan2(abs(x), z))


# ---------------------------------------------------------------------------------------------------
def remote_velocity():
    print('Távoli autó szöge a pozícióiból (D18):')
    L, g, stub, app = app_base(cars=2)
    Tm = req(L, 'src/telemetry')
    sample = L.eval('function(tm, car, t, own) local s = tm.sample(car, t, own); return s.lvx, s.lvz, s.nvx, s.nvz end')
    own_tbl = L.eval('function() return {} end')
    dt = 1 / 60
    v = 60 / 3.6

    def drive(idx, true_a, net_a, frames, z0=0.0, own=None, t0=100.0, flip_side=False):
        """The car moves along +z at 60 km/h with drift angle true_a; its localVelocity says net_a."""
        out = []
        z = z0
        for k in range(frames):
            t = t0 + k * dt
            stub.placeCar(idx, 2.0, z, -math.radians(true_a), 60, net_a)
            if flip_side:
                c = stub.cars[idx]
                c.side.set(c.side, -c.side.x, -c.side.y, -c.side.z)
            out.append(sample(Tm, stub.cars[idx], t, own))
            z += v * dt
        return out

    # remote car, network angle 12° too big (as on the spectators' PCs on 2026-11-30)
    own = own_tbl()
    rows = drive(1, 30, 42, 40, own=own)
    lvx, lvz, nvx, nvz = rows[0]
    check(abs(angle_of(lvx, lvz) - 42) < 0.01 and nvx == 0, 'az első mintánál még nincs előzmény: a hálózati érték marad (%.1f°)' % angle_of(lvx, lvz))
    lvx, lvz, nvx, nvz = rows[-1]
    a_fix, a_net = angle_of(lvx, lvz), angle_of(nvx, nvz)
    check(abs(a_fix - 30) < 0.3, 'a pozíciókból számolt szög a valódi: %.1f° (valódi 30°)' % a_fix)
    check(abs(a_net - 42) < 0.01, 'a hálózati érték is megmarad a mintában (nvx / nvz: %.1f°)' % a_net)
    check(lvx > 0 and abs(math.hypot(lvx, lvz) - v) < 0.1, 'a csúszás iránya és a sebesség helyes (%.2f m/s)' % math.hypot(lvx, lvz))
    # the PC's own car: untouched
    own0 = own_tbl()
    rows0 = drive(0, 30, 42, 20, own=own0)
    lvx, lvz, nvx, nvz = rows0[-1]
    check(abs(angle_of(lvx, lvz) - 42) < 0.01 and nvx == 0 and nvz == 0, 'a saját autó (nem távoli): a localVelocity marad, nvx / nvz = 0')
    # slide to the left
    own = own_tbl()
    rows = drive(1, -30, -42, 40, own=own, t0=200)
    lvx, lvz = rows[-1][0], rows[-1][1]
    check(lvx < 0 and abs(angle_of(lvx, lvz) - 30) < 0.3, 'balra csúszás: előjel marad, szög %.1f°' % angle_of(lvx, lvz))
    # side vector pointing the other way (the sign comes from the network value, not from the vector)
    own = own_tbl()
    rows = drive(1, 30, 42, 40, own=own, t0=300, flip_side=True)
    lvx, lvz = rows[-1][0], rows[-1][1]
    check(lvx > 0 and abs(angle_of(lvx, lvz) - 30) < 0.3, 'fordított side vektorral is: %.1f°, jobbra' % angle_of(lvx, lvz))
    # a jump (teleport, pit) and time going back: the history starts again
    own = own_tbl()
    drive(1, 30, 42, 30, own=own, t0=400)
    rows = drive(1, 30, 42, 1, z0=500.0, own=own, t0=400 + 30 * dt)
    check(abs(angle_of(rows[0][0], rows[0][1]) - 42) < 0.01, 'ugrás (>10 m egy minta alatt): újrakezdi, addig a hálózati érték')
    rows = drive(1, 30, 42, 30, z0=500.0, own=own, t0=401)
    check(abs(angle_of(rows[-1][0], rows[-1][1]) - 30) < 0.3, '…utána ismét a pozíciókból (%.1f°)' % angle_of(rows[-1][0], rows[-1][1]))
    rows = drive(1, 30, 42, 1, z0=510.0, own=own, t0=50)
    check(abs(angle_of(rows[0][0], rows[0][1]) - 42) < 0.01, 'visszafelé lépő idő (visszajátszás): újrakezdi')
    # two samplers of the same car (the judge + the tandem tracker) do not disturb each other
    a_own, b_own = own_tbl(), own_tbl()
    z = 0.0
    ra = rb = None
    for k in range(40):
        t = 600 + k * dt
        stub.placeCar(1, 2.0, z, -math.radians(30), 60, 42)
        ra = sample(Tm, stub.cars[1], t, a_own)
        rb = sample(Tm, stub.cars[1], t, b_own)
        rb = sample(Tm, stub.cars[1], t, b_own)  # the same time twice: no new history point
        z += v * dt
    check(abs(angle_of(ra[0], ra[1]) - 30) < 0.3 and abs(angle_of(rb[0], rb[1]) - 30) < 0.3, 'két mérő ugyanarra az autóra (bíró + tandem): mindkettő 30°')
    # switch off (for comparison)
    Tm.remoteFix = False
    own = own_tbl()
    rows = drive(1, 30, 42, 40, own=own, t0=700)
    check(abs(angle_of(rows[-1][0], rows[-1][1]) - 42) < 0.01, 'telemetry.remoteFix = false → a régi viselkedés (hálózati érték)')
    Tm.remoteFix = True
    # the broadcaster HUD's helper
    lv = L.eval('function(tm, car, t, st) return tm.localVelocity(car, t, st) end')
    st = own_tbl()
    z = 0.0
    res = None
    for k in range(40):
        stub.placeCar(1, 2.0, z, -math.radians(30), 60, 42)
        res = lv(Tm, stub.cars[1], 800 + k * dt, st)
        z += v * dt
    check(abs(angle_of(res[0], res[1]) - 30) < 0.3, 'közvetítői HUD (telemetry.localVelocity): %.1f°' % angle_of(res[0], res[1]))
    check('nvx' in [str(x) for x in lua_list(Tm.fields)], 'a felvétel oszlopai között ott az nvx / nvz (elemzéshez)')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def drive_biased(stub, idx, speed=60, angle=35, bias=0.0, xoff=2.0, wobble=3.0, dt=1 / 60):
    """scenarios.drive for any car; the localVelocity shows `bias` degrees more than the real angle."""
    v = speed / 3.6
    z, t = -10.0, 0.0
    while z < 140:
        a = angle + wobble * math.sin(t * 2.0)
        if z < 22:
            a = min(a, angle) * min(1.0, max(0.0, (z + 10) / 25))
        na = a + bias * min(1.0, abs(a) / 10)
        stub.placeCar(idx, xoff, z, -math.radians(a), speed, na)
        stub.frameStep(dt)
        z += v * dt
        t += dt
    for _ in range(30):
        stub.placeCar(idx, xoff, z, 0, 0, 0)
        stub.frameStep(dt)


def spectator_run():
    print('Néző gépe: a követett (távoli) autó futása (D18):')

    def judged(idx, bias, fix=True):
        L, g, stub = runtime()
        scenarios.put_layout(g, L)
        load_app(L, g)
        req(L, 'src/telemetry').remoteFix = fix
        for _ in range(5):
            stub.frameStep(1 / 60)
        stub.sim.focusedCar = idx
        for _ in range(3):
            stub.frameStep(1 / 60)
        drive_biased(stub, idx, bias=bias)
        app = g.__CHT_APP
        return app.lastResult, errors(g), g

    own, e0, _ = judged(0, 0.0)
    spec, e1, g1 = judged(1, 12.0)
    old, e2, _ = judged(1, 12.0, fix=False)
    check(own is not None and spec is not None and old is not None, 'mindhárom futás lezárult')
    if own is None or spec is None or old is None:
        return
    print('    saját gép: %.2f (Angle %.2f)  ·  néző, javítva: %.2f (Angle %.2f)  ·  néző, régi: %.2f (Angle %.2f)'
          % (own.final, own.split.angle, spec.final, spec.split.angle, old.final, old.split.angle))
    check(abs(spec.final - own.final) < 1.0, 'a néző gépén a javított eredmény a pilótáéval egyezik (eltérés %.2f pont)' % (spec.final - own.final))
    check(abs(spec.split.angle - own.split.angle) < 0.5, 'Angle: %.2f vs %.2f' % (spec.split.angle, own.split.angle))
    check(abs(old.final - own.final) > abs(spec.final - own.final) + 0.5, 'a régi módszer (hálózati sebesség) eltért: %+.2f pont – ezt javítja a 0.4.2' % (old.final - own.final))
    # the saved run file keeps the network value too
    fs = g1.__FS
    files = [k for k in fs.keys() if '/futasok/' in str(k) or '/runs/' in str(k)]
    has = any('nvx' in str(fs[k]) for k in files)
    check(has or not files, 'a mentett futásban ott az nvx oszlop (%d fájl)' % len(files))
    check(not e0 and not e1 and not e2, 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def tandem_bias():
    print('Tandem a versenyigazgató gépén: a chase hálózati szöge torzított (D18):')

    def run(fix):
        L, g, stub, app = app_base(cars=3)
        Tm = req(L, 'src/telemetry')
        Tm.remoteFix = fix
        T = req(L, 'src/tandem')
        cars = L.table_from({'lead': 1, 'chase': 2, 'leadName': 'Pilóta 1', 'chaseName': 'Pilóta 2'})
        tr = T.new(cars, app.compiled, app.cfg)
        dt = 1 / 60
        v = 60 / 3.6
        z, t = -12.0, 0.0
        while z < 150 and tr.state != 'done':
            a = 40 + 3 * math.sin(t * 2)
            if z < 22:
                a = a * min(1.0, max(0.0, (z + 12) / 26))
            stub.placeCar(1, 2.0, z, -math.radians(a), 60, a)
            stub.placeCar(2, 2.2, z - 6.0, -math.radians(a), 60, a + 12 * min(1.0, a / 10))
            tr.update(tr, dt, None)
            z += v * dt
            t += dt
        for _ in range(700):
            if tr.state == 'done':
                break
            stub.placeCar(1, 2.0, 160, 0, 0, 0)
            stub.placeCar(2, 2.2, 152, 0, 0, 0)
            tr.update(tr, dt, None)
        return tr.summary, errors(g)

    s_fix, e1 = run(True)
    s_old, e2 = run(False)
    check(s_fix is not None and s_old is not None, 'mindkét futás lezárult')
    if s_fix is None or s_old is None:
        return
    d_fix, d_old = s_fix.angle.avgDiff, s_old.angle.avgDiff
    print('    szögkülönbség (chase − lead): javítva %+.1f°, régi %+.1f°' % (d_fix, d_old))
    check(abs(d_fix) < 1.5, 'javítva a két autó szöge egyezik (a valóságban is egyformán driftelnek): %+.1f°' % d_fix)
    check(d_old > 8, 'a régi módszerrel a chase ~12°-kal többnek látszott: %+.1f°' % d_old)
    check(not e1 and not e2, 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def point_sizes():
    print('Szerkesztő: kisebb zónapontok (D41):')
    L, g, stub = runtime()
    scenarios.put_layout(g, L)
    g.__FS[scenarios.ROOT + '/settings.json'] = json.dumps({'scoring': {}, 'ui': {'pointSize': 0.5}, 'activeLayouts': {scenarios.TRACK_KEY: 'Teszt'}})
    load_app(L, g)
    stub.frameStep(1 / 60)
    app = g.__CHT_APP
    check(abs(app.settings.ui.pointSize - 0.6) < 1e-9 and app.settings.ui.pointSizeV2 is True, 'régi beállítás (0,5×) → egyszer az új alapra (0,6×)')
    saved = json.loads(g.__FS[scenarios.ROOT + '/settings.json'])
    check(saved['ui'].get('pointSizeV2') is True and abs(saved['ui']['pointSize'] - 0.6) < 1e-9, '…és elmentve')
    # after the migration the user's own choice stays
    L2, g2, stub2 = runtime()
    scenarios.put_layout(g2, L2)
    g2.__FS[scenarios.ROOT + '/settings.json'] = json.dumps({'scoring': {}, 'ui': {'pointSize': 0.3, 'pointSizeV2': True}, 'activeLayouts': {scenarios.TRACK_KEY: 'Teszt'}})
    load_app(L2, g2)
    stub2.frameStep(1 / 60)
    check(abs(g2.__CHT_APP.settings.ui.pointSize - 0.3) < 1e-9, 'utána a saját beállítás (0,3×) marad')
    S = req(L, 'src/schema')
    item = S.byKey['pointSize']
    check(item is not None and abs(item['min'] - 0.2) < 1e-9 and abs(item['max'] - 1) < 1e-9, 'csúszka: 0,2× – 1,0× (az 1,0× a régi 0,5×)')
    check(abs(S.uiDefaults.pointSize - 0.6) < 1e-9, 'alapérték 0,6×')
    # drawn sizes: capture the discs and the pole of a point
    D = req(L, 'src/draw3d')
    L.execute("""
      STUB.circles = {}; STUB.points = {}
      render.circle = function(p, n, r, c) STUB.circles[#STUB.circles + 1] = r end
      local dp = render.debugPoint
      render.debugPoint = function(p, s, c) STUB.points[#STUB.points + 1] = s end
    """)
    pt = L.table_from({'x': 0, 'y': 0, 'z': 0})
    D.pointMarker(pt, 'mid', '1', 1.0)
    circ = lua_list(stub.circles)
    pts = lua_list(stub.points)
    check(len(circ) == 2 and abs(max(circ) - 0.21 * 1.35) < 1e-6 and abs(min(circ) - 0.21) < 1e-6,
          'legnagyobb (1,0×): korong %.2f m, kerettel %.2f m sugarú (0.4.1 0,5×-e)' % (min(circ), max(circ)))
    check(len(pts) == 1 and abs(pts[0] - 0.225) < 1e-6, 'az oszlop tetején a pont 0,225 (0.4.1 0,5×-e)')
    stub.circles = L.table()
    D.pointMarker(pt, 'mid', '1', 0.6)
    circ = lua_list(stub.circles)
    check(abs(min(circ) - 0.126) < 1e-6, 'alap (0,6×): korong %.3f m sugarú (0.4.1 1,0×-ának 30%%-a)' % min(circ))
    # a too big stored value is clamped when drawing
    app.settings.ui.pointSize = 3
    cbs = lua_list(stub.renderCallbacks)
    for cb in cbs:
        cb()
    check(len(cbs) >= 1 and D.pointScale is not None and D.pointScale <= 1 + 1e-9,
          'kézzel beírt túl nagy érték (3×) rajzoláskor 1,0×-ra vágva (%.2f)' % (D.pointScale or -1))
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def tempo_presets():
    print('Minimális tempó gyorsgombok (D25):')
    L, g, stub, app = app_base(cars=1)
    Ed = req(L, 'src/editor')
    app.layout.tempoMin = None
    app.layout.tempoFull = None
    stub.uiPress['tempoPreset55'] = True
    Ed.tempoPanel()
    check(app.layout.tempoMin == 55 and app.layout.tempoFull == 65, '„55 km/h” → minimum 55, teljes pont 65 km/h')
    check(app.dirty is True, 'a pályaterv változott (menteni kell)')
    stub.uiPress['tempoPreset60'] = True
    Ed.tempoPanel()
    check(app.layout.tempoMin == 60 and app.layout.tempoFull == 65, '„60 km/h” → minimum 60, a teljes pont tempó (65) marad, mert nagyobb')
    app.layout.tempoFull = 80
    stub.uiPress['tempoPreset55'] = True
    Ed.tempoPanel()
    check(app.layout.tempoMin == 55 and app.layout.tempoFull == 80, 'a nagyobb, kézzel megadott teljes pont tempó (80) marad')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def disarm_no_error():
    print('Versenyigazgató: élesítés visszavonása (hibajelentés 0.4.1: „attempt to index field \'tracker\'”):')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    V = req(L, 'src/ui_event')
    E.create('CHT próba')
    receive_run(L, N, 1, 11, 80, 50, 15, 15)
    receive_run(L, N, 2, 21, 75, 48, 14, 13)
    advance(stub, 3)
    first(E.buildBracket(4))
    ok = first(E.arm())
    check(ok is True and E.tracker is not None, 'élesítve')
    V.setView('battle')
    V.drawTab(app)
    stub.uiPress['evDisarm'] = True
    err = None
    try:
        V.drawTab(app)
    except Exception as e:  # noqa: BLE001
        err = str(e)
    check(err is None, 'a gomb megnyomása után a csata nézet hiba nélkül rajzolódik' + ('' if err is None else ': ' + err[:120]))
    check(E.tracker is None, 'az élesítés visszavonva')
    V.drawTab(app)
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def top_list():
    print('TOP 5 a közös adattáblázatból (D40):')
    L, g, stub, app = app_base(cars=2)
    Top = req(L, 'src/top')
    Dr = req(L, 'src/ui_drivers')
    track = 'trackwood_pro_reverse_2026'
    base = NEW_URL + '?action=top&track=' + track
    url0 = base + '&layout=Teszt&days=0&n=5'
    resp = {'ok': True, 'drivers': 7, 'runs': 120, 'updated': '2026-12-01 12:00:00', 'top': [
        {'name': 'Pilóta 1', 'final': 91.387, 'line': 58.453, 'angle': 15.545, 'style': 17.389, 'time': '2026.11.26. 18:26:53', 'car': 'CHT RX-8', 'runs': 76, 'version': '0.4.1'},
        {'name': 'Valaki Más', 'final': 90.1, 'line': 59, 'angle': 14, 'style': 17.1, 'time': '2026.11.27. 18:00:00', 'car': '', 'runs': 12, 'version': '0.4.2'},
    ]}
    stub.webResponses[url0] = json.dumps(resp)
    check(Top.url(track, 'Teszt', 0, 5) == url0, 'kérés: ?action=top&track=…&layout=Teszt&days=0&n=5')
    n0 = len(lua_list(stub.webRequests))
    Top.fetch('Teszt')
    rows = lua_list(Top.list)
    check(Top.state == 'ok' and len(rows) == 2 and rows[0].name == 'Pilóta 1' and abs(rows[0].final - 91.387) < 1e-9, 'a lista megjött (2 pilóta, az első Pilóta 1 – 91,4)')
    check(Top.drivers == 7 and Top.runs == 120, 'összesítő: 7 pilóta, 120 futás')
    Top.fetch('Teszt')
    check(len(lua_list(stub.webRequests)) == n0 + 1, 'percenként egyszer kéri (közben nem kérdez újra)')
    Top.fetch('Teszt', True)
    check(len(lua_list(stub.webRequests)) == n0 + 2, '„Frissítés”: azonnal újra')
    Top.setDays(7)
    stub.webResponses[base + '&layout=Teszt&days=7&n=5'] = json.dumps({'ok': True, 'drivers': 0, 'runs': 0, 'top': []})
    Top.fetch('Teszt')
    check(Top.state == 'ok' and len(lua_list(Top.list)) == 0 and lua_list(stub.webRequests)[-1].endswith('days=7&n=5'), 'időszak: 7 nap → új kérés, üres lista')
    Top.setDays(0)
    stub.webResponses[base + '&layout=&days=0&n=5'] = json.dumps({'ok': False, 'error': 'valami'})
    Top.fetch('')
    check(Top.state == 'error' and 'valami' in str(Top.error), 'hibás válasz → „Nem sikerült lekérni: valami”')
    Top.fetch('Teszt', True)
    txt = Top.text('Teszt')
    check(txt.startswith('TOP 5 – trackwood_pro_reverse_2026 / Teszt (Összes)') and '1. Pilóta 1 – 91.39 (Line 58.45 / Angle 15.54 / Stílus 17.39)' in txt,
          'másolható szöveg (két tizedes, 0.5.0): „1. Pilóta 1 – 91.39 (Line 58.45 / Angle 15.54 / Stílus 17.39) …”')
    # the Versenyzők tab draws it (and copies it)
    stub.uiPress['drvTopC'] = True
    err = None
    try:
        Dr.drawTab(app)
    except Exception as e:  # noqa: BLE001
        err = str(e)
    check(err is None, 'a Versenyzők fül a TOP 5-tel hiba nélkül rajzolódik' + ('' if err is None else ': ' + err[:160]))
    check(str(stub.clipboard or '').startswith('TOP 5 –'), '„Másolás”: a TOP lista a vágólapon')
    check(not errors(g), 'nincs hiba')
    # the online script has it too (server copy)
    ob = online_base()
    T2 = req(ob[0], 'src/top')
    check(T2 is not None and T2.url is not None and T2.track() == 'trackwood_pro_reverse_2026', 'a szerverről kapott programban is benne van (src/top)')
    # the data sheet script's side (node)
    try:
        r = subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gs_top.js')], capture_output=True, text=True, timeout=60)
        print('\n'.join('  ' + x for x in r.stdout.strip().splitlines()[-3:]))
        check(r.returncode == 0, 'adattáblázat script (?action=top): node tests/gs_top.js – %s' % ('mind OK' if r.returncode == 0 else 'HIBA'))
    except FileNotFoundError:
        print('  (node nincs: a tests/gs_top.js kimarad)')


if __name__ == '__main__':
    remote_velocity()
    spectator_run()
    tandem_bias()
    point_sizes()
    tempo_presets()
    disarm_no_error()
    top_list()
    print()
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    sys.exit(1 if FAILS else 0)
