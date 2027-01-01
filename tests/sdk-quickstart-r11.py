"""Maintainer replay on Debian x64. Supply a trusted R11 kit and independent SHA-256.

python3 -I tests/sdk-quickstart-r11.py /path/to/kit.tar.gz EXPECTED_SHA256
Requires local Docker and the installation prerequisites from the guide.
"""
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile

tests = Path(__file__).resolve().parent
guide = (tests.parent / 'docs/SDK_QUICKSTART_R11.md').read_text()
install, consumer = re.findall(r'^```sh\n(.*?)^```$', guide, re.M | re.S)
container = runpy.run_path(str(tests / 'native-container.py'))
native = runpy.run_path(str(tests / 'native-target.py'))


def replay(kit, expected, work):
    if not re.fullmatch('[a-f0-9]{64}', expected):
        raise ValueError('expected a lowercase SHA-256 digest')
    shutil.copyfile(kit, work / 'kit.tar.gz')
    env = dict(PATH='/usr/bin:/bin', HOME=str(work), SDK_SHA256=expected, LC_ALL='C')
    subprocess.run(['/bin/sh', '-eu'], cwd=work, env=env, input=install,
                   text=True, check=True, timeout=480)
    prefix = work / 'runelle-r11'
    files = native['inventory'](prefix)
    tools = work / 'installed.tar.gz'
    digest = native['package'](prefix, tools)
    print('installed', len(files), digest, flush=True)
    with tempfile.TemporaryFile() as raw:
        with tarfile.open(fileobj=raw, mode='w', dereference=True) as tar:
            container['filesystem'](tar, tools)
            alias = tarfile.TarInfo('home/consumer/runelle-r11')
            alias.type = tarfile.SYMTYPE
            alias.linkname = '/tools'
            tar.addfile(alias)
        raw.seek(0)
        image = subprocess.check_output(['docker', 'import', '-'], stdin=raw, text=True).strip()
    try:
        command = ['docker', 'run', '--pull=never', '--rm', '-i', '--network=none',
                   '--read-only', '--user=1000:1000', '--cap-drop=ALL',
                   '--security-opt=no-new-privileges', '--tmpfs=/tmp:exec,nosuid,nodev,mode=1777',
                   '-e', 'HOME=/home/consumer', '-e', 'PATH=/usr/bin:/bin', image, '/bin/sh', '-eu']
        before = """
cd /tmp
for f in * .[!.]* ..?*; do
    if test -e "$f" || test -L "$f"; then exit 1; fi
done
for name in node nodejs npm npx python python3 git runelle2; do
    if command -v "$name"; then exit 1; fi
done
"""
        after = """
test "$(command -v runelle2)" = "$HOME/runelle-r11/bin/runelle2"
test -s demo/src/main.runelle
test -s demo/runelle.toml
"""
        out = subprocess.check_output(command, input=before + consumer + after, text=True, timeout=90)
        print(out, end='')
        if ('ok 1 - demo/src/main.runelle' not in out or '# fail 0' not in out.splitlines()
                or not out.endswith('Hello from hello!\n')):
            raise ValueError('quickstart output mismatch')
    finally:
        subprocess.run(['docker', 'image', 'rm', image], check=True)


if __name__ == '__main__':
    if not __debug__ or len(sys.argv) != 3:
        raise SystemExit(__doc__)
    with tempfile.TemporaryDirectory(prefix='R11 SDK ') as private:
        replay(Path(sys.argv[1]), sys.argv[2], Path(private))
