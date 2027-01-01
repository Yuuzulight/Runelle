"""Compile trusted synthetic plugin variants and test the fixed pair ABI."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile

tests = Path(__file__).resolve().parent
win = os.name == 'nt'
export = '__declspec(dllexport)' if win else ''
source = f'''
#include <stdint.h>
#define EXPORT {export}
#ifndef BAD
#define BAD 0
#endif
#ifndef NO_TAG
EXPORT const uint64_t runelle_pair_signature_v2 = UINT64_C(0x5236493634583202) + BAD;
#endif
#ifndef NO_CALL
EXPORT int32_t runelle_pair_call_v2(int64_t a, int64_t b, int64_t *out) {{
    if (b < 0) return b == -2 ? 2 : 99;
    if (a > INT64_MAX - b) return 3;
    *out = a + b;
    return 0;
}}
#endif
'''

with tempfile.TemporaryDirectory(prefix='r6 pair ') as folder:
    root = Path(folder)

    def run(*args):
        subprocess.run(args, cwd=root, check=True, timeout=60)

    lib = root / ('pair.dll' if win else 'pair.so')
    exe = root / ('test.exe' if win else 'test')
    runtime = root / 'probe.c'
    for case in ['disabled', 'relative', 'trusted']:
        config = '' if case == 'disabled' else '#define R6_TRUSTED_PAIR ' + json.dumps(
            lib.name if case == 'relative' else lib.as_posix()) + '\n'
        runtime.write_text(config + '#include "stage6-pair.c"\n')
        if win:
            run('cl', '/nologo', '/std:c11', '/O2', '/I'+str(tests), runtime, '/Fe:'+str(exe))
        else:
            run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
                '-I', tests, runtime, '-o', exe, '-pthread', '-ldl')
        for flag in (['BAD 1','NO_TAG','NO_CALL','BAD 0'] if case == 'trusted' else ['BAD 0']):
            plugin = root / 'plugin.c'
            plugin.write_text('#define ' + flag + '\n' + source)
            if win:
                run('cl', '/nologo', '/std:c11', '/LD', plugin, '/Fe:'+str(lib))
            else:
                run('cc', '-dynamiclib' if sys.platform=='darwin' else '-shared',
                    '-fPIC', plugin, '-o', lib)
            run(exe, lib, 'accept' if case=='trusted' and flag=='BAD 0' else 'reject')
            print('PASS',case,flag)

    if len(sys.argv) == 2 and sys.platform == 'linux':
        run(Path(sys.argv[1]).resolve(), tests / 'stage6-pair.runelle', '-o', 'pair.o')
        src = tests.parent / 'bootstrap/linux/x64/stage6/runtime-stage6-vheap.c'
        run('cc', '-std=c11', '-O2', '-no-pie', '-DR6_TRUSTED_PAIR=' + json.dumps(str(lib)),
            src, 'pair.o', '-o', 'program')
        run(root / 'program')
        print('PASS native Runelle typed pair')
