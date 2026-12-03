"""The data of the picture maker in tools/gsheet_collector.gs (0.5.2): the Barlow fonts (Barlow Condensed for titles,
names and numbers, Barlow Semi Condensed for the small text: glyph outlines + kerning + tabular digits) and the icons
(Material Design Icons, vector outlines drawn in any colour), written between the @@ART-DATA lines of the script.
Run again after changing a source here:

    python3 tools/art/build_art_data.py

Needs: fontTools, brotli (the fonts are woff2), uharfbuzz (kerning, tabular digits).
Fonts: tools/art/fonts (Barlow, SIL OFL 1.1, OFL.txt; from the @fontsource packages: one woff2 for the Latin letters and
one for the Central European ones). Icons: tools/art/icons.json (Material Design Icons by Pictogrammers, Apache 2.0,
icons_LICENSE.txt; the SVG path of a 24 x 24 icon).
"""
import io
import json
import os
import re
import sys

from fontTools.ttLib import TTFont
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.svgLib.path import parse_path
import uharfbuzz as hb

HERE = os.path.dirname(os.path.abspath(__file__))
GS = os.path.join(HERE, '..', 'gsheet_collector.gs')
# key -> font file (fonts/<name>-latin-<style>.woff2 and fonts/<name>-latin-ext-<style>.woff2)
INST = {
    'c6': ('barlow-condensed', '600-normal'),    # condensed semibold: small labels, numbers in tables
    'c7': ('barlow-condensed', '700-normal'),    # condensed bold: names, numbers
    'c8i': ('barlow-condensed', '800-italic'),   # condensed extrabold italic: titles, tabs, big numbers
    'b5': ('barlow-semi-condensed', '500-normal'),   # body text
    'b6': ('barlow-semi-condensed', '600-normal'),   # body text, stronger
}
CHARS = list(range(0x20, 0x7F)) + list(range(0xA0, 0x180)) + [0x2013, 0x2014, 0x2018, 0x2019, 0x201A, 0x201C, 0x201D, 0x201E,
        0x2022, 0x2026, 0x2032, 0x2033, 0x2039, 0x203A, 0x20AC, 0x2122, 0x2212]
KERN_CHARS = [chr(c) for c in range(0x21, 0x7F)] + list('áéíóöőúüűÁÉÍÓÖŐÚÜŰ')
UPM = 1000
ICON_BASE = 0xE000   # the icons are "letters" of the icon font from here on, in the order of icons.json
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


def plain(path):
    f = TTFont(path)
    f.flavor = None
    buf = io.BytesIO()
    f.save(buf)
    raw = buf.getvalue()
    return TTFont(io.BytesIO(raw)), raw


def outline(coords, ends, flags, sc):
    out, start = [], 0
    for e in ends:
        out.append([[round(coords[i][0] * sc), round(coords[i][1] * sc), 1 if flags[i] & 1 else 0] for i in range(start, e + 1)])
        start = e + 1
    return out


def encode(key, glyphs, cmap, kern, tnum, metrics):
    """glyphs: name -> [advance, contours | None, components | None]; cmap: code -> name; tnum: digit -> name"""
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


def font_data(key, family, style):
    glyphs, cmap, kern, tnum, metrics = {}, {}, {}, {}, None
    for part in ('latin', 'ext'):
        fname = family + ('-latin-' if part == 'latin' else '-latin-ext-') + style + '.woff2'
        font, raw = plain(os.path.join(HERE, 'fonts', fname))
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
                coords, ends, flags = g.getCoordinates(glyf)
                glyphs[part + ':' + gn] = [adv, outline(coords, ends, flags, sc), None]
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
    return encode(key, glyphs, cmap, kern, tnum, metrics)


def icon_data():
    """the icons as an "icon font": 24 x 24 SVG paths -> 1000 units, y up, quadratic outlines (as TrueType)"""
    icons = json.load(open(os.path.join(HERE, 'icons.json'), encoding='utf-8'))
    glyphs, cmap, names = {}, {}, {}
    for i, (name, it) in enumerate(icons.items()):
        pen = TTGlyphPen(None)
        k = UPM / 24
        parse_path(it['d'], TransformPen(Cu2QuPen(pen, 1.0), (k, 0, 0, -k, 0, UPM)))
        g = pen.glyph()
        glyphs['i:' + name] = [UPM, outline(list(g.coordinates), list(g.endPtsOfContours), list(g.flags), 1), None]
        cmap[ICON_BASE + i] = 'i:' + name
        names[name] = ICON_BASE + i
    glyphs['i:.empty'] = [UPM, [], None]
    tnum = {d: 'i:.empty' for d in '0123456789'}
    return encode('ic', glyphs, cmap, {}, tnum, {'asc': UPM, 'desc': 0, 'cap': UPM, 'x': UPM // 2}), names


def main():
    fonts = {k: font_data(k, fam, style) for k, (fam, style) in INST.items()}
    fonts['ic'], names = icon_data()
    block = ('// @@ART-DATA-BEGIN — written by tools/art/build_art_data.py (Barlow: SIL OFL 1.1; icons: Material Design Icons, '
             'Pictogrammers, Apache 2.0)\n'
             'const ART_FONT_DATA = ' + json.dumps(fonts, separators=(',', ':')) + ';\n'
             'const ART_ICON_CODES = ' + json.dumps(names, separators=(',', ':')) + ';\n'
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
