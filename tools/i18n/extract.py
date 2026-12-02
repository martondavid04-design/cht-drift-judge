"""Collects the Hungarian display strings of the program (src/*.lua + CHT_DriftJudge.lua) for the English
interface (0.5.0, F41). Output: tools/i18n/keys.json – { "exact": [...], "templates": [...], "fragments": [...] }.
  exact      a literal shown as it is (the part before '##' of an ImGui label)
  templates  a string.format template (with %d / %s / %.1f …) – becomes a pattern
  fragments  a literal joined with `..` to something else – replaced inside longer texts
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
APP = os.path.join(ROOT, 'app', 'CHT_DriftJudge')
HU = re.compile('[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]')
# ASCII words that are Hungarian UI text (no accented letter)
ASCII_HU = re.compile(r'\b(Pont|pont|Hely|Kamera|Teszt|teszt|Igen|Nem|Bezar|bezar|Kesz|Csata|csata|Tabla|Kvali|kvali|Most|most|Vege|vege|Ma|nap|Napl|Elrendez|Futas|futas|Zona|zona|Palya|palya|Kezdes|Nincs|nincs|van|VAN|NINCS|Jobb|Bal|Mind|mind|Utolso|Legjobb|legjobb|Hiba|hiba|kerek|Korr|Fal|Tul|Line|Angle|Stilus|Lead|Chase|vonal|vonalak|kontakt|kapu|Kapu|fal|mentve|alap|Alap|tempo|perc|mp|kerek|ablak|Ablak|szerver|Szerver|verseny|Verseny|nap|Napi|kor|Kor|bal|jobb|fel|Fel|Le|le|Ki|Be|KI|BE|Igen|Nem|vagy|es|ha|nem|van|nincs|Alapra|Automatikus|Elfelejt|Elrejtve|Feljebb|Lejjebb|Folyamatos|modulok|Kapuk|Kezdete|Kuplung|Mappa|Mindig|Soha|Sorrend|Szavazatod|nagyban|Weboldal|amit|mutat)\b')
SKIP_FILES = {'fn.lua', 'lang.lua', 'lang_en.lua'}

def lua_strings(src):
    """Yields (literal, start, end, line) for '...' and "..." literals outside comments."""
    i, n, line = 0, len(src), 1
    while i < n:
        c = src[i]
        if c == '\n':
            line += 1; i += 1; continue
        if src.startswith('--', i):
            if src.startswith('--[[', i):
                j = src.find(']]', i)
                line += src.count('\n', i, j); i = j + 2 if j >= 0 else n; continue
            j = src.find('\n', i)
            i = n if j < 0 else j
            continue
        if src.startswith('[[', i):
            j = src.find(']]', i)
            line += src.count('\n', i, j); i = j + 2 if j >= 0 else n; continue
        if c in '\'"':
            q = c; j = i + 1; buf = []
            while j < n and src[j] != q:
                if src[j] == '\\' and j + 1 < n:
                    esc = src[j + 1]
                    buf.append({'n': '\n', 't': '\t', '\\': '\\', "'": "'", '"': '"'}.get(esc, '\\' + esc)); j += 2; continue
                if src[j] == '\n': break
                buf.append(src[j]); j += 1
            yield ''.join(buf), i, j + 1, line
            i = j + 1; continue
        i += 1

def visible(s):
    k = s.find('##')
    return s[:k] if k >= 0 else s

FMT = re.compile(r'%[-+ #0]*\d*(?:\.\d+)?[dsfgxXq]')

def collect():
    exact, templates, fragments = {}, {}, {}
    files = sorted(f for f in os.listdir(os.path.join(APP, 'src')) if f.endswith('.lua') and f not in SKIP_FILES)
    paths = [os.path.join(APP, 'src', f) for f in files] + [os.path.join(APP, 'CHT_DriftJudge.lua')]
    for p in paths:
        src = open(p, encoding='utf-8').read()
        name = os.path.basename(p)
        for s, a, b, line in lua_strings(src):
            v = visible(s)
            if not v.strip():
                continue
            if not (HU.search(v) or ASCII_HU.search(v)):
                continue
            before = src[max(0, a - 40):a]
            after = src[b:b + 40]
            # keys, requires, comparisons, patterns: not text
            if re.search(r"(require\(|==\s*$|~=\s*$|\[\s*$|:find\(\s*$|:match\(\s*$|:gsub\(\s*$|textMatches\(\s*$)", before):
                continue
            if re.search(r"\b(keywords|key|id|kind|store|group|tag|effect_key)\s*=\s*$", before):
                continue
            if re.match(r"\s*\]\s*=", after):   # ['x'] = table key
                continue
            where = '%s:%d' % (name, line)
            is_fmt = bool(FMT.search(v)) and re.search(r'format\(\s*$', before) is not None
            joined = re.search(r'\.\.\s*\(*\s*$', before) is not None or re.match(r'\s*\)*\s*\.\.', after) is not None
            if is_fmt:
                templates.setdefault(v, where)
            else:
                exact.setdefault(v, where)
                if joined and len(v.strip()) >= 3:
                    fragments.setdefault(v, where)
    return {'exact': sorted(exact), 'templates': sorted(templates), 'fragments': sorted(fragments),
            'where': {**exact, **templates}}


def main():
    out = collect()
    exact, templates, fragments = out['where'], out['templates'], out['fragments']
    json.dump(out, open(os.path.join(ROOT, 'tools', 'i18n', 'keys.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('exact %d, templates %d, fragments %d' % (len(out['exact']), len(out['templates']), len(out['fragments'])))

if __name__ == '__main__':
    main()
