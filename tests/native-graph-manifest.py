"""Exercise installed manifest builds with a restricted, Node-free PATH."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit('assertions required')

binaries = Path(sys.argv[1]).resolve()
win = os.name == 'nt'
exe = '.exe' if win else ''
linker = shutil.which('link.exe' if win else 'cc')
assert linker and not shutil.which('node')
common = ['--rc6', binaries / ('rc6_3' + exe), '--rt6', binaries / 'runtime-stage6-vheap.o',
          '--cc', linker, '--json']
core = [binaries / ('runelle2-graph-core' + exe), 'build', *common]
reference = [binaries / ('runelle2-graph' + exe), *common]


def build(*cmd, cwd, reject=False):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=60)
    if reject:
        assert p.returncode == 1 and not p.stdout and b'error:' in p.stderr, p
        assert b'leaked handle' not in p.stderr, p
    else:
        assert p.returncode == 0 and not p.stderr, p
        return json.loads(p.stdout)


with tempfile.TemporaryDirectory(prefix='manifest fixture ') as temp:
    root = Path(temp).resolve()
    project = root / 'demo project'
    project.mkdir()
    manifest = project / 'runelle2.json'
    base = project / 'base module.runelle'
    app = project / 'main.runelle'
    base.write_bytes(b'module base\nexport fn answer() -> i64 { return 42i64 }\n')
    app.write_bytes(b'program\nimport base\nfn main() -> i64 { return answer() }\n')
    modules = {'app': {'src': './main.runelle', 'deps': ['base']},
               'base': {'src': base.name, 'lib': True}}
    graph = {'entry': 'app', 'modules': modules, 'stage4Compat': False,
             'metadata': ['🌊', {'ignored': 1.5e-10}, False, None]}
    payload = json.dumps(graph, indent=2).replace('\n', '\r\n')
    manifest.write_bytes(payload.replace('base module', r'base\u0020module').encode())
    cache = project / '.runelle-graph-core'
    report = build(*core, '--project', project.name, cwd=root)
    expected = build(*reference, '-m', manifest, '--cache-dir', root / 'reference',
                     '-o', root / ('reference app' + exe), cwd=root)
    for key in ['order', 'mode', 'target', 'compiled', 'skipped', 'relinked']:
        assert report[key] == expected[key], (report, expected)
    assert report['compiled'] == ['base', 'app']
    for name, path in (('app', app), ('base', base)):
        row = report['modules'][name]
        assert Path(row['src']) == path
        assert row['source_sha256'] == expected['modules'][name]['source_sha256']
        assert row['dep_rmi_hashes'] == expected['modules'][name]['dep_rmi_hashes']
        assert Path(report['rmis'][name]).read_bytes() == Path(expected['rmis'][name]).read_bytes()
    program = cache / ('app' + exe)
    assert Path(report['out']) == program
    assert subprocess.run([program], timeout=10).returncode == 42

    rows = [dict(row, name=name) for name, row in modules.items()]
    rows[0]['entry'] = True
    array_graph = dict(modules=rows, target=report['target'], cacheDir=cache.name,
                       out=str(Path(cache.name) / program.name))
    manifest.write_text(json.dumps(array_graph), encoding='utf-8')
    for options in ([], ['-p', '.'], ['--manifest', manifest.name], ['-m', manifest],
                    [manifest.name], ['.']):
        warm = build(*core, *options, cwd=project)
        assert warm['skipped'] == ['base', 'app'] and not warm['relinked'], warm
    base.write_bytes(base.read_bytes().replace(b'42i64', b'41i64'))
    changed = build(*core, '-m', manifest, cwd=root)
    assert changed['compiled'] == ['base'] and changed['relinked'], changed
    assert subprocess.run([program], timeout=10).returncode == 41

    # CLI cache paths resolve against cwd, unlike manifest cacheDir.
    manifest.write_text(json.dumps(dict(graph, entry='bad', cacheDir='unused', target='wrong')))
    override = build(*core, '-p', project.name, '--entry', 'app', '--target', report['target'],
                     '--cache-dir', str(cache.relative_to(root)), cwd=root)
    assert override['skipped'] == ['base', 'app'] and not (project / 'unused').exists()

    def snapshot():
        return {p.name: (p.stat().st_mtime_ns, p.read_bytes()) for p in cache.iterdir()}

    before = snapshot()
    bad = [
        b'', b'{', b'{} []', b'{}' + b' ' * 1048575,
        b'[' * 65 + b'0' + b']' * 65,
        b'{"x":1,"\\u0078":2,' + payload[1:].encode(),
        b'{"x":"\\ud800",' + payload[1:].encode(),
        b'{"x":"\xff",' + payload[1:].encode(),
        b'{"x":"\\u0000",' + payload[1:].encode(),
    ]
    for delta in [{'modules': []}, {'modules': [None]}, {'entry': 7}, {'stage4Compat': True},
                  {'cacheDir': '.'}, {'out': 'main.runelle'}, {'target': 'wrong'},
                  {'modules': [rows[0], rows[0]]}, {'modules': [dict(rows[0], lib=True)]},
                  {'modules': [dict(rows[0], src='../main')]},
                  {'modules': [dict(rows[0], deps=['app'])]},
                  {'modules': [dict(rows[0], deps=['base'] * 1025)]},
                  {'modules': [dict(rows[0], deps=[False])]},
                  {'metadata': list(range(4096))}, {'metadata': {str(i): 1 for i in range(257)}}]:
        bad.append(json.dumps(dict(graph, **delta)).encode())
    for raw in bad:
        manifest.write_bytes(raw)
        build(*core, cwd=project, reject=True)
        assert manifest.read_bytes() == raw
    assert before == snapshot() and (project / 'main.runelle').read_bytes().startswith(b'program')
    print('Manifest graph parity, warm builds, overrides and bounded rejection passed')
