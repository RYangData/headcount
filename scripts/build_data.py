"""Build cities.js from UN World Urbanization Prospects 2018, cross-checked against
the UN Demographic Yearbook 2024.

Every city in WUP 2018 carries a "Statistical Concept" (City Proper / Urban Agglomeration /
Metropolitan area) saying what its figures measure. That concept is the area label the game
shows, so it is carried through as data. Cities whose "City Proper" label is contradicted by
the Demographic Yearbook are dropped rather than relabelled, as are cities whose latest census
or official estimate predates 2005.

Inputs (none are committed; download them into an empty directory first):
  F22   WUP2018-F22-Cities_Over_300K_Annual.xls
  SRC   WUP2018-DataSource-UrbanAgglomeration-and-CapitalCities.xls
        both from https://population.un.org/wup/Download/Files/ (2018 revision, now only on
        web.archive.org: https://web.archive.org/web/2023id_/<that url>/<file>)
  DYB   https://unstats.un.org/unsd/demographic-social/products/dyb/documents/dyb2024/table08.xls

Usage: python -I scripts/build_data.py F22 SRC DYB cities.js      (needs xlrd)
"""
import json
import re
import sys
import unicodedata
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict

import xlrd

YEAR = 2018
MIN_BASIS = 2005  # older than this and the 2018 figure is extrapolation, not measurement
CONCEPT = {'City Proper': 'cp', 'Urban Agglomeration': 'ua', 'Metropolitan area': 'ma'}
LO, HI = 0.75, 1.33  # how far two sources may differ and still describe the same area

# Presentation only: everyday English names for the UN's formal ones.
SHORT = {
    'United States of America': 'United States', 'Russian Federation': 'Russia',
    'Iran (Islamic Republic of)': 'Iran', 'Venezuela (Bolivarian Republic of)': 'Venezuela',
    'Bolivia (Plurinational State of)': 'Bolivia', 'Republic of Korea': 'South Korea',
    "Dem. People's Republic of Korea": 'North Korea', 'Viet Nam': 'Vietnam',
    'Syrian Arab Republic': 'Syria', "Lao People's Democratic Republic": 'Laos',
    'United Republic of Tanzania': 'Tanzania', 'Democratic Republic of the Congo': 'DR Congo',
    'China, Hong Kong SAR': 'Hong Kong, China', 'China, Macao SAR': 'Macao, China',
    'China, Taiwan Province of China': 'Taiwan', 'Republic of Moldova': 'Moldova',
    'Turkey': 'Türkiye', 'TFYR Macedonia': 'North Macedonia', 'Swaziland': 'Eswatini',
    'State of Palestine': 'Palestine', 'Czechia': 'Czechia',
}
# WUP country name -> Demographic Yearbook country name, where normalising is not enough.
DYB_COUNTRY = {
    'turkey': 'turkiye', 'netherlands': 'netherlands kingdom of the',
    'united kingdom': 'united kingdom of great britain and northern ireland',
    'dem peoples republic of korea': 'democratic peoples republic of korea',
    'swaziland': 'eswatini', 'tfyr macedonia': 'north macedonia',
}


def norm(s):
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
    return ' '.join(re.sub(r'[^a-z0-9 ]', ' ', s.replace("'", '')).split())


def aliases(name):
    """'Moskva (Moscow)' -> {moskva moscow, moskva, moscow}; 'New York-Newark' -> {..., new york, newark}."""
    parts = [name] + re.split(r'[()/,]|\s-\s|-', name)
    return {a for a in (norm(p) for p in parts) if len(a) > 2}


def read_wup(f22, src):
    sh = xlrd.open_workbook(f22).sheet_by_name('Data')
    hdr = sh.row_values(16)
    col = {int(v): i for i, v in enumerate(hdr) if isinstance(v, float)}
    ds = xlrd.open_workbook(src).sheet_by_name('Data')
    meta = {int(r[5]): r for r in (ds.row_values(i) for i in range(17, ds.nrows))}
    out = []
    for i in range(17, sh.nrows):
        r = sh.row_values(i)
        m = meta[int(r[3])]
        years = [int(y) for y in re.findall(r'\b(?:19|20)\d\d\b', m[9]) if int(y) <= YEAR]
        out.append(dict(country=r[2].strip(), name=' '.join(r[4].split()), concept=m[10].strip(),
                        note=' '.join(str(m[11]).split()), base=max(years) if years else None,
                        capital=m[7].strip() not in ('Non-Capital', 'Others', 'Economic Capital'),
                        series={y: r[c] * 1000 for y, c in col.items()}))
    return out


def read_dyb(path):
    """SpreadsheetML: name, then (value, footnote) pairs; city proper total is cell 1, agglomeration total cell 9."""
    ss = '{urn:schemas-microsoft-com:office:spreadsheet}'
    date = re.compile(r'^\d{1,2}\s+[IVX]+\s+(\d{4})\*?\s*\(\w+\)')
    by_country, country, year = defaultdict(list), None, None
    for row in ET.parse(path).getroot().iter(ss + 'Row'):
        cells, at = [], 0
        for c in row.findall(ss + 'Cell'):
            at = int(c.get(ss + 'Index')) if c.get(ss + 'Index') else at + 1
            d = c.find(ss + 'Data')
            cells += [''] * (at - 1 - len(cells)) + [''.join(d.itertext()).strip() if d is not None else '']
        if not cells or not cells[0]:
            continue
        name = ' '.join(cells[0].split())
        if name.upper().startswith('FOOTNOTES'):
            break
        if len(cells) >= 10:
            def num(s):
                try:
                    return float(s)
                except ValueError:
                    return None
            by_country[country].append(dict(names=aliases(re.sub(r'\d[\d,]*$', '', name)), year=year,
                                            cp=num(cells[1]), ua=num(cells[9])))
        elif date.match(name):
            year = int(date.match(name).group(1))
        else:
            country = norm(re.sub(r'[\d,]+$', '', name).split(' - ')[0])
    return by_country


def check(city, dyb_rows):
    """'ok' = the Yearbook has the same kind of figure and it agrees; 'bad' = it contradicts
    a City Proper label; None = nothing comparable."""
    verdicts = []
    for d in dyb_rows:
        w = city['series'].get(d['year'])
        if not w:
            continue
        same = d['cp'] if city['concept'] == 'City Proper' else d['ua']
        if same:
            ok = LO <= w / same <= HI
            verdicts.append('ok' if ok else ('bad' if city['concept'] == 'City Proper' else None))
        elif city['concept'] == 'City Proper' and d['ua'] and w > d['ua'] * 1.25:
            verdicts.append('bad')  # a city proper cannot dwarf its own agglomeration
    if 'ok' in verdicts:
        return 'ok'
    return 'bad' if 'bad' in verdicts else None


def main(f22, src, dyb_path, out_path):
    wup, dyb = read_wup(f22, src), read_dyb(dyb_path)
    rows, dropped, tally, unmatched = [], [], Counter(), set()
    for c in wup:
        if c['concept'] not in CONCEPT:
            dropped.append((c, 'no usable concept'))
            continue
        key = norm(c['country'])
        key = DYB_COUNTRY.get(key, key)
        if key not in dyb:
            unmatched.add(c['country'])
        hits = [d for d in dyb.get(key, []) if d['names'] & aliases(c['name'])]
        verdict = check(c, hits)
        tally[(c['concept'], verdict or ('unmatched' if not hits else 'not comparable'))] += 1
        if verdict == 'bad':
            dropped.append((c, 'City Proper label contradicted by Demographic Yearbook 2024'))
            continue
        if not c['base'] or c['base'] < MIN_BASIS:
            dropped.append((c, f"latest underlying data is from {c['base']}"))
            continue
        row = [c['name'], SHORT.get(c['country'], c['country']), CONCEPT[c['concept']],
               round(c['series'][YEAR] / 1000), c['base'], int(c['capital'])]
        if c['note']:
            row.append(c['note'])
        rows.append(row)
    # Two cities one name in one country (Xinyi, Concord): the question could not say which.
    twice = {k for k, n in Counter((r[0], r[1]) for r in rows).items() if n > 1}
    for k in sorted(twice):
        print(f'DROPPED {k[1]} | {k[0]} | ambiguous: more than one city of this name')
    rows = [r for r in rows if (r[0], r[1]) not in twice]
    rows.sort(key=lambda r: (r[1], r[0]))

    meta = dict(
        year=YEAR,
        source='United Nations, Department of Economic and Social Affairs, Population Division (2018). '
               'World Urbanization Prospects: The 2018 Revision.',
        short='UN World Urbanization Prospects 2018',
        licence='CC BY 3.0 IGO',
        fields=['name', 'country', 'area (cp city proper, ua urban agglomeration, ma metro area)',
                'population in thousands, mid-2018', 'latest census or estimate behind the figure',
                '1 if a national capital or seat of government', 'UN note'],
    )
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write('// Generated by scripts/build_data.py. Do not edit by hand.\n')
        f.write('// ' + meta['source'] + ' ' + meta['licence'] + '.\n')
        f.write('window.CITY_DATA = ' + json.dumps(dict(meta=meta, rows=rows), ensure_ascii=False,
                                                    separators=(',', ':')).replace('],[', '],\n[') + ';\n')

    print(f'kept {len(rows)} of {len(wup)}; by area {dict(Counter(r[2] for r in rows))}; '
          f'1M+ {sum(r[3] >= 1000 for r in rows)}; capitals {sum(r[5] for r in rows)}; countries {len(set(r[1] for r in rows))}')
    print('cross-check', sorted(tally.items(), key=str))
    print('countries with no Yearbook match:', sorted(unmatched))
    for c, why in dropped:
        print(f"DROPPED {c['country']} | {c['name']} | {c['concept']} | {round(c['series'][YEAR]):,} | {why}")


if __name__ == '__main__':
    main(*sys.argv[1:5])
