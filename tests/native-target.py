"""Consumer gate for one authenticated, target-linked Stage-6 release bundle."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

TESTS = Path(__file__).resolve().parent
WIN = os.name == 'nt'
EXE = '.exe' if WIN else ''


def inventory(prefix):
    sums = (prefix / 'SHA256SUMS').read_bytes()
    files = {}
    for line in sums.decode().splitlines():
        digest, name = line.split('  ', 1)
        assert name not in files and hashlib.sha256((prefix / name).read_bytes()).hexdigest() == digest, name
        files[name] = digest
    assert set(files) == {p.relative_to(prefix).as_posix() for p in prefix.rglob('*')
                          if p.is_file() and p.name != 'SHA256SUMS'}
    return files


def package(prefix, path):
    # Fixed regular-file tar metadata. Do not depend on umask, uid, timezone or path.
    with path.open('xb') as output, gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as gz:
        with tarfile.open(mode='w|', fileobj=gz, format=tarfile.USTAR_FORMAT) as tar:
            for src in sorted(prefix.rglob('*'), key=lambda p: p.relative_to(prefix).as_posix()):
                if src.is_dir():
                    continue
                info = tarfile.TarInfo(src.relative_to(prefix).as_posix())
                if info.name.startswith('bin/') and src.suffix not in ('.o', '.target'):
                    info.mode = 0o755
                data = src.read_bytes()
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def exercise(kit, work, cores, output, tls):
    manifest = json.loads((kit / 'MANIFEST.json').read_bytes())
    env = {k: os.environ[k] for k in ('SystemRoot', 'OS', 'TEMP', 'TMP', 'LIB', 'INCLUDE',
                                     'PATHEXT', 'LIBPATH', 'VCToolsInstallDir', 'SDKROOT', 'DEVELOPER_DIR') if k in os.environ}
    env.update(TMPDIR=str(work), LC_ALL='C')
    if WIN:
        # Use an x64 MSVC developer environment. Keep tool and OS directories only.
        dirs = [Path(shutil.which(name)).parent for name in ('cl.exe', 'link.exe', 'rc.exe', 'mt.exe')]
        dirs.append(Path(env['SystemRoot']) / 'System32')
        env['PATH'] = os.pathsep.join(map(str, dirs))
    elif sys.platform == 'darwin':
        env['PATH'] = '/usr/bin:/bin'
    else:
        tools = work / 'toolchain'
        tools.mkdir()
        for name in ('cc', 'c++', 'as', 'ld', 'false', 'xcrun', 'dsymutil', 'codesign'):
            src = shutil.which(name)
            if src:
                (tools / name).symlink_to(src)
        env['PATH'] = str(tools)

    def run(*args, status=0, timeout=60):
        for name in ('node', 'nodejs', 'npm', 'npx'):
            assert not shutil.which(name, path=env['PATH']), name
        p = subprocess.run(args, capture_output=True, cwd=work, env=env, timeout=timeout)
        assert p.returncode == status, (args, p.returncode, p.stdout[-1500:], p.stderr[-1500:])
        return p.stdout.replace(b'\r\n', b'\n')

    script = kit / 'tools/stage6/install-native.py'
    cmd = [sys.executable, '-I', script] + (['--with-cores'] if cores else [])
    first = work / 'initial install'
    second = work / 'second'
    print(run(*cmd, first, timeout=480).decode(errors='replace'), flush=True)
    run(*cmd, first, status=2)
    run(*cmd, second, timeout=480)
    # Require exact bytes for the object shipped to downstream linkers too.
    runtime = 'bin/runtime-stage6-vheap.o'
    a, b = (first / runtime).read_bytes(), (second / runtime).read_bytes()
    if a != b:
        offsets = [i for i, pair in enumerate(zip(a, b)) if pair[0] != pair[1]]
        raise AssertionError((runtime, len(a), len(b), len(offsets), offsets[:16]))
    if WIN:
        assert a[:2] == b'\x64\x86'
    print('identical runtime objects', len(a), hashlib.sha256(a).hexdigest(), flush=True)
    files = inventory(first)
    other = inventory(second)
    assert files == other, sorted(k for k in files if files[k] != other.get(k))
    archive = work / 'tools.tar.gz'
    checksum = package(first, archive)
    assert checksum == package(second, work / 'again.tar.gz')
    assert archive.read_bytes() == (work / 'again.tar.gz').read_bytes()
    print('identical installed archives', len(files), checksum, flush=True)
    shutil.rmtree(first)
    shutil.rmtree(second)
    stage = work / 'relocated tools'
    # Only unpack the just-generated regular files from our two verified installs.
    with tarfile.open(archive) as tar:
        for entry in tar:
            assert entry.isfile() and (entry.name in files or entry.name == 'SHA256SUMS')
            dest = stage / entry.name
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open('xb') as stream:
                shutil.copyfileobj(tar.extractfile(entry), stream)
            dest.chmod(entry.mode)
    assert inventory(stage) == files
    binaries = stage / 'bin'
    env['PATH'] = str(binaries) + os.pathsep + env['PATH']

    def tool(name):
        return binaries / ('runelle2' + name + EXE)

    cli = tool('')
    for name in ('', '-pkg', '-fmt', '-test', '-inspect', '-eval', '-doc'):
        assert b'2.0.0-stage6' in run(tool(name), '--version')
    src = 'demo app/src/main.runelle'
    run(cli, 'pkg', 'init', 'demo app', 'hello')
    run(cli, 'pkg', 'lock', 'demo app', src, 'demo app/runelle.toml')
    run(cli, 'pkg', 'verify', 'demo app')
    run(cli, 'check', src)
    if manifest['target'] != 'linux-x64':
        run(cli, 'build', src, '--emit-cdylib', 'unsupported.so', status=1)
        assert not (work / 'unsupported.so').exists()
        assert not (work / 'unsupported.h').exists()
    assert run(cli, 'run', src) == b'Hello from hello!\n'
    assert b'ok 1' in run(cli, 'test', src)
    assert run(cli, 'eval', '-e', '6 * 7') == b'42\n'
    math = stage / 'stdlib/stage6/math.runelle'
    assert b'# Module `s6_math`' in run(cli, 'doc', math)
    run(cli, 'build', math, '--lib', '--emit-rmi', 'math.rmi', '-o', 'math.o')
    assert b'format: rmi1' in run(cli, 'inspect', 'math.rmi')
    clean = work / 'formatted.runelle'
    clean.write_bytes(run(cli, 'fmt', src))
    run(cli, 'fmt', '--check', clean)
    run(cli, 'check', clean)
    run(cli, 'migrate', '--dry-run', src)
    project = work / 'demo app'
    dep = project / 'base.runelle'
    app = project / 'app.runelle'
    dep.write_bytes(b'module base\nexport fn answer() -> i64 { return 42i64 }\n')
    app.write_bytes(b'program\nimport base\nfn main() -> i64 { return answer() }\n')
    graph = {'entry': 'app', 'out': 'build/my app' + EXE,
             'modules': {'app': {'src': app.name, 'deps': ['base']}, 'base': {'src': dep.name}}}
    (project / 'runelle2.json').write_text(json.dumps(graph))
    for expected in (['base', 'app'], [], ['base']):
        result = json.loads(run(cli, 'build-graph', '--json', '--project', project))
        assert result['compiled'] == expected and result['relinked'] == bool(expected), result
        run(project / graph['out'], status=41 if expected == ['base'] else 42)
        if not expected:
            dep.write_bytes(dep.read_bytes().replace(b'42i64', b'41i64'))
    run(sys.executable, '-I', TESTS / 'native-lsp.py', tool('-lsp'))
    run(sys.executable, '-I', TESTS / 'native-migrate.py', tool('-migrate'), '--preview-only')
    if cores:
        run(sys.executable, '-I', TESTS / 'native-graph-core.py', binaries)
        print(run(sys.executable, '-I', TESTS / 'native-lsp-core.py',
                  tool('-lsp-core'), tool('-lsp')).decode(), flush=True)
        for check in ('build', 'manifest', 'lock', 'cross'):
            run(sys.executable, '-I', TESTS / f'native-graph-{check}.py', binaries, timeout=240)
        if not WIN:
            # Simulate modifications between the Runelle preflight and commit.
            probe = work / 'replace probe'
            run('cc', '-std=c11', '-O2', TESTS / 'native-replace.c',
                kit / 'tools/stage6/native/migrate-replace.c', binaries / 'runtime-stage6-vheap.o',
                '-o', probe)
            run(probe)
        run(sys.executable, '-I', TESTS / 'native-migrate-core.py', tool('-migrate-core'), tool('-migrate'),
            timeout=120)
    if tls:
        # The optional build needs OpenSSL development tools outside the
        # minimal PATH above. Use the same relocated installation and rehash it.
        assert not tool('-registry').exists()
        subprocess.run([sys.executable, '-I', TESTS / 'stage6-installed-tls.py', kit, stage],
                       cwd=work, timeout=300, check=True)
    assert files == inventory(stage)
    if output:
        with output.open('xb') as stream:
            stream.write(archive.read_bytes())
    print(json.dumps(dict(archive=checksum, host=platform.platform(), target=manifest['target'], gitSha=manifest['gitSha'],
                          manifest=hashlib.sha256((kit / 'MANIFEST.json').read_bytes()).hexdigest(),
                          installed=hashlib.sha256((stage / 'SHA256SUMS').read_bytes()).hexdigest(),
                          cores=cores, files=len(files)), sort_keys=True))


if __name__ == '__main__':
    if not __debug__:
        raise SystemExit('assertions required')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kit', type=Path)
    parser.add_argument('--with-cores', action='store_true')
    parser.add_argument('--installed-tls', action='store_true',
                        help='also compile and test the opt-in OpenSSL 3 client on loopback')
    parser.add_argument('--archive', type=Path, help='retain a new local candidate only after success')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='Runelle install ') as tmp:
        exercise(args.kit.resolve(), Path(tmp), args.with_cores, args.archive, args.installed_tls)
