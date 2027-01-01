"""Real byte-framed, empty-PATH sessions against both installed servers."""
from pathlib import Path
import runpy
import sys
import tempfile

if not __debug__:
    raise SystemExit('assertions required')
api = runpy.run_path(str(Path(__file__).with_name('native-lsp.py')))
run, rpc = api['run'], api['rpc']
core, oracle = map(lambda s: Path(s).resolve(), sys.argv[1:3])
caps = dict(workspace=dict(workspaceEdit=dict(documentChanges=True)))
init = rpc('initialize', 0, capabilities=caps)
end = rpc('shutdown', 99) + rpc('exit')
opt = ['--open-module-rename']


def opened(uri, text, version):
    return rpc('textDocument/didOpen', textDocument=dict(uri=uri, text=text, version=version))


def session(server, *frames, args=opt, start=init):
    data = start + b''.join(frames) + end
    responses = {m['id']: m for m in run(server, root, data, args=args) if 'id' in m}
    assert responses[99]['result'] is None
    return responses


def code(row, value):
    assert row['error']['code'] == value, row


with tempfile.TemporaryDirectory(prefix='LSP proof ') as tmp:
    root = Path(tmp).resolve()
    lib = root / 'price #1.runelle'
    provider = 'module prices\r\nexport fn charge(x: i64) -> i64 { return x }\r\n'
    lib.write_bytes(provider.encode())
    uri = lib.as_uri()
    client = 'program\r\nimport prices\r\nfn main() -> i64 { /* 🌙 */ return charge(1i64) }\r\n'
    app = (root / 'shop.runelle').as_uri()
    doc = dict(uri=app, version=2)
    line = client.splitlines()[2]
    column = len(line[:line.index('charge')].encode('utf-16-le')) // 2
    pos = dict(line=2, character=column)
    q = dict(position=pos, textDocument=doc)
    versions = {uri: 5, app: 2}
    main = opened(app, client, 2)
    library = opened(uri, provider, 5)
    definition = rpc('textDocument/definition', 1, **q)
    rename = rpc('textDocument/rename', 3, **q, newName='priceOf', openVersions=versions)
    prepare = rpc('textDocument/prepareRename', 2, **q)
    args = opt + ['--module', str(lib)]
    assert session(core, main, definition)[1]['result'] is None
    disk = session(core, main, definition, rpc('textDocument/rename',3,**q,newName='priceOf'), args=args)
    assert disk[1] == session(oracle, main, definition, args=args)[1]
    assert disk[1]['result']['uri'] == uri
    code(disk[3], -32602)
    hidden = opened(uri, provider.replace('charge', 'other'), 7)
    close = rpc('textDocument/didClose', textDocument=dict(uri=uri))
    restored = session(core, main, hidden, definition, close,
                       rpc('textDocument/definition', 4, **q), args=args)
    assert restored[1]['result'] is None and restored[4]['result'] == disk[1]['result']
    dotted = opened(app, client.replace('import prices','import prices.charge'), 2)
    selective = session(core, dotted, library, definition, rename)
    assert selective[1]['result'] == disk[1]['result']
    code(selective[3], -32602)
    common = [main, library, definition, prepare, rename]
    expected = session(oracle, *common)
    got = session(core, *common)
    for i in (1, 2, 3):
        assert got[i] == expected[i], (got[i], expected[i])
    assert got[0]['result']['capabilities']['textDocumentSync'] == 2
    edits = got[3]['result']['documentChanges']
    assert len(edits) == 2 and all(e['textDocument']['version'] == versions[e['textDocument']['uri']] for e in edits)
    assert sum(len(d['edits']) for d in edits) == 2
    code(session(core, main, library, rename, args=[])[3], -32602)
    code(session(core, main, library, rename, start=rpc('initialize', 0))[3], -32602)
    for name in ('geis', 'x', 'main', 'bad.name', 'art', 'bind', 'system', 'form'):
        code(session(core, main, library, rpc('textDocument/rename', 4, **q, newName=name))[4], -32602)
    for extra in ('{', 'fn shadow(charge: i64) -> i64 { return charge }\n',provider):
        code(session(core, main, opened(uri, provider+extra, 5), rename)[3], -32602)

    def change(v, *items):
        return rpc('textDocument/didChange', textDocument=dict(uri=app, version=v), contentChanges=items)

    def insertion(c, value):
        point = dict(line=2, character=c)
        return dict(range=dict(start=point, end=point), rangeLength=0, text=value)

    def updated(v, c, i):
        return rpc('textDocument/definition', i, textDocument=dict(uri=app, version=v),
                   position=dict(line=2, character=c))

    # An invalid second operation invalidates the entire newer buffer until
    # a full update arrives. A stale update never replaces the newer text.
    moon = line.index('🌙')
    res = session(core, main, library, change(3, insertion(moon,'🌙'), insertion(column+2,' ')),
                  change(2, dict(text='bad')), updated(3,column+3,'fresh'), rename,
                  change(4,insertion(column+3,' '),insertion(moon+1,'!')), updated(4,column+4,5),
                  change(5,dict(text=client)),updated(5,column,6),
                  rpc('textDocument/rename',7,textDocument=dict(uri=app,version=5),
                      position=pos,newName='cost',openVersions=versions))
    for i in ('fresh',6):
        assert res[i]['result'] == disk[1]['result'], res
    for i in (3,5,7):
        code(res[i],-32801)
    assert not run(core,root,b'Content-Length: 3\r\nContent-Length: 3\r\n\r\n{} ',1)
    assert not run(core,root,b'Content-Length: 1048577\r\n\r\n',1)
    for path in (lib.name, root, root/'absent.runelle'):
        assert not run(core,root,b'',2,['--module',path])
    assert not run(core,root,b'',2,args+['--module',str(lib)])
    trial = root / 'link.runelle'
    try:
        trial.symlink_to(lib)
    except OSError:
        assert sys.platform == 'win32'
    else:
        assert not run(core,root,b'',2,['--module',trial])
        trial.unlink()
    assert list(root.iterdir()) == [lib] and lib.read_bytes() == provider.encode()
print('PASS native Runelle LSP snapshots, reference edits, UTF-16, versions and refusals')
