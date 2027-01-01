"""Compare wall time for both trusted compilers compiling the same compiler source."""
import argparse
import hashlib
import json
from pathlib import Path
import random
import subprocess
import tempfile
import time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('base', type=Path)
parser.add_argument('new', type=Path)
args = parser.parse_args()
source = Path('bootstrap/linux/x64/stage6/runellec6-selfhost.runelle')
builds = {'base': args.base.resolve(), 'new': args.new.resolve()}
hashes = {}
rows = []
order = [0, 1] * 3
random.Random(402).shuffle(order)
with tempfile.TemporaryDirectory() as d:
    out = Path(d) / 'measure.o'
    for i, flip in enumerate(order):
        for label in list(builds)[::1 - 2 * flip]:
            start = time.perf_counter_ns()
            subprocess.run([builds[label], source, '-o', out], check=True)
            duration = time.perf_counter_ns() - start
            digest = hashlib.sha256(out.read_bytes()).hexdigest()
            if hashes.setdefault(label, digest) != digest:
                raise RuntimeError('inconsistent compiler output')
            rows.append(dict(pair=i, compiler=label, ns=duration))
print(json.dumps(dict(sha=hashes, rows=rows), indent=2))
