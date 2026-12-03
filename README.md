# CHT Drift Judge

Drift pontozó és bírói rendszer Assetto Corsához (Custom Shaders Patch, Lua) – a CornerHuntersTeam
megrendelésére. 1. fázis: solo (kvalifikációs) pontozás zónákkal, pályaszerkesztő, telemetria.
2. fázis (0.4.0): verseny – kvali-táblázat, Top 32 tábla, tandem csaták mérése és bírói szavazás,
közvetítői HUD, gyorsítási / lassítási térkép.
Pontozás: Drift Masters 2025 (Line 60 / Angle 20 / Stílus 20).

## Szerverről, telepítés nélkül

A szerver (AssettoServer) minden belépőnek elküldi a programot. A szerver
`cfg/csp_extra_options.ini` fájljában (panel: CSP Options → CSP Extra Options):

```ini
[SCRIPT_1]
SCRIPT = 'https://raw.githubusercontent.com/martondavid04-design/cht-drift-judge/main/online/cht_drift_judge.lua'
REQUIRED = 0
layout = ''
pilotScores = 1
judges = ''
broadcasters = ''
```

| Kulcs | Jelentés |
| --- | --- |
| `SCRIPT` | ennek a repónak az `online/cht_drift_judge.lua` fájlja; a `main` ágra mutat, így mindig a legfrissebb verzió megy ki |
| `REQUIRED` | 1 = a script nélkül nem lehet csatlakozni (versenyen), 0 = próbához |
| `layout` | a pályaterv neve a `layouts/<pálya>/` mappából (üres = az `index.json` első neve, vagy „Alap”) |
| `pilotScores` | 1 = a pilóták is látják a pontjukat, 0 = csak a bírók és a közvetítő |
| `judges`, `broadcasters` | Steam64 azonosítók vesszővel elválasztva (szerep a szervertől) |
| `sendResults` | 1 (alap) = a befejezett futások eredménye mindenkihez elmegy (a bírók gyűjtik) |
| `base` | ha a fájlok máshol vannak: a repó raw címe `/`-rel a végén |
| `upload` | 1 (alap) = a tesztadatok (belépés, futások a felvétellel, hibák) a fejlesztő Google-táblázatába mennek; 0 = ki |
| `uploadUrl` | ha a tesztadatok máshova menjenek (üres = a beépített cím) |

A szerver adminjai (panel → Admins: Steam ID-k) bíróként látják a pontokat akkor is, ha
`pilotScores = 0`.

## Tesztadatok

A program (`src/upload.lua`) minden gépről HTTPS-en küldi a tesztadatokat egy Google Apps Script
webappnak, ami egy Google-táblázatba írja őket (lapok: Futások, Telemetria, Belépések, Debug). A
fogadó script: `tools/gsheet_collector.gs` (a közzétett változatban van az olvasó kulcs, itt nincs).
A programban lévő írókulccsal csak sort lehet hozzáadni, olvasni nem.

A játékban: **Ctrl+Shift+D** fő ablak, **Ctrl+Shift+H** HUD, **Ctrl+Shift+Z** pályarajz ki-be.
Az első belépéskor a fő ablak magától megnyílik, a HUD alapból látszik, és amíg a fő ablak zárva van, a
képernyő tetején egy kis „CHT Drift Judge” gomb nyitja meg. Ha a gépen régi (0.3.8 előtti) telepített
változat is van, a program szól (a kettő egyszerre futna).
A szerverről kapott változat nem ment fájlt (a CSP nem engedi); a beállítások és a pályaterv a CSP
saját tárolójában maradnak meg. A változtatás a szerver újraindítása után él.

## Telepített változat

`dist/CHT_DriftJudge_v<verzió>.zip` – kicsomagolva az Assetto Corsa mappájába:
`assettocorsa/apps/lua/CHT_DriftJudge`. Pályaterv készítéséhez és hangoláshoz (telemetria-fájlok) ez
kell. Ha egy gépen fut, a szerverről kapott változat ott csendben marad. Részletes leírás és
tesztterv: `OLVASS_EL.txt`.

## Közös pályatervek (0.3.12)

A program induláskor (és a Pálya fülön a „Frissítés a szerverről” gombra) letölti az adott pálya közös
pályaterveit – a telepített app és a szerverről kapott változat is:

1. a GitHub `layouts/<pálya kulcsa>/` mappájából (lásd lent),
2. a játékból feltöltöttek közül: Pálya fül → **„Feltöltés mindenkinek”**. Ezek a tesztadatokat gyűjtő
   Google-scripthez kerülnek (`tools/gsheet_collector.gs`, Pályatervek lap, minden változat megmarad), és
   onnan kérhetők le kulcs nélkül: `<script címe>?action=layouts&track=<pálya kulcsa>`. Ugyanazon a
   néven a feltöltött nyer. GitHub-írókulcs azért nincs a programban, mert a program nyilvános: a kulccsal
   bárki átírhatná a repót.

Ami egy gépen módosult, nem vész el: marad, amíg a közös nem változik; ha mindkettő változott, a helyi
`<név> (helyi)` néven megmarad (`settings.layoutSync` tartja nyilván, melyik közös változat van a gépen).
Pályát offline, a telepített appal lehet készíteni (egyjátékos mód), és onnan feltölteni.

## Bíróknak: Versenyzők fül és néző mód (0.3.14)

- **Versenyzők fül**: pilótánként minden futás és pont, rangsor (legjobb → második legjobb → a legjobb
  Line / Angle / Stílus), bírói levonás futásonként, „Követés” (kamera az autóra), „Másolás
  táblázatként” (TSV). Ott látszik, ahol a pontok is (`platform.canSeeScores()`).
- **Néző mód**: `ui.carMode = 'auto'` (alap) – a kamera által követett autót pontozza és mutatja
  (`sim.focusedCar`; szabad kameránál marad a követett). A követett autó eredményét a gép nem küldi el
  a pilóta nevében; a tesztadatokban „futás (néző gépén)” címkével megy, `judgedBy` mezővel. Hiányzó
  kerékadatnál (távoli autó) a kerék helye becsült, a felülete nem számít (`wfb` mező a felvételben).
- 0.4.2: a távoli autó `localVelocity`-je a hálózatról jön, és nem illik a (simított) irányához: a
  driftszög a néző gépén ~12°-kal nagyobb volt (D18: ~4 pont különbség). A `telemetry.sample` és a
  `telemetry.localVelocity` távoli autónál a pozíciókból számol (az utolsó 0,1 s elmozdulása a
  `look` / `side` vektorokra vetítve, az oldal előjele a hálózati értékből); a hálózati érték a
  felvételben `nvx` / `nvz`. Kikapcsolható: `telemetry.remoteFix = false`.

- 0.4.2 – TOP 5 (D40): a Versenyzők fül tetején a pálya legjobbjai a közös adattáblázatból
  (`src/top.lua`, `?action=top&track=<ac.getTrackFullID('/')>&layout=&days=0|1|7|30&n=5`): pilótánként a
  legjobb futás a Futások lapról (Típus = futás, nem néző gépén bírált, nullás nélkül, `online` mód vagy
  a telepített app szerveren), így a szerver újraindítása után is megvan. A script 5 percig
  gyorsítótárazza, új futásnál törli; a program percenként kéri, amíg a fül nyitva van.

- 0.4.3 – Discord (B05): a táblázat scriptje két webhookra küld (Script Properties `DISCORD_TOP`,
  `DISCORD_EVENT`; beállítás: `?key=…&action=discord&do=set&kind=top|event&url=…`, `do=status|test|top|event|preview`):
  a TOP 5 pályánként egy, szerkesztett üzenet (ha egy futás bekerül), a jelenlegi verseny versenyenként
  egy üzenet (kvali-táblázat → csaták, még versenyben, kiesők → végeredmény). Dobogó-kép: Chart.js a
  QuickChart-on (`dcPodiumChart_`), hiba esetén kép nélkül. Állapot: `dc_top_<hash>`, `dc_ev_<id>`.
  `ev.discord = false` → törli az üzenetet. Helyezések: `bracket.standings` (a script `dcStandings_`
  ugyanígy, ha a verseny a 0.4.3 előtti programból jött).
- 0.4.3 – D51: távoli autónál az első kerekek érintési pontja a kormányzás szerint
  (`telemetry.fixRemoteWheels`, `telemetry.remoteWheel = { r = 0.10, c = 0.05, out = 0.03, maxAngle = 50 }`):
  a kerékszög az első tengely mozgásiránya (sebesség + perdület), a pont egy forgáspont körül fordul.
  A 2026-12-01-i párokon a TNG-távolság 0,10 m helyett ±0,03 m. Elemzés: `?key=…&action=pairs&since=…`.
- 0.4.3: egyedi munkamenet-azonosító (eddig a véletlen rész minden gépen ugyanaz volt); a
  `telemetry&run=` mellé `&driver=` / `&judge=` / `&file=`.

## Szerepek a szerveren (0.3.15)

- Minden gép, amin az online script fut, elküldi a saját Steam ID-ját (`cht.driftjudge.hello.v1`);
  a szerveradmin a Versenyzők fülön Pilóta / Bíró / Közvetítő szerepet ad (`src/roles.lua`). A szerep
  a táblázat Szerepek lapjára kerül, a gépek `?action=roles`-szal olvassák (csak a Steam ID
  ujjlenyomata megy ki), a változás után `cht.driftjudge.role.v1` jelzés. Sorrend: a szerver
  `judges` / `broadcasters` listája → kijelölt szerep → szerveradmin.

## Adattáblázat (0.3.15-től a 2.)

- `tools/gsheet_collector.gs` + `tools/appsscript.json`: a „CHT Drift Judge – adatok (2)” táblázat
  scriptje. A futások felvétele gzip fájlként a Drive „CHT Drift Judge – felvételek” mappájába megy
  (csak a script által létrehozott fájlokhoz fér hozzá: `drive.file`), a táblázatban rövid sorok. Az
  első táblázat 2026-11-26-án megtelt és csak olvasható lett; az adatait az `atvetel()` hozta át, a
  régi felvételeket a script a régi webappból olvassa.

## Verseny (0.4.0, 2. fázis)

- `src/bracket.lua` (tiszta Lua): kvali-táblázat (első 2 futás, 3. esély, két nullás = kiesés, C13),
  kiemelési sorrend és tábla (Top 4 / 8 / 16 / 32, bye-ok), továbbjutás, döntés a szavazatokból
  (többség → OMT egyszer → kötelező döntés).
- `src/tandem.lua`: egy tandem futás két solo bíróval (`scoring.newJudge`) és összehasonlítással:
  közelség (≤3 m / 3–4 m / >4 m), indítás, szög, vonal, kontaktus hibajavaslattal (DM 1.16), előzés,
  ellenkező irányú drift, abbahagyott drift, a lead gyorsítási / lassítási térképe (`src/decelmap.lua`).
  A `telemetry.sample(car, t, own)` saját visszarakás-állapottal mintáz, hogy ne zavarja a fő bírót.
- `src/event.lua`: a verseny (versenyigazgató gépe vezeti, `versenyek/<id>.json`), mentés a scriptbe
  (`type = 'event'`, Versenyek lap + Drive-fájl), olvasás `?action=event&id=` / `?action=events&track=`.
  Üzenetek: `cht.driftjudge.evt.v1` (élő állapot: csata, autók indexe, ki vezet, fázis, mentett változat),
  `cht.driftjudge.vote.v1` (szavazat), `cht.driftjudge.tded.v1` (levonás / megjegyzés).
- `src/ui_event.lua` (Verseny fül), `src/ui_broadcast.lua` (közvetítői HUD: csata, ágrajz, nagy
  kvali-táblázat; a versenyigazgató választja az élő üzenet `screen` mezőjével), `src/ui_decel.lua`
  (Pálya fül 6. lépése).
- 0.4.1: az üzenetekben az autók szerver-azonosítóval (`car.sessionID`, vissza `ac.getCar.serverSlot`),
  mert a helyi sorszám gépenként más (a saját autó mindig a 0.). A csatában lévő két pilóta gépe is
  méri a futást, és `cht.driftjudge.tmes.v1`-gyel elküldi (a chase gépének közelsége pontosabb).
- 0.4.2: a tandem mérés és a közvetítői HUD is a távoli autók javított szögével számol (lásd fent);
  a szerkesztőpontok feleakkorák (`ui.pointSize` 0,2–1,0, alap 0,6; `ui.pointSizeV2` egyszeri
  átállítás); minimális tempó gyorsgombok (55 / 60 km/h); javítás: „Élesítés visszavonása” utáni
  hiba a Csata nézetben; TOP 5 a Versenyzők fülön (lásd fent).

## 0.5.2 (a játék) – tandem a megrendelő videója alapján; tandem edzés párokban; valódi autó a visszajátszásban; kamera

- Tandem (`src/tandem.lua`): sávok 2 / 5 m (`T.near`, `T.weak`), folyamatos közelség-pont (`T.proxPoints`:
  0,5 m-ig 1, 5 m-től 0), élőben és futásonként ① ajtó (`T.doorAim`: a chase orra a lead ajtaja – az oldala
  közepe – felé, ±`T.doorAngle`), ② tükör (szög ±5°, vonal ≤1,5 m, `lineDev` előjelesen), ③ ≤2 m; erős
  fékezés (`brakes`), szétesés (`breaks`); a chase javaslat `T.chaseFrom` (közelség 0,4 · szög 0,2 · vonal
  0,2 · ① 0,2). Az összegzésben `aim`, `brakes`, `breaks`, `scores.door`, az autók modellje / festése / alja.
- `cht.driftjudge.tmes.v2` (+ `pscore`, `door`, `mirror`, `dist`, `brakes`, `breaks`); a v1-et is fogadja
  (régebbi program: a közelség-pont az átlagos távolságból); `E.chasePoints` a 0.5.2 előtti futásnál a régi
  képlettel.
- `src/ui_tandem.lua`: a panel (`TP.draw`, `TP.data`) – HUD modul `tandem` (`Live.drawTandem`: edzés, saját
  csata, bíró / közvetítő mérése), Élő fül, Csata nézet, közvetítői HUD (a régi közelség-sáv helyett);
  `TP.marks` + `draw3d.tandemMarks` (LEAD / CHASE, nézővonal az ajtóig, körvonal, a lead nyoma), `ui.tandemMarks`.
- `src/practice.lua`: párok (1. futás → csere → 2. futás → `P.pairs`, `P.totals`), `cht.driftjudge.prac.v1`
  (start / stop / result: a saját rész a másik gépnek), `P.swapFirst`.
- `src/replay3d.lua`: a futás autójának KN5-je (`R.modelFiles`: `<id>.kn5`, lods.ini LOD_A, a mappa többi),
  `carsRoot` bounding sphere node, `loadKN5Async`, `applySkin`, `R.placeModels` (út + AABB alja);
  tartalék a doboz; `ui.replayModels`. A futás fejlécében `skin`.
- `src/camera.lua`: `Cam.focus` (szabad kamerából előbb autókamera, ellenőrzés, 3 próba), `Cam.own`,
  kamera-őr (`ui.cameraWatchdog`), Ctrl+Shift+V (`controls` `own`); a nézett autó fél mp villanásra nem vált.
- F65 `src/versions.lua`: a hello-üzenetek verziójából `V.outdated` (ez a gép régi → `ui_call` felirat, HUD-sor,
  állapotsor); a chatbe egy gép ír (`V.isAnnouncer`: admin / versenyigazgató, legújabb verzió, a legkisebb
  szerver-hely), pilótánként és verziónként egyszer; `ui.versionChat`.
- Tesztek: `tests/smoke_052.py` (105), a `smoke_040` / `smoke_041` elvárásai a 2 / 5 m-hez és a v2-höz igazítva.

## 0.5.2 (a táblázat scriptje) – Discord: az üzenet maga a kép; Assetto Corsa kinézet

- Kinézet (a megrendelő kérésére nem a gamingbot stílusa): fekete karbon háttér (`{ carbon }` minta), fehér és
  piros (az Assetto Corsa színei), arany / ezüst / bronz helyezés, lila pályacsúcs, zöld javulás, sárga OMT; ferde
  címkék (`ArtCanvas_.poly`, `ArtBoard_.badge` / `place`), kockás zászló (`{ checker }`), sebesség-csíkok
  (`{ stripes }`); a CHT DRIFT JUDGE jel a láblécben. Betű: Barlow Condensed 600 / 700 / 800 dőlt és Barlow Semi
  Condensed 500 / 600 (SIL OFL 1.1; a stílusban `font: c6 | c7 | c8i | b5 | b6`, `caps`); ikonok: Material Design
  Icons vektorosan, bármilyen színnel (Apache 2.0; az „ic” betűkészlet betűi, `ART_ICON_CODES`).
- Boardok: `artTop_` (TOP 5 időmérő-tábla: hely, pilóta + autó, Line / Angle / Stílus, pont, hátrány; „További
  autók legjobbja” csak azokkal az autókkal, amelyek legjobbja nincs a sorokban), `artRecord_`, `artAnnounce_`,
  `artStats_`, `artQuali_`, `artBracket_`, `artResult_` (dobogó-tömbök, sok helyezésnél három oszlop),
  `artStandings_`, `artFacebook_`; mind a Discord képdobozához méretezve (asztali gépen kb. 600 × 350 CSS px).
- `ART_STYLE` (`do=style`): `accent` (alap `#E3132C`), `texture` (karbon ki-be), `scale`.

- Az üzenet maga a kép: Discord components v2 (`flags` 32768, webhookon `?with_components=true`), egy képgaléria
  képenként, embed és szöveg nélkül; az élő verseny-üzenetben egy rövid sor a kép alatt (`dcLive_`). Kép nélkül
  (`DISCORD_IMAGE = 0` vagy rajzolási hiba) a szöveg egy kártyán (`dcCard_`: `## cím`, színes szél, `-# lábléc`).
  Frissülő boardok `@silent`-tel; az új pályacsúcs, a heti összefoglaló és a bejelentő értesít. Régi, embedes
  üzenet szerkesztése HTTP 400 → törlés és új üzenet (`dcPublish_`).
- Képek a scriptben, böngésző nélkül (`ArtCanvas_`, „KÉPEK” rész): élsimított lekerekített téglalapok, sokszögek,
  színátmenetek, minták, lágy árnyék (erfc), betűk betűköz-párokkal és táblázatos számjegyekkel, vektoros ikonok,
  saját PNG-író (LZ77 + fix Huffman) és -olvasó (inflate, a logóhoz).
- Discord-korlát: a válasz `X-RateLimit-*` fejlécei szerint vár, HTTP 429-nél `retry_after` után újra próbál.
- Adat: `tools/art/build_art_data.py` írja a script végére (`@@ART-DATA`): `tools/art/fonts` (Barlow, SIL OFL 1.1),
  `tools/art/icons.json` (Material Design Icons). Tesztek: `tests/gs_052.js` (rajzoló + minden üzenet; `--out DIR`: a képek és egy manifest).
- Minta: `do=demo&notes=1`, vagy a szerkesztőben `mintaDiscord()`; idő: `kepIdo()`.
- A játék „Facebook-kép” gombja: `fbImageUrl_` a képet a script Drive-mappájába menti (versenyenként egy fájl,
  felülírva, „bárki, akinél a link van” olvashatja), és a `drive.google.com/uc?export=view` címet adja.

## 0.5.1 – nincs weboldal: az adatok a játékban és Discordon; új ötletek (F42–F55)

- A weboldal (F28) kikerült: a játékban nincs „Weboldal” gomb, a táblázat-script nem ad HTML-oldalt
  (`?page=` → kulcs nélkül `{ok:false}`). Helyette nyilvános JSON-lekérések a játéknak:
  `?action=pilot&name=` (futások, napi legjobb pályánként, dobogók, csaták, egymás elleni mérlegek),
  `?action=h2h&a=&b=`, `?action=judges`, `?action=layoutversions&track=&name=`. A Versenyek lapon két új
  oszlop: `Csaták` (`[kör, a, b, győztes 1/2, OMT]`) és `Bírók` (`{bíró: [szavazat, egyezett, OMT]}`) –
  a 0.5.1 előtti versenyeknél az első lekéréskor a fájlból töltődnek ki (hívásonként legfeljebb 6).
- `src/history.lua`: a fenti lekérések gyorsítótárral (120 s); `H.record(a, b, ev)` a táblázat és a mostani
  verseny csatáit összeadja, egy csatát egyszer (a verseny azonosítója + kör szerint).
- F42 `src/replay3d.lua`: 3D visszajátszás a futás nyomvonalából (10 Hz: közép, hátsó tengely, szög,
  sebesség), a tandem nyomvonalakból (most már az autó irányával: `hx`, `hz`) és a szellem / TOP 1
  sorozatból; körvonal (`draw3d.carBox`), nyom, felirat a zóna pontjával; lejátszás valós időben.
- F43 / F48 a közvetítésen (`B.voteBanner`, `B.drawNext`, új képernyő: `next`, kódja 5 az élő üzenetben).
- F45 `E.chat`: sorban, 1,5 mp-enként, csak a versenyigazgató gépéről, `ev.chat = false` kikapcsolja.
- F47 `bracket.judgeStats(br)`; F52 `src/layoutdiff.lua` + `src/ui_compare.lua` (+ `draw3d.drawCompare`);
  F53 `telemetry.conditions(car)` a futás fejlécében (`header.conditions`), a futás üzenetében
  (`conditions` szövegként → Futások lap `Körülmények` oszlop).
- F55: a verseny Discord-üzenete élő sorral (`dcLive_`), és ha csak az élő sor változott, az üzenet a
  képe megtartásával szerkesztődik (nincs új QuickChart-kép).
- Javítás: a szerep szerinti bírók (kijelölés nélkül) számítanak az ellenőrzőlistában és a
  szavazás-emlékeztetőben (`E.judgeList`).
- Tesztek: `tests/smoke_051.py` (a 0.5.0 minden részének ellenőrzése), `tests/smoke_051b.py` (a 0.5.1
  újdonságai, angol módban is), `node tests/gs_051.js` (a script 0.5.1 részei).

## 0.5.0 – egy eredmény mindenkinek, az elfogadott ötletek (F01–F41)

- `src/official.lua`: a bíró / néző gépe a követett autó saját mérését a pilóta gépének netsync
  eredményével párosítja (ugyanaz az autó, ±20 s), és mindenhol a hivatalosat mutatja
  (`app.officialView(res)` → `source = own | official | waiting | missing`). A pontok két tizedessel
  (`U.t1` = `%.2f`), levágás nélkül.
- Verseny: `src/checklist.lua` (ellenőrzés a verseny előtt), pályaterv-egyezés
  (`cht.driftjudge.lay.v1`: tartalom-hash + név), kvali-sorrend és hívás a rajthoz
  (`cht.driftjudge.call.v1`, `src/ui_call.lua`), bajnokság (`E.seasonPoints`, a táblázat összesít),
  bírói kamera, levonás-okok, szavazás-emlékeztető, tandem nyomvonalak, visszajátszás (csak telepítve).
- Közvetítés: pontkártya, élő pontszámláló, élő közelség a chase gépéről (`cht.driftjudge.prox.v1`),
  TOP 5 (kicsi és nagy kép).
- Edzés: `src/training.lua` (egyéni csúcs, szellemvonal, zónánkénti statisztika, összevetés a saját
  legjobbal vagy a TOP 1-gyel – `?action=besttrace`), `src/practice.lua` (tandem edzés verseny nélkül),
  teszt jelölése (`test` mező a futás üzenetében), TOP autónként (`?action=top&car=`).
- Táblázat-script: szép pályanevek, új pályacsúcs külön üzenetben, ágrajz-kép (QuickChart graphviz),
  Facebook-kép (`?action=fbimage`, logó: Script Properties `LOGO_URL`, `action=discord&do=logo`),
  verseny-bejelentő, heti összefoglaló (hétfő 8 után az első futás indítja), bajnokság
  (`?action=season`). (Az eredmény-weboldal a 0.5.1-ben kikerült.)
- Angol felület (F41): `src/lang.lua` a ui.* szövegrajzoló függvényeket angol módban becsomagolja, és
  kirajzolás előtt fordít (pontos szöveg → `string.format`-minta → sorok / részek → töredékek → „Címke:
  érték”), gyorsítótárral; magyarul az eredeti függvények futnak. A szótár (`src/lang_en.lua`) a
  `tools/i18n/` fájlokból készül (`build_lang.py`, a `tools/build.py` futtatja): `keys_v050.json` +
  `en_NNN.json` (sorszám szerint), `en_extra.json` (később jött szövegek), `en_fragments.json`. Új
  magyar felirat fordítás nélkül megállítja a buildet; a `tests/smoke_050.py` minden kirajzolt szöveget
  ellenőriz angol módban.

## Pályatervek

`layouts/<pálya kulcsa>/<név>.json` (és opcionálisan `layouts/<pálya kulcsa>/index.json`: a nevek
listája). A pálya kulcsa a pálya mappaneve (layoutnál `pálya__layout`). Pályaterv a telepített app
Pálya fülén a „Másolás” gombbal vihető ki.

## Fejlesztés

- `app/CHT_DriftJudge/` – a forrás (ugyanez fut telepítve és online)
- `python3 tools/build.py` – elkészíti az `online/cht_drift_judge.lua` és a `dist/…zip` fájlt
- `python3 tests/scenarios.py` és `python3 tests/smoke_038.py` … `smoke_052.py` – offline tesztek CSP-csonkkal;
  `node tests/gs_top.js`, `node tests/gs_discord.js`, `node tests/gs_050.js`, `node tests/gs_051.js` – az adattáblázat-script TOP listája, Discord-része, a 0.5.0 és a 0.5.1 részei
  (`pip install lupa`)
