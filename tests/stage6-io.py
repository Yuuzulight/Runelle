"""Build and run the Stage 6 native I/O fixtures in a temporary directory."""
from pathlib import Path
import os
import subprocess
import sys
import tempfile

tests = Path(__file__).resolve().parent
win = os.name == 'nt'

with tempfile.TemporaryDirectory(prefix='stage6 io ') as folder:
    root = Path(folder)

    def run(*args):
        subprocess.run(args, check=True, cwd=root, timeout=60)

    fixture = root / 'fixture.c'
    fixture.write_text(('#define EXPORT __declspec(dllexport)\n' if win else '#define EXPORT\n')
                       + 'EXPORT int fixture(void) { return 42; }\n')
    library = root / ('fixture.dll' if win else 'fixture.so')
    if win:
        run('cl', '/nologo', '/LD', fixture, '/Fe:' + str(library))
    else:
        run('cc', '-dynamiclib' if sys.platform == 'darwin' else '-shared',
            '-fPIC', fixture, '-o', library)
    cases = ['files', 'net', 'io']
    if sys.platform == 'linux':
        cases.append('resolver')
    for name in cases:
        source = tests / ('stage6-' + name + '.c')
        exe = root / (name + ('.exe' if win else ''))
        if win:
            run('cl', '/nologo', '/std:c11', '/W3', '/O2', source, '/Fe:' + str(exe))
        else:
            run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
                source, '-o', exe, '-pthread', '-ldl',
                *(['-Wl,--wrap=getaddrinfo'] if name == 'resolver' else []))
        if name == 'io':
            run(exe, library, root / 'missing-child')
        else:
            run(exe)
        print('PASS', name)
