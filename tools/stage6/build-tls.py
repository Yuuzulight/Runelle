"""Build one s6_tls program with an authenticated host kit and its trusted installation."""
import argparse
import os
from pathlib import Path
import runpy
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', type=Path)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    output = args.output.absolute()
    if os.path.lexists(output):
        parser.error('refusing existing output')
    source = args.source.resolve(strict=True)
    prefix = args.prefix.resolve(strict=True)
    # Reuse the kit's exact host, inventory and digest checks. The caller
    # authenticates the kit before executing either of its scripts.
    installer = runpy.run_path(str(Path(__file__).with_name('install-native.py')))
    target = installer['verify'](False)
    root = installer['ROOT']
    if any(directory in output.resolve().parents for directory in (root, prefix)):
        parser.error('output must be outside the kit and installation')
    suffix = installer['EXE']
    compiler = prefix / ('bin/rc6' + suffix)
    module = prefix / 'stdlib/stage6/tls.runelle'
    if (prefix / 'bin/runelle2.target').read_bytes() != target.encode('ascii'):
        parser.error('installed target mismatch')
    for path in [compiler, module]:
        if installer['digest'](path) != installer['digest'](root / path.relative_to(prefix)):
            parser.error('installed compiler or TLS module mismatch')
    cli = prefix / ('bin/runelle2' + suffix)
    runtime = root / 'runtime/runtime-stage6-vheap.c'
    openssl = os.environ.get('OPENSSL_ROOT_DIR')
    base = Path(openssl).resolve(strict=True) if openssl else None
    if base and not (base / 'include/openssl/ssl.h').is_file():
        parser.error('missing OpenSSL development headers')
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        work = Path(tmp)
        env = dict(os.environ, RUNELLE_RC6=str(compiler), TMPDIR=tmp)

        def run(*command):
            subprocess.run(command, cwd=work, env=env, check=True, timeout=120)

        obj = installer['OBJ']
        run(cli, 'build', module, '--lib', '--emit-rmi', 'tls.rmi', '-o', 'tls'+obj)
        run(cli, 'build', source, '--import-rmi', 'tls.rmi', '-o', 'app'+obj)
        exe = 'client' + suffix
        if installer['WIN']:
            if not base:
                parser.error('set OPENSSL_ROOT_DIR to a trusted OpenSSL 3 installation')
            libs = ('libssl.lib', 'libcrypto.lib')
            folder = next((d for d in (base/'lib/VC/x64/MD', base/'lib')
                           if all((d/lib).is_file() for lib in libs)), None)
            if not folder:
                parser.error('missing OpenSSL x64 import libraries')
            run('cl.exe', '/nologo', '/std:c11', '/O2', '/MD', '/DR6_OPENSSL',
                '/I'+str(base/'include'), runtime, 'app.obj', 'tls.obj', '/Fe:'+exe,
                '/link', '/LIBPATH:'+str(folder), *libs, 'kernel32.lib')
        else:
            flags = [] if target == 'arm64-macho' else ['-Wl,-z,noexecstack,-z,relro,-z,now']
            if base:
                flags += ['-I', base/'include', '-L', base/'lib', '-Xlinker', '-rpath',
                          '-Xlinker', base/'lib']
            run('cc', '-std=c11', '-O2', '-DR6_OPENSSL', *flags, runtime, 'app.o', 'tls.o',
                '-lssl', '-lcrypto', '-pthread', '-ldl', '-o', exe)
        # Publish only a completed executable. Never overwrite a racing writer.
        os.link(work / exe, output)


if __name__ == '__main__':
    main()
