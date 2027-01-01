"""Install a trusted, authenticated, target-linked Stage-6 kit. Python 3.10+."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / 'tools/stage6'
HOSTS = {('Linux', 'x86_64'): 'linux-x64', ('Linux', 'aarch64'): 'arm64-elf',
         ('Darwin', 'arm64'): 'arm64-macho', ('Windows', 'amd64'): 'win64-coff'}
WIN = os.name == 'nt'
EXE = '.exe' if WIN else ''
OBJ = '.obj' if WIN else '.o'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify(cores):
    # The caller must authenticate the archive before running this script.
    manifest = json.loads((ROOT / 'MANIFEST.json').read_bytes())
    target = HOSTS.get((platform.system(), platform.machine().lower()))
    if not target or target != manifest['target']:
        raise ValueError('kit target does not match this host')
    compiler = manifest['compiler']
    if compiler['kind'] != 'executable' or compiler['path'] != 'bin/rc6' + EXE:
        raise ValueError('requires a target-linked compiler kit')
    rows = manifest['files']
    files = {row['path']: row for row in rows}
    if len(files) != len(rows) or len(rows) != manifest['fileCount']:
        raise ValueError('invalid inventory')
    actual = set()
    for path in ROOT.rglob('*'):
        if path.is_symlink():
            raise ValueError('symlink in kit')
        if not path.is_dir():
            actual.add(path.relative_to(ROOT).as_posix())
    if actual != set(files) | {'SHA256SUMS', 'MANIFEST.json'}:
        raise ValueError('unexpected kit contents')
    for name, row in files.items():
        path = ROOT / name
        if path.stat().st_size != row['bytes'] or digest(path) != row['sha256']:
            raise ValueError('kit checksum mismatch: ' + name)
    sums = [row['sha256'] + '  ' + row['path'] for row in rows]
    if (ROOT / 'SHA256SUMS').read_text().splitlines() != sums or (
            compiler['sha256'] != files[compiler['path']]['sha256']):
        raise ValueError('inconsistent checksums')
    if cores:
        runtime = (ROOT / 'runtime/runtime-stage6-vheap.c').read_bytes()
        if any(api not in runtime for api in (b'r6_file_open(', b'r6_spawn_capture_timed(', b'r6_rename(')):
            raise ValueError('core tools require the Stage-6 stream and process APIs')
    return 'x64-elf' if target == 'linux-x64' else target


def registry(work, target, compiler, destination, transport):
    """Build a private TLS-enabled runtime only for the selected companion."""
    source = TOOLS / 'registry'
    def run(*args):
        subprocess.run(args, cwd=work, check=True, timeout=180)

    run(compiler, source / 'runelle2-registry.runelle', '--target', target, '-o', 'registry.o')
    tls = transport == 'runtime'
    if WIN:
        base = Path(os.environ['OPENSSL_ROOT_DIR']).resolve(strict=True)
        libs = ('libssl.lib', 'libcrypto.lib')
        folder = next(d for d in (base/'lib/VC/x64/MD', base/'lib')
                      if all((d/lib).is_file() for lib in libs))
        run('cl.exe', '/nologo', '/std:c11', '/O2', '/MD', '/DR6_OPENSSL', '/c',
            '/I'+str(base/'include'), 'runtime.c', '/Fortssl.obj')
        run('cl.exe', '/nologo', '/std:c++17', '/O2', '/MD', '/EHsc', '/DNOMINMAX',
            '/DRN_RUNTIME_TLS', '/I'+str(base/'include'), source/'client.cpp', 'rtssl.obj',
            'registry.o', '/Fe:'+str(destination), '/link', '/LIBPATH:'+str(folder), *libs,
            'advapi32.lib', 'kernel32.lib')
        return
    flags = [] if target == 'arm64-macho' else ['-Wl,-z,noexecstack,-z,relro,-z,now']
    includes = []
    for var in (['OPENSSL_ROOT_DIR'] if tls else ['OPENSSL_ROOT_DIR', 'CURL_ROOT_DIR']):
        if os.getenv(var):
            root = Path(os.environ[var]).resolve(strict=True)
            includes += ['-I', root/'include']
            flags += ['-L', root/'lib', '-Xlinker', '-rpath', '-Xlinker', root/'lib']
    run('cc', '-std=c11', '-O2', *includes, *(['-DR6_OPENSSL'] if tls else []),
        '-c', 'runtime.c', '-o', 'registry-runtime.o')
    run('c++', '-std=c++17', '-O2', *includes, *(['-DRN_RUNTIME_TLS'] if tls else []),
        source/'client.cpp', 'registry.o', 'registry-runtime.o', *flags,
        '-lssl' if tls else '-lcurl', '-lcrypto', '-o', destination)


def build(work, target, cores, async_v1=False, transport=None):
    image = work / 'image'
    bin_dir = image / 'bin'
    bin_dir.mkdir(parents=True)
    lib = image / 'stdlib/stage6'
    lib.mkdir(parents=True)
    for src in (ROOT / 'stdlib/stage6').glob('*.runelle'):
        shutil.copyfile(src, lib / src.name)
    compiler = bin_dir / ('rc6_3' + EXE)
    for name in (compiler, bin_dir / ('rc6' + EXE)):
        shutil.copyfile(ROOT / ('bin/rc6' + EXE), name)
        name.chmod(0o755)
    (bin_dir / 'runelle2.target').write_bytes(target.encode('ascii'))

    def run(*args):
        subprocess.run(args, cwd=work, check=True, timeout=180)

    flags = ['-Wl,-no_uuid'] if target == 'arm64-macho' else [
        '-Wl,-z,noexecstack', '-Wl,--build-id=none']
    rt = 'runtime' + OBJ
    shutil.copyfile(ROOT / 'runtime/runtime-stage6-vheap.c', work / 'runtime.c')
    if WIN:
        # /Brepro alone still records two private build paths in MSVC COFF.
        # Enable path mapping at compile time. Ship the original object intact.
        run('cl.exe', '/nologo', '/std:c11', '/O2', '/Brepro', '/experimental:deterministic',
            '/pathmap:' + str(work) + '=.', '/c', 'runtime.c', '/Fo' + rt)
        raw = (work / rt).read_bytes()
        if any(work.name.encode(codec) in raw for codec in ('ascii', 'utf-16le')):
            raise ValueError('MSVC retained the build path. Use a toolset supporting deterministic /pathmap.')
    else:
        run('cc', '-std=c11', '-O2', '-c', 'runtime.c', '-o', rt)
    shutil.copyfile(work / rt, bin_dir / 'runtime-stage6-vheap.o')
    if async_v1:
        import runpy
        builder = runpy.run_path(str(TOOLS / 'async-v1/build.py'))
        builder['build'](work, image, compiler, target, run)
    if WIN:
        shutil.copyfile(TOOLS / 'native/windows-tools.c', work / 'windows-tools.c')
        rt = 'windows-tools.obj'
        run('cl.exe', '/nologo', '/std:c11', '/O2', '/Brepro', '/c', 'windows-tools.c', '/Fo' + rt)
    modules = ['lex', 'expr']
    if cores:
        modules.extend(['json', 'utf8'])
    for mod in modules:
        run(compiler, lib / (mod + '.runelle'), '--lib', '--target', target,
            '--emit-rmi', mod + '.rmi', '-o', mod + OBJ)
    names = ['cli', 'doc', 'eval', 'fmt', 'inspect', 'pkg', 'test']
    if cores:
        names.extend(['graph-core', 'migrate-core', 'lsp-core'])
    for tool in names:
        src = TOOLS / ('runelle2-' + tool + '.runelle')
        exe = ('runelle2' if tool == 'cli' else 'runelle2-' + tool) + EXE
        extra = ['--import-rmi', 'lex.rmi', '--import-rmi', 'expr.rmi'] if tool == 'eval' else []
        deps = ['lex' + OBJ, 'expr' + OBJ] if extra else []
        if tool == 'graph-core':
            run(compiler, TOOLS / 'graph-manifest.runelle', '--lib', '--target', target,
                '--import-rmi', 'json.rmi', '--import-rmi', 'utf8.rmi',
                '--emit-rmi', 'manifest.rmi', '-o', 'manifest' + OBJ)
            extra.extend(['--import-rmi', 'manifest.rmi'])
            deps.extend(name + OBJ for name in ('manifest', 'json', 'utf8', 'graph-host'))
            host = TOOLS / 'native/graph-host.cpp'
            if WIN:
                run('cl.exe', '/nologo', '/std:c++17', '/EHsc', '/utf-8', '/O2',
                    '/Brepro', '/c', host, '/Fograph-host.obj')
            else:
                run('c++', '-std=c++17', '-O2', '-c', host, '-o', 'graph-host.o')
        if tool == 'lsp-core':
            for mod, imports in [('text', ['json']), ('symbols', ['lex', 'text'])]:
                flags_in = [arg for dep in imports for arg in ('--import-rmi', dep + '.rmi')]
                run(compiler, TOOLS / ('lsp-' + mod + '.runelle'), '--lib', '--target', target,
                    *flags_in, '--emit-rmi', mod + '.rmi', '-o', mod + OBJ)
            for mod in ('json', 'utf8', 'text', 'symbols'):
                extra.extend(['--import-rmi', mod + '.rmi'])
            deps.extend(name + OBJ for name in ('json', 'utf8', 'lex', 'text', 'symbols', 'lsp-files'))
            files = TOOLS / 'native/lsp-files.cpp'
            if WIN:
                run('cl.exe', '/nologo', '/std:c++17', '/EHsc', '/utf-8', '/O2',
                    '/Brepro', '/c', files, '/Folsp-files.obj')
            else:
                run('c++', '-std=c++17', '-O2', '-c', files, '-o', 'lsp-files.o')
        if tool == 'migrate-core':
            # Private replacement checks never become part of the application runtime.
            shutil.copyfile(TOOLS / 'native/migrate-replace.c', work / 'replace.c')
            obj = 'replace' + OBJ
            if WIN:
                run('cl.exe', '/nologo', '/std:c11', '/O2', '/Brepro', '/c', 'replace.c', '/Fo' + obj)
            else:
                run('cc', '-std=c11', '-O2', '-c', 'replace.c', '-o', obj)
            deps.append(obj)
            if WIN:
                deps.append('advapi32.lib')
        run(compiler, src, '--target', target, *extra, '-o', tool + OBJ)
        if WIN:
            run('link.exe', '/nologo', '/Brepro', '/INCREMENTAL:NO', '/OUT:' + exe,
                tool + OBJ, *deps, rt, 'kernel32.lib')
        else:
            run('c++' if tool in ('graph-core', 'lsp-core') else 'cc', rt, tool + OBJ, *deps, *flags, '-o', exe)
        (work / exe).rename(bin_dir / exe)
        if not tool.endswith('-core'):
            run(bin_dir / exe, '--version')
    for tool in ('build-graph', 'lsp', 'migrate'):
        exe = 'runelle2-' + tool.removeprefix('build-') + EXE
        src = TOOLS / 'native' / (tool + '.cpp')
        if WIN:
            run('cl.exe', '/nologo', '/std:c++17', '/EHsc', '/utf-8', '/O2',
                src, '/Fe' + exe, '/link', '/Brepro', '/INCREMENTAL:NO')
        else:
            run('c++', '-std=c++17', '-O2', src, *flags, '-o', exe)
        (work / exe).rename(bin_dir / exe)
    if transport:
        registry(work, target, compiler, bin_dir / ('runelle2-registry' + EXE), transport)
    sums = [digest(p) + '  ' + p.relative_to(image).as_posix() + '\n'
            for p in sorted(image.rglob('*')) if p.is_file()]
    (image / 'SHA256SUMS').write_bytes(''.join(sums).encode())
    return image


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', type=Path)
    parser.add_argument('--with-cores', action='store_true', help='include experimental Runelle graph, migration and LSP commands')
    parser.add_argument('--with-async-v1', action='store_true',
                        help='install the opt-in task loop and socket objects in async-v1/')
    parser.add_argument('--registry', choices=('curl', 'runtime'), help='install the optional signed registry client')
    args = parser.parse_args()
    if WIN and args.registry == 'curl':
        parser.error('Windows requires the runtime registry transport')
    prefix = args.prefix.absolute()
    if os.path.lexists(prefix):
        parser.error('refusing existing prefix')
    target = verify(args.with_cores)
    if ROOT in prefix.resolve().parents:
        parser.error('install outside the kit')
    prefix.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=prefix.parent) as tmp:
        image = build(Path(tmp), target, args.with_cores, args.with_async_v1, args.registry)
        # Claim the destination exclusively, even if another installer raced us.
        prefix.mkdir()
        try:
            for item in image.iterdir():
                item.rename(prefix / item.name)
        except BaseException:
            shutil.rmtree(prefix)
            raise
    print('Installed', target, prefix, digest(prefix / 'SHA256SUMS'))


if __name__ == '__main__':
    main()
