"""Smoke tests for 0.5.2 (the client's tandem video, 2026-12-03, and the answers to the plan):
  tandem bands 2 / 5 m, proximity points continuous (the closer, the more), ① ② ③ live and per run,
  ① (the nose at the lead's door) in the chase suggestion, hard braking, break-ups, tmes.v2;
  the tandem panel (practice, HUD, the pilot's own battle, the judges' Csata view, the broadcaster HUD) and
  the marks on the track; English texts;
  tandem practice in pairs of two runs: the roles swap after run 1, who was better after run 2, the other
  pilot's PC follows (start / stop / results);
  the 3D replay with the real car model (KN5 + skin, on the road), the box when it cannot load;
  the camera: out of the free camera, retries, the watchdog (car gone / reconnected), back to the own car
  (button, Ctrl+Shift+V), a camera flicker does not abort the watched run;
  F65 (the client said Igen): an older program warns itself (banner, HUD, status) and one admin PC tells it in
  the chat.

Run: python3 tests/smoke_052.py   (after python3 tools/build.py)
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import errors  # noqa: E402
from smoke_038 import req, lua_list, online_base  # noqa: E402
from smoke_040 import app_base, fake_clock, advance, receive_run, first, sent_with, drive_pair, ME  # noqa: E402
from smoke_050 import COLLECT_UI, drawn_texts, left_hungarian  # noqa: E402
from smoke_051 import COLLECT, drawn, hello  # noqa: E402

FAILS = []
OKS = []


def check(cond, name):
    (OKS if cond else FAILS).append(name)
    print(('  OK   ' if cond else '  HIBA ') + name)


FAKE3D = """
STUB.lines, STUB.texts3d = 0, {}
render.debugLine = function() STUB.lines = STUB.lines + 1 end
render.debugText = function(p, t) STUB.texts3d[#STUB.texts3d + 1] = tostring(t) end
"""


def drive(L, g, lead, chase, gap=6.0, speed=60, angle=40, chase_brake=None, chase_straight=None, chase_place=None, steps_after=40):
    """Like smoke_040.drive_pair, with the chase's brake / straightening by distance (z) and a custom chase placement."""
    stub = g.STUB
    place = stub.placeCar
    dt = 1 / 60
    v = speed / 3.6
    z, t = -12.0, 0.0
    seen = []
    while z < 150:
        a = angle + 3 * math.sin(t * 2)
        if z < 22:
            a = a * min(1.0, max(0.0, (z + 12) / 26))
        place(lead, 2.0, z, -math.radians(a), speed, a)
        ca = a
        stub.cars[chase].brake = 0
        stub.cars[chase].gas = 0.6
        if chase_brake and chase_brake[0] < z < chase_brake[1]:
            stub.cars[chase].brake, stub.cars[chase].gas = 0.8, 0
        if chase_straight and chase_straight[0] < z < chase_straight[1]:
            ca = 0
        if chase_place:
            chase_place(z, a)
        else:
            place(chase, 2.2, z - gap, -math.radians(ca), speed, ca)
        if hasattr(stub, 'T') and stub.T is not None:
            stub.T = stub.T + dt
        stub.frameStep(dt)
        seen.append(z)
        z += v * dt
        t += dt
    for _ in range(steps_after):
        place(lead, 2.0, 160, 0, 0, 0)
        place(chase, 2.2, 150, 0, 0, 0)
        if hasattr(stub, 'T') and stub.T is not None:
            stub.T = stub.T + dt
        stub.frameStep(dt)


def run_tracker(L, g, app, cars, **kw):
    """One tandem run measured by a tracker of its own (lead car 1, chase car 2)."""
    stub = g.STUB
    T = req(L, 'src/tandem')
    tr = T.new(cars, app.compiled, app.cfg)
    live = []
    dt = 1 / 60
    place = stub.placeCar
    speed = kw.get('speed', 60)
    v = speed / 3.6
    z, t = -12.0, 0.0
    gap = kw.get('gap', 6.0)
    while z < 150 and tr.state != 'done':
        a = 40 + 3 * math.sin(t * 2)
        if z < 22:
            a = a * min(1.0, max(0.0, (z + 12) / 26))
        place(1, 2.0, z, -math.radians(a), speed, a)
        ca = a
        stub.cars[2].brake, stub.cars[2].gas = 0, 0.6
        if kw.get('brake') and kw['brake'][0] < z < kw['brake'][1]:
            stub.cars[2].brake, stub.cars[2].gas = 0.8, 0
        if kw.get('straight') and kw['straight'][0] < z < kw['straight'][1]:
            ca = 0
        if kw.get('door'):
            # the chase beside the lead, its nose 1 m from the lead's door and pointing at it
            yaw = -math.radians(a)
            lx, lz = 2.0, z
            look = (math.sin(yaw), math.cos(yaw))
            side = (math.cos(yaw), -math.sin(yaw))
            door = (lx + side[0] * 0.9, lz + side[1] * 0.9)
            nose = (door[0] + side[0] * 1.0 - look[0] * 0.3, door[1] + side[1] * 1.0 - look[1] * 0.3)
            hx, hz = door[0] - nose[0], door[1] - nose[1]
            hl = math.hypot(hx, hz)
            hx, hz = hx / hl, hz / hl
            cx, cz = nose[0] - hx * 2.2, nose[1] - hz * 2.2
            place(2, cx, cz, math.atan2(hx, hz), speed, a)
        else:
            place(2, 2.2, z - gap, -math.radians(ca), speed, ca)
        tr.update(tr, dt, None)
        lv = tr.live(tr)
        if lv is not None:
            live.append({k: lv[k] for k in ('state', 'prox', 'band', 'door', 'mirror', 'dist', 'straight', 'gas', 'brake')})
        z += v * dt
        t += dt
    for _ in range(700):
        if tr.state == 'done':
            break
        place(1, 2.0, 160, 0, 0, 0)
        place(2, 2.2, 152, 0, 0, 0)
        tr.update(tr, dt, None)
    return tr, live


# ---------------------------------------------------------------------------------------------------
def tandem_measure():
    print('Tandem mérés: 2 / 5 m, folyamatos közelség-pont, ① ② ③, ① a pontban, fékezés, szétesés:')
    L, g, stub, app = app_base()
    T = req(L, 'src/tandem')
    check(T.near == 2 and T.weak == 5, 'sávok: 2 m-ig zöld, 5 m-ig narancs, fölötte piros (a megrendelő: „2/5 m”)')
    check(T.band(1.9) == 'near' and T.band(2.0) == 'near' and T.band(3.8) == 'weak' and T.band(5.0) == 'weak' and T.band(5.1) == 'far', 'sáv: 1,9 → zöld, 3,8 → narancs, 5,1 → piros')
    pp = [T.proxPoints(d) for d in (0.2, 0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 7.0)]
    check(pp[0] == 1 and pp[1] == 1 and all(pp[i] > pp[i + 1] for i in range(1, 6)) and pp[6] == 0 and pp[7] == 0,
          'közelség-pont: minél közelebb, annál több (0,5 m-ig 100%%, 1 m %.0f%%, 2 m %.0f%%, 3 m %.0f%%, 5 m-től 0)' % (pp[2] * 100, pp[3] * 100, pp[4] * 100))
    w = T.weights
    check(abs(w.prox - 0.4) < 1e-9 and abs(w.angle - 0.2) < 1e-9 and abs(w.line - 0.2) < 1e-9 and abs(w.door - 0.2) < 1e-9,
          'chase javaslat: közelség 40%, szög 20%, vonal 20%, ① ajtó 20% (a régi 2 : 1 : 1 arány marad)')
    full = T.chaseFrom(L.table_from({'prox': 1, 'angle': 1, 'line': 1, 'door': 1}), False)
    nodoor = T.chaseFrom(L.table_from({'prox': 1, 'angle': 1, 'line': 1, 'door': 0}), False)
    late = T.chaseFrom(L.table_from({'prox': 1, 'angle': 1, 'line': 1, 'door': 1}), True)
    check(abs(full - 40) < 1e-9 and abs(full - nodoor - 8) < 1e-9 and abs(late - 36) < 1e-9, '① 8 pontot ér a 40-ből; késői indítás ×0,9 (%.1f / %.1f / %.1f)' % (full, nodoor, late))
    # ① geometry: the nose pointing at the door / straight ahead
    aim = L.eval("""function(dx, dz)
      local T = (__CHT_REQUIRE__ or require)('src/tandem')
      local Lx = { flx = -0.9, flz = 2.2, frx = 0.9, frz = 2.2, rrx = 0.9, rrz = -2.2, rlx = -0.9, rlz = -2.2 }
      local function car(cx, cz, hx, hz)
        local l = math.sqrt(hx * hx + hz * hz) hx, hz = hx / l, hz / l
        local sx, sz = hz, -hx
        return { flx = cx + hx * 2.2 - sx * 0.9, flz = cz + hz * 2.2 - sz * 0.9, frx = cx + hx * 2.2 + sx * 0.9, frz = cz + hz * 2.2 + sz * 0.9,
                 rrx = cx - hx * 2.2 + sx * 0.9, rrz = cz - hz * 2.2 + sz * 0.9, rlx = cx - hx * 2.2 - sx * 0.9, rlz = cz - hz * 2.2 - sz * 0.9 }
      end
      local e = T.doorAim(Lx, car(2.5, -3, dx, dz))
      return e
    end""")
    e1 = aim(-1.6, 3.0)
    e2 = aim(0.0, 1.0)
    check(e1 is not None and e1 < 3 and e2 is not None and e2 > 40, '① ajtóra célzás: az ajtó felé mutató orr %.1f°, az egyenesen előre néző %.0f°' % (e1 or -1, e2 or -1))
    cars = L.table_from({'lead': 1, 'chase': 2, 'leadName': 'Pilóta 1', 'chaseName': 'Pilóta 2'})
    stub.addCar(2)
    # a close and a far run: the closer one gets more proximity points and a bigger chase suggestion
    tr_close, live = run_tracker(L, g, app, cars, gap=5.2)
    s1 = tr_close.summary
    tr_far, _ = run_tracker(L, g, app, cars, gap=8.0)
    s2 = tr_far.summary
    check(s1.scores.prox > s2.scores.prox and s1.chasePts > s2.chasePts,
          'közelebb = több pont: közelség-pont %.0f%% vs %.0f%%, chase %.1f vs %.1f' % (s1.scores.prox * 100, s2.scores.prox * 100, s1.chasePts, s2.chasePts))
    want = round(T.chaseFrom(s1.scores, s1.init.late) * 10) / 10
    check(abs(s1.chasePts - want) < 0.051, 'a chase javaslat = 40 × (0,4 közelség + 0,2 szög + 0,2 vonal + 0,2 ①) (%.1f)' % s1.chasePts)
    check(s1.aim is not None and s1.aim.dist is not None and s1.aim.dist > 0.9 and s1.aim.mirror is not None and s1.aim.door is not None,
          'futás után ① ② ③ aránya: ajtó %.0f%%, tükör %.0f%%, 2 m-en belül %.0f%%' % ((s1.aim.door or 0) * 100, (s1.aim.mirror or 0) * 100, (s1.aim.dist or 0) * 100))
    keys = set()
    for x in live:
        keys |= {k for k, v in x.items() if v is not None}
    check({'band', 'door', 'mirror', 'dist', 'straight', 'gas', 'brake'} <= keys, 'élőben: sáv, ① ② ③, kiegyenesedés, a chase pedáljai')
    check(any(x['state'] == 'running' and x['dist'] for x in live) and all(x['band'] in ('near', 'weak', 'far') for x in live if x['prox'] is not None),
          'élőben: ③ kigyullad 2 m-en belül, a sáv mindig ismert')
    # ① – the chase's nose at the lead's door
    tr_door, live_d = run_tracker(L, g, app, cars, door=True)
    sd = tr_door.summary
    check(sd.aim.door is not None and sd.aim.door > 0.8 and any(x['door'] for x in live_d), '① ajtó: a lead ajtaja felé mutató chase – az idő %.0f%%-ában ①' % ((sd.aim.door or 0) * 100))
    check(sd.scores.door > s1.scores.door, '① a pontjavaslatban: %.0f%% → több pont jár érte' % (sd.scores.door * 100))
    # hard braking of the chase in a drift
    tr_b, live_b = run_tracker(L, g, app, cars, gap=5.5, brake=(60, 72))
    sb = tr_b.summary
    warns = lua_list(sb.warnings.chase)
    check(sb.brakes >= 1 and any('erős fékezés' in str(w) for w in warns), 'erős fékezés driftben: %d× (figyelmeztetés a chase-nek)' % sb.brakes)
    check(any(x['brake'] > 0.5 for x in live_b), 'élőben a chase fékje is látszik')
    # the chase straightens: the pair breaks up
    tr_s, live_s = run_tracker(L, g, app, cars, gap=5.5, straight=(70, 90))
    ss = tr_s.summary
    check(any(x['straight'] for x in live_s), 'a chase kiegyenesedett → élőben „szétesett” (piros keret, X)')
    check(ss.breaks >= 1 and any('szétesett' in str(w) for w in lua_list(ss.warnings.chase)), 'a páros szétesése számolva: %d×' % ss.breaks)
    check(not errors(g), 'hiba nélkül')


def chase_points_messages():
    print('A chase gépének mérése (tmes.v2) és a pontjavaslat:')
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 1}, steam_id=ME)
    stub.addCar(2)
    fake_clock(L)
    stub.sim.isAdmin = True
    stub.makeAdmin = True
    E = req(L, 'src/event')
    N = req(L, 'src/netsync')
    E.create('Próba')
    receive_run(L, N, 1, 11, 80, 50, 15, 15)
    receive_run(L, N, 2, 21, 70, 45, 13, 12)
    advance(stub, 3)
    first(E.buildBracket(4))
    b, cur = E.current()
    first(E.arm())
    drive_pair(L, g, 1, 2)
    r1 = lua_list(b.runs)[0]
    s = r1.summary
    check(s is not None and s.scores is not None and s.scores.door is not None and s.aim is not None, 'a mentett futásban ① ② ③ és a ① pontrész is megvan')
    base = E.chasePoints(r1)

    def meas(pscore, door, prox=1.5, kind='v2'):
        d = {'eventId': E.ev.id, 'battle': b.id, 'run': 1, 'role': 2, 'proxAvg': prox, 'proxMin': 0.5,
             'near': 120, 'weak': 80, 'far': 0, 'contacts': 0, 'contactT': -999, 'fault': 0, 'initDiff': 0.1, 'angleDiff': -2,
             'lineDev': 0.4, 'pass': 0, 'mapCount': 0, 'mColor': 0, 'mKind': 0, 'mFrom': -999, 'mTo': -999, 'solo': 61.5, 'soloZero': 0, 'zeroReason': ''}
        if kind == 'v2':
            d.update({'pscore': pscore, 'door': door, 'mirror': 100, 'dist': 120, 'brakes': 1, 'breaks': 0})
        return L.table_from(d)
    stub.deliverFrom(2, 'cht.driftjudge.tmes.v2', meas(200, 200))
    m = r1.measured.chase
    check(m is not None and abs(m.pscore - 1) < 1e-6 and abs(m.door - 1) < 1e-6 and m.brakes == 1, 'tmes.v2: közelség-pont, ① ② ③, fékezés megérkezik')
    hi = E.chasePoints(r1)
    stub.deliverFrom(2, 'cht.driftjudge.tmes.v2', meas(100, 0))
    lo = E.chasePoints(r1)
    check(hi > lo and abs(hi - lo - (40 * 0.4 * 0.5 + 40 * 0.2)) < 0.11, 'a chase gépének közelség-pontja és ①-e számít (%.1f → %.1f)' % (hi, lo))
    # an older program (tmes.v1, no points): the points from its average gap
    stub.deliverFrom(2, 'cht.driftjudge.tmes.v1', meas(0, 0, prox=4.6, kind='v1'))
    old = E.chasePoints(r1)
    check(r1.measured.chase.pscore is None and old < lo, 'régebbi program (v1): a közelség-pont az átlagos távolságból (%.1f)' % old)
    # a run saved before 0.5.2 keeps its old formula
    L.execute("""
      local rq = __CHT_REQUIRE__ or require
      local E = rq('src/event')
      STUB.oldRun = { summary = { chasePts = 20, scores = { prox = 0.5, angle = 0.8, line = 0.8 }, init = {} },
        measured = { chase = { near = 1, weak = 0, proxAvg = 1.2 } } }
      STUB.oldPts = E.chasePoints(STUB.oldRun)
    """)
    check(abs(stub.oldPts - 40 * (0.5 + 0.2 + 0.2)) < 0.11, '0.5.2 előtti futás: a régi képlet marad (%.1f)' % stub.oldPts)
    check(base > 0, 'a javaslat a chase gépe nélkül is megvan (%.1f)' % base)
    check(not errors(g), 'hiba nélkül')


def panel_everywhere():
    print('Tandem panel (a videó): edzés, HUD, saját csata, bírói Csata nézet, közvetítői HUD; 3D jelölések:')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT_UI)
    L.execute(FAKE3D)
    TP = req(L, 'src/ui_tandem')
    check(TP.gapText(0.8) == '0,8 m' and TP.gapText(14.2) == '14 m' and TP.gapText(None) == '– m', 'a szám: „0,8 m”, „14 m” (mint a videón)')
    # a panel from data: straight → X, no ① ② ③
    t_ok = drawn(L, g, lambda: TP.draw(L.table_from({'state': 'running', 'prox': 0.8, 'band': 'near', 'leadAngle': 30, 'chaseAngle': 30, 'leadDir': 1, 'chaseDir': 1,
                                                     'door': True, 'mirror': True, 'dist': True, 'gas': 0.3, 'brake': 0, 'contacts': 0}), None, 1))
    t_x = drawn(L, g, lambda: TP.draw(L.table_from({'state': 'running', 'prox': 7.1, 'band': 'far', 'leadAngle': 21, 'chaseAngle': 0, 'straight': True, 'gas': 0, 'brake': 0.6, 'contacts': 0}), None, 1))
    check('0,8 m' in t_ok and '1' in t_ok and '2' in t_ok and '3' in t_ok and '30°' in t_ok and 'ajtó · tükör · táv' in t_ok, 'panel: 0,8 m, 30° / 30°, ① ② ③, felirat')
    check('7,1 m' in t_x and '1' not in t_x and '0°' in t_x, 'kiegyenesedett chase: 7,1 m, 0°, X (nincs ① ② ③)')
    # tandem practice running: the HUD and the Élő tab draw the panel
    P = req(L, 'src/practice')
    P.start(1, 'chase')
    for _ in range(3):
        stub.frameStep(1 / 60)
    g.STUB.drawn = L.table()
    g.script.windowHud(0.016)
    hud = drawn_texts(g)
    check(any('Tandem edzés · 1. pár, 1. futás · te: CHASE' in str(x) for x in hud) and 'ajtó · tükör · táv' in hud, 'HUD: tandem edzés fejléc + panel')
    app.settings.ui.hudMods.off.tandem = True
    g.STUB.drawn = L.table()
    g.script.windowHud(0.016)
    check('ajtó · tükör · táv' not in drawn_texts(g), 'a „Tandem panel” HUD modul kikapcsolható')
    app.settings.ui.hudMods.off.tandem = None
    # 3D marks while running
    stub.texts3d = L.table()
    drive(L, g, 1, 0, gap=5.5, steps_after=0)
    P.stop()
    check(not errors(g), 'hiba nélkül (edzés)')

    # the marks during a run (fresh practice, stop in the middle)
    P.start(1, 'chase')
    stub.texts3d = L.table()
    place = stub.placeCar
    z = -12.0
    marks_seen = False
    for i in range(500):
        place(1, 2.0, z, -math.radians(35), 60, 35)
        place(0, 2.2, z - 5.5, -math.radians(35), 60, 35)
        stub.T = stub.T + 1 / 60
        stub.frameStep(1 / 60)
        z += 60 / 3.6 / 60
        t3 = [str(stub.texts3d[j]) for j in range(1, len(stub.texts3d) + 1)]
        if 'LEAD' in t3 and 'CHASE' in t3:
            marks_seen = True
            break
    check(marks_seen, '3D: LEAD / CHASE felirat az autók fölött (futás közben)')
    app.settings.ui.tandemMarks = False
    stub.texts3d = L.table()
    stub.frameStep(1 / 60)
    t3 = [str(stub.texts3d[j]) for j in range(1, len(stub.texts3d) + 1)]
    check('LEAD' not in t3, 'a „Tandem jelölések a pályán” kikapcsolható')
    app.settings.ui.tandemMarks = True
    P.stop()

    # the pilot's own battle (online pilot PC): the HUD shows the panel too („nem csak edzésben”)
    L2, g2, stub2, app2 = online_base(server_config={'layout': 'Teszt', 'pilotScores': 0}, steam_id=ME)
    stub2.addCar(2)
    fake_clock(L2)
    L2.execute(COLLECT_UI)
    E2 = req(L2, 'src/event')
    for idx, sid in ((0, 6), (1, 3), (2, 8)):
        stub2.cars[idx].sessionID = sid
    L2.execute("STUB.hashName = (__CHT_REQUIRE__ or require)('src/event').nameHash('Pilóta 1')")
    msg = {'eventId': 'v20261203-100000', 'rev': 3, 'director': stub2.hashName, 'battle': 'r1b1', 'carA': 8, 'carB': 6,
           'lead': 1, 'phase': 1, 'run': 1, 'pair': 1, 'winner': 0, 'screen': 0}
    stub2.deliverFrom(1, 'cht.driftjudge.evt.v1', L2.table_from(msg))
    check(E2.trackMine == 'chase', 'a pilóta saját csatája: a gépe méri (chase)')
    g2.STUB.drawn = L2.table()
    if g2.script.drawUI:
        g2.script.drawUI()
    hud2 = drawn_texts(g2)
    check(any('Csata · te: CHASE' in str(x) for x in hud2) and 'ajtó · tükör · táv' in hud2, 'versenyben a pilóta HUD-ján is ott a panel (Csata · te: CHASE)')
    check(not errors(g2), 'hiba nélkül (pilóta)')

    # director's Csata view and the broadcaster HUD
    L3, g3, stub3, app3 = online_base({'layout': 'Teszt', 'pilotScores': 1}, steam_id=ME)
    stub3.addCar(2)
    fake_clock(L3)
    L3.execute(COLLECT_UI)
    stub3.sim.isAdmin = True
    stub3.makeAdmin = True
    E3 = req(L3, 'src/event')
    N3 = req(L3, 'src/netsync')
    V3 = req(L3, 'src/ui_event')
    B3 = req(L3, 'src/ui_broadcast')
    E3.create('Próba')
    receive_run(L3, N3, 1, 11, 80, 50, 15, 15)
    receive_run(L3, N3, 2, 21, 70, 45, 13, 12)
    advance(stub3, 3)
    first(E3.buildBracket(4))
    first(E3.arm())
    place = stub3.placeCar
    z = -12.0
    for i in range(400):
        place(1, 2.0, z, -math.radians(35), 60, 35)
        place(2, 2.2, z - 5.5, -math.radians(35), 60, 35)
        stub3.T = stub3.T + 1 / 60
        stub3.frameStep(1 / 60)
        z += 60 / 3.6 / 60
    check(E3.tracker is not None and E3.tracker.state == 'running', 'a versenyigazgató gépe méri a futást')
    V3.setView('battle')
    g3.STUB.drawn = L3.table()
    g3.script.drawUI()
    tv = drawn_texts(g3)
    check('Mérés ezen a gépen' in tv and 'ajtó · tükör · táv' in tv, 'Verseny fül → Csata: a panel a „Mérés ezen a gépen” alatt')
    app3.settings.ui.broadcastHud = True
    app3.settings.ui.broadcastScreen = 'battle'
    g3.STUB.drawn = L3.table()
    g3.script.drawUI()
    tb0 = drawn_texts(g3)
    check(B3.lastPanels.tandem is True and 'ajtó · tükör · táv' in tb0, 'közvetítői HUD: a panel alul középen (a régi közelség-sáv helyett)')
    E3.receiveProx(L3.table_from({'index': 2}), L3.table_from({'battle': 'x', 'run': 1, 'd': 3.4, 'contacts': 0}))
    g3.STUB.drawn = L3.table()
    g3.script.drawUI()
    tb = drawn_texts(g3)
    check('3,4 m' in tb and 'a chase gépéről' in tb, 'a közvetítésen a távolság a chase gépéről jön, ha friss (3,4 m)')
    check(not errors(g3), 'hiba nélkül (verseny)')


def practice_pairs():
    print('Tandem edzés: 2 futás, csere az 1. után, ki volt a jobb, a másik gép követi:')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    P = req(L, 'src/practice')
    stub.sent = L.table()
    ok = P.start(1, 'chase')
    check(ok and P.run == 1 and P.myRole == 'chase' and P.tracker.cars.lead == 1, 'indítás: 1. futás, Pilóta 1 vezet, te vagy a chase')
    st = sent_with(stub, 'cht.driftjudge.prac.v1')
    check(len(st) == 1 and st[0].kind == 1 and st[0].target == 1 and st[0].firstLead == 1, 'a másik gépnek: „indítás” (kinek: Pilóta 1, ki vezet először: Pilóta 1)')
    drive(L, g, 1, 0, gap=5.5)
    check(P.run == 2 and P.myRole == 'lead' and P.tracker is not None and P.tracker.cars.lead == 0 and P.tracker.cars.chase == 1,
          'az 1. futás után csere: most te vezetsz, Pilóta 1 a chase')
    check('csere' in str(app.statusMessage) and 'te vezetsz' in str(app.statusMessage), 'szól: „1. futás kész – csere, most te vezetsz”')
    res = [m for m in sent_with(stub, 'cht.driftjudge.prac.v1') if m.kind == 3]
    check(len(res) == 1 and res[0].run == 1 and res[0].role == 2 and res[0].pts >= 0, 'az 1. futás után a saját része (chase-pont) a másik gépnek')
    r1 = P.current.runs[1]
    check(r1 is not None and r1.myRole == 'chase' and r1.chaseSrc == 'own', 'az 1. futás eredménye a párban')
    # the other PC's lead points for run 1 arrive (its own car is exact there)
    stub.deliverFrom(1, 'cht.driftjudge.prac.v1', L.table_from({'kind': 3, 'target': 0, 'firstLead': 255, 'pair': 1, 'run': 1, 'role': 1, 'pts': 33.3, 'inc': 0}))
    check(abs(r1.leadPts - 33.3) < 1e-6 and r1.leadSrc == 'pilot' and P.synced is True, 'a másik gép lead-pontja megérkezik (33,3 ✓)')
    drive(L, g, 0, 1, gap=5.5)
    pr = P.pairs[1]
    check(pr is not None and pr.no == 1 and len([x for x in [pr.runs[1], pr.runs[2]] if x]) == 2, 'a 2. futás után a pár kész')
    me, ot, w = P.totals(pr)
    check(abs(pr.meTotal - me) < 1e-6 and abs(pr.otherTotal - ot) < 1e-6 and pr.winner in ('me', 'other', 'tie'),
          'összesítés: %s %.1f – %s %.1f → %s' % (pr.me, pr.meTotal, pr.other, pr.otherTotal, pr.winner))
    check(abs(pr.otherTotal - (33.3 + (pr.runs[2].chasePts or 0))) < 0.06, 'a másik pilóta pontja = lead-pont (az ő gépéről) + chase-pont')
    check('volt a jobb' in str(app.statusMessage) or 'döntetlen' in str(app.statusMessage), 'szól, ki volt a jobb: „%s”' % str(app.statusMessage)[:70])
    check(P.pairNo == 2 and P.run == 1 and P.myRole == 'chase' and P.tracker.cars.lead == 1, 'a következő pár az eredeti sorrenddel kezdődik')
    # a late result of the finished pair still updates it
    before = pr.otherTotal
    stub.deliverFrom(1, 'cht.driftjudge.prac.v1', L.table_from({'kind': 3, 'target': 0, 'firstLead': 255, 'pair': 1, 'run': 2, 'role': 2, 'pts': 39.0, 'inc': 0}))
    check(abs(pr.runs[2].chasePts - 39.0) < 1e-6 and abs(pr.otherTotal - (33.3 + 39.0)) < 0.06 and pr.otherTotal != before, 'később jött eredmény is frissíti a párt (%.1f)' % pr.otherTotal)
    # message for someone else: nothing
    stub.deliverFrom(1, 'cht.driftjudge.prac.v1', L.table_from({'kind': 2, 'target': 5, 'firstLead': 255, 'pair': 1, 'run': 1, 'role': 0, 'pts': 0, 'inc': 0}))
    check(P.on is True, 'más gépnek szóló üzenet nem állítja le')
    # the Élő tab block
    L.execute(COLLECT_UI)
    V = req(L, 'src/ui_live')
    tx = drawn(L, g, lambda: V.drawTab(app))
    check(any('1. pár:' in str(x) and ('volt a jobb' in str(x) or 'döntetlen' in str(x)) for x in tx), 'Élő fül: a pár eredménye (ki volt a jobb)')
    # stop → the other PC is told
    P.stop()
    st = [m for m in sent_with(stub, 'cht.driftjudge.prac.v1') if m.kind == 2]
    check(P.on is False and len(st) == 1, 'leállítás: a másik gép is megkapja')
    # the other pilot starts it: this PC follows with the roles mirrored
    stub.deliverFrom(1, 'cht.driftjudge.prac.v1', L.table_from({'kind': 1, 'target': 0, 'firstLead': 0, 'pair': 1, 'run': 1, 'role': 0, 'pts': 0, 'inc': 0}))
    check(P.on is True and P.other == 1 and P.myRole == 'lead' and P.synced is True, 'a másik gép indította: itt is elindul, te vezetsz először')
    check('tandem edzést indított veled: te vezetsz először' in str(app.statusMessage), 'szól: „%s”' % str(app.statusMessage)[:70])
    stub.deliverFrom(1, 'cht.driftjudge.prac.v1', L.table_from({'kind': 2, 'target': 0, 'firstLead': 255, 'pair': 1, 'run': 1, 'role': 0, 'pts': 0, 'inc': 0}))
    check(P.on is False and 'leállította' in str(app.statusMessage), 'a másik gép leállította: itt is leáll')
    check(not errors(g), 'hiba nélkül')


SCENE = """
STUB.kn5 = { loads = {}, disposed = 0, good = {}, pos = nil, look = nil, skin = nil }
local function node(name)
  local n = { name = name }
  function n:createBoundingSphereNode(nm, r) return node(nm) end
  function n:loadKN5Async(file, cb)
    STUB.kn5.loads[#STUB.kn5.loads + 1] = file
    if STUB.kn5.good[file] then cb(nil, node(file)) else cb('cannot load', nil) end
  end
  function n:setPosition(p) STUB.kn5.pos = { x = p.x, y = p.y, z = p.z } return self end
  function n:setOrientation(l, u) STUB.kn5.look = { x = l.x, y = l.y, z = l.z } return self end
  function n:applySkin(s) STUB.kn5.skin = s return self end
  function n:dispose() STUB.kn5.disposed = STUB.kn5.disposed + 1 end
  return n
end
ac.findNodes = function(f) return node(f) end
ac.getCarSkinID = function(i) return 'cht_red' end
physics.raycastTrack = function(p, d, dist, hit) if hit then hit:set(p.x, -0.05, p.z) end return 1 end
local prevLoad, prevScan = io.load, io.scanDir
io.load = function(f, ...) if tostring(f):find('lods.ini', 1, true) then return '[LOD_A]\\nFILE=rx8_hi.kn5\\n[LOD_B]\\nFILE=rx8_lod_b.kn5\\n' end return prevLoad(f, ...) end
io.scanDir = function(dir, mask, cb, ...)
  if not tostring(dir):find('ContentCars', 1, true) then return prevScan(dir, mask, cb, ...) end
  for _, f in ipairs({ 'collider.kn5', 'rx8_lod_b.kn5', 'rx8_hi.kn5', 'other_big.kn5' }) do cb(f, { fileSize = (f == 'other_big.kn5') and 900 or 100 }) end
end
"""


def replay_models():
    print('3D visszajátszás valódi autóval (KN5 + festés), tartalék a doboz:')
    L, g, stub, app = app_base(cars=2)
    L.execute(SCENE)
    L.execute(FAKE3D)
    R = req(L, 'src/replay3d')
    files = lua_list(R.modelFiles('cht_mazda_rx8')[0])
    names = [str(f).split('/')[-1] for f in files]
    check(names[:2] == ['cht_mazda_rx8.kn5', 'rx8_hi.kn5'] and 'collider.kn5' not in names and 'rx8_lod_b.kn5' not in names and 'other_big.kn5' in names,
          'a modellfájlok sorrendje: <id>.kn5, a lods.ini LOD_A-ja, majd a mappa többi (ütköző és alacsony LOD nélkül): %s' % names)
    check(str(files[0]).startswith('C:/AC/ContentCars/cht_mazda_rx8/'), 'a content/cars mappából (%s)' % str(files[0]))
    # a run of this PC → the replay with the car's model
    from smoke_042 import drive_biased  # noqa: E402
    drive_biased(stub, 0)
    for _ in range(3):
        stub.frameStep(1 / 60)
    res = app.lastResult
    check(res is not None and res.trace is not None, 'van lejátszható futás')
    meta = req(L, 'src/storage') and app.lastMeta if hasattr(app, 'lastMeta') else None
    stub.kn5.good['C:/AC/ContentCars/cht_mazda_rx8/rx8_hi.kn5'] = True
    Res = req(L, 'src/ui_result')
    hdr = L.table_from({'header': L.table_from({'driver': 'Teszt Pilóta', 'carID': 'cht_mazda_rx8', 'skin': 'cht_red',
                                                 'aabbCenter': L.table_from([0, 0.6, 0]), 'aabbSize': L.table_from([1.8, 1.3, 4.4])})})
    ok, err = Res.replayThis(res, hdr, None, app)
    check(ok is True and R.modelState(1) == 'model', 'az autó modellje betöltődött (az <id>.kn5 nem ment, a LOD_A igen): %s' % [str(stub.kn5.loads[i]).split('/')[-1] for i in range(1, len(stub.kn5.loads) + 1)])
    check(stub.kn5.skin == 'C:/AC/ContentCars/cht_mazda_rx8/skins/cht_red', 'a futás festésével (%s)' % stub.kn5.skin)
    R.seek(1.0)
    stub.frameStep(1 / 60)
    p = R.sampleAt(R.tracks[1], R.t)[0]
    check(stub.kn5.pos is not None and abs(stub.kn5.pos['x'] - p.x) < 1e-6 and abs(stub.kn5.pos['z'] - p.z) < 1e-6, 'a modell ott van, ahol az autó a futásban (%.1f, %.1f)' % (stub.kn5.pos['x'], stub.kn5.pos['z']))
    check(abs(stub.kn5.pos['y'] - (-0.05 - (0.6 - 0.65))) < 1e-6, 'az úton áll: az út magassága − a modell alja (%.2f)' % stub.kn5.pos['y'])
    lk = stub.kn5.look
    check(abs(lk['x'] - (p.hx or 0)) < 1e-6 and abs(lk['z'] - (p.hz or 0)) < 1e-6, 'a futás irányába néz')
    stub.lines = 0
    stub.texts3d = L.table()
    stub.frameStep(1 / 60)
    t3 = [str(stub.texts3d[j]) for j in range(1, len(stub.texts3d) + 1)]
    lines_model = stub.lines
    check(any('Teszt Pilóta' in x for x in t3), 'a felirat a modell fölött (név, szög, sebesség)')
    R.clear()
    check(stub.kn5.disposed >= 2 and not R.models.__len__() if hasattr(R.models, '__len__') else stub.kn5.disposed >= 2, 'Bezárás: a modell eltűnik (%d törlés)' % stub.kn5.disposed)
    # cannot load → the box
    stub.kn5.good = L.table()
    stub.kn5.loads = L.table()
    ok, err = Res.replayThis(res, hdr, None, app)
    check(ok is True and R.modelState(1) == 'box' and len(stub.kn5.loads) == 3, 'ha egyik fájl sem tölthető be: marad a doboz (%d próbálkozás)' % len(stub.kn5.loads))
    stub.lines = 0
    stub.frameStep(1 / 60)
    check(stub.lines > lines_model, 'doboz: a körvonal rajzolódik (%d vonal)' % stub.lines)
    # the setting off → the box, no loading
    app.settings.ui.replayModels = False
    stub.frameStep(1 / 60)
    stub.kn5.loads = L.table()
    stub.kn5.good['C:/AC/ContentCars/cht_mazda_rx8/rx8_hi.kn5'] = True
    Res.replayThis(res, hdr, None, app)
    check(len(stub.kn5.loads) == 0 and R.modelState(1) == 'box', 'Beállítások → „Valódi autó a 3D visszajátszásban” ki: nem tölt modellt')
    app.settings.ui.replayModels = True
    stub.frameStep(1 / 60)
    R.clear()
    # the tandem replay: both cars' models from the tracker
    P = req(L, 'src/practice')
    P.start(1, 'chase')
    drive(L, g, 1, 0, gap=5.5)
    lp = P.lastPaths
    check(lp is not None and lp.leadCar == 'cht_mazda_rx8' and lp.chaseSkin == 'cht_red' and lp.leadBottom is not None, 'a tandem nyomvonalak mellett a két autó modellje, festése, magassága')
    ok, err = Res.replayTandem(app)
    check(ok is True and R.modelState(1) == 'model' and R.modelState(2) == 'model', 'tandem visszajátszás: mindkét autó modellel')
    R.clear()
    P.stop()
    check(not errors(g), 'hiba nélkül')


def camera_fixes():
    print('Kamera (néző mód): nem ragad be, vissza a saját autóhoz, a villanás nem szakítja meg a futást:')
    L, g, stub, app = app_base(cars=3)
    fake_clock(L)
    Cam = req(L, 'src/camera')
    L.execute("""
      STUB.camSet = {}
      ac.CameraMode = { Cockpit = 0, Car = 1, Drivable = 2, Track = 3, Helicopter = 4, OnBoardFree = 5, Free = 6, Start = 9 }
      ac.setCurrentCamera = function(m) STUB.camSet[#STUB.camSet + 1] = m; STUB.sim.cameraMode = m end
      STUB.sim.cameraMode = 6
      local rq = __CHT_REQUIRE__ or require
      rq('src/camera').clockFn = function() return STUB.T end
    """)
    Cam.focus(1)
    check(stub.sim.focusedCar == 1 and stub.camSet[1] == 2, 'szabad kamerából (F7) előbb autókamerára vált, aztán az autóra')
    # a focus that does not happen: retried, then a message
    L.execute("ac.focusCar = function(i) STUB.focusCalls = (STUB.focusCalls or 0) + 1 end")
    stub.focusCalls = 0
    Cam.focus(2)
    for _ in range(4):
        stub.T = stub.T + 0.45
        Cam.update()
    check(stub.focusCalls == 3 and 'nem tudott átváltani' in str(app.statusMessage), 'ha nem vált: még kétszer próbálja, aztán szól (%d hívás)' % stub.focusCalls)
    L.execute("ac.focusCar = function(i) STUB.sim.focusedCar = i; STUB.focusCalls = (STUB.focusCalls or 0) + 1 end")
    # watchdog: the followed car left → back to the own car after a second
    Cam.focus(2)
    stub.T = stub.T + 0.5
    Cam.update()
    stub.cars[2].isConnected = False
    for _ in range(3):
        stub.T = stub.T + 0.5
        Cam.update()
    check(stub.sim.focusedCar == 0 and 'lement' in str(app.statusMessage), 'a követett autó lement: a kamera vissza a saját autóra')
    # reconnected under another slot: the camera follows the same driver
    stub.cars[2].isConnected = True
    Cam.focus(2)
    stub.T = stub.T + 0.5
    Cam.update()
    L.execute("""
      STUB.cars[2].isConnected = false
      ac.getCarByDriverName = function(n) if n == 'Pilóta 2' then return 3 end return -1 end
    """)
    for _ in range(3):
        stub.T = stub.T + 0.5
        Cam.update()
    check(stub.sim.focusedCar == 3 and 'újra fent' in str(app.statusMessage), 'újracsatlakozott (más helyen): a kamera őt követi tovább')
    # the watchdog can be switched off
    app.settings.ui.cameraWatchdog = False
    stub.cars[3].isConnected = False
    for _ in range(4):
        stub.T = stub.T + 0.5
        Cam.update()
    check(stub.sim.focusedCar == 3, 'Kamera-őr kikapcsolva: nem nyúl a kamerához')
    app.settings.ui.cameraWatchdog = True
    stub.cars[3].isConnected = True
    # back to the own car: the hotkey Ctrl+Shift+V
    stub.keysDown[17] = True
    stub.keysDown[16] = True
    stub.keysDown[86] = True
    stub.frameStep(1 / 60)
    for k in (17, 16, 86):
        stub.keysDown[k] = False
    check(stub.sim.focusedCar == 0, 'Ctrl+Shift+V: a kamera vissza a saját autóra')
    # the button on the Élő tab (spectating)
    L.execute(COLLECT_UI)
    stub.sim.focusedCar = 1
    stub.frameStep(1 / 60)
    V = req(L, 'src/ui_live')
    stub.uiPress['##camOwn'] = True
    tx = drawn(L, g, lambda: V.drawTab(app))
    check('Vissza a saját autómhoz##camOwn' in tx and stub.sim.focusedCar == 0, 'Élő fül (néző mód): „Vissza a saját autómhoz” gomb')
    # a camera flicker does not abort the watched run
    from smoke_042 import drive_biased  # noqa: E402
    stub.sim.focusedCar = 1
    for _ in range(5):
        stub.frameStep(1 / 60)
    L.execute("""
      STUB.flick = function(n)
        local old = STUB.sim.focusedCar
        for i = 1, n do STUB.sim.focusedCar = 2; STUB.frameStep(1 / 60) end
        STUB.sim.focusedCar = old
      end
    """)
    # drive car 1 into the judged part, flicker for 0.2 s, carry on
    place = stub.placeCar
    z = -12.0
    flicked = False
    state_after = None
    for i in range(900):
        place(1, 2.0, z, -math.radians(35), 60, 35)
        stub.frameStep(1 / 60)
        z += 60 / 3.6 / 60
        if not flicked and app.judge.state == 'judging':
            stub.flick(12)
            flicked = True
            state_after = app.judge.state
    check(flicked and state_after == 'judging' and app.watchedCar == 1, 'a kamera 0,2 s-ra másik autóra ugrott: a futás nem szakadt meg')
    check(not errors(g), 'hiba nélkül')


def english():
    print('Angol felület az új részeken:')
    L, g, stub, app = app_base(cars=2)
    fake_clock(L)
    L.execute(COLLECT_UI)
    app.settings.ui.language = 'en'
    stub.frameStep(1 / 60)
    TP = req(L, 'src/ui_tandem')
    check(TP.gapText(0.8) == '0.8 m', 'angolul a szám: „0.8 m”')
    P = req(L, 'src/practice')
    P.start(1, 'chase')
    drive(L, g, 1, 0, gap=5.5)
    drive(L, g, 0, 1, gap=5.5)
    stub.sim.focusedCar = 1
    stub.frameStep(1 / 60)
    texts = []
    for fn in ('windowMain', 'windowHud', 'windowHudSettings'):
        g.STUB.drawn = L.table()
        if g.script[fn]:
            g.script[fn](0.016)
        texts.extend(drawn_texts(g))
    V = req(L, 'src/ui_live')
    texts.extend(drawn(L, g, lambda: V.drawTab(app)))
    texts.extend(drawn(L, g, lambda: TP.draw(TP.data(P.tracker), None, 1)))
    bad = left_hungarian(texts)
    check(len(texts) > 100 and not bad, '%d kirajzolt szöveg, magyar maradt: %d %s' % (len(set(texts)), len(bad), bad[:10]))
    check(any('door · mirror · gap' in str(t) for t in texts) and any('Pair 1' in str(t) or 'pair 1' in str(t) for t in texts), 'a panel és a pár eredménye angolul')
    P.stop()
    check(not errors(g), 'hiba nélkül')


def old_program():
    print('F65 – régi program figyelmeztetés (képernyő, HUD, chat):')
    # a pilot PC: someone on the server already has a newer program
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 1}, steam_id=ME)
    stub.addCar(2)
    fake_clock(L)
    L.execute(COLLECT_UI)
    L.execute("""
      STUB.chat = {}
      ac.sendChatMessage = function(m) STUB.chat[#STUB.chat + 1] = m end
      local rq = __CHT_REQUIRE__ or require
      rq('src/versions').clockFn = function() return STUB.T end
      rq('src/ui_call').clockFn = function() return STUB.T end
    """)
    V = req(L, 'src/versions')
    C = req(L, 'src/ui_call')
    hello(L, stub, 1, '76561198000000001', version=app.version)
    stub.T = stub.T + 2
    stub.frameStep(1 / 60)
    check(V.outdated is None, 'ugyanaz a verzió: nincs figyelmeztetés')
    hello(L, stub, 2, '76561198000000002', version='0.5.9')
    stub.T = stub.T + 2
    stub.frameStep(1 / 60)
    check(V.outdated is not None and V.outdated.newest == '0.5.9' and V.outdated.mine == app.version, 'valakinél újabb (0.5.9): ez a gép régi programot futtat')
    lines = C.lines(app)
    texts = [str(lines[i].text) for i in range(1, len(lines) + 1)] if lines else []
    check('RÉGI PROGRAM – FRISSÍTS' in texts, 'a képernyőn: „RÉGI PROGRAM – FRISSÍTS” (lépj ki és vissza)')
    check('Régebbi program' in str(app.statusMessage) and '0.5.9' in str(app.statusMessage), 'az állapotsorban is szól')
    g.STUB.drawn = L.table()
    if g.script.drawUI:
        g.script.drawUI()
    hud = drawn_texts(g)
    check(any('Régi program (' in str(x) for x in hud), 'a HUD-on egy sor, amíg régi')
    stub.T = stub.T + 30
    stub.frameStep(1 / 60)
    lines = C.lines(app)
    check(not lines or all('RÉGI PROGRAM' not in str(lines[i].text) for i in range(1, len(lines) + 1)), '20 mp után a nagy figyelmeztetés eltűnik (10 percenként visszajön)')
    stub.T = stub.T + 600 - 30
    stub.frameStep(1 / 60)
    lines = C.lines(app)
    check(lines is not None and any('RÉGI PROGRAM' in str(lines[i].text) for i in range(1, len(lines) + 1)), '10 perc múlva újra')
    check(len(stub.chat) == 0, 'a régi gép maga nem ír a chatbe')
    check(not errors(g), 'hiba nélkül (régi gép)')

    # an admin PC with the newest program: tells the old ones in the chat, once each
    L, g, stub, app = online_base({'layout': 'Teszt', 'pilotScores': 1}, steam_id=ME)
    stub.addCar(2)
    stub.addCar(3)
    fake_clock(L)
    stub.sim.isAdmin = True
    stub.makeAdmin = True
    L.execute("""
      STUB.chat = {}
      ac.sendChatMessage = function(m) STUB.chat[#STUB.chat + 1] = m end
      local rq = __CHT_REQUIRE__ or require
      rq('src/versions').clockFn = function() return STUB.T end
    """)
    for idx, sid in ((0, 4), (1, 6), (2, 7), (3, 2)):
        stub.cars[idx].sessionID = sid
    V = req(L, 'src/versions')
    hello(L, stub, 1, '76561198000000001', version='0.5.1')
    hello(L, stub, 2, '76561198000000002', version='0.4.3')
    for _ in range(4):
        stub.T = stub.T + 4
        stub.frameStep(1 / 60)
    chat = [str(stub.chat[i]) for i in range(1, len(stub.chat) + 1)]
    check(len(chat) == 2 and 'Pilóta 1' in chat[0] and '0.5.1' in chat[0] and 'Pilóta 2' in chat[1] and '0.4.3' in chat[1],
          'admin gép: a chatben szól a két régi programnak, egyszer-egyszer (%d üzenet)' % len(chat))
    check(all(len(c.encode('utf-8')) <= 200 for c in chat), 'az üzenet rövid (a chat korlátja)')
    for _ in range(3):
        stub.T = stub.T + 4
        stub.frameStep(1 / 60)
    check(len(stub.chat) == 2, 'nem ismétli')
    # another admin on a lower slot with the same program: only that one writes
    hello(L, stub, 3, '76561198000000003', role='admin', version=app.version)
    hello(L, stub, 1, '76561198000000001', version='0.5.0')
    for _ in range(3):
        stub.T = stub.T + 4
        stub.frameStep(1 / 60)
    check(V.isAnnouncer() is False and len(stub.chat) == 2, 'ha egy másik admin kisebb helyen ül, ő ír (itt nem megy új üzenet)')
    app.settings.ui.versionChat = False
    check(V.isAnnouncer() is False, 'Beállítások → „Régi program: üzenet a chatben” kikapcsolható')
    check(not errors(g), 'hiba nélkül (admin gép)')


SECTIONS = [tandem_measure, chase_points_messages, panel_everywhere, practice_pairs, replay_models, camera_fixes, old_program, english]


def main():
    for s in SECTIONS:
        try:
            s()
        except Exception as e:  # a crash in one part should not hide the rest
            import traceback
            traceback.print_exc()
            check(False, '%s: kivétel – %s' % (s.__name__, e))
        print()
    print('%d OK, %d HIBA' % (len(OKS), len(FAILS)))
    for f in FAILS:
        print('  HIBA: ' + f)
    sys.exit(1 if FAILS else 0)


if __name__ == '__main__':
    main()
