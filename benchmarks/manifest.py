"""Local verification only. No export operation."""
import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest

REF = '53c852c35d191d53c6b93f9b541a7c2a0b50a2d8'
# DIGESTS
FOUNDATION = {'cli.js': '90bd27bb81ea2364427335e5b07f9a98f8bfeff5c17cba3f297837a1823217c9',
 'example.runelle': '6fe2a3d59ef19fcfcb1b64c662a4637616f49f5aa1736af44ab8ff8594e3d47a',
 'runelle/check.js': 'b3268fae3bdad658ca0074c8f640c6817f334ab677f5a83f0591b4c1204d0d94',
 'runelle/index.js': 'ce88e77669e2c905b1de570801e61bde2d9dcf3b13f7782f9177c234131bb57a'}
PUBLIC = ('workflows/cases.py', 'workflows/greet.py', 'workflows/greet.js', 'workflows/intersect.js', 'workflows/intersect.runelle', 'workflows/intersect.py')
FIXTURES = {'host_gate.py': 'f0096c882d0b3ed2ef930d5d016441ca5421091ec02a5150b476c6e1fcb6c5e9',
 'replay.js': '55f67c6f9ba83b81df347dfdd1201f759325a0b7b9db90760c41349ae13507cd',
 'workflows/cases.py': 'a23dd42de346af6f387ffbfd92c7a532b8710dfc2d5f62ff856dc51163293d2e',
 'workflows/greet.js': 'a05e559deb13fcb34e498fb6836fc7e3aa939a78c4bef409dbbb9bd71e5189f4',
 'workflows/greet.py': '476a7a215a3da33d6ae1f8a52cc0cf0bd6070f73f49affc192b4c451254d01fd',
 'workflows/intersect.js': 'ce86653e0cd15336dc23278fc37a58271254b746d4ced420c4f53bc835a0e665',
 'workflows/intersect.py': '96b65023a5957b265daa9fb2f8330489fb55e7f914c07cd2bce533a6c425f82f',
 'workflows/intersect.runelle': '481536a6d8d2fe36428d531ffc89a5d3f91c1aac91fc30e7bb616c9e4695ab15'}

def checked(source, name, digest):
    path = source / name
    if path.resolve() != source.resolve() / name or path.stat().st_nlink != 1:
        raise ValueError('linked input')
    data = path.read_bytes()
    if name not in FOUNDATION:
        data = data.replace(b'\r\n', b'\n')
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('unverified input ' + name)
    return data


def verify(root):
    for name, digest in (FOUNDATION | FIXTURES).items():
        checked(root, name, digest)


def stage(source, root, git=False):
    for name, digest in (FOUNDATION | FIXTURES).items():
        if git and name in FOUNDATION:
            data = subprocess.check_output(['git', 'show', REF + ':' + name], cwd=source)
        else:
            data = checked(source, name, digest)
        dest = root / name
        dest.parent.mkdir(exist_ok=True)
        with dest.open('xb') as f:
            f.write(data)
    verify(root)


def public_inventory(source, names):
    if sorted(names) != sorted(PUBLIC):
        raise ValueError('unexpected inventory')
    for name in names:
        data = checked(source, name, FIXTURES[name])
        if any(word in data.lower() for word in (b'blood', b'http:', b'https:', b'github', b'receipt')):
            raise ValueError('private reference')
    return tuple(sorted(names))


class Inventory(unittest.TestCase):
    def test_boundary(self):
        src = Path(__file__).resolve().parent
        public_inventory(src, PUBLIC)
        for name in ('blood/main.blood', 'results.json', '.git/config', 'workflows/README.md',
                     'workflows/../blood/main.blood', 'host_gate.py', 'replay.js'):
            with self.assertRaises(ValueError):
                public_inventory(src, [*PUBLIC, name])

    def test_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'runelle').mkdir()
            (root / 'runelle/index.js').write_text('wrong')
            with self.assertRaises(ValueError):
                checked(root, 'runelle/index.js', FOUNDATION['runelle/index.js'])
            if __import__('os').name == 'posix':
                (root / 'workflows').symlink_to(Path(__file__).resolve().parent / 'workflows')
                with self.assertRaises(ValueError):
                    public_inventory(root, PUBLIC)


if __name__ == '__main__':
    unittest.main()
