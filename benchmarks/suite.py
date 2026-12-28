"""Issue 2, exploratory protocol v1. Python stdlib only."""
import hashlib
import os
import platform
import shutil
import subprocess as sp
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CASES = {
    'fresh-check': (['cli.js', 'check', 'example.runelle'], b'OK\n'),
    'interpreter-cli': (['cli.js', 'run', 'example.runelle'], b'Hello, Runelle!\n'),
}


from host_gate import guard, exclusive
from manifest import stage, verify


def main(mode):
    if mode != 'test':
        raise SystemExit('measurement held pending separate clearance')
    if sys.platform != 'win32' or platform.python_version() != '3.14.5':
        raise SystemExit('Windows only')
    if os.getenv('NODE_OPTIONS') or os.getenv('NODE_PATH'):
        raise SystemExit('unset Node overrides')
    node = shutil.which('node')
    if not node or hashlib.sha256(Path(node).read_bytes()).hexdigest() != (
            'dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f'):
        raise SystemExit('requires pinned Node 22.23.4')
    with exclusive(), tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        stage(HERE, root, git=True)
        for args, expected in [(['replay.js'], b'PASS\n'), *CASES.values()]:
            verify(root)
            guard()
            child = sp.run([node, *args], cwd=root, capture_output=True, timeout=5)
            if (child.returncode, child.stdout, child.stderr) != (0, expected, b''):
                raise RuntimeError('Windows oracle rejected')
            print('PASS')


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except (Exception, KeyboardInterrupt):
        raise SystemExit('Windows check failed') from None
