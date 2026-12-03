"""The data of the picture maker in tools/gsheet_collector.gs (0.5.2): the Inter font (the gamingbot's own font: four
drawn instances, glyph outlines + kerning) and the small icons (the bot's crown / medals / trophy / fire and a few
Noto emoji), written between the @@ART-DATA lines of the script. Run again after changing a source here:

    python3 tools/art/build_art_data.py

Needs: fontTools, brotli (the fonts are woff2), uharfbuzz (kerning), Pillow.
Fonts: tools/art/fonts (Inter, SIL OFL 1.1, OFL.txt). Icons: tools/art/icons (PNG, any size: scaled here).
"""
import base64
import io
import json
import os
import re
import sys

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
import uharfbuzz as hb
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
GS = os.path.join(HERE, '..', 'gsheet_collector.gs')
SRC = {'latin': 'inter-latin.woff2', 'ext': 'inter-latin-ext.woff2'}
# key -> (weight, optical size): text sizes (opsz 14) at 600 / 700 / 800, display (≥ 24 px) at 850
INST = {'t6': (600, 14), 't7': (700, 14), 't8': (800, 14), 'd8': (850, 28)}
CHARS = list(range(0x20, 0x7F)) + list(range(0xA0, 0x180)) + [0x2013, 0x2014, 0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E,
        0x2022, 0x2026, 0x2032, 0x2033, 0x2039, 0x203A, 0x20AC, 0x2122, 0x2191, 0x2193, 0x2212]
KERN_CHARS = [chr(c) for c in range(0x21, 0x7F)] + list('áéíóöúüÁÉÍÓÖÚÜ')
UPM = 1000
# icon -> size (px) it is stored at
ICONS = {'crown': 112, 'medal_1': 48, 'medal_2': 48, 'medal_3': 48, 'trophy': 64, 'fire': 64,
         'chart': 56, 'flag': 128, 'car': 56, 'calendar': 56, 'megaphone': 64, 'judge': 56, 'stopwatch': 56, 'swords': 56, 'target': 56}
A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'


def vu(n):   # unsigned varint: 5 data bits a character, bit 5 = more follows
    s = ''
    while True:
        d = n & 31
        n >>= 5
        if n:
            s += A[d | 32]
        else:
            return s + A[d]


def vs(n):
    return vu(n << 1 if n >= 0 else ((-n) << 1) - 1)


def instance(path, wght, opsz):
    st = instantiateVariableFont(TTFont(path), {'wght': wght, 'opsz': opsz}, inplace=False)
    st.flavor = None
    buf = io.BytesIO()
    st.save(buf)
    return TTFont(io.BytesIO(buf.getvalue())), buf.getvalue()


def outline(glyf, name, sc):
    coords, ends, flags = glyf[name].getCoordinates(glyf)
    out, start = [], 0
    for e in ends:
        out.append([[round(coords[i][0] * sc), round(coords[i][1] * sc), 1 if flags[i] & 1 else 0] for i in range(start, e + 1)])
        start = e + 1
    return out


def font_data(key, wght, opsz):
    glyphs, cmap, kern, tnum, metrics = {}, {}, {}, {}, None
    for part, fname in SRC.items():
        font, raw = instance(os.path.join(HERE, 'fonts', fname), wght, opsz)
        sc = UPM / font['head'].unitsPerEm
        if metrics is None:
            metrics = {'asc': round(font['hhea'].ascent * sc), 'desc': round(font['hhea'].descent * sc),
                       'cap': round(font['OS/2'].sCapHeight * sc), 'x': round(font['OS/2'].sxHeight * sc)}
        glyf, hmtx, bc = font['glyf'], font['hmtx'], font.getBestCmap()
        need = []
        for c in CHARS:
            if c in bc and c not in cmap:
                cmap[c] = part + ':' + bc[c]
                need.append(bc[c])
        hbf = hb.Font(hb.Face(raw))
        if part == 'latin':
            for d in '0123456789':   # tabular digits (font-variant-numeric: tabular-nums)
                buf = hb.Buffer(); buf.add_str(d); buf.guess_segment_properties(); hb.shape(hbf, buf, {'tnum': True})
                name = font.getGlyphOrder()[buf.glyph_infos[0].codepoint]
                tnum[d] = part + ':' + name
                need.append(name)
        seen = set()

        def add(gn):
            if gn in seen:
                return
            seen.add(gn)
            if glyf[gn].isComposite():
                for comp in glyf[gn].components:
                    add(comp.glyphName)
        for gn in need:
            add(gn)
        for gn in seen:
            g = glyf[gn]
            adv = round(hmtx[gn][0] * sc)
            if g.isComposite():
                glyphs[part + ':' + gn] = [adv, None, [[part + ':' + c.glyphName, round(c.x * sc), round(c.y * sc)] for c in g.components]]
            else:
                glyphs[part + ':' + gn] = [adv, outline(glyf, gn, sc), None]
        if part == 'latin':
            feats = {'kern': True, 'liga': False, 'calt': False}
            adv = {}
            for ch in KERN_CHARS:
                buf = hb.Buffer(); buf.add_str(ch); buf.guess_segment_properties(); hb.shape(hbf, buf, feats)
                adv[ch] = buf.glyph_positions[0].x_advance
            for a in KERN_CHARS:
                for b in KERN_CHARS:
                    buf = hb.Buffer(); buf.add_str(a + b); buf.guess_segment_properties(); hb.shape(hbf, buf, feats)
                    if len(buf.glyph_positions) == 2:
                        k = round((buf.glyph_positions[0].x_advance - adv[a]) * sc)
                        if abs(k) >= 3:
                            kern[a + b] = k
    names = sorted(glyphs)
    idx = {n: i for i, n in enumerate(names)}
    s = vu(len(names))
    for n in names:
        adv, contours, comps = glyphs[n]
        s += vu(adv)
        if comps is not None:
            s += vu(len(comps) * 2 + 1)
            for gn, dx, dy in comps:
                s += vu(idx[gn]) + vs(dx) + vs(dy)
        else:
            s += vu(len(contours) * 2)
            px = py = 0
            for c in contours:
                s += vu(len(c))
                for x, y, on in c:
                    dx, dy = x - px, y - py
                    zz = dx << 1 if dx >= 0 else ((-dx) << 1) - 1
                    s += vu(zz * 2 + on) + vs(dy)
                    px, py = x, y
    cm = sorted((c, idx[g]) for c, g in cmap.items())
    s += vu(len(cm))
    prev = 0
    for c, g in cm:
        s += vu(c - prev) + vu(g)
        prev = c
    ks = sorted(kern.items())
    s += vu(len(ks))
    for pair, v in ks:
        s += vu(ord(pair[0])) + vu(ord(pair[1])) + vs(v)
    s += ''.join(vu(idx[tnum[d]]) for d in '0123456789')
    s += vu(metrics['asc']) + vs(metrics['desc']) + vu(metrics['cap']) + vu(metrics['x'])
    print(key, len(names), 'glyphs,', len(ks), 'kerning pairs,', len(s), 'characters', file=sys.stderr)
    return s


def icon_data(name, size):
    im = Image.open(os.path.join(HERE, 'icons', name + '.png')).convert('RGBA').resize((size, size), Image.Resampling.LANCZOS)
    q = im.quantize(colors=255, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    buf = io.BytesIO()
    q.save(buf, 'PNG', optimize=True)
    return base64.b64encode(buf.getvalue()).decode('ascii')


def main():
    fonts = {k: font_data(k, w, o) for k, (w, o) in INST.items()}
    icons = {n: icon_data(n, s) for n, s in ICONS.items()}
    block = ('// @@ART-DATA-BEGIN — written by tools/art/build_art_data.py (Inter: SIL OFL 1.1; icons: the gamingbot\'s own and Noto emoji)\n'
             'const ART_FONT_DATA = ' + json.dumps(fonts, separators=(',', ':')) + ';\n'
             'const ART_ICON_DATA = ' + json.dumps(icons, separators=(',', ':')) + ';\n'
             '// @@ART-DATA-END\n')
    src = open(GS, encoding='utf-8').read()
    if '// @@ART-DATA-BEGIN' in src:
        src = re.sub(r'// @@ART-DATA-BEGIN.*?// @@ART-DATA-END\n', lambda m: block, src, flags=re.S)
    else:
        src = src.rstrip('\n') + '\n\n' + block
    open(GS, 'w', encoding='utf-8').write(src)
    print('written:', len(block), 'characters', file=sys.stderr)


if __name__ == '__main__':
    main()
