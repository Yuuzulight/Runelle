"""Read-only Stage-6 release rehearsal. Only consume archives from this exact CI build."""
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / 'tools/ci/package-stage6-release.js'
SELF = ROOT / 'bootstrap/linux/x64/stage6/runellec6-selfhost.runelle'
TARGETS = {
    'linux-x64': ('Linux', 'x86_64', 'x64-elf'),
    'arm64-elf': ('Linux', 'aarch64', 'arm64-elf'),
    'arm64-macho': ('Darwin', 'arm64', 'arm64-macho'),
    'win64-coff': ('Windows', 'amd64', 'win64-coff'),
}
TOOLS = ('cli', 'pkg', 'fmt', 'test', 'doc', 'inspect', 'eval')
WIN = os.name == 'nt'
EXE = '.exe' if WIN else ''
OBJ = '.obj' if WIN else '.o'


def check(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*args, env=None, status=0):
    res = subprocess.run(args, env=env, capture_output=True, timeout=120)
    if res.returncode != status:
        raise RuntimeError(f'{Path(args[0]).name} exited {res.returncode}: '
                           f'{res.stderr[:600]!r} {res.stdout[:300]!r}')
    return res.stdout.decode().strip()


def package(target, dest, sha, *options):
    info = json.loads(run('node', PACK, '--target', target, '--git-sha', sha,
                          '--version', '2.0.0', '--source-date-epoch', '1704067200',
                          '--out', dest, '--tarball', str(dest) + '.tar.gz', '--json', *options))
    run('node', PACK, '--verify', dest)
    print(target, info['compilerSource'], info['manifest']['compiler'], flush=True)
    return info


def seed(dest, sha):
    dest.mkdir()
    hashes = {}
    for target in TARGETS:
        opts = [] if target == 'linux-x64' else ['--rc6', dest / 'linux-x64/bin/rc6']
        info = package(target, dest / target, sha, *opts)
        if not opts and os.getenv('GITHUB_ACTIONS'):
            check(info['compilerSource'] == 'bootstrapped', 'unexpected cached bootstrap')
        hashes[target] = info['tarball']['sha256']
    print(hashes)
    if os.getenv('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            print('hashes=' + json.dumps(hashes), file=out)


def unpack(archive, expected, dest, sha, target, kind):
    check(digest(archive) == expected, 'archive digest mismatch')
    with tarfile.open(archive, 'r:gz') as tar:
        names = set()
        for m in tar:
            check(m.isfile() and m.name not in names and '\\' not in m.name
                  and ':' not in m.name and not m.name.startswith('/')
                  and not {'', '.', '..'}.intersection(m.name.split('/')), 'invalid entry')
            names.add(m.name)
        tar.extractall(dest, filter='data')
    root, = dest.iterdir()
    manifest = json.loads((root / 'MANIFEST.json').read_bytes())
    check((manifest['gitSha'], manifest['target'], manifest['version']) ==
          (sha, target, '2.0.0'), 'incorrect provenance')
    compiler = manifest['compiler']
    check(compiler['kind'] == kind, 'unexpected compiler kind')
    rows = manifest['files']
    files = {r['path'] for r in rows}
    check(len(files) == len(rows) == manifest['fileCount'], 'duplicate or missing file')
    check(names == {root.name + '/' + p for p in files | {'SHA256SUMS', 'MANIFEST.json'}},
          'unexpected inventory')
    sums = []
    for row in rows:
        path = root / row['path']
        check(path.stat().st_size == row['bytes'] and digest(path) == row['sha256'], path)
        sums.append(row['sha256'] + '  ' + row['path'])
    check((root / 'SHA256SUMS').read_text().splitlines() == sums, 'checksum inventory')
    binary = root / 'bin' / ('rc6' + (EXE if kind == 'executable' else OBJ))
    check(compiler['path'] == binary.relative_to(root).as_posix()
          and digest(binary) == compiler['sha256'], 'compiler mismatch')
    check(digest(root / 'runtime/runtime-stage6-vheap.c') ==
          digest(SELF.with_name('runtime-stage6-vheap.c')), 'runtime source mismatch')
    return root, binary


def runtime(root):
    source = root / 'runtime/runtime-stage6-vheap.c'
    if WIN:
        run('cl.exe', '/nologo', '/std:c11', '/O2', '/W3', '/c', source, '/Fort6.obj')
    else:
        flags = ['-frandom-seed=runelle-stage6'] if sys.platform == 'linux' else []
        run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-Wpedantic',
            *flags, '-c', source, '-o', 'rt6.o')


def link(obj, name, *deps):
    exe = Path.cwd() / (name + EXE)
    if WIN:
        run('link.exe', '/nologo', '/INCREMENTAL:NO', '/OUT:' + str(exe), obj, *deps,
            'rt6.obj', 'kernel32.lib')
    else:
        flags = ['-Wl,-z,noexecstack', '-Wl,--build-id=none'] if sys.platform == 'linux' else []
        run('cc', 'rt6.o', obj, *deps, *flags, '-o', exe)
    return exe


def consume(target, archive, expected, sha):
    system, machine, flag = TARGETS[target]
    check((platform.system(), platform.machine().lower()) == (system, machine), 'wrong host')
    print(sha, target, platform.platform(), expected, flush=True)
    cross = target != 'linux-x64'
    kit, compiler = unpack(archive, expected, Path('unpacked kit'), sha, target,
                           'object' if cross else 'executable')
    runtime(kit.resolve())
    if cross:
        linked = link(compiler, 'linked-rc6')
        info = package(target, Path('native'), sha, '--prebuilt-rc6', linked)
        archive, expected = Path('native.tar.gz'), info['tarball']['sha256']
        print('target-linked archive', expected, flush=True)
    root, binary = unpack(archive, expected, Path('clean install'), sha, target, 'executable')
    if cross:
        check(digest(binary) == digest(linked), 'packager changed linked compiler')
    root, binary = root.resolve(), binary.resolve()
    # Only native binaries and OS essentials are visible to consumer processes.
    env = {k: os.environ[k] for k in ('SystemRoot', 'TEMP', 'TMP') if k in os.environ}
    env.update(PATH=str(binary.parent), RUNELLE_RC6=str(binary), TMPDIR=str(Path.cwd()))
    local = Path.cwd() / 'local bin'
    local.mkdir()
    env['PATH'] += os.pathsep + str(local)
    check(shutil.which('node', path=env['PATH']) is None, 'unexpected Node')
    print('prebuilt bin', sorted(p.name for p in binary.parent.iterdir()), flush=True)

    def build(src, name, rc=binary):
        obj = Path(name + OBJ)
        imports, deps = [], []
        if name == 'runelle2-eval':
            for mod in ('lex', 'expr'):
                source = root / 'stdlib/stage6' / (mod + '.runelle')
                run(rc, source, '--lib', '--target', flag, '--emit-rmi', mod + '.rmi',
                    '-o', mod + OBJ, env=env)
                imports.extend(['--import-rmi', mod + '.rmi'])
                deps.append(mod + OBJ)
        run(rc, src, *imports, '--target', flag, '-o', obj, env=env)
        print(name, digest(obj), flush=True)
        return link(obj, name, *deps)

    sample = Path('answer.runelle')
    sample.write_bytes(b'fn main() -> i64 { return 42 }\n')
    run(build(sample, 'answer'), env=env, status=42)
    # This fixture is external to the archive and uses only local loopback.
    io = build(ROOT / 'tests/stage6-io.runelle', 'native-io')
    check(run(io, env=env) == '32', 'I/O probe mismatch')
    print('native I/O passed', flush=True)
    failures = []
    for tool in TOOLS:
        name = 'runelle2' if tool == 'cli' else 'runelle2-' + tool
        src = root / 'tools/stage6' / ('runelle2-' + tool + '.runelle')
        try:
            check(digest(src) == digest(ROOT / src.relative_to(root)), 'source drift')
            installed = binary.parent / (name + EXE)
            if not installed.exists():
                installed = local / (name + EXE)
                build(src, name).rename(installed)
                print('built on target', name)
            check(shutil.which(name + EXE, path=env['PATH']) == str(installed), name)
            banner = run(installed, '--version', env=env)
            label = {'cli': 'runelle', 'test': 'runelle-test'}.get(tool, name)
            check(banner == label + ' 2.0.0-stage6', repr(banner))
            print(name, banner, flush=True)
            if tool == 'eval':
                check(run(installed, '-e', '6 * 7', env=env) == '42', 'eval mismatch')
            if tool == 'cli':
                run(installed, 'check', sample, '--target', flag, env=env)
        except (ValueError, RuntimeError, OSError, subprocess.TimeoutExpired) as error:
            failures.append(name)
            print(name, error, flush=True)
    # Explicit additional source fixture. No compiler source is assumed in a distribution.
    fixture = Path('self.runelle')
    shutil.copyfile(SELF, fixture)
    print('external self-host fixture', digest(fixture), flush=True)
    rc = binary
    for stage in ('stage1', 'stage2', 'stage3'):
        rc = build(fixture, stage, rc)
    check(Path('stage2' + OBJ).read_bytes() == Path('stage3' + OBJ).read_bytes(),
          'native self-host mismatch')
    run(build(sample, 'rebuilt-answer', rc), env=env, status=42)
    check(Path('answer' + OBJ).read_bytes() == Path('rebuilt-answer' + OBJ).read_bytes(),
          'rebuilt compiler sample mismatch')
    check(not failures, f'failed CLI probes: {failures}')
    if target == 'linux-x64':
        print(run('python3', ROOT / 'tests/stage6-loopback.py', binary))
        print(run('node', '--test', ROOT / 'tests/stage6-scope.test.js',
                  env=dict(os.environ, RUNELLE_SCOPE_KIT=str(root), RUNELLE_SCOPE_DUMMY='1')))
        session_env = dict(PATH='/usr/bin:/bin', LC_ALL='C')
        if os.environ.get('RUNELLE_SDL_PREFIX'):
            session_env['RUNELLE_SDL_PREFIX'] = os.environ['RUNELLE_SDL_PREFIX']
        print(run('bash', root / 'examples/stage6/session/check.sh', env=session_env))
        # Node supplies the local test server only. Build the native companion
        # against the verified archive's compiler and runtime, outside checkout.
        client = Path.cwd() / 'optional registry'
        build_env = dict(PATH='/usr/bin:/bin', OUT=str(client), RUNELLE_RC6=str(binary),
                         RUNELLE_RUNTIME_SRC=str(root / 'runtime/runtime-stage6-vheap.c'))
        run('sh', root / 'tools/stage6/registry/build.sh', env=build_env)
        program = client / 'runelle2-registry'
        libs = run('readelf', '-d', program)
        check('libssl.so.3' in libs and 'libcurl' not in libs, 'unexpected registry transport')
        print(run('node', ROOT / 'tools/stage6/registry/fixture.cjs', program, '--runtime-tls'))
    subprocess.run([sys.executable, '-I', ROOT / 'tests/native-target.py', root, '--with-cores',
                    '--installed-tls'],
                   check=True, timeout=1120)
    if target == 'linux-x64':
        # Only Linux x64 has a signed registry installer. Exercise both explicit
        # transports, then stop the fixture before building offline consumers.
        subprocess.run(['node', ROOT / 'tests/stage6-installed-registry.cjs', root],
                       check=True, timeout=360)
    print('PASS native consumer and fixed point', target, sha)


if __name__ == '__main__':
    revision = run('git', '-C', ROOT, 'rev-parse', 'HEAD')
    if sys.argv[1] == 'seed':
        seed(Path(sys.argv[2]).resolve(), revision)
    else:
        target, filename, checksum = sys.argv[1:]
        archive = Path(filename).resolve()
        here = Path.cwd()
        with tempfile.TemporaryDirectory(prefix='Runelle consumer ') as work:
            try:
                os.chdir(work)
                consume(target, archive, checksum, revision)
            finally:
                os.chdir(here)
