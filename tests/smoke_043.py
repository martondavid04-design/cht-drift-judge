"""Smoke tests for 0.4.3: remote front wheels where the steered contact patches are (D51: the touch-and-go
steps flipped on the judges' PCs), the classification of a competition (B05: who won and who came where),
the competition's Discord switch, unique session / run IDs, the pilot-vs-this-PC difference in the
Versenyzők tab. The data sheet script's Discord part: node tests/gs_discord.js (run from here too).

Run: python3 tests/smoke_043.py   (after python3 tools/build.py)
"""
import math
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import runtime, load_app, errors  # noqa: E402
import scenarios  # noqa: E402
from smoke_038 import req, lua_list  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first  # noqa: E402

FAILS = []
OKS = []


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


# ---------------------------------------------------------------------------------------------------
def model(hf, hs, delta_deg, r=0.10, c=0.05, out=0.03):
    """The contact patch model (same as telemetry.fixRemoteWheels), in the car frame."""
    d = math.radians(delta_deg)
    sg = 1 if hs >= 0 else -1
    f0, s0 = -c, sg * r
    df = f0 * math.cos(d) - s0 * math.sin(d) - f0
    ds = f0 * math.sin(d) + s0 * math.cos(d) - s0 + sg * out
    return hf + df, hs + ds


def remote_wheels():
    print('Távoli autó első kerekei – a kormányzott kerék érintési pontja (D51):')
    L, g, stub, app = app_base(cars=2)
    Tm = req(L, 'src/telemetry')
    sample = L.eval('function(tm, car, t, own) local s = tm.sample(car, t, own); return s end')
    own_tbl = L.eval('function() return {} end')
    car = stub.cars[1]
    # the stub puts the wheels at ±0.8 m side, 1.3 m forward; the car heads +z (yaw 0): local fwd = +z,
    # and the side axis of the model (look.z, −look.x) = +x
    dt = 1 / 60
    v = 90 / 3.6
    a_true = 61.0
    s = None
    own = own_tbl()
    for k in range(30):
        t = 100 + k * dt
        # moves along a straight line at 61° to its heading (slides towards +x), no rotation
        stub.placeCar(1, 2.0 + v * math.sin(math.radians(a_true)) * k * dt, v * math.cos(math.radians(a_true)) * k * dt, 0, 90, a_true)
        s = sample(Tm, car, t, own)
    hub_fl = (1.3, -0.8)   # wheel 0 in the stub: x = −0.8 (left in the stub = −side of the model)
    # the model's wheel angle: atan2(vs + hf·ω, vf) = 61°, clamped to 50°
    exp0 = model(hub_fl[0], hub_fl[1], 50)
    got0 = (s.w0z - s.pz, s.w0x - s.px)
    check(abs(got0[0] - exp0[0]) < 1e-3 and abs(got0[1] - exp0[1]) < 1e-3,
          'w0 a modell szerint: előre %.3f, oldalt %.3f m (elvárt %.3f / %.3f; a kerékszög 50°-ra korlátozva)' % (got0[0], got0[1], exp0[0], exp0[1]))
    exp1 = model(1.3, 0.8, 50)
    got1 = (s.w1z - s.pz, s.w1x - s.px)
    check(abs(got1[0] - exp1[0]) < 1e-3 and abs(got1[1] - exp1[1]) < 1e-3, 'w1 is (a másik oldalon fordítva): %.3f / %.3f' % got1)
    check(abs(s.w2z - s.pz + 1.3) < 1e-9 and abs(s.w2x - s.px + 0.8) < 1e-9, 'a hátsó kerekek nem mozdulnak (nem kormányzottak)')
    # straight: only the small outward offset
    own = own_tbl()
    for k in range(30):
        stub.placeCar(1, 2.0, v * k * dt, 0, 90, 0)
        s = sample(Tm, car, 200 + k * dt, own)
    check(abs((s.w0x - s.px) - (-0.8 - 0.03)) < 1e-6 and abs((s.w0z - s.pz) - 1.3) < 1e-6, 'egyenesben csak 3 cm-rel kijjebb (a gumi érintési pontja a kerékagy mellett)')
    # the PC's own car: never moved
    own = own_tbl()
    for k in range(10):
        stub.placeCar(0, 2.0 + v * 0.87 * k * dt, v * 0.48 * k * dt, 0, 90, 61)
        s0 = sample(Tm, stub.cars[0], 300 + k * dt, own)
    check(abs((s0.w0x - s0.px) + 0.8) < 1e-9 and abs((s0.w0z - s0.pz) - 1.3) < 1e-9, 'a saját autó kerekei a valódi érintési pontok – változatlan')
    Tm.remoteWheelFix = False
    own = own_tbl()
    for k in range(10):
        stub.placeCar(1, 2.0, v * k * dt, 0, 90, 0)
        s = sample(Tm, car, 400 + k * dt, own)
    check(abs((s.w0x - s.px) + 0.8) < 1e-9, 'telemetry.remoteWheelFix = false → a régi (a kerékagy helye)')
    Tm.remoteWheelFix = True
    # the real case of 2026-12-01 (TNG 4, Slovakiaring, RX-8): hub 1.348 / ±0.881; pilot's contact patches in a
    # 61° drift: FL (1.467, 0.877), FR (1.288, −0.800). The model with the clamped 50°:
    fl = model(1.348, 0.881, -50)
    fr = model(1.349, -0.882, -50)
    err = max(abs(fl[0] - 1.467), abs(fl[1] - 0.877), abs(fr[0] - 1.288), abs(fr[1] + 0.800))
    print('    valós eset: FL %.3f / %.3f (pilóta 1.467 / 0.877), FR %.3f / %.3f (pilóta 1.288 / −0.800)' % (fl[0], fl[1], fr[0], fr[1]))
    check(err < 0.045, 'a valós 61°-os driftben a modell ≤4,5 cm-re a pilóta gépének érintési pontjaitól (a kerékagy 12 cm-re volt)')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def standings():
    print('Verseny: ki hányadik lett (B05):')
    L, g, stub, app = app_base(cars=1)
    B = req(L, 'src/bracket')
    to_lua = lambda v: L.table_from(v) if not isinstance(v, (list, dict)) else conv(v)  # noqa: E731

    def conv(v):
        if isinstance(v, dict):
            return L.table_from({k: conv(x) for k, x in v.items()})
        if isinstance(v, list):
            return L.table_from([conv(x) for x in v])
        return v

    names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
    quali = [{'name': n, 'place': i + 1, 'status': 'ok', 'best': {'final': 90 - i}} for i, n in enumerate(names)]
    quali += [{'name': 'Kint', 'status': 'out', 'why': 'két nullás kör – kiesett'}]
    br = B.build(conv(names), 8)

    def decide(r, i, w):
        b = br.rounds[r].battles[i]
        b.winner = w
        b.done = True
        B.propagate(br)

    # Top 8: 1–8 (A–H), 4–5 (D–E), 2–7 (B–G), 3–6 (C–F)
    decide(1, 1, 'a'); decide(1, 2, 'b')   # A wins, E beats D
    st = lua_list(B.standings(br, conv(quali)))
    out = [(e.name, e.place, e.range, e.stage) for e in st]
    check(('H', None, '5–8', 'Top 8') in out and ('D', None, '5–8', 'Top 8') in out, 'kör közben a kiesők helye tól–ig: 5–8. (H, D)')
    decide(1, 3, 'a'); decide(1, 4, 'b')   # B, F
    st = lua_list(B.standings(br, conv(quali)))
    places = {e.name: e.place for e in st}
    check(places.get('C') == 5 and places.get('D') == 6 and places.get('G') == 7 and places.get('H') == 8,
          'a Top 8 végén a kiesők a kvalifikációs helyük szerint: C (kvali 3.) 5., D 6., G 7., H 8.')
    decide(2, 1, 'b'); decide(2, 2, 'a')   # semis: E beats A, B beats F
    decide(3, 1, 'a')                       # final: E beats B
    st = lua_list(B.standings(br, conv(quali)))
    order = [(e.place, e.name, e.stage) for e in st if e.place]
    check(order[:4] == [(1, 'E', 'Győztes'), (2, 'B', 'Döntő'), (3, 'A', 'Elődöntő'), (4, 'F', 'Elődöntő')],
          'végeredmény: 1. E (győztes), 2. B (döntő), 3. A, 4. F (elődöntő, kvali szerint)')
    check(len([e for e in st if e.place]) == 8 and st[len(st) - 1].name == 'Kint' and st[len(st) - 1].out is True, 'mind a 8 helyezett, a két nullással kiesett a végén (hely nélkül)')
    txt = B.standingsText('CHT verseny – végeredmény', B.standings(br, conv(quali)))
    check(txt.startswith('CHT verseny – végeredmény\n🥇 1. E – Győztes (kvali 5.)') and '\n4. F – Elődöntő (kvali 6.)' in txt and '– Kint (két nullás kör – kiesett)' in txt,
          'szöveg Discordra: „🥇 1. E – Győztes (kvali 5.)” …')
    # 6 drivers in a Top 8: byes
    six = names[:6]
    q6 = [{'name': n, 'place': i + 1, 'status': 'ok'} for i, n in enumerate(six)]
    br6 = B.build(conv(six), 8)
    for b in lua_list(br6.rounds[1].battles):
        if b.a and b.b:
            b.winner = 'a'
            b.done = True
    B.propagate(br6)
    st6 = lua_list(B.standings(br6, conv(q6)))
    p6 = {e.name: (e.place, e.range) for e in st6}
    check(p6.get('E') == (5, None) and p6.get('F') == (6, None) and 'A' not in p6,
          'bye-okkal (6 pilóta, Top 8): az első kör 2 kiesője 5. és 6., a többiek még versenyben')
    # no bracket: the qualifying order
    st0 = lua_list(B.standings(None, conv(quali)))
    check(st0[0].name == 'A' and st0[0].place == 1 and st0[0].stage == 'Kvalifikáció' and abs(st0[0].best - 90) < 1e-9, 'tábla nélkül: a kvalifikáció sorrendje (A 1., 90.0)')
    alive = lua_list(B.alive(br6))
    check(alive == ['A', 'D', 'B', 'C'] or sorted(alive) == ['A', 'B', 'C', 'D'], 'még versenyben: %s' % ', '.join(alive))
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def event_discord():
    print('Verseny fül: Discord kapcsoló, Állás nézet:')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    V = req(L, 'src/ui_event')
    E.create('CHT próba')
    check(E.ev.discord is True, 'új versenynél a Discord alapból be')
    receive_run(L, N, 1, 11, 80, 50, 15, 15)
    receive_run(L, N, 2, 21, 75, 48, 14, 13)
    advance(stub, 3)
    first(E.buildBracket(4))
    st = lua_list(E.ev.standings)
    check(len(st) >= 0 and E.ev.standings is not None, 'a mentett versenyben ott az állás (standings)')
    E.setDiscord(False)
    check(E.ev.discord is False and 'Discord: kikapcsolva' in str(E.ev.log[1].text), 'kikapcsolva (naplózva: „Discord: kikapcsolva …”)')
    V.setView('standings')
    stub.uiPress['evStCopy'] = True
    err = None
    try:
        V.drawTab(app)
    except Exception as e:  # noqa: BLE001
        err = str(e)
    check(err is None, 'az Állás nézet hiba nélkül rajzolódik' + ('' if err is None else ': ' + err[:120]))
    clip = str(stub.clipboard or '')
    check(clip.startswith('CHT próba – állás ('), '„Másolás”: az állás a vágólapon (%s…)' % clip[:40].replace('\n', ' | '))
    stub.uiPress['evSet'] = True
    V.setView('quali')
    V.drawTab(app)
    stub.uiPress['evDiscord'] = True
    V.drawTab(app)
    check(E.ev.discord is True, 'a Beállításokban vissza lehet kapcsolni')
    check(not errors(g), 'nincs hiba')


# ---------------------------------------------------------------------------------------------------
def session_ids():
    print('Egyedi munkamenet- és futás-azonosítók (két gép ugyanabban a másodpercben):')
    ids = []
    for _ in range(3):
        L, g, stub = runtime()
        scenarios.put_layout(g, L)
        load_app(L, g)
        U = req(L, 'src/upload')
        ids.append(str(U.sessionId))
    check(all(re.match(r'^[0-9a-f]+-[0-9a-f]{8}$', i) for i in ids), 'formátum: <idő hex>-<8 hex> (%s)' % ids[0])
    check(len(set(ids)) == 3, 'három indítás, három különböző azonosító (eddig a véletlen rész mindenhol „cb51” volt)')


# ---------------------------------------------------------------------------------------------------
def pilot_vs_here():
    print('Versenyzők fül: a pilóta gépe és ez a gép ugyanarra a futásra (D51):')
    L, g, stub, app = app_base(cars=2)
    D = req(L, 'src/ui_drivers')
    d = L.eval("""function() return { name = 'P', runs = {
      { source = 'pilot', time = '2026.12.01. 19:53:01', final = 89.181, line = 59.65, angle = 13.96, style = 16.57, oneWheel = 1, twoWheel = 0 },
      { source = 'local', spectated = true, time = '2026.12.01. 19:53:03', final = 84.949, line = 55.53, angle = 13.60, style = 16.81, oneWheel = 1, twoWheel = 0 },
      { source = 'pilot', time = '2026.12.01. 19:50:00', final = 70, line = 40, angle = 10, style = 20 },
      { source = 'local', spectated = true, time = '2026.12.01. 19:45:00', final = 71, line = 41, angle = 10, style = 20 } } } end""")()
    D.pairRuns(d)
    r = d.runs[2]
    check(r.pair is not None and abs(r.diff.final + 4.232) < 1e-3 and abs(r.diff.line + 4.12) < 1e-6, 'párosítva (2 mp): Δ −4,2 pont, ebből Line −4,1')
    check(d.runs[4].pair is None, 'ami 20 mp-nél messzebb van, nem párosul')
    check(D.secs('2026.12.01. 19:53:03') - D.secs('2026.12.01. 19:53:01') == 2, 'időbontás')
    check(not errors(g), 'nincs hiba')


def node_tests():
    print('Adattáblázat script – Discord (node tests/gs_discord.js) és TOP (gs_top.js):')
    for f in ('gs_discord.js', 'gs_top.js'):
        try:
            r = subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), f)], capture_output=True, text=True, timeout=120)
            n_ok = r.stdout.count('  OK ')
            check(r.returncode == 0, '%s: %d ellenőrzés hibátlan' % (f, n_ok) if r.returncode == 0 else '%s: HIBA\n%s' % (f, r.stdout[-800:]))
        except FileNotFoundError:
            print('  (node nincs: %s kimarad)' % f)


if __name__ == '__main__':
    remote_wheels()
    standings()
    event_discord()
    session_ids()
    pilot_vs_here()
    node_tests()
    print()
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    sys.exit(1 if FAILS else 0)
