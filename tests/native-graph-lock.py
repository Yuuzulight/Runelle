"""Contended cold/warm builds on a private installed graph-core cache."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

if not __debug__:
    raise SystemExit('assertions required')

bin_dir = Path(sys.argv[1]).resolve()
win = os.name == 'nt'
exe = '.exe' if win else ''
linker = shutil.which('link.exe' if win else 'cc')
assert linker and not shutil.which('node')
with tempfile.TemporaryDirectory(prefix='graph lock ') as tmp:
    root = Path(tmp).resolve()
    src = root / 'main.runelle'
    cache = root / 'shared cache'
    app = cache / ('app' + exe)

    def build(directory, ok=True):
        p = subprocess.run([bin_dir / ('runelle2-graph-core' + exe), 'build',
                            '--rc6', bin_dir / ('rc6_3' + exe), '--rt6', bin_dir / 'runtime-stage6-vheap.o',
                            '--cc', linker, '--cache-dir', directory, '--entry', 'app', '--json',
                            '--module', 'app', src], cwd=root, capture_output=True, timeout=140)
        if ok:
            assert p.returncode == 0 and not p.stderr, p
            return json.loads(p.stdout)
        assert p.returncode == 1 and not p.stdout and b'cache' in p.stderr, p

    def snapshot():
        return {p.name: (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).digest())
                for p in cache.iterdir()}

    for expected in (41, 42):
        src.write_bytes(f'program\nfn main() -> i64 {{ return {expected}i64 }}\n'.encode())
        start = threading.Barrier(4, timeout=10)

        def contend(_):
            start.wait()
            return build(cache)

        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(contend, range(4)))
        assert sum(row['compiled'] == ['app'] for row in results) == 1, results
        assert sum(row['skipped'] == ['app'] for row in results) == 3, results
        assert sum(row['relinked'] for row in results) == 1, results
        assert subprocess.run([app], timeout=10).returncode == expected
        before = snapshot()
        assert build(cache)['compiled'] == [] and snapshot() == before

    if win:
        # A pre-existing nonempty file at the lock name must survive.
        d = root / 'occupied'
        d.mkdir()
        lock = d / '.graph.lock'
        lock.write_bytes(b'personal')
        build(d, False)
        assert list(d.iterdir()) == [lock] and lock.read_bytes() == b'personal'
    else:
        app.chmod(0o600)
        recovered = build(cache)
        assert recovered["relinked"] and not recovered["compiled"]
        assert subprocess.run([app], timeout=10).returncode == 42
        d = root / 'actual'
        d.mkdir()
        alias = root / 'alias'
        alias.symlink_to(d, target_is_directory=True)
        build(alias, False)
        assert not list(d.iterdir())
print('serialized 8 contending builds, cold and changed, no-op and lock refusal passed')
