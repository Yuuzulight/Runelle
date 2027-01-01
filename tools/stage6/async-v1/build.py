"""Build the separately selected v1 object and modules inside the staged image."""
from hashlib import sha256
import json
from pathlib import Path
import shutil

HERE = Path(__file__).resolve().parent


def numeric_source(work):
    # No changes to the frozen runtime file or the default compiler/link path.
    base = (work/'runtime.c').read_bytes()
    if sha256(base).hexdigest() != '66a74faa6b7970e94a49df81836e45caf3cc41fc26ae0a497d1d9f5b668ad0da':
        raise ValueError('async-v1 requires the reviewed Stage-6 runtime')
    numeric = base.replace(b'#include <netinet/in.h>', b'#include <netinet/in.h>\n#include <arpa/inet.h>')
    numeric = numeric.replace(b'    if (net_budget.end) return net_timed_query(host, service, &hints);\n',
                              (HERE/'numeric.inc').read_bytes())
    # Must match the independently tested numeric.patch result.
    if sha256(numeric).hexdigest() != '9d7f07efeba14c68d18117dddf34b14b6804b2506281b7bbc1813849aeb21f19':
        raise ValueError('async-v1 numeric resolution source mismatch')
    return numeric


def build(work, image, compiler, target, run):
    numeric = numeric_source(work)
    out = image/'async-v1'
    out.mkdir()
    (work/'async-runtime.c').write_bytes(numeric + b'\n' + (HERE/'wait.inc').read_bytes()
                                        + b'\n' + (HERE/'dial.inc').read_bytes()
                                        + b'\n' + (HERE/'wake.inc').read_bytes())
    if target == 'win64-coff':
        run('cl.exe', '/nologo', '/std:c11', '/O2', '/Brepro', '/experimental:deterministic',
            '/pathmap:' + str(work) + '=.', '/c', 'async-runtime.c', '/Foasync-runtime.obj')
        raw = (work/'async-runtime.obj').read_bytes()
        if any(work.name.encode(codec) in raw for codec in ('ascii', 'utf-16le')):
            raise ValueError('MSVC retained the async runtime build path')
        (work/'async-runtime.obj').rename(out/'runtime.o')
    else:
        run('cc', '-std=c11', '-O2', '-c', 'async-runtime.c', '-o', out/'runtime.o')
    shutil.copyfile(HERE/'async.runelle', out/'async.runelle')
    deps = []
    for name in ('pool', 'reactor', 'async'):
        src = (out if name == 'async' else image/'stdlib/stage6')/(name+'.runelle')
        interface = out/(name+'.rmi')
        run(compiler, src, '--lib', '--target', target, *(deps if name == 'async' else []),
            '--emit-rmi', interface, '-o', out/(name+'.o'))
        deps.extend(['--import-rmi', interface])

    # Inventory only. RMI1 erases callback identities. This cannot grant
    # checked admission, including with a matching compiler and target.
    shutil.copyfile(HERE/'contract.json', out/'contract.json')
    suffix = '.exe' if target == 'win64-coff' else ''
    paths = [compiler, image/'bin'/('rc6'+suffix), image/'bin/runelle2.target',
             image/'stdlib/stage6/pool.runelle',
             image/'stdlib/stage6/reactor.runelle', *out.iterdir()]
    inventory = {p.relative_to(image).as_posix(): sha256(p.read_bytes()).hexdigest()
                 for p in paths}
    provider = dict(schema='runelle.async-v1.provider.1', target=target, module='s6_async_v1',
                    admission='trusted-callbacks-only', wait='synchronous-disarm-v1',
                    files=inventory)
    (out/'provider.json').write_bytes((json.dumps(provider, sort_keys=True, indent=2)+'\n').encode())
