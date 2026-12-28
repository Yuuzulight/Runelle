"""Frozen intersect/v1 inputs and independently specified expected rows."""
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
cases = [
    (['red,blue', 'blue,x,red,blue', ''], ['ok', 'blue,red,blue', 'rscq']),
    (['é,猫', '猫,e,é', ''], ['ok', '猫,é', 'rscq']),
    (['A', 'a', ''], ['ok', '', 'rscq']),
    (['a', 'a', 'deny'], ['error', 'Denied', '']),
    ([None, 'a', ''], ['error', 'Missing', 'r']),
    (['€' * 11, 'a', ''], ['error', 'Limit', 'r']),
    (['a', 'b' * 33, ''], ['error', 'Limit', 'rs']),
    (['a', 'a,a,a,a', ''], ['error', 'Limit', 'rsc']),
    (['x' * 27, 'x' * 27, ''], ['error', 'Limit', 'rsc']),
    (['x' * 26, 'x' * 26 + ',z', ''], ['ok', 'x' * 26, 'rscq']),
    (['a', 'a', 'throw'], ['error', 'Engine', 'rsc']),
    (['a', 'a', 'bad-cue'], ['error', 'Protocol', 'rscq']),
    (['é' * 16, 'z', ''], ['ok', '', 'rscq']),
]


def check(preflight, restrict):
    batch = cases + list(reversed(cases))
    payload = json.dumps([row for row, _ in batch]).encode()
    expected = ''.join(json.dumps(out, ensure_ascii=False, separators=(',', ':')) + '\n'
                       for _, out in batch).encode()
    for cmd in [['node', HERE / 'intersect.js', 'runtime'],
                ['node', HERE / 'intersect.js', 'script'],
                [sys.executable, HERE / 'intersect.py']]:
        preflight()
        child = subprocess.run(cmd, input=payload, capture_output=True, timeout=5,
                               preexec_fn=restrict)
        if (child.returncode, child.stdout, child.stderr) != (0, expected, b''):
            raise RuntimeError((cmd, child.returncode, child.stdout, child.stderr))
        print('PASS', cmd, len(batch))


if __name__ == '__main__':
    raise SystemExit('Run linux_guard.py correctness from staged scratch')
