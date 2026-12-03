# A Discord-képek adatai (0.5.2)

A táblázat scriptje (`tools/gsheet_collector.gs`) maga rajzolja a Discord-képeket, a gamingbot képes boardjainak
stílusában (böngésző nélkül). Ehhez kell a betűtípus és néhány ikon, amit a script végére a
`build_art_data.py` ír (`// @@ART-DATA-BEGIN` … `// @@ART-DATA-END`):

    python3 tools/art/build_art_data.py

- `fonts/`: Inter (a gamingbot betűtípusa), változó woff2, SIL Open Font License 1.1 (`OFL.txt`). Négy példány
  készül belőle: 600 / 700 / 800 (szöveg, opsz 14) és 850 (kijelző, opsz 28), a latin és közép-európai betűkkel,
  a betűköz-párokkal és a táblázatos számjegyekkel.
- `icons/`: `crown`, `medal_1..3`, `trophy`, `fire` – a gamingbot saját ikonjai; a többi Noto Color Emoji
  (`chart`, `flag`, `car`, `calendar`, `megaphone`, `judge`, `stopwatch`, `swords`, `target`).

Kell hozzá: `fontTools`, `brotli`, `uharfbuzz`, `Pillow`.
