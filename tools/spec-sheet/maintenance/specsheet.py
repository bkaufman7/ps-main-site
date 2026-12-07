"""Spec sheet maintenance (used by the monthly re-check).

Run from anywhere:  python3 tools/spec-sheet/maintenance/specsheet.py <command> ...

  pages [Platform,...]   Social rows grouped by Source URL (what to open), with current values.
  snapshot DIR           Copy the data CSVs to DIR (take one before checking).
  apply BATCH.json       Record a batch of checks in verification-log.json and update the social CSV.
  diff BEFORE_DIR        Markdown report: every cell that changed, rows added/removed, rows needing confirmation.

Batch format (keys are "Platform|Spec"):
  {"Instagram|Feed Image Ad": {"date": "2027-01-01", "status": "same"},
   "TikTok|Spark Ad": {"date": "2027-01-01", "status": "changed", "set": {"Duration": "Up to 15 min"}},
   "X (Twitter)|Website Card Image": {"date": "2027-01-01", "status": "needs_confirmation",
        "missing": ["Max file size: 5MB is no longer stated on the page"]}}
status: same | changed (set = new values) | needs_confirmation (info removed or page gone; values are kept).
"""
import csv, json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.normpath(os.path.join(HERE, '..', 'data'))
SOCIAL = os.path.join(DATA, 'social-and-ad-platforms.csv')
LOG = os.path.join(DATA, 'verification-log.json')
FILES = ['social-and-ad-platforms.csv', 'streaming-video.csv', 'iab-publisher-specs.csv', 'horizon-internal-specs.csv']
KEYS = {'social-and-ad-platforms.csv': 2, 'streaming-video.csv': 1, 'iab-publisher-specs.csv': 4, 'horizon-internal-specs.csv': 5}


def read(p):
    with open(p, encoding='utf-8-sig', newline='') as f:
        return list(csv.reader(f))


def write(p, rows):
    with open(p, 'w', encoding='utf-8', newline='') as f:
        csv.writer(f, lineterminator='\r\n').writerows(rows)


def pages(plats=None):
    rows = read(SOCIAL); H = {h: i for i, h in enumerate(rows[0])}
    groups = {}
    for r in rows[1:]:
        if plats and r[0] not in plats: continue
        groups.setdefault(r[H['Source URL']], []).append(r)
    for url, lst in groups.items():
        print('##', url)
        for r in lst:
            print(f"- {r[0]}|{r[1]} | verified {r[H['Verified on platform page']]} {r[H['Last checked']]} | dims {r[H['Dimensions']]} | ratio {r[H['Aspect ratio']]} | types {r[H['File types']]} | max {r[H['Max file size']]} | dur {r[H['Duration']]} | other {r[H['Other limits']]} | notes {r[H['Notes']]}")


def apply(batch_path):
    batch = json.load(open(batch_path, encoding='utf-8'))
    log = json.load(open(LOG, encoding='utf-8'))
    rows = read(SOCIAL); H = {h: i for i, h in enumerate(rows[0])}
    byk = {r[0] + '|' + r[1]: r for r in rows[1:]}
    bad = [k for k in batch if k not in byk]
    if bad: sys.exit('Unknown keys: ' + ', '.join(bad))
    for k, c in batch.items():
        r, st, date = byk[k], c.get('status', 'same'), c['date']
        entry = log['checks'].setdefault(k, {'date': date, 'set': {}})
        entry['date'] = date
        if st == 'changed':
            for f, v in c.get('set', {}).items():
                if f not in H: sys.exit(f'Unknown column {f} for {k}')
                r[H[f]] = v; entry['set'][f] = v
        r[H['Last checked']] = date
        if st == 'needs_confirmation':
            note = 'Needs confirmation (' + date + '): ' + '; '.join(c.get('missing', [])) + ' Confirm with the platform before relying on this row.'
            r[H['Verified on platform page']] = 'Needs confirmation'; r[H['Notes']] = note
            entry['status'] = 'needs_confirmation'; entry['set']['Notes'] = note
        else:
            r[H['Verified on platform page']] = 'Yes'; entry.pop('status', None)
    json.dump(log, open(LOG, 'w', encoding='utf-8'), indent=1, ensure_ascii=False)
    write(SOCIAL, rows)
    print('applied', len(batch), '| verified', sum(1 for r in rows[1:] if r[H['Verified on platform page']] == 'Yes'),
          '| needs confirmation', sum(1 for r in rows[1:] if r[H['Verified on platform page']] == 'Needs confirmation'), 'of', len(rows) - 1)


def diff(before):
    out = []
    for fn in FILES:
        a_p, b_p = os.path.join(before, fn), os.path.join(DATA, fn)
        if not os.path.exists(a_p) or not os.path.exists(b_p): continue
        A, B = read(a_p), read(b_p); n = KEYS[fn]
        if fn == 'streaming-video.csv':  # rows are specs, columns are publishers
            key = lambda r: r[0]
        else:
            key = lambda r: ' / '.join(r[:n])
        ha, hb = A[0], B[0]
        da, db = {key(r): r for r in A[1:]}, {key(r): r for r in B[1:]}
        ch, rm, ad = [], [k for k in da if k not in db], [k for k in db if k not in da]
        for k in db:
            if k not in da: continue
            ra, rb = dict(zip(ha, da[k])), dict(zip(hb, db[k]))
            for col in hb:
                if col in ('Last checked',): continue
                if ra.get(col, '') != rb.get(col, ''):
                    ch.append((k, col, ra.get(col, ''), rb.get(col, '')))
        if not (ch or rm or ad): continue
        out.append(f'### {fn}')
        if ch:
            cell = lambda v: (v or '(blank)').replace('|', '/')
            out.append('\n'.join(['| Row | Field | Before | After |', '|---|---|---|---|'] + [f'| {cell(k)} | {c} | {cell(o)} | {cell(nv)} |' for k, c, o, nv in ch]))
        if rm: out.append('**Rows removed:** ' + '; '.join(rm))
        if ad: out.append('**Rows added:** ' + '; '.join(ad))
    rows = read(SOCIAL); H = {h: i for i, h in enumerate(rows[0])}
    nc = [r for r in rows[1:] if r[H['Verified on platform page']] == 'Needs confirmation']
    if nc:
        out.append('### Needs your confirmation')
        out.append('\n'.join(f'- **{r[0]} / {r[1]}**: {r[H["Notes"]]} ({r[H["Source URL"]]})' for r in nc))
    print('\n\n'.join(out) if out else 'No changes.')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'pages': pages(set(sys.argv[2].split(',')) if len(sys.argv) > 2 else None)
    elif cmd == 'snapshot':
        os.makedirs(sys.argv[2], exist_ok=True)
        for fn in FILES:
            if os.path.exists(os.path.join(DATA, fn)): shutil.copy(os.path.join(DATA, fn), sys.argv[2])
        print('snapshot saved to', sys.argv[2])
    elif cmd == 'apply': apply(sys.argv[2])
    elif cmd == 'diff': diff(sys.argv[2])
    else: print(__doc__)
