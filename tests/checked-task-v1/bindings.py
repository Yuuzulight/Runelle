"""Reproduce the trusted provider handoff. Never issues checked authority."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from verify import CONTRACT, PROFILE, anchors, staged


def bindings(image, r12=False, diagnostics=False):
    outer, provider = anchors(r12, diagnostics)
    profile = image/PROFILE
    policy = json.loads((profile/'contract.json').read_bytes())
    if policy['status'] != 'declaration-only':
        raise ValueError('expected unimplemented checked profile')
    result = dict(checked=False, selector=['--task-profile', 'checked-task-v1'],
                  target='x64-elf', abi='sysv-x64', sdk_inventory=outer,
                  cli=sha256((image/'bin/runelle2').read_bytes()).hexdigest(),
                  provider=provider, contract=CONTRACT, profile=policy['profile'],
                  modules={})
    for name, path in [('async', PROFILE/'async.runelle'),
                       ('reactor', Path('stdlib/stage6/reactor.runelle'))]:
        module = 's6_async_v1' if name == 'async' else 's6_reactor'
        names = set(policy['owner_calls'][module])
        if name == 'async':
            for role in ('step', 'cleanup'):
                for field in ('reads', 'tail_only'):
                    names.update(policy['roles'][role][field])
        data = (image/path).read_bytes()
        rmi = (profile/(name+'.rmi')).read_text().splitlines()
        if 'MODULE '+module not in rmi or 'ABI sysv-x64' not in rmi:
            raise ValueError(module)
        symbols = subprocess.check_output(
            ['/usr/bin/nm','-g','--defined-only',profile/(name+'.o')], text=True)
        defined = [s.split()[-1] for s in symbols.splitlines() if ' T ' in s]
        ops = {}
        offset = 0
        for line in data.splitlines(keepends=True):
            start = offset
            offset += len(line)
            if not line.startswith(b'export fn '):
                continue
            declaration = line.split(b'{')[0].strip().decode()
            symbol = declaration.split('(')[0].split()[-1]
            if symbol not in names:
                continue
            if symbol in ops or defined.count(symbol) != 1:
                raise ValueError(symbol)
            record, = [s for s in rmi if s.startswith('FN '+symbol+' ')]
            ops[symbol] = dict(offset=start, declaration=declaration, rmi=record)
        if set(ops) != names:
            raise ValueError(names-set(ops))
        result['modules'][module] = dict(source=str(path), sha256=sha256(data).hexdigest(),
                                         operations=ops, excluded=sorted(set(defined)-names))
    return result


if sys.argv[2:] not in ([], ['--r12'], ['--diagnostics']):
    raise SystemExit('usage: bindings.py SDK [--r12 | --diagnostics]')
r12 = sys.argv[2:] == ['--r12']
diagnostics = sys.argv[2:] == ['--diagnostics']
with tempfile.TemporaryDirectory() as folder:
    with staged(Path(sys.argv[1]), Path(folder)/'provider', r12=r12, diagnostics=diagnostics) as image:
        print(json.dumps(bindings(image, r12, diagnostics), indent=2, sort_keys=True))
