"""Untimed greet/v1. Run from the extracted foundation directory."""
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
EXPECTED = (0, b'Hello, Runelle!\n', b'')


def check(command):
    result = subprocess.run(command, capture_output=True, timeout=5,
                            stdin=subprocess.DEVNULL)
    actual = result.returncode, result.stdout, result.stderr
    if actual != EXPECTED:
        raise SystemExit(f'{command} failed: {actual!r}')
    print('PASS', command)


if __name__ == '__main__':
    check(['node', 'cli.js', 'run', 'example.runelle'])
    check(['node', str(HERE / 'greet.js')])
    check([sys.executable, str(HERE / 'greet.py')])
