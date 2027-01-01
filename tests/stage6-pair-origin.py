"""Exercise direct pair exports, refusal cleanup and result isolation."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

tests = Path(__file__).resolve().parent
win = os.name == 'nt'
ext = '.dll' if win else '.dylib' if sys.platform == 'darwin' else '.so'
prefix = '#include <stdint.h>\n#define API ' + ('__declspec(dllexport)' if win else '') + '\n'
tag = 'API const uint64_t runelle_pair_signature_v2 = UINT64_C(0x5236493634583202);\n'
# A deliberately untidy producer writes even on fault. The host must redact it.
call = '''API int32_t runelle_pair_call_v2(int64_t a, int64_t b, int64_t *out) {
    *out = a;
    return (int32_t)b;
}
'''
anchor = 'API int anchor(void) { return 1; }\n'
reference = 'extern int anchor(void); int use_anchor(void) { return anchor(); }\n'

with tempfile.TemporaryDirectory(prefix='r6 pair origin ') as folder:
    root = Path(folder)
    selected = root / ('selected' + ext)
    helper = root / ('helper' + ext)
    probe = root / ('probe.exe' if win else 'probe')

    def run(*args):
        return subprocess.run(args, cwd=root, check=True, timeout=90)

    def build(lib, body, forward=None):
        (root / 'plugin.c').write_text(prefix + body)
        if win:
            link = []
            if forward:
                name = 'runelle_pair_' + forward + '_v2'
                data = ' DATA' if forward == 'signature' else ''
                (root / 'forward.def').write_text(f'EXPORTS\n{name}=helper.{name}{data}\n')
                link = ['/link', '/DEF:forward.def']
            run('cl', '/nologo', '/std:c11', '/LD', 'plugin.c', '/Fe:' + str(lib), *link)
        else:
            run('cc', '-dynamiclib' if sys.platform == 'darwin' else '-shared',
                '-fPIC', 'plugin.c', *([helper] if forward else []), '-o', lib)

    def check(case, expected='reject'):
        result = subprocess.run([probe, expected], cwd=root, capture_output=True, timeout=30)
        if result.returncode or result.stdout or result.stderr:
            raise RuntimeError(f'{case} failed or produced unexpected diagnostics ({result.returncode})')
        print('PASS', case)

    config = '#define R6_TRUSTED_PAIR ' + json.dumps(selected.as_posix()) + '\n'
    (root / 'probe.c').write_text(config + '#include "stage6-pair-origin.c"\n')
    if win:
        run('cl', '/nologo', '/std:c11', '/O2', '/I' + str(tests), 'probe.c', '/Fe:' + str(probe))
    else:
        run('cc', '-std=c11', '-O2', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
            '-I', tests, 'probe.c', '-o', probe, '-pthread', '-ldl')
    check('missing library')
    build(helper, anchor + tag + call)
    for part, body in [('call', tag), ('signature', call)]:
        build(selected, body + ('' if win else reference), part)
        check('dependency ' + part)
    if sys.platform == 'linux':
        build(selected, 'API const uint8_t runelle_pair_signature_v2 = 2;\n' + call)
        check('ELF tag width')
        build(selected, tag + 'API const uint64_t runelle_pair_call_v2 = 1;\n')
        check('ELF call type')
    build(selected, tag + call)
    check('direct pair, full table recovery and fault isolation', 'accept')
