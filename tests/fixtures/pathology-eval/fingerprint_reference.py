"""Reference for tests/pathology.slide-study.test.ts: the slide pseudonyms and
the data fingerprint of the made-up pathology study in this folder, written
from the rules in src/lib/pathology/eval/ids.ts, src/lib/plan/fingerprint.ts
and src/lib/plan/canonical.ts, with the Python standard library only.

    python3 -I tests/fixtures/pathology-eval/fingerprint_reference.py

prints the dataSha256 the test pins. The content form and canonical JSON come
from tests/fixtures/plan/fingerprint_reference.py (the plan's own reference).
"""
import csv, hashlib, hmac, importlib.util, io
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
spec = importlib.util.spec_from_file_location('plan_ref', ROOT / 'tests/fixtures/plan/fingerprint_reference.py')
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)

SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'


def pseudonym(kind, value):
    """`<kind>-` and the first 16 hex of HMAC-SHA-256(salt, kind NUL value)."""
    mac = hmac.new(SALT.encode('utf-8'), f'{kind}\0{value}'.encode('utf-8'), hashlib.sha256).hexdigest()
    return f'{kind}-{mac[:16]}'


def file_fp(name, role, product, delimiter, fmt):
    raw = (HERE / name).read_bytes()
    content = ref.canon(ref.table_content(raw.decode('utf-8'), delimiter))
    return {
        'role': role,
        'productId': product,
        'format': fmt,
        'size': len(raw),
        'bytesSha256': ref.sha(raw),
        'contentSha256': ref.sha(content.encode('utf-8')),
    }


def main():
    files = [
        file_fp('reference.csv', 'reference', None, ',', 'csv'),
        file_fp('product-a.csv', 'output', 'A', ',', 'csv'),
        file_fp('product-b.tsv', 'output', 'B', '\t', 'tsv'),
        file_fp('slides.csv', 'slide-manifest', None, ',', 'csv'),
    ]
    rows = list(csv.DictReader(io.StringIO((HERE / 'slides.csv').read_text('utf-8'))))
    slides = sorted(
        ({'slideKey': pseudonym('slide', r['slide_id']), 'size': None, 'sha256': r['slide_sha256']} for r in rows),
        key=lambda s: s['slideKey'],
    )
    fp = {'schema': 'tamias.data-fingerprint.v1', 'files': files, 'slides': slides, 'slideBytes': 'manifest-hashes'}
    print('patient P-01:', pseudonym('patient', 'P-01'))
    print('slide SL-0009:', pseudonym('slide', 'SL-0009'))
    print('dataSha256:', ref.sha(ref.canon(fp).encode('utf-8')))


if __name__ == '__main__':
    main()
