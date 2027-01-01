"""Linux x64 opt-in test. Only the generated tmpfs contains writable fixture documents."""
import argparse
import hashlib
from pathlib import Path
import runpy
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
FILESYSTEM = runpy.run_path(str(HERE / 'native-container.py'))['filesystem']


def run(archive, digest):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise ValueError('installed archive digest mismatch')
    with tempfile.TemporaryDirectory() as build, tempfile.TemporaryFile() as raw:
        client = Path(build) / 'rename-test'
        subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-O2',
                        HERE / 'native-rename-transaction.cpp', '-o', client], check=True, timeout=120)
        with tarfile.open(fileobj=raw, mode='w', dereference=True) as tar:
            FILESYSTEM(tar, archive)
            tar.add(client, arcname='rename-test', recursive=False)
        raw.seek(0)
        image = subprocess.check_output(['docker', 'import', '-'], stdin=raw, text=True).strip()
    try:
        subprocess.run(['docker', 'run', '--rm', '--pull=never', '--network=none', '--read-only',
                        '--user=1000:1000', '--cap-drop=ALL', '--security-opt=no-new-privileges',
                        '--tmpfs=/tmp:noexec,nosuid,nodev,mode=1777,size=16m', '--pids-limit=16',
                        '-e', 'PATH=', image, '/rename-test', '--disposable-workspace'],
                       check=True, timeout=60)
    finally:
        subprocess.run(['docker', 'image', 'rm', image], check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--installed-archive', type=Path, required=True)
    parser.add_argument('--sha256', required=True)
    args = parser.parse_args()
    run(args.installed_archive, args.sha256)
