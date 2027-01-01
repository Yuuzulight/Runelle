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

with tempfile.TemporaryDirectory(prefix='Reference chain ') as tmp:
    root = Path(tmp).resolve()
    lib = root / 'price #1.runelle'
    lib.write_bytes(provider.encode())
    uri = lib.as_uri()
    bridge = (root / 'bridge.runelle').as_uri()
    app = (root / 'shop.runelle').as_uri()
    source = ('module rates\r\nimport prices\r\n'
              'export fn total(x: i64) -> i64 { /* 🌙 */ return charge(x) + charge(x) }\r\n')
    mid = opened(bridge, source, 7)
    main = opened(app, 'program\nimport rates\nfn main() -> i64 { return total(1i64) }\n', 3)
    other = opened((root / 'other.runelle').as_uri(), provider.replace('prices','other'), 1)
    args = ['--module', str(lib)]
    prefix = source.splitlines()[2].split('charge')[0]
    column = len(prefix.encode('utf-16-le')) // 2

    def uses(i, include=True, version=7, shift=0, **extras):
        return rpc('textDocument/references', i, textDocument=dict(uri=bridge, version=version),
                   position=dict(line=2, character=column+shift),
                   context=dict(includeDeclaration=include), **extras)

    packets = [other, main, mid, uses(1), uses(2,False),
               rpc('textDocument/definition',3,textDocument=dict(uri=app,version=3),
                   position=dict(line=2,character=26))]
    actual = session(core,*packets,args=args)
    reference = session(oracle,*packets,args=args)
    assert actual[0]['result']['capabilities']['referencesProvider']
    for i in (1,2,3):
        assert actual[i] == reference[i], (actual[i],reference[i])
    assert [r['uri'] for r in actual[1]['result']] == [bridge,bridge,uri]
    assert actual[2]['result'] == actual[1]['result'][:2]
    assert actual[3]['result']['uri'] == bridge
    # Reference server accepts full changes. Compare the final state after
    # an incremental non-BMP edit against its full-buffer equivalent.
    changed = source.replace('🌙','🌙🌙')
    edit = rpc('textDocument/didChange',textDocument=dict(uri=bridge, version=8),
               contentChanges=[insertion(prefix.index('🌙'),'🌙')])
    stale = opened(bridge, 'bad', 7)
    got = session(core,main,mid,edit,stale,uses(4,version=8,shift=2),uses(5),
                  uses(6,version=8,shift=2,openVersions={bridge:7,app:3}),args=args)
    wanted = session(oracle,main,opened(bridge,changed,8),uses(4,version=8,shift=2),args=args)
    assert got[4] == wanted[4] and len(got[4]['result']) == 3
    code(got[5],-32801)
    code(got[6],-32801)
    for invalid in (provider+'{', provider.replace('prices','missing'),
                    provider.replace('export fn','fn'),provider.replace('export','import rates\nexport')):
        recovered = session(core,main,mid,opened(uri,invalid,5),uses(1),
                            rpc('textDocument/didClose',textDocument=dict(uri=uri)),uses(2),args=args)
        assert recovered[1]['result'] == [] and recovered[2]['result'] == actual[1]['result'], recovered
    # A consumer importing only rates cannot invoke prices.charge directly.
    indirect = opened(app, 'program\nimport rates\nfn main() -> i64 { return charge(1i64) }\n', 4)
    assert session(core,mid,indirect,uses(1),args=args)[1]['result'] == []
    duplicate = opened((root / 'duplicate.runelle').as_uri(),provider,2)
    assert session(core,mid,duplicate,uses(1),args=args)[1]['result'] == []
    select = opened(bridge,source.replace('import prices','import prices.charge'),7)
    selected = session(core,select,uses(1),args=args)
    assert selected[1] == session(oracle,select,uses(1),args=args)[1]
    assert len(selected[1]['result']) == 4
    refused = session(core,main,mid,opened(uri,provider,5),
                      rpc('textDocument/rename',1,textDocument=dict(uri=bridge,version=7),
                          position=dict(line=2,character=column),newName='bill'),uses(2,'yes'))
    code(refused[1],-32602)
    code(refused[2],-32602)
    assert list(root.iterdir()) == [lib] and lib.read_bytes() == provider.encode()
    print('PASS scoped references, direct visibility, import chains, incremental recovery')

    # The leaf, bridge and executable form one workspace. The other export
    # has the same spelling but a distinct binding in a separate module.
    leaf = opened(uri, provider, 5)
    versions = {uri:5, bridge:7, app:3}
    all_versions = {**versions, (root / 'other.runelle').as_uri():1}

    def preview(i, versions, name='bill', version=7, shift=0, prepare=False):
        params = dict(textDocument=dict(uri=bridge), position=dict(line=2,character=column+shift))
        if version is not None:
            params['textDocument']['version'] = version
        if versions is not None:
            params['openVersions'] = versions
        if prepare:
            return rpc('textDocument/prepareRename',i,**params)
        return rpc('textDocument/rename',i,newName=name,**params)

    baseline = [leaf,mid,main,preview(1,versions,prepare=True),preview(2,versions)]
    expected = session(oracle,*baseline)
    actual = session(core,*baseline)
    for i in (1,2):
        assert actual[i] == expected[i] and 'result' in actual[i], (actual[i],expected[i])
    changes = actual[2]['result']['documentChanges']
    assert [d['textDocument'] for d in changes] == [dict(uri=k,version=versions[k]) for k in sorted([bridge,uri])]
    assert [len(d['edits']) for d in changes] == [2,1]
    answer = session(core,main,other,mid,leaf,preview(2,all_versions),uses(3),preview(4,all_versions))
    assert answer[2]['result'] == answer[4]['result'] == actual[2]['result']
    assert len(answer[3]['result']) == 3
    for bad in (None, {uri:5,bridge:7}, {**versions,app:2}, {**versions,uri:6}, all_versions):
        refused = session(core,main,mid,leaf,preview(1,bad),preview(2,versions))
        code(refused[1],-32602 if bad is None else -32801)
        assert 'result' not in refused[1] and refused[2] == actual[2]
    code(session(core,main,mid,leaf,preview(1,versions,version=None))[1],-32602)
    for conflict in ('x','total','charge','geis','main'):
        code(session(core,main,mid,leaf,preview(1,versions,conflict))[1],-32602)
    for broken in (source+'{',source.replace('import prices','import prices as p'),
                   source.replace('import prices','import prices.charge'),
                   source+'fn shadow(charge: i64) -> i64 { return charge }\n'):
        failed = session(core,main,opened(bridge,broken,7),leaf,preview(1,versions))
        code(failed[1],-32602)
        assert 'result' not in failed[1]
    # A later consumer cannot be skipped just because it has no old call.
    extra_uri = (root / 'z.runelle').as_uri()
    extra = opened(extra_uri,'module z\nimport prices\nfn bill() -> i64 { return 1i64 }\n',4)
    failed = session(core,main,mid,leaf,extra,preview(1,{**versions,extra_uri:4}),
                     rpc('textDocument/didClose',textDocument=dict(uri=extra_uri)),preview(2,versions))
    code(failed[1],-32602)
    assert 'result' not in failed[1] and failed[2] == actual[2]
    after = {**versions,bridge:8}
    fresh = session(core,main,mid,leaf,edit,preview(1,versions),preview(2,after,version=8,shift=2))
    code(fresh[1],-32801)
    edits = fresh[2]['result']['documentChanges']
    assert edits[0]['textDocument']['version'] == 8

    # Client rehearsal. Stage changes in private copies. A conflict on the
    # last document or a changed non-edited consumer invalidates everything.
    def stage(buffers, live, records):
        proposal = buffers.copy()
        for record in records:
            descriptor = record['textDocument']
            key = descriptor['uri']
            if live[key] != descriptor['version']:
                return None
            lines = proposal[key].splitlines(keepends=True)
            for item in reversed(record['edits']):
                start, stop = item['range']['start'], item['range']['end']
                assert start['line'] == stop['line']
                line = start['line']
                raw = lines[line].encode('utf-16-le')
                a,b = start['character']*2, stop['character']*2
                assert raw[a:b].decode('utf-16-le') == 'charge'
                lines[line] = (raw[:a]+item['newText'].encode('utf-16-le')+raw[b:]).decode('utf-16-le')
            proposal[key] = ''.join(lines)
        return proposal if live == after else None

    buffers = {bridge:changed,uri:provider,app:'program\nimport rates\nfn main() -> i64 { return total(1i64) }\n'}
    original = buffers.copy()
    assert stage(buffers,{**after,uri:6},edits) is None
    assert stage(buffers,{**after,app:4},edits) is None
    proposed = stage(buffers,after,edits)
    assert proposed == {k:v.replace('charge','bill') for k,v in buffers.items()}
    assert buffers == original and list(root.iterdir()) == [lib] and lib.read_bytes() == provider.encode()
print('PASS complete multi-hop rename preview, isolated bindings and client conflict discard')
