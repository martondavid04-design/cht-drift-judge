# A Discord-képek adatai (0.5.2)

A táblázat scriptje (`tools/gsheet_collector.gs`) maga rajzolja a Discord-képeket, Assetto Corsa kinézettel
(böngésző nélkül). Ehhez kellenek a betűk és az ikonok, amit a script végére a `build_art_data.py` ír
(`// @@ART-DATA-BEGIN` … `// @@ART-DATA-END`):

    python3 tools/art/build_art_data.py

- `fonts/`: Barlow (Jeremy Tribby, SIL Open Font License 1.1, `OFL.txt`; a @fontsource csomagokból): Barlow
  Condensed 600 / 700 / 800 dőlt (címek, nevek, számok) és Barlow Semi Condensed 500 / 600 (kis szöveg), mindegyik
  a latin és a közép-európai betűkkel (Ő, Ű), a betűköz-párokkal és a táblázatos számjegyekkel.
- `icons.json`: Material Design Icons (Pictogrammers, Apache 2.0, `icons_LICENSE.txt`; az @mdi/js csomagból) – a 24 × 24-es
  ikonok SVG-útja; a script egy „ikon-betűkészletként” kapja meg, így bármilyen színnel rajzolható.

Kell hozzá: `fontTools`, `brotli`, `uharfbuzz`.
