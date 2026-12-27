"""Reference for tests/plan-fingerprint.test.ts: the TAMIAS content form and
data fingerprint, written from the rules in src/lib/plan/fingerprint.ts and
src/lib/plan/canonical.ts with the Python standard library only.

    python3 -I tests/fixtures/plan/fingerprint_reference.py

prints the hashes the test pins.
"""
import csv, hashlib, io, json, re, sys, unicodedata
from decimal import Decimal
from pathlib import Path

NUMBER = re.compile(r'^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$')


def js_num(x):
    """ECMAScript Number::toString (shortest round trip), which JSON.stringify uses."""
    if x == 0:
        return '0'
    if isinstance(x, int):
        return str(x)
    sign = '-' if x < 0 else ''
    t = Decimal(repr(abs(x))).as_tuple()
    digits = ''.join(map(str, t.digits)).rstrip('0') or '0'
    exp = t.exponent + (len(t.digits) - len(digits))
    k = len(digits)
    n = exp + k
    if k <= n <= 21:
        s = digits + '0' * (n - k)
    elif 0 < n <= 21:
        s = digits[:n] + '.' + digits[n:]
    elif -6 < n <= 0:
        s = '0.' + '0' * (-n) + digits
    else:
        e = n - 1
        s = digits[0] + ('.' + digits[1:] if k > 1 else '') + 'e' + ('+' if e > 0 else '-') + str(abs(e))
    return sign + s


def canon(v):
    """canonicalV2: NFC strings and keys, keys by code point, no whitespace."""
    if v is None:
        return 'null'
    if v is True:
        return 'true'
    if v is False:
        return 'false'
    if isinstance(v, (int, float)):
        return js_num(v)
    if isinstance(v, str):
        return json.dumps(unicodedata.normalize('NFC', v), ensure_ascii=False)
    if isinstance(v, list):
        return '[' + ','.join(canon(x) for x in v) + ']'
    items = {unicodedata.normalize('NFC', k): x for k, x in v.items()}
    return '{' + ','.join(json.dumps(k, ensure_ascii=False) + ':' + canon(items[k]) for k in sorted(items)) + '}'


def cell(raw):
    s = unicodedata.normalize('NFC', raw.strip())
    if s == '':
        return None
    if NUMBER.match(s):
        if not re.search(r'[.eE]', s):
            n = int(s)
            if abs(n) <= 2**53 - 1:
                return n
        else:
            f = float(s)
            if f != float('inf') and f != float('-inf'):
                return 0 if f == 0 else f
    return s


def table_content(text, delimiter=','):
    if text.startswith('\ufeff'):
        text = text[1:]
    rows = [r for r in csv.reader(io.StringIO(text, newline=''), delimiter=delimiter) if any(c.strip() for c in r)]
    header = [unicodedata.normalize('NFC', h.strip()) for h in rows[0]]
    out = []
    for r in rows[1:]:
        r = r + [''] * (len(header) - len(r))
        out.append({h: cell(r[i]) for i, h in enumerate(header)})
    out.sort(key=canon)
    return {'columns': sorted(header), 'rows': out}


def sha(b):
    return hashlib.sha256(b).hexdigest()


def main():
    root = Path(__file__).resolve().parents[3]
    files = {
        'classification': root / 'examples/results/classification-results.csv',
        'tricky': root / 'tests/fixtures/plan/tricky.csv',
    }
    out = {}
    for name, p in files.items():
        raw = p.read_bytes()
        out[name] = {'bytes': sha(raw), 'content': sha(canon(table_content(raw.decode('utf-8'))).encode('utf-8')), 'size': len(raw)}
    c, t = out['classification'], out['tricky']
    fp = {
        'schema': 'tamias.data-fingerprint.v1',
        'files': [
            {'role': 'cases', 'productId': None, 'format': 'csv', 'size': t['size'], 'bytesSha256': t['bytes'], 'contentSha256': t['content']},
            {'role': 'output', 'productId': 'A', 'format': 'csv', 'size': c['size'], 'bytesSha256': c['bytes'], 'contentSha256': c['content']},
        ],
        'slides': None,
        'slideBytes': 'none',
    }
    # Same order rule as buildDataFingerprint: by role (cases, reference, output, slide-manifest).
    fp['files'].insert(1, {'role': 'reference', 'productId': None, 'format': 'csv', 'size': c['size'], 'bytesSha256': c['bytes'], 'contentSha256': c['content']})
    out['dataSha256'] = sha(canon(fp).encode('utf-8'))
    out['numbers'] = [js_num(x) for x in [0.1, 1e-7, 2500.0, 1e21, 1.5e-6, 123.456, -0.001]]
    json.dump(out, sys.stdout, indent=2)
    print()


if __name__ == '__main__':
    main()
